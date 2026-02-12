// ========================================
// WEBSOCKET POOL MONITOR - REAL-TIME UPDATES
// Subscribes to new blocks for instant pool updates
// ========================================

import { ethers } from "ethers";
import { Pool, DEXType } from "../types";
import { RPC_URLS } from "../config/constants";
import { poolRegistry } from "./registry";
import { EventEmitter } from "events";

// Pool update event types
interface PoolUpdateEvent {
  pool: Pool;
  previousReserves?: { reserve0: bigint; reserve1: bigint };
  previousLiquidity?: bigint;
  blockNumber: number;
  timestamp: number;
}

// Sync event ABI for V2 pools
const SYNC_EVENT_ABI = [
  "event Sync(uint112 reserve0, uint112 reserve1)",
];

// Swap event ABIs
const V2_SWAP_EVENT = "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)";
const V3_SWAP_EVENT = "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)";

export class WebSocketPoolMonitor extends EventEmitter {
  private wsProvider: ethers.WebSocketProvider | null = null;
  private httpProvider: ethers.JsonRpcProvider;
  private isConnected = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectDelay = 1000;
  private monitoredPools: Map<string, Pool> = new Map();
  private lastBlockNumber = 0;
  private blockSubscription: any = null;
  private poolSubscriptions: Map<string, any> = new Map();
  private static instance: WebSocketPoolMonitor;

  private constructor() {
    super();
    this.httpProvider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): WebSocketPoolMonitor {
    if (!WebSocketPoolMonitor.instance) {
      WebSocketPoolMonitor.instance = new WebSocketPoolMonitor();
    }
    return WebSocketPoolMonitor.instance;
  }

  /**
   * Connect to WebSocket provider
   */
  async connect(wsUrl?: string): Promise<boolean> {
    // Convert HTTP URL to WebSocket URL if needed
    const url = wsUrl || this.convertToWebSocket(RPC_URLS.primary);
    
    if (!url) {
      console.warn("⚠️ No WebSocket URL available, using polling fallback");
      this.startPollingFallback();
      return false;
    }

    try {
      console.log("🔌 Connecting to WebSocket...");
      this.wsProvider = new ethers.WebSocketProvider(url);

      // Wait for connection
      await this.wsProvider.ready;
      
      this.isConnected = true;
      this.reconnectAttempts = 0;
      console.log("✅ WebSocket connected");

      // Set up event handlers
      this.setupEventHandlers();

      // Subscribe to new blocks
      await this.subscribeToBlocks();

      return true;
    } catch (error) {
      console.error("❌ WebSocket connection failed:", error);
      this.handleDisconnect();
      return false;
    }
  }

  /**
   * Convert HTTP URL to WebSocket URL
   */
  private convertToWebSocket(httpUrl: string): string | null {
    if (!httpUrl) return null;
    
    // Common RPC provider WebSocket endpoints
    if (httpUrl.includes("alchemy.com")) {
      return httpUrl.replace("https://", "wss://").replace("/v2/", "/v2/ws/");
    }
    if (httpUrl.includes("infura.io")) {
      return httpUrl.replace("https://", "wss://").replace("/v3/", "/ws/v3/");
    }
    if (httpUrl.includes("quicknode.com")) {
      return httpUrl.replace("https://", "wss://");
    }
    if (httpUrl.includes("base.org")) {
      // Base public RPC doesn't support WebSocket
      return null;
    }
    
    // Generic conversion
    return httpUrl.replace("https://", "wss://").replace("http://", "ws://");
  }

  /**
   * Set up WebSocket event handlers
   */
  private setupEventHandlers(): void {
    if (!this.wsProvider) return;

    this.wsProvider.on("error", (error) => {
      console.error("WebSocket error:", error);
      this.emit("error", error);
    });

    // Note: ethers v6 doesn't have explicit close event on WebSocketProvider
    // We handle reconnection through error events
  }

  /**
   * Subscribe to new blocks
   */
  private async subscribeToBlocks(): Promise<void> {
    if (!this.wsProvider) return;

    try {
      this.wsProvider.on("block", async (blockNumber: number) => {
        if (blockNumber <= this.lastBlockNumber) return;
        
        this.lastBlockNumber = blockNumber;
        this.emit("newBlock", blockNumber);

        // Refresh monitored pools on new block
        await this.refreshMonitoredPools(blockNumber);
      });

      console.log("📡 Subscribed to new blocks");
    } catch (error) {
      console.error("Failed to subscribe to blocks:", error);
    }
  }

  /**
   * Add pool to monitoring
   */
  addPool(pool: Pool): void {
    const key = pool.address.toLowerCase();
    this.monitoredPools.set(key, pool);
    
    // Subscribe to pool events if WebSocket is connected
    if (this.isConnected && this.wsProvider) {
      this.subscribeToPoolEvents(pool);
    }
  }

  /**
   * Add multiple pools to monitoring
   */
  addPools(pools: Pool[]): void {
    for (const pool of pools) {
      this.addPool(pool);
    }
    console.log(`📊 Monitoring ${this.monitoredPools.size} pools`);
  }

  /**
   * Subscribe to pool-specific events
   */
  private async subscribeToPoolEvents(pool: Pool): Promise<void> {
    if (!this.wsProvider) return;

    const poolAddress = pool.address.toLowerCase();
    
    // Skip if already subscribed
    if (this.poolSubscriptions.has(poolAddress)) return;

    try {
      const contract = new ethers.Contract(
        pool.address,
        pool.dex === DEXType.UniswapV2 || 
        pool.dex === DEXType.AerodromeV2 ||
        pool.dex === DEXType.BaseSwap
          ? SYNC_EVENT_ABI
          : [V3_SWAP_EVENT],
        this.wsProvider
      );

      // Subscribe to Sync events for V2 pools
      if (pool.reserves) {
        contract.on("Sync", (reserve0: bigint, reserve1: bigint) => {
          this.handlePoolUpdate(pool, {
            reserve0: BigInt(reserve0),
            reserve1: BigInt(reserve1),
          });
        });
      }

      // Subscribe to Swap events for V3 pools
      if (pool.liquidity !== undefined) {
        contract.on("Swap", (
          sender: string,
          recipient: string,
          amount0: bigint,
          amount1: bigint,
          sqrtPriceX96: bigint,
          liquidity: bigint,
          tick: number
        ) => {
          this.handleV3PoolUpdate(pool, {
            sqrtPriceX96: BigInt(sqrtPriceX96),
            liquidity: BigInt(liquidity),
            tick,
          });
        });
      }

      this.poolSubscriptions.set(poolAddress, contract);
    } catch (error) {
      // Pool might not support these events, ignore
    }
  }

  /**
   * Handle V2 pool update from Sync event
   */
  private handlePoolUpdate(
    pool: Pool,
    newReserves: { reserve0: bigint; reserve1: bigint }
  ): void {
    const previousReserves = pool.reserves;
    
    // Update pool
    pool.reserves = newReserves;
    pool.lastUpdated = Date.now();

    // Emit update event
    const event: PoolUpdateEvent = {
      pool,
      previousReserves,
      blockNumber: this.lastBlockNumber,
      timestamp: Date.now(),
    };

    this.emit("poolUpdate", event);
    
    // Check for significant change (potential arbitrage)
    if (previousReserves) {
      const change0 = Math.abs(
        Number(newReserves.reserve0 - previousReserves.reserve0) / 
        Number(previousReserves.reserve0)
      );
      const change1 = Math.abs(
        Number(newReserves.reserve1 - previousReserves.reserve1) / 
        Number(previousReserves.reserve1)
      );

      if (change0 > 0.001 || change1 > 0.001) {
        this.emit("significantChange", event);
      }
    }
  }

  /**
   * Handle V3 pool update from Swap event
   */
  private handleV3PoolUpdate(
    pool: Pool,
    newState: { sqrtPriceX96: bigint; liquidity: bigint; tick: number }
  ): void {
    const previousLiquidity = pool.liquidity;
    const previousSqrtPrice = pool.sqrtPriceX96;

    // Update pool
    pool.sqrtPriceX96 = newState.sqrtPriceX96;
    pool.liquidity = newState.liquidity;
    pool.tick = newState.tick;
    pool.lastUpdated = Date.now();

    // Emit update event
    const event: PoolUpdateEvent = {
      pool,
      previousLiquidity,
      blockNumber: this.lastBlockNumber,
      timestamp: Date.now(),
    };

    this.emit("poolUpdate", event);

    // Check for significant price change
    if (previousSqrtPrice) {
      const priceChange = Math.abs(
        Number(newState.sqrtPriceX96 - previousSqrtPrice) / 
        Number(previousSqrtPrice)
      );

      if (priceChange > 0.001) {
        this.emit("significantChange", event);
      }
    }
  }

  /**
   * Refresh all monitored pools (batch update)
   */
  private async refreshMonitoredPools(blockNumber: number): Promise<void> {
    const provider = this.wsProvider || this.httpProvider;
    const updates: PoolUpdateEvent[] = [];

    // Batch fetch pool states
    const poolsArray = Array.from(this.monitoredPools.values());
    
    // Process in batches of 50
    const batchSize = 50;
    for (let i = 0; i < poolsArray.length; i += batchSize) {
      const batch = poolsArray.slice(i, i + batchSize);
      
      await Promise.all(batch.map(async (pool) => {
        try {
          const updated = await this.fetchPoolState(pool, provider);
          if (updated) {
            this.monitoredPools.set(pool.address.toLowerCase(), updated);
          }
        } catch (error) {
          // Ignore individual pool errors
        }
      }));
    }

    this.emit("batchUpdate", {
      blockNumber,
      poolCount: this.monitoredPools.size,
      timestamp: Date.now(),
    });
  }

  /**
   * Fetch current pool state
   */
  private async fetchPoolState(
    pool: Pool,
    provider: ethers.Provider
  ): Promise<Pool | null> {
    try {
      if (pool.reserves) {
        // V2 pool
        const contract = new ethers.Contract(
          pool.address,
          [
            "function getReserves() external view returns (uint112, uint112, uint32)",
          ],
          provider
        );

        const reserves = await contract.getReserves();
        return {
          ...pool,
          reserves: {
            reserve0: BigInt(reserves[0]),
            reserve1: BigInt(reserves[1]),
          },
          lastUpdated: Date.now(),
        };
      } else if (pool.liquidity !== undefined) {
        // V3 pool
        const contract = new ethers.Contract(
          pool.address,
          [
            "function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool)",
            "function liquidity() external view returns (uint128)",
          ],
          provider
        );

        const [slot0, liquidity] = await Promise.all([
          contract.slot0(),
          contract.liquidity(),
        ]);

        return {
          ...pool,
          sqrtPriceX96: BigInt(slot0[0]),
          tick: slot0[1],
          liquidity: BigInt(liquidity),
          lastUpdated: Date.now(),
        };
      }
    } catch (error) {
      return null;
    }
    return null;
  }

  /**
   * Polling fallback when WebSocket is not available
   */
  private startPollingFallback(): void {
    console.log("📡 Starting polling fallback (every 2 seconds)");
    
    const pollInterval = setInterval(async () => {
      try {
        const blockNumber = await this.httpProvider.getBlockNumber();
        
        if (blockNumber > this.lastBlockNumber) {
          this.lastBlockNumber = blockNumber;
          this.emit("newBlock", blockNumber);
          await this.refreshMonitoredPools(blockNumber);
        }
      } catch (error) {
        console.error("Polling error:", error);
      }
    }, 2000);

    // Store interval for cleanup
    (this as any).pollInterval = pollInterval;
  }

  /**
   * Handle disconnection and reconnect
   */
  private handleDisconnect(): void {
    this.isConnected = false;
    this.emit("disconnected");

    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1);
      
      console.log(`🔄 Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
      
      setTimeout(() => {
        this.connect();
      }, delay);
    } else {
      console.error("❌ Max reconnection attempts reached, falling back to polling");
      this.startPollingFallback();
    }
  }

  /**
   * Get all monitored pools
   */
  getMonitoredPools(): Pool[] {
    return Array.from(this.monitoredPools.values());
  }

  /**
   * Get pool by address
   */
  getPool(address: string): Pool | undefined {
    return this.monitoredPools.get(address.toLowerCase());
  }

  /**
   * Check if connected
   */
  isWebSocketConnected(): boolean {
    return this.isConnected;
  }

  /**
   * Get current block number
   */
  getCurrentBlock(): number {
    return this.lastBlockNumber;
  }

  /**
   * Disconnect and cleanup
   */
  async disconnect(): Promise<void> {
    console.log("🔌 Disconnecting WebSocket...");

    // Clear poll interval if exists
    if ((this as any).pollInterval) {
      clearInterval((this as any).pollInterval);
    }

    // Remove all event listeners from pools
    for (const [, contract] of this.poolSubscriptions) {
      contract.removeAllListeners();
    }
    this.poolSubscriptions.clear();

    // Disconnect WebSocket
    if (this.wsProvider) {
      await this.wsProvider.destroy();
      this.wsProvider = null;
    }

    this.isConnected = false;
    this.monitoredPools.clear();
    this.removeAllListeners();

    console.log("✅ Disconnected");
  }

  /**
   * Get connection statistics
   */
  getStats(): {
    connected: boolean;
    monitoredPools: number;
    lastBlock: number;
    reconnectAttempts: number;
  } {
    return {
      connected: this.isConnected,
      monitoredPools: this.monitoredPools.size,
      lastBlock: this.lastBlockNumber,
      reconnectAttempts: this.reconnectAttempts,
    };
  }
}

// Export singleton
export const wsPoolMonitor = WebSocketPoolMonitor.getInstance();
