// ========================================
// POOL REGISTRY - PERSISTENT STORAGE
// Manages pool data persistence and caching
// ========================================

import { Pool, DEXType } from "../types";
import { poolDiscovery } from "./discovery";
import * as fs from "fs";
import * as path from "path";

const REGISTRY_FILE = path.join(__dirname, "../../data/pools.json");
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes

interface RegistryData {
  lastUpdated: number;
  pools: SerializedPool[];
}

interface SerializedPool {
  address: string;
  token0: { address: string; symbol: string; decimals: number; name?: string };
  token1: { address: string; symbol: string; decimals: number; name?: string };
  dex: number;
  feeTier?: number;
  reserves?: { reserve0: string; reserve1: string };
  liquidity?: string;
  sqrtPriceX96?: string;
  tick?: number;
}

export class PoolRegistry {
  private pools: Pool[] = [];
  private lastUpdated: number = 0;
  private static instance: PoolRegistry;

  private constructor() {}

  public static getInstance(): PoolRegistry {
    if (!PoolRegistry.instance) {
      PoolRegistry.instance = new PoolRegistry();
    }
    return PoolRegistry.instance;
  }

  /**
   * Load pools - from cache if fresh, otherwise discover
   */
  async loadPools(forceRefresh: boolean = false): Promise<Pool[]> {
    // Try to load from cache first
    if (!forceRefresh && this.loadFromCache()) {
      const age = Date.now() - this.lastUpdated;
      if (age < CACHE_DURATION_MS) {
        console.log(`📦 Loaded ${this.pools.length} pools from cache (${Math.round(age / 1000)}s old)`);
        return this.pools;
      }
    }

    // Discover fresh pools
    console.log("🔍 Cache stale or missing, discovering pools...");
    this.pools = await poolDiscovery.discoverAllPools();
    this.lastUpdated = Date.now();
    
    // Save to cache
    this.saveToCache();
    
    return this.pools;
  }

  /**
   * Refresh pool data without full rediscovery
   */
  async refreshPools(): Promise<Pool[]> {
    if (this.pools.length === 0) {
      return this.loadPools(true);
    }

    this.pools = await poolDiscovery.refreshAllPools();
    this.lastUpdated = Date.now();
    this.saveToCache();
    
    return this.pools;
  }

  /**
   * Get all pools
   */
  getPools(): Pool[] {
    return this.pools;
  }

  /**
   * Get pools for a specific pair
   */
  getPoolsForPair(token0: string, token1: string): Pool[] {
    const addr0 = token0.toLowerCase();
    const addr1 = token1.toLowerCase();

    return this.pools.filter(pool => {
      const poolAddr0 = pool.token0.address.toLowerCase();
      const poolAddr1 = pool.token1.address.toLowerCase();
      return (
        (poolAddr0 === addr0 && poolAddr1 === addr1) ||
        (poolAddr0 === addr1 && poolAddr1 === addr0)
      );
    });
  }

  /**
   * Get pools by DEX
   */
  getPoolsByDex(dexType: DEXType): Pool[] {
    return this.pools.filter(p => p.dex === dexType);
  }

  /**
   * Filter pools by minimum liquidity
   */
  filterByMinLiquidity(minLiquidityUSD: number): Pool[] {
    // For V2 pools, estimate liquidity from reserves
    // For V3 pools, use liquidity field
    // This is a simplified filter - proper implementation would
    // convert to USD using price oracle
    return this.pools.filter(pool => {
      if (pool.reserves) {
        // V2: Check if reserves are non-trivial
        return pool.reserves.reserve0 > 0n && pool.reserves.reserve1 > 0n;
      }
      if (pool.liquidity) {
        // V3: Check liquidity is non-zero
        return pool.liquidity > 0n;
      }
      return false;
    });
  }

  /**
   * Load from cache file
   */
  private loadFromCache(): boolean {
    try {
      if (!fs.existsSync(REGISTRY_FILE)) {
        return false;
      }

      const data = JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf-8")) as RegistryData;
      this.pools = data.pools.map(this.deserializePool);
      this.lastUpdated = data.lastUpdated;
      return true;
    } catch (error) {
      console.warn("⚠️  Could not load pool cache");
      return false;
    }
  }

  /**
   * Save to cache file
   */
  private saveToCache(): void {
    try {
      const dir = path.dirname(REGISTRY_FILE);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const data: RegistryData = {
        lastUpdated: this.lastUpdated,
        pools: this.pools.map(this.serializePool),
      };

      fs.writeFileSync(REGISTRY_FILE, JSON.stringify(data, null, 2));
      console.log(`💾 Saved ${this.pools.length} pools to cache`);
    } catch (error) {
      console.warn("⚠️  Could not save pool cache");
    }
  }

  /**
   * Serialize pool for JSON storage
   */
  private serializePool(pool: Pool): SerializedPool {
    return {
      address: pool.address,
      token0: pool.token0,
      token1: pool.token1,
      dex: pool.dex,
      feeTier: pool.feeTier,
      reserves: pool.reserves ? {
        reserve0: pool.reserves.reserve0.toString(),
        reserve1: pool.reserves.reserve1.toString(),
      } : undefined,
      liquidity: pool.liquidity?.toString(),
      sqrtPriceX96: pool.sqrtPriceX96?.toString(),
      tick: pool.tick,
    };
  }

  /**
   * Deserialize pool from JSON
   */
  private deserializePool(data: SerializedPool): Pool {
    return {
      address: data.address,
      token0: data.token0,
      token1: data.token1,
      dex: data.dex as DEXType,
      feeTier: data.feeTier,
      reserves: data.reserves ? {
        reserve0: BigInt(data.reserves.reserve0),
        reserve1: BigInt(data.reserves.reserve1),
      } : undefined,
      liquidity: data.liquidity ? BigInt(data.liquidity) : undefined,
      sqrtPriceX96: data.sqrtPriceX96 ? BigInt(data.sqrtPriceX96) : undefined,
      tick: data.tick,
    };
  }

  /**
   * Get registry stats
   */
  getStats(): {
    totalPools: number;
    cacheAge: number;
    byDex: { [key: string]: number };
  } {
    const byDex: { [key: string]: number } = {};
    
    for (const pool of this.pools) {
      const dexName = DEXType[pool.dex];
      byDex[dexName] = (byDex[dexName] || 0) + 1;
    }

    return {
      totalPools: this.pools.length,
      cacheAge: Date.now() - this.lastUpdated,
      byDex,
    };
  }

  /**
   * Clear cache
   */
  clearCache(): void {
    this.pools = [];
    this.lastUpdated = 0;
    try {
      if (fs.existsSync(REGISTRY_FILE)) {
        fs.unlinkSync(REGISTRY_FILE);
      }
    } catch (error) {
      // Ignore
    }
  }
}

// Export singleton
export const poolRegistry = PoolRegistry.getInstance();
