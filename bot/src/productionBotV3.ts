// ========================================
// PRODUCTION BOT V3 - FULL AUTO EXECUTION
// Phase 4 Complete: Flashbots, Nonce, Gas, Profit
// ========================================

import * as dotenv from "dotenv";
dotenv.config();

import { ethers } from "ethers";
import { priceOracle } from "./utils/priceOracle";
import { transactionSimulator } from "./utils/transactionSimulator";
import { slippageProtector } from "./utils/slippageProtector";
import { AaveV3FlashloanStrategy } from "./strategies/aaveV3Flashloan";
import { BalancerFlashloanStrategy } from "./strategies/balancerFlashloan";
import { StableVolatileArbitrageStrategy } from "./strategies/stableVolatileArbitrage";
import { RPC_URLS, CONTRACT_ADDRESS, PROFIT_CONFIG, TELEGRAM_CONFIG } from "./config/constants";
import { ArbitrageOpportunity } from "./types";
import { poolRegistry } from "./pools/registry";
import { wsPoolMonitor } from "./pools/websocket";
import { liquidityFilter } from "./pools/liquidityFilter";
import { effectiveRateCalculator } from "./math/effectiveRate";
import { autoExecutor, GasUrgency, profitManager, dynamicGasManager, nonceManager } from "./execution";

// Configuration
const BOT_CONFIG = {
  scanIntervalMs: 1000,
  minLiquidityUSD: 10000,
  autoExecuteEnabled: false,  // Set to true for live trading
  useFlashbots: true,
  dryRunMode: true,           // Set to false for live trading
  profitWithdrawalThreshold: 100,
  profitAutoWithdraw: false,
};

class ProductionBotV3 {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private aaveStrategy: AaveV3FlashloanStrategy;
  private balancerStrategy: BalancerFlashloanStrategy;
  private stableVolatileStrategy: StableVolatileArbitrageStrategy;
  private isRunning = false;
  private stats = {
    totalScans: 0,
    opportunitiesFound: 0,
    opportunitiesExecuted: 0,
    blocksProcessed: 0,
    poolUpdates: 0,
  };

  constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.aaveStrategy = new AaveV3FlashloanStrategy();
    this.balancerStrategy = new BalancerFlashloanStrategy();
    this.stableVolatileStrategy = new StableVolatileArbitrageStrategy();
  }

  /**
   * Initialize the bot with all Phase 4 features
   */
  async initialize(): Promise<void> {
    console.log("🤖 Initializing Production Bot V3 (Phase 4)...\n");

    // Validate configuration
    if (!RPC_URLS.primary) {
      throw new Error("BASE_RPC_URL not configured");
    }

    // Test connection
    const network = await this.provider.getNetwork();
    console.log(`✓ Connected to ${network.name} (Chain ID: ${network.chainId})`);

    // Initialize wallet
    if (process.env.PRIVATE_KEY) {
      this.wallet = new ethers.Wallet(process.env.PRIVATE_KEY, this.provider);
      console.log(`✓ Wallet: ${this.wallet.address}`);
      
      const balance = await this.provider.getBalance(this.wallet.address);
      console.log(`✓ Balance: ${ethers.formatEther(balance)} ETH`);
    } else {
      console.log("⚠️ No PRIVATE_KEY - scan-only mode");
    }

    // Initialize Price Oracle
    console.log("\n📊 Price Oracle...");
    const ethPrice = await priceOracle.getETHPrice();
    console.log(`✓ ETH: $${ethPrice.toFixed(2)}`);

    // Initialize Phase 4 components
    if (this.wallet) {
      console.log("\n⚡ Phase 4 Components...");
      
      // Auto Executor with all features
      await autoExecutor.initialize(this.wallet, {
        enabled: BOT_CONFIG.autoExecuteEnabled,
        useFlashbots: BOT_CONFIG.useFlashbots,
        dryRunMode: BOT_CONFIG.dryRunMode,
        minProfitUSD: PROFIT_CONFIG.minProfitUSD,
        circuitBreakerThreshold: 5,
        simulateBeforeExecute: true,
      });

      // Profit Manager
      await profitManager.initialize(this.wallet, {
        withdrawalThresholdUSD: BOT_CONFIG.profitWithdrawalThreshold,
        autoWithdrawEnabled: BOT_CONFIG.profitAutoWithdraw,
        coldWalletAddress: this.wallet.address,
      });

      console.log(`✓ Auto-execution: ${BOT_CONFIG.autoExecuteEnabled ? "ENABLED" : "DISABLED"}`);
      console.log(`✓ Flashbots MEV protection: ${BOT_CONFIG.useFlashbots ? "ENABLED" : "DISABLED"}`);
      console.log(`✓ Dry-run mode: ${BOT_CONFIG.dryRunMode ? "ENABLED" : "DISABLED"}`);
    }

    // Discover pools
    console.log("\n🔍 Pool Discovery...");
    const allPools = await poolRegistry.loadPools();
    liquidityFilter.setMinLiquidity(BOT_CONFIG.minLiquidityUSD);
    const filteredPools = await liquidityFilter.filterByLiquidity(allPools);
    
    const stats = await liquidityFilter.getLiquidityStats(allPools);
    console.log(`✓ Pools: ${filteredPools.length}/${allPools.length} (>$${BOT_CONFIG.minLiquidityUSD/1000}k TVL)`);
    console.log(`✓ Total liquidity: $${(stats.totalLiquidity / 1e6).toFixed(2)}M`);

    // Initialize strategies
    this.aaveStrategy.initialize(filteredPools);
    this.balancerStrategy.initialize(filteredPools);
    this.stableVolatileStrategy.initialize(filteredPools);

    // Setup WebSocket monitoring
    console.log("\n🔌 WebSocket...");
    await this.setupWebSocket(filteredPools);

    console.log("\n✅ Bot V3 initialization complete\n");
  }

  /**
   * Setup WebSocket monitoring
   */
  private async setupWebSocket(pools: any[]): Promise<void> {
    wsPoolMonitor.addPools(pools);

    wsPoolMonitor.on("newBlock", async (blockNumber: number) => {
      this.stats.blocksProcessed++;
      await dynamicGasManager.updateWithBlock(blockNumber);
    });

    wsPoolMonitor.on("poolUpdate", () => {
      this.stats.poolUpdates++;
    });

    wsPoolMonitor.on("significantChange", async (event: any) => {
      // Immediate scan on significant pool change
      await this.quickScan(event.pool);
    });

    const connected = await wsPoolMonitor.connect();
    console.log(`✓ WebSocket: ${connected ? "Connected" : "Polling fallback"}`);
  }

  /**
   * Start the bot
   */
  async start(): Promise<void> {
    this.isRunning = true;
    
    this.printStartupBanner();

    // Main loop
    while (this.isRunning) {
      try {
        await this.scanCycle();
      } catch (error: any) {
        console.error(`\n❌ Scan error: ${error.message}`);
      }

      await this.sleep(BOT_CONFIG.scanIntervalMs);
    }
  }

  /**
   * Main scan cycle
   */
  private async scanCycle(): Promise<void> {
    this.stats.totalScans++;

    // Check gas price
    if (!(await dynamicGasManager.isGasPriceAcceptable())) {
      return;
    }

    // Get updated pools
    const pools = wsPoolMonitor.getMonitoredPools();
    
    // Reinitialize strategies
    this.aaveStrategy.initialize(pools);
    this.balancerStrategy.initialize(pools);
    this.stableVolatileStrategy.initialize(pools);

    // Scan all strategies
    const opportunities = await this.scanAllStrategies();

    // Process opportunities
    if (opportunities.length > 0) {
      await this.processOpportunities(opportunities);
    }

    // Periodic stats
    if (this.stats.totalScans % 100 === 0) {
      this.printStats();
    }
  }

  /**
   * Quick scan triggered by pool update
   */
  private async quickScan(pool: any): Promise<void> {
    // Quick path finding for updated pool
    // This is called when significant price changes are detected
  }

  /**
   * Scan all strategies
   */
  private async scanAllStrategies(): Promise<ArbitrageOpportunity[]> {
    const [aaveOpps, balancerOpps, svOpps] = await Promise.all([
      this.aaveStrategy.findOpportunities().catch(() => []),
      this.balancerStrategy.findOpportunities().catch(() => []),
      this.stableVolatileStrategy.findOpportunities().catch(() => []),
    ]);

    const all = [...aaveOpps, ...balancerOpps, ...svOpps];
    this.stats.opportunitiesFound += all.length;
    
    return all.sort((a, b) => b.netProfitUSD - a.netProfitUSD);
  }

  /**
   * Process found opportunities
   */
  private async processOpportunities(opportunities: ArbitrageOpportunity[]): Promise<void> {
    const best = opportunities[0];
    
    console.log(`\n🎯 Found ${opportunities.length} opportunities`);
    console.log(`   Best: $${best.netProfitUSD.toFixed(2)} (${best.inputToken.symbol})`);

    // Validate
    const slippageCheck = slippageProtector.validatePathSlippage(best.path);
    if (!slippageCheck.isValid) {
      console.log(`   ⚠️ Slippage too high: ${slippageCheck.totalSlippage.toFixed(2)}%`);
      return;
    }

    // Execute if auto-execution enabled
    if (autoExecutor.isEnabled() || BOT_CONFIG.dryRunMode) {
      const result = await autoExecutor.execute(best, GasUrgency.HIGH);
      
      if (result.success) {
        this.stats.opportunitiesExecuted++;
        console.log(`   ✅ ${BOT_CONFIG.dryRunMode ? "[DRY RUN] " : ""}Executed: ${result.txHash || "simulated"}`);
        
        // Send Telegram alert
        if (result.txHash) {
          await this.sendTelegramAlert(best, result.txHash);
        }
      } else {
        console.log(`   ❌ Execution failed: ${result.error}`);
      }
    } else {
      console.log(`   📋 Auto-execute disabled`);
    }
  }

  /**
   * Send Telegram alert
   */
  private async sendTelegramAlert(opp: ArbitrageOpportunity, txHash: string): Promise<void> {
    if (!TELEGRAM_CONFIG.botToken || !TELEGRAM_CONFIG.chatId) return;

    const executorStats = autoExecutor.getStats();
    const profitStats = profitManager.getStats();

    const message = `
🎯 *Arbitrage Executed!*

💰 Profit: $${opp.netProfitUSD.toFixed(2)}
📊 Token: ${opp.inputToken.symbol}
⛽ Gas: $${opp.gasCostUSD.toFixed(2)}
🔗 [View TX](https://basescan.org/tx/${txHash})

📈 *Session Stats*
Success: ${executorStats.successCount}/${executorStats.totalAttempts}
Total Profit: $${profitStats.totalProfitUSD.toFixed(2)}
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
    } catch {
      // Ignore Telegram errors
    }
  }

  /**
   * Print startup banner
   */
  private printStartupBanner(): void {
    const gasStats = dynamicGasManager.getStats();
    const nonceStats = nonceManager.getStats();

    console.log("=".repeat(60));
    console.log("🚀 PRODUCTION BOT V3 STARTED");
    console.log("=".repeat(60));
    console.log(`Scan Interval:    ${BOT_CONFIG.scanIntervalMs}ms`);
    console.log(`Min Profit:       $${PROFIT_CONFIG.minProfitUSD}`);
    console.log(`Min Liquidity:    $${BOT_CONFIG.minLiquidityUSD / 1000}k`);
    console.log(`Auto-Execute:     ${BOT_CONFIG.autoExecuteEnabled ? "⚡ ENABLED" : "❌ DISABLED"}`);
    console.log(`Flashbots MEV:    ${BOT_CONFIG.useFlashbots ? "✓ Protected" : "❌ Public mempool"}`);
    console.log(`Dry-Run Mode:     ${BOT_CONFIG.dryRunMode ? "✓ Enabled (no real txs)" : "❌ Disabled (LIVE)"}`);
    console.log(`Gas Level:        ${gasStats.congestionLevel}`);
    console.log(`Current Nonce:    ${nonceStats.currentNonce}`);
    console.log("=".repeat(60));
    console.log("");
  }

  /**
   * Print statistics
   */
  private printStats(): void {
    const executorStats = autoExecutor.getStats();
    const profitStats = profitManager.getStats();
    const wsStats = wsPoolMonitor.getStats();
    const gasStats = dynamicGasManager.getStats();

    console.log("\n" + "=".repeat(60));
    console.log("📊 BOT V3 STATISTICS");
    console.log("=".repeat(60));
    console.log(`Scans:            ${this.stats.totalScans}`);
    console.log(`Opportunities:    ${this.stats.opportunitiesFound}`);
    console.log(`Executed:         ${this.stats.opportunitiesExecuted}`);
    console.log(`Blocks:           ${this.stats.blocksProcessed}`);
    console.log(`Pool Updates:     ${this.stats.poolUpdates}`);
    console.log("-".repeat(60));
    console.log("EXECUTION");
    console.log(`Success Rate:     ${executorStats.totalAttempts > 0 ? 
      ((executorStats.successCount / executorStats.totalAttempts) * 100).toFixed(1) : 0}%`);
    console.log(`Total Profit:     $${profitStats.totalProfitUSD.toFixed(2)}`);
    console.log(`Gas Spent:        $${executorStats.totalGasSpentUSD.toFixed(2)}`);
    console.log(`Circuit Breaker:  ${executorStats.circuitBreakerTriggered ? "🔴 ACTIVE" : "🟢 OK"}`);
    console.log("-".repeat(60));
    console.log("NETWORK");
    console.log(`WebSocket:        ${wsStats.connected ? "Connected" : "Polling"}`);
    console.log(`Monitored Pools:  ${wsStats.monitoredPools}`);
    console.log(`Gas Level:        ${gasStats.congestionLevel} (${gasStats.avgBaseFee} gwei avg)`);
    console.log("=".repeat(60) + "\n");
  }

  /**
   * Stop the bot
   */
  async stop(): Promise<void> {
    console.log("\n🛑 Stopping bot...");
    this.isRunning = false;
    
    await wsPoolMonitor.disconnect();
    profitManager.stopAutoWithdraw();
    
    this.printStats();
    
    // Export profit report
    console.log("\n📋 Profit Report:");
    console.log(profitManager.exportReport());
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
║   SUPERGAY V2 - PRODUCTION BOT V3                            ║
║   Full Auto-Execution with MEV Protection                    ║
║                                                               ║
║   Phase 1: ✓ Price Oracle, Bellman-Ford, Credentials         ║
║   Phase 2: ✓ Gas Estimation, Multi-hop, Slippage             ║
║   Phase 3: ✓ V4 Math, Curve Solver, WebSocket                ║
║   Phase 4: ✓ Flashbots, Nonce, Dynamic Gas, Auto-Profit      ║
║                                                               ║
╚═══════════════════════════════════════════════════════════════╝
  `);

  const bot = new ProductionBotV3();

  // Shutdown handlers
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
