// ========================================
// PRODUCTION BOT V2 - WEBSOCKET-ENABLED
// Real-time pool monitoring with instant updates
// ========================================

import * as dotenv from "dotenv";
dotenv.config();

import { ethers } from "ethers";
import { priceOracle } from "./utils/priceOracle";
import { gasEstimator } from "./utils/gasEstimator";
import { transactionSimulator } from "./utils/transactionSimulator";
import { slippageProtector } from "./utils/slippageProtector";
import { AaveV3FlashloanStrategy } from "./strategies/aaveV3Flashloan";
import { BalancerFlashloanStrategy } from "./strategies/balancerFlashloan";
import { StableVolatileArbitrageStrategy } from "./strategies/stableVolatileArbitrage";
import { RPC_URLS, CONTRACT_ADDRESS, PROFIT_CONFIG, TELEGRAM_CONFIG } from "./config/constants";
import { ArbitrageOpportunity, Pool } from "./types";
import { poolRegistry } from "./pools/registry";
import { wsPoolMonitor } from "./pools/websocket";
import { liquidityFilter } from "./pools/liquidityFilter";
import { effectiveRateCalculator } from "./math/effectiveRate";

// Configuration
const SCAN_INTERVAL_MS = 1000; // 1 second with WebSocket
const MAX_CONSECUTIVE_ERRORS = 10;
const AUTO_EXECUTE = false;
const MIN_LIQUIDITY_USD = 10000;

class ProductionBotV2 {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private aaveStrategy: AaveV3FlashloanStrategy;
  private balancerStrategy: BalancerFlashloanStrategy;
  private stableVolatileStrategy: StableVolatileArbitrageStrategy;
  private isRunning = false;
  private consecutiveErrors = 0;
  private stats = {
    totalScans: 0,
    opportunitiesFound: 0,
    executedTrades: 0,
    totalProfit: 0,
    blocksProcessed: 0,
    poolUpdates: 0,
    significantChanges: 0,
  };

  constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.aaveStrategy = new AaveV3FlashloanStrategy();
    this.balancerStrategy = new BalancerFlashloanStrategy();
    this.stableVolatileStrategy = new StableVolatileArbitrageStrategy();
  }

  /**
   * Initialize the bot with WebSocket monitoring
   */
  async initialize(): Promise<void> {
    console.log("🤖 Initializing Production Bot V2 with WebSocket...\n");

    // Validate RPC
    if (!RPC_URLS.primary) {
      throw new Error("BASE_RPC_URL not configured");
    }

    // Test connection
    const network = await this.provider.getNetwork();
    console.log(`✓ Connected to ${network.name} (Chain ID: ${network.chainId})`);

    // Initialize wallet
    if (process.env.PRIVATE_KEY) {
      this.wallet = new ethers.Wallet(process.env.PRIVATE_KEY, this.provider);
      console.log(`✓ Wallet loaded: ${this.wallet.address}`);
      
      const balance = await this.provider.getBalance(this.wallet.address);
      console.log(`✓ Balance: ${ethers.formatEther(balance)} ETH`);
    } else {
      console.log("⚠️ No PRIVATE_KEY - running in scan-only mode");
    }

    // Initialize Price Oracle
    console.log("\n📊 Initializing Price Oracle...");
    const ethPrice = await priceOracle.getETHPrice();
    console.log(`✓ ETH Price: $${ethPrice.toFixed(2)}`);

    // Set contract address
    if (CONTRACT_ADDRESS) {
      transactionSimulator.setContractAddress(CONTRACT_ADDRESS);
      console.log(`✓ Contract: ${CONTRACT_ADDRESS}`);
    }

    // Discover and filter pools
    console.log("\n🔍 Discovering pools from DEX factories...");
    const allPools = await poolRegistry.loadPools();
    
    // Apply liquidity filter
    liquidityFilter.setMinLiquidity(MIN_LIQUIDITY_USD);
    const filteredPools = await liquidityFilter.filterByLiquidity(allPools);
    
    const stats = await liquidityFilter.getLiquidityStats(allPools);
    console.log(`✓ Total pools: ${allPools.length}`);
    console.log(`✓ Pools with >$${MIN_LIQUIDITY_USD/1000}k liquidity: ${filteredPools.length}`);
    console.log(`✓ Total liquidity: $${(stats.totalLiquidity / 1e6).toFixed(2)}M`);

    // Initialize strategies
    this.aaveStrategy.initialize(filteredPools);
    this.balancerStrategy.initialize(filteredPools);
    this.stableVolatileStrategy.initialize(filteredPools);

    // Initialize WebSocket monitoring
    console.log("\n🔌 Setting up WebSocket monitoring...");
    await this.setupWebSocketMonitoring(filteredPools);

    console.log("✓ All systems initialized\n");
  }

  /**
   * Set up WebSocket pool monitoring
   */
  private async setupWebSocketMonitoring(pools: Pool[]): Promise<void> {
    // Add pools to monitor
    wsPoolMonitor.addPools(pools);

    // Set up event handlers
    wsPoolMonitor.on("newBlock", (blockNumber: number) => {
      this.stats.blocksProcessed++;
      if (this.stats.blocksProcessed % 10 === 0) {
        process.stdout.write(`\r📦 Block ${blockNumber} | Scans: ${this.stats.totalScans} | Opps: ${this.stats.opportunitiesFound}`);
      }
    });

    wsPoolMonitor.on("poolUpdate", (event: any) => {
      this.stats.poolUpdates++;
    });

    wsPoolMonitor.on("significantChange", async (event: any) => {
      this.stats.significantChanges++;
      // Trigger immediate scan on significant change
      await this.scanForOpportunities(event.pool);
    });

    wsPoolMonitor.on("error", (error: Error) => {
      console.error("\n⚠️ WebSocket error:", error.message);
    });

    wsPoolMonitor.on("disconnected", () => {
      console.log("\n⚠️ WebSocket disconnected, using polling fallback");
    });

    // Connect WebSocket
    const connected = await wsPoolMonitor.connect();
    
    if (connected) {
      console.log("✓ WebSocket connected for real-time updates");
    } else {
      console.log("⚠️ WebSocket unavailable, using polling (2s interval)");
    }
  }

  /**
   * Start the production bot
   */
  async start(): Promise<void> {
    this.isRunning = true;
    
    console.log("🚀 Starting production bot...\n");
    console.log(`📋 Configuration:`);
    console.log(`   Scan interval: ${SCAN_INTERVAL_MS / 1000}s`);
    console.log(`   Min profit: $${PROFIT_CONFIG.minProfitUSD}`);
    console.log(`   Min liquidity: $${MIN_LIQUIDITY_USD / 1000}k`);
    console.log(`   Auto-execute: ${AUTO_EXECUTE ? "ENABLED ⚠️" : "DISABLED"}`);
    console.log(`   WebSocket: ${wsPoolMonitor.isWebSocketConnected() ? "CONNECTED" : "POLLING"}`);
    console.log("\n" + "=".repeat(60) + "\n");

    // Main scanning loop
    while (this.isRunning) {
      try {
        await this.fullScanCycle();
        this.consecutiveErrors = 0;
      } catch (error: any) {
        this.consecutiveErrors++;
        console.error(`\n❌ Scan error (${this.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}):`, error.message);

        if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          console.error("🛑 Too many consecutive errors. Stopping bot.");
          this.stop();
          break;
        }
      }

      await this.sleep(SCAN_INTERVAL_MS);
    }
  }

  /**
   * Full scan cycle across all strategies
   */
  private async fullScanCycle(): Promise<void> {
    this.stats.totalScans++;

    // Check gas price
    const gasAcceptable = await gasEstimator.isGasPriceAcceptable();
    if (!gasAcceptable) {
      return;
    }

    // Get updated pools from WebSocket monitor
    const pools = wsPoolMonitor.getMonitoredPools();
    
    // Re-initialize strategies with updated pools
    this.aaveStrategy.initialize(pools);
    this.balancerStrategy.initialize(pools);
    this.stableVolatileStrategy.initialize(pools);

    // Scan all strategies
    const opportunities = await this.scanAllStrategies();

    if (opportunities.length > 0) {
      await this.processOpportunities(opportunities);
    }

    // Print stats periodically
    if (this.stats.totalScans % 100 === 0) {
      this.printStats();
    }
  }

  /**
   * Scan for opportunities triggered by specific pool update
   */
  private async scanForOpportunities(updatedPool: Pool): Promise<void> {
    // Quick scan focused on the updated pool
    const pools = wsPoolMonitor.getMonitoredPools();
    
    // Find related pools (same token pair)
    const relatedPools = pools.filter(p => 
      (p.token0.address.toLowerCase() === updatedPool.token0.address.toLowerCase() &&
       p.token1.address.toLowerCase() === updatedPool.token1.address.toLowerCase()) ||
      (p.token0.address.toLowerCase() === updatedPool.token1.address.toLowerCase() &&
       p.token1.address.toLowerCase() === updatedPool.token0.address.toLowerCase())
    );

    if (relatedPools.length < 2) return; // Need at least 2 pools for arbitrage

    // Quick arbitrage check between pools
    const opportunities = await this.checkArbitrageBetweenPools(relatedPools);
    
    if (opportunities.length > 0) {
      this.stats.opportunitiesFound += opportunities.length;
      await this.processOpportunities(opportunities);
    }
  }

  /**
   * Check for arbitrage between specific pools
   */
  private async checkArbitrageBetweenPools(pools: Pool[]): Promise<ArbitrageOpportunity[]> {
    const opportunities: ArbitrageOpportunity[] = [];

    for (let i = 0; i < pools.length; i++) {
      for (let j = i + 1; j < pools.length; j++) {
        const pool1 = pools[i];
        const pool2 = pools[j];

        // Calculate rates using effective rate calculator
        const testAmount = ethers.parseEther("1");
        
        const rate1 = await effectiveRateCalculator.calculateRate(pool1, testAmount, true);
        const rate2 = await effectiveRateCalculator.calculateRate(pool2, testAmount, false);

        // Check for profitable cycle
        const profit = rate1.rate * rate2.rate - 1;
        
        if (profit > 0.001) { // 0.1% profit threshold
          // Create opportunity (simplified)
          // In production, use full optimizer
          this.stats.opportunitiesFound++;
        }
      }
    }

    return opportunities;
  }

  /**
   * Scan all strategies for opportunities
   */
  private async scanAllStrategies(): Promise<ArbitrageOpportunity[]> {
    const opportunities: ArbitrageOpportunity[] = [];

    // Scan each strategy
    const [aaveOpps, balancerOpps, svOpps] = await Promise.all([
      this.aaveStrategy.findOpportunities().catch(() => []),
      this.balancerStrategy.findOpportunities().catch(() => []),
      this.stableVolatileStrategy.findOpportunities().catch(() => []),
    ]);

    opportunities.push(...aaveOpps, ...balancerOpps, ...svOpps);
    
    if (opportunities.length > 0) {
      this.stats.opportunitiesFound += opportunities.length;
    }

    return opportunities.sort((a, b) => b.netProfitUSD - a.netProfitUSD);
  }

  /**
   * Process found opportunities
   */
  private async processOpportunities(opportunities: ArbitrageOpportunity[]): Promise<void> {
    const best = opportunities[0];
    
    console.log(`\n\n🎯 Found ${opportunities.length} opportunities!`);
    console.log(`   Best: $${best.netProfitUSD.toFixed(2)} profit (${best.inputToken.symbol})`);
    console.log(`   Gas cost: $${best.gasCostUSD.toFixed(2)}`);
    console.log(`   Slippage: ${best.slippageImpact.toFixed(2)}%`);

    // Validate
    const validation = slippageProtector.validatePathSlippage(best.path);
    if (!validation.isValid) {
      console.log(`   ⚠️ Slippage too high: ${validation.totalSlippage.toFixed(2)}%`);
      return;
    }

    // Simulate
    if (CONTRACT_ADDRESS) {
      const simulation = await transactionSimulator.validateProfitability(
        best,
        PROFIT_CONFIG.minProfitUSD
      );

      if (!simulation.isValid) {
        console.log(`   ⚠️ Simulation failed: ${simulation.reason}`);
        return;
      }
      console.log(`   ✓ Simulation passed: $${simulation.simulatedProfitUSD.toFixed(2)}`);
    }

    // Execute if enabled
    if (AUTO_EXECUTE && this.wallet && CONTRACT_ADDRESS) {
      console.log("   🔄 Executing arbitrage...");
      const result = await this.executeOpportunity(best);
      
      if (result.success) {
        this.stats.executedTrades++;
        this.stats.totalProfit += best.netProfitUSD;
        console.log(`   ✅ Success! TX: ${result.txHash}`);
        await this.sendTelegramAlert(best, result.txHash!);
      } else {
        console.log(`   ❌ Failed: ${result.error}`);
      }
    } else {
      console.log("   📋 Auto-execute disabled");
    }
  }

  /**
   * Execute opportunity
   */
  private async executeOpportunity(
    opportunity: ArbitrageOpportunity
  ): Promise<{ success: boolean; txHash?: string; error?: string }> {
    if (!this.wallet || !CONTRACT_ADDRESS) {
      return { success: false, error: "Wallet or contract not configured" };
    }

    if (opportunity.id.startsWith("bal_")) {
      return this.balancerStrategy.execute(opportunity, this.wallet, CONTRACT_ADDRESS);
    }
    return this.aaveStrategy.execute(opportunity, this.wallet, CONTRACT_ADDRESS);
  }

  /**
   * Send Telegram alert
   */
  private async sendTelegramAlert(
    opportunity: ArbitrageOpportunity,
    txHash: string
  ): Promise<void> {
    if (!TELEGRAM_CONFIG.botToken || !TELEGRAM_CONFIG.chatId) return;

    const message = `
🎯 *Arbitrage Executed!*

💰 Profit: $${opportunity.netProfitUSD.toFixed(2)}
📊 Token: ${opportunity.inputToken.symbol}
📈 Amount: ${ethers.formatUnits(opportunity.inputAmount, opportunity.inputToken.decimals)}
⛽ Gas: $${opportunity.gasCostUSD.toFixed(2)}
🔗 TX: [BaseScan](https://basescan.org/tx/${txHash})
    `;

    try {
      await fetch(`https://api.telegram.org/bot${TELEGRAM_CONFIG.botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM_CONFIG.chatId,
          text: message,
          parse_mode: "Markdown",
        }),
      });
    } catch (error) {
      console.warn("Failed to send Telegram alert");
    }
  }

  /**
   * Print statistics
   */
  private printStats(): void {
    const wsStats = wsPoolMonitor.getStats();
    
    console.log("\n" + "=".repeat(60));
    console.log("📊 BOT STATISTICS");
    console.log("=".repeat(60));
    console.log(`Total Scans:         ${this.stats.totalScans}`);
    console.log(`Opportunities:       ${this.stats.opportunitiesFound}`);
    console.log(`Executed Trades:     ${this.stats.executedTrades}`);
    console.log(`Total Profit:        $${this.stats.totalProfit.toFixed(2)}`);
    console.log(`Blocks Processed:    ${this.stats.blocksProcessed}`);
    console.log(`Pool Updates:        ${this.stats.poolUpdates}`);
    console.log(`Significant Changes: ${this.stats.significantChanges}`);
    console.log(`WebSocket:           ${wsStats.connected ? "Connected" : "Polling"}`);
    console.log(`Monitored Pools:     ${wsStats.monitoredPools}`);
    console.log(`Current Block:       ${wsStats.lastBlock}`);
    console.log("=".repeat(60) + "\n");
  }

  /**
   * Stop the bot
   */
  async stop(): Promise<void> {
    console.log("\n🛑 Stopping bot...");
    this.isRunning = false;
    
    await wsPoolMonitor.disconnect();
    this.printStats();
  }

  /**
   * Sleep helper
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Main execution
async function main() {
  console.log(`
╔═══════════════════════════════════════════════════════════════╗
║                                                               ║
║   SUPERGAY V2 - PRODUCTION BOT V2                            ║
║   WebSocket-Enabled Real-Time Arbitrage Scanner              ║
║                                                               ║
║   Phase 1: ✓ Price Oracle, Bellman-Ford, Credentials         ║
║   Phase 2: ✓ Gas Estimation, Multi-hop, Slippage             ║
║   Phase 3: ✓ V4 Math, Curve Newton-Raphson, WebSocket        ║
║                                                               ║
╚═══════════════════════════════════════════════════════════════╝
  `);

  const bot = new ProductionBotV2();

  // Handle shutdown
  process.on("SIGINT", async () => {
    await bot.stop();
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    await bot.stop();
    process.exit(0);
  });

  try {
    await bot.initialize();
    await bot.start();
  } catch (error) {
    console.error("Fatal error:", error);
    process.exit(1);
  }
}

main();
