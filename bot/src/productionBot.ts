// ========================================
// PRODUCTION BOT - CONTINUOUS SCANNER
// Phase 1 & 2 Complete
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
import { RPC_URLS, CONTRACT_ADDRESS, PROFIT_CONFIG, TELEGRAM_CONFIG, TOKENS } from "./config/constants";
import { ArbitrageOpportunity, Pool, DEXType } from "./types";
import { poolRegistry } from "./pools/registry";

// Configuration
const SCAN_INTERVAL_MS = 5000; // 5 seconds
const MAX_CONSECUTIVE_ERRORS = 10;
const AUTO_EXECUTE = false; // Set to true to enable auto-execution

class ProductionBot {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private aaveStrategy: AaveV3FlashloanStrategy;
  private balancerStrategy: BalancerFlashloanStrategy;
  private stableVolatileStrategy: StableVolatileArbitrageStrategy;
  private isRunning = false;
  private consecutiveErrors = 0;
  private totalScans = 0;
  private opportunitiesFound = 0;
  private executedTrades = 0;
  private totalProfit = 0;

  constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.aaveStrategy = new AaveV3FlashloanStrategy();
    this.balancerStrategy = new BalancerFlashloanStrategy();
    this.stableVolatileStrategy = new StableVolatileArbitrageStrategy();
  }

  /**
   * Initialize the bot
   */
  async initialize(): Promise<void> {
    console.log("🤖 Initializing Production Bot...\n");

    // Validate RPC
    if (!RPC_URLS.primary) {
      throw new Error("BASE_RPC_URL not configured");
    }

    // Test connection
    const network = await this.provider.getNetwork();
    console.log(`✓ Connected to ${network.name} (Chain ID: ${network.chainId})`);

    // Initialize wallet if private key provided
    if (process.env.PRIVATE_KEY) {
      this.wallet = new ethers.Wallet(process.env.PRIVATE_KEY, this.provider);
      console.log(`✓ Wallet loaded: ${this.wallet.address}`);
      
      const balance = await this.provider.getBalance(this.wallet.address);
      console.log(`✓ Balance: ${ethers.formatEther(balance)} ETH`);
    } else {
      console.log("⚠️  No PRIVATE_KEY - running in scan-only mode");
    }

    // Initialize Price Oracle (Phase 1)
    console.log("\n📊 Initializing Price Oracle...");
    const ethPrice = await priceOracle.getETHPrice();
    console.log(`✓ ETH Price: $${ethPrice.toFixed(2)}`);

    // Set contract address for simulator
    if (CONTRACT_ADDRESS) {
      transactionSimulator.setContractAddress(CONTRACT_ADDRESS);
      console.log(`✓ Contract: ${CONTRACT_ADDRESS}`);
    }

    // Initialize strategies with real pool discovery
    console.log("\n🔍 Discovering pools from DEX factories...");
    const pools = await poolRegistry.loadPools();
    const stats = poolRegistry.getStats();
    
    console.log(`✓ Discovered ${stats.totalPools} pools:`);
    for (const [dex, count] of Object.entries(stats.byDex)) {
      console.log(`   - ${dex}: ${count} pools`);
    }
    
    this.aaveStrategy.initialize(pools);
    this.balancerStrategy.initialize(pools);
    this.stableVolatileStrategy.initialize(pools);

    console.log("✓ All strategies initialized\n");
  }

  /**
   * Start the production scanning loop
   */
  async start(): Promise<void> {
    this.isRunning = true;
    console.log("🚀 Starting production bot...\n");
    console.log(`📋 Configuration:`);
    console.log(`   Scan interval: ${SCAN_INTERVAL_MS / 1000}s`);
    console.log(`   Min profit: $${PROFIT_CONFIG.minProfitUSD}`);
    console.log(`   Auto-execute: ${AUTO_EXECUTE ? "ENABLED ⚠️" : "DISABLED"}`);
    console.log("\n" + "=".repeat(60) + "\n");

    while (this.isRunning) {
      try {
        await this.scanCycle();
        this.consecutiveErrors = 0;
      } catch (error: any) {
        this.consecutiveErrors++;
        console.error(`❌ Scan error (${this.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}):`, error.message);

        if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          console.error("🛑 Too many consecutive errors. Stopping bot.");
          this.stop();
          break;
        }
      }

      // Wait before next scan
      await this.sleep(SCAN_INTERVAL_MS);
    }
  }

  /**
   * Refresh pool data periodically
   */
  private async refreshPoolData(): Promise<void> {
    const pools = await poolRegistry.refreshPools();
    this.aaveStrategy.initialize(pools);
    this.balancerStrategy.initialize(pools);
    this.stableVolatileStrategy.initialize(pools);
  }

  /**
   * Single scan cycle
   */
  private async scanCycle(): Promise<void> {
    this.totalScans++;
    const timestamp = new Date().toISOString();
    
    process.stdout.write(`\r[${timestamp}] Scan #${this.totalScans}...`);

    // Check gas prices (Phase 2)
    const gasAcceptable = await gasEstimator.isGasPriceAcceptable();
    if (!gasAcceptable) {
      process.stdout.write(" ⛽ Gas too high, skipping\n");
      return;
    }

    // Scan all strategies
    const opportunities: ArbitrageOpportunity[] = [];

    // Aave V3 Strategy
    const aaveOpps = await this.aaveStrategy.findOpportunities();
    opportunities.push(...aaveOpps);

    // Balancer Strategy
    const balancerOpps = await this.balancerStrategy.findOpportunities();
    opportunities.push(...balancerOpps);

    // Stable-Volatile Strategy
    const svOpps = await this.stableVolatileStrategy.findOpportunities();
    opportunities.push(...svOpps);

    if (opportunities.length === 0) {
      process.stdout.write(" No opportunities\n");
      return;
    }

    // Sort by net profit
    opportunities.sort((a, b) => b.netProfitUSD - a.netProfitUSD);
    const best = opportunities[0];

    this.opportunitiesFound += opportunities.length;
    
    console.log(`\n\n🎯 Found ${opportunities.length} opportunities!`);
    console.log(`   Best: $${best.netProfitUSD.toFixed(2)} profit (${best.inputToken.symbol})`);

    // Validate best opportunity (Phase 2)
    const validation = slippageProtector.validatePathSlippage(best.path);
    if (!validation.isValid) {
      console.log(`   ⚠️ Slippage too high: ${validation.totalSlippage.toFixed(2)}%`);
      return;
    }

    // Simulate transaction (Phase 2)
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

    // Execute if auto-execute is enabled
    if (AUTO_EXECUTE && this.wallet && CONTRACT_ADDRESS) {
      console.log("   🔄 Executing arbitrage...");
      const result = await this.executeOpportunity(best);
      
      if (result.success) {
        this.executedTrades++;
        this.totalProfit += best.netProfitUSD;
        console.log(`   ✅ Success! TX: ${result.txHash}`);
        await this.sendTelegramAlert(best, result.txHash!);
      } else {
        console.log(`   ❌ Failed: ${result.error}`);
      }
    } else {
      console.log("   📋 Auto-execute disabled. Would have executed.");
    }

    // Print stats periodically
    if (this.totalScans % 100 === 0) {
      this.printStats();
      // Refresh pool data every 100 scans
      await this.refreshPoolData();
    }
  }

  /**
   * Execute an arbitrage opportunity
   */
  private async executeOpportunity(
    opportunity: ArbitrageOpportunity
  ): Promise<{ success: boolean; txHash?: string; error?: string }> {
    if (!this.wallet || !CONTRACT_ADDRESS) {
      return { success: false, error: "Wallet or contract not configured" };
    }

    // Determine which strategy to use based on opportunity ID prefix
    if (opportunity.id.startsWith("bal_")) {
      return this.balancerStrategy.execute(opportunity, this.wallet, CONTRACT_ADDRESS);
    } else {
      return this.aaveStrategy.execute(opportunity, this.wallet, CONTRACT_ADDRESS);
    }
  }

  /**
   * Send Telegram alert for successful trade
   */
  private async sendTelegramAlert(
    opportunity: ArbitrageOpportunity,
    txHash: string
  ): Promise<void> {
    if (!TELEGRAM_CONFIG.botToken || !TELEGRAM_CONFIG.chatId) {
      return;
    }

    const message = `
🎯 *Arbitrage Executed!*

💰 Profit: $${opportunity.netProfitUSD.toFixed(2)}
📊 Token: ${opportunity.inputToken.symbol}
📈 Amount: ${ethers.formatUnits(opportunity.inputAmount, opportunity.inputToken.decimals)}
⛽ Gas: $${opportunity.gasCostUSD.toFixed(2)}
🔗 TX: [View on BaseScan](https://basescan.org/tx/${txHash})
    `;

    try {
      const url = `https://api.telegram.org/bot${TELEGRAM_CONFIG.botToken}/sendMessage`;
      await fetch(url, {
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
   * Load pools from discovery or cache
   */
  private async loadPools(): Promise<Pool[]> {
    // In production, this would load from pool discovery
    // For now, return mock pools for demonstration
    return [
      {
        address: "0x1234567890123456789012345678901234567890",
        token0: TOKENS.WETH,
        token1: TOKENS.USDC,
        dex: DEXType.UniswapV3,
        feeTier: 3000,
        reserves: {
          reserve0: ethers.parseEther("1000"),
          reserve1: ethers.parseUnits("2500000", 6),
        },
      },
      {
        address: "0x2345678901234567890123456789012345678901",
        token0: TOKENS.WETH,
        token1: TOKENS.USDC,
        dex: DEXType.AerodromeV2,
        reserves: {
          reserve0: ethers.parseEther("800"),
          reserve1: ethers.parseUnits("2000000", 6),
        },
      },
      {
        address: "0x3456789012345678901234567890123456789012",
        token0: TOKENS.cbETH,
        token1: TOKENS.WETH,
        dex: DEXType.UniswapV3,
        feeTier: 500,
        reserves: {
          reserve0: ethers.parseEther("500"),
          reserve1: ethers.parseEther("500"),
        },
      },
    ];
  }

  /**
   * Print bot statistics
   */
  private printStats(): void {
    console.log("\n" + "=".repeat(60));
    console.log("📊 BOT STATISTICS");
    console.log("=".repeat(60));
    console.log(`Total Scans:         ${this.totalScans}`);
    console.log(`Opportunities Found: ${this.opportunitiesFound}`);
    console.log(`Executed Trades:     ${this.executedTrades}`);
    console.log(`Total Profit:        $${this.totalProfit.toFixed(2)}`);
    console.log(`Consecutive Errors:  ${this.consecutiveErrors}`);
    console.log("=".repeat(60) + "\n");
  }

  /**
   * Stop the bot
   */
  stop(): void {
    console.log("\n🛑 Stopping bot...");
    this.isRunning = false;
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
║   SUPERGAY V2 - PRODUCTION BOT                               ║
║   Flash Loan Arbitrage Scanner                               ║
║                                                               ║
║   Phase 1: ✓ Price Oracle, Bellman-Ford, Token Addresses     ║
║   Phase 2: ✓ Gas Estimation, Multi-hop, Slippage, Simulation ║
║                                                               ║
╚═══════════════════════════════════════════════════════════════╝
  `);

  const bot = new ProductionBot();

  // Handle graceful shutdown
  process.on("SIGINT", () => {
    bot.stop();
    process.exit(0);
  });

  process.on("SIGTERM", () => {
    bot.stop();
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
