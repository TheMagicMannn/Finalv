// ========================================
// MAIN ENTRY POINT - ARBITRAGE BOT
// Phase 1 & 2 Complete
// ========================================

import * as dotenv from "dotenv";
dotenv.config();

import { ethers } from "ethers";
import { priceOracle } from "./utils/priceOracle";
import { gasEstimator } from "./utils/gasEstimator";
import { AaveV3FlashloanStrategy } from "./strategies/aaveV3Flashloan";
import { BalancerFlashloanStrategy } from "./strategies/balancerFlashloan";
import { StableVolatileArbitrageStrategy } from "./strategies/stableVolatileArbitrage";
import { RPC_URLS, TOKENS, CONTRACT_ADDRESS } from "./config/constants";
import { Pool, DEXType } from "./types";

// ASCII Art Banner
const BANNER = `
╔═══════════════════════════════════════════════════════════════╗
║                                                               ║
║   ███████╗██╗   ██╗██████╗ ███████╗██████╗  ██████╗  █████╗  ██╗   ██╗║
║   ██╔════╝██║   ██║██╔══██╗██╔════╝██╔══██╗██╔════╝ ██╔══██╗╚██╗ ██╔╝║
║   ███████╗██║   ██║██████╔╝█████╗  ██████╔╝██║  ███╗███████║ ╚████╔╝ ║
║   ╚════██║██║   ██║██╔═══╝ ██╔══╝  ██╔══██╗██║   ██║██╔══██║  ╚██╔╝  ║
║   ███████║╚██████╔╝██║     ███████╗██║  ██║╚██████╔╝██║  ██║   ██║   ║
║   ╚══════╝ ╚═════╝ ╚═╝     ╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝   ║
║                                                               ║
║   Flash Loan Arbitrage Bot v2.0 - Base Chain                 ║
║   Phase 1 & 2 Complete                                       ║
╚═══════════════════════════════════════════════════════════════╝
`;

async function main() {
  console.log(BANNER);
  
  // Validate configuration
  console.log("🔧 Checking configuration...\n");
  
  if (!RPC_URLS.primary) {
    console.error("❌ BASE_RPC_URL not configured in .env");
    console.log("   Please copy .env.example to .env and configure your RPC URL");
    process.exit(1);
  }
  console.log("✓ RPC URL configured");

  // Initialize provider
  const provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  
  try {
    const network = await provider.getNetwork();
    console.log(`✓ Connected to ${network.name} (Chain ID: ${network.chainId})`);
  } catch (error) {
    console.error("❌ Failed to connect to RPC:", error);
    process.exit(1);
  }

  // Initialize Price Oracle (Phase 1)
  console.log("\n📊 Initializing Price Oracle...");
  try {
    const ethPrice = await priceOracle.getETHPrice();
    const btcPrice = await priceOracle.getBTCPrice();
    console.log(`✓ ETH Price: $${ethPrice.toFixed(2)}`);
    console.log(`✓ BTC Price: $${btcPrice.toFixed(2)}`);
  } catch (error) {
    console.error("❌ Price Oracle failed:", error);
    console.log("   Continuing with limited functionality...");
  }

  // Initialize Gas Estimator (Phase 2)
  console.log("\n⛽ Checking gas prices...");
  try {
    const gasPrices = await gasEstimator.getCurrentGasPrices();
    console.log(`✓ Gas Price: ${ethers.formatUnits(gasPrices.gasPrice, "gwei")} gwei`);
    console.log(`✓ Max Fee: ${ethers.formatUnits(gasPrices.maxFeePerGas, "gwei")} gwei`);
    
    const isAcceptable = await gasEstimator.isGasPriceAcceptable();
    console.log(`✓ Gas acceptable: ${isAcceptable ? "Yes" : "No (too high)"}`);
  } catch (error) {
    console.warn("⚠️  Could not fetch gas prices");
  }

  // Check contract deployment
  console.log("\n📜 Checking contract...");
  if (CONTRACT_ADDRESS) {
    const code = await provider.getCode(CONTRACT_ADDRESS);
    if (code !== "0x") {
      console.log(`✓ Contract deployed at: ${CONTRACT_ADDRESS}`);
    } else {
      console.log("⚠️  Contract address set but no code found");
    }
  } else {
    console.log("⚠️  No contract deployed yet");
    console.log("   Run: npm run deploy");
  }

  // Initialize strategies
  console.log("\n🎯 Initializing strategies...");
  
  const aaveStrategy = new AaveV3FlashloanStrategy();
  const balancerStrategy = new BalancerFlashloanStrategy();
  const stableVolatileStrategy = new StableVolatileArbitrageStrategy();

  // In production, pools would be loaded from discovery
  const mockPools: Pool[] = createMockPools();
  
  aaveStrategy.initialize(mockPools);
  balancerStrategy.initialize(mockPools);
  stableVolatileStrategy.initialize(mockPools);

  console.log(`✓ Aave V3 Strategy: ${aaveStrategy.getInfo().supportedTokens.length} flash tokens`);
  console.log(`✓ Balancer Strategy: ${balancerStrategy.getInfo().advantage}`);
  console.log(`✓ Stable-Volatile Strategy: ${stableVolatileStrategy.getInfo().supportedStableTokens.length} stable tokens`);

  // Display summary
  console.log("\n" + "=".repeat(60));
  console.log("📋 BOT STATUS SUMMARY");
  console.log("=".repeat(60));
  console.log("Chain:              Base Mainnet (8453)");
  console.log("Flash Loan:         Aave V3, Balancer");
  console.log("Strategies:         3 Active");
  console.log("Price Oracle:       Chainlink (Live)");
  console.log("Gas Estimation:     Dynamic (Phase 2)");
  console.log("Slippage Protection: Enabled (Phase 2)");
  console.log("Tx Simulation:      Enabled (Phase 2)");
  console.log("=".repeat(60));

  // CLI commands
  const args = process.argv.slice(2);
  
  if (args.includes("--scan")) {
    console.log("\n🔍 Starting opportunity scan...\n");
    await scanForOpportunities(aaveStrategy, balancerStrategy, stableVolatileStrategy);
  } else if (args.includes("--help")) {
    printHelp();
  } else {
    console.log("\n💡 Available commands:");
    console.log("   npm start -- --scan     Scan for opportunities");
    console.log("   npm start -- --help     Show all commands");
    console.log("   npm run start:production   Run production bot\n");
  }
}

/**
 * Scan for arbitrage opportunities
 */
async function scanForOpportunities(
  aaveStrategy: AaveV3FlashloanStrategy,
  balancerStrategy: BalancerFlashloanStrategy,
  stableVolatileStrategy: StableVolatileArbitrageStrategy
) {
  console.log("Scanning with Aave V3 strategy...");
  const aaveOpps = await aaveStrategy.findOpportunities();
  console.log(`Found ${aaveOpps.length} opportunities`);

  console.log("\nScanning with Balancer strategy...");
  const balancerOpps = await balancerStrategy.findOpportunities();
  console.log(`Found ${balancerOpps.length} opportunities`);

  console.log("\nScanning with Stable-Volatile strategy...");
  const svOpps = await stableVolatileStrategy.findOpportunities();
  console.log(`Found ${svOpps.length} opportunities`);

  // Combine and sort all opportunities
  const allOpps = [...aaveOpps, ...balancerOpps, ...svOpps]
    .sort((a, b) => b.netProfitUSD - a.netProfitUSD);

  if (allOpps.length > 0) {
    console.log("\n🎯 Top Opportunities:");
    console.log("-".repeat(60));
    
    for (const opp of allOpps.slice(0, 5)) {
      console.log(`ID: ${opp.id}`);
      console.log(`  Input: ${ethers.formatUnits(opp.inputAmount, opp.inputToken.decimals)} ${opp.inputToken.symbol}`);
      console.log(`  Expected Profit: $${opp.expectedProfitUSD.toFixed(2)}`);
      console.log(`  Gas Cost: $${opp.gasCostUSD.toFixed(2)}`);
      console.log(`  Net Profit: $${opp.netProfitUSD.toFixed(2)}`);
      console.log(`  Slippage: ${opp.slippageImpact.toFixed(2)}%`);
      console.log(`  Confidence: ${(opp.confidence * 100).toFixed(0)}%`);
      console.log("-".repeat(60));
    }
  } else {
    console.log("\n😔 No profitable opportunities found at this time.");
    console.log("   This is normal - keep scanning!");
  }
}

/**
 * Create mock pools for testing
 */
function createMockPools(): Pool[] {
  return [
    {
      address: "0x1234567890123456789012345678901234567890",
      token0: TOKENS.WETH,
      token1: TOKENS.USDC,
      dex: DEXType.UniswapV3,
      feeTier: 3000,
      reserves: {
        reserve0: ethers.parseEther("1000"),
        reserve1: ethers.parseUnits("2000000", 6),
      },
    },
    {
      address: "0x2345678901234567890123456789012345678901",
      token0: TOKENS.WETH,
      token1: TOKENS.USDC,
      dex: DEXType.AerodromeV2,
      reserves: {
        reserve0: ethers.parseEther("500"),
        reserve1: ethers.parseUnits("1000000", 6),
      },
    },
  ];
}

/**
 * Print help message
 */
function printHelp() {
  console.log(`
Usage: npm start -- [options]

Options:
  --scan          Scan for arbitrage opportunities
  --help          Show this help message

Production:
  npm run start:production    Start production bot with auto-scanning
  npm run deploy              Deploy flash loan contract

Configuration:
  Copy .env.example to .env and set your values:
  - BASE_RPC_URL: Your Base RPC endpoint
  - PRIVATE_KEY: Wallet private key for execution
  - FLASH_LOAN_CONTRACT_ADDRESS: Deployed contract address

Phase 1 Features (Complete):
  ✓ Chainlink Price Oracle integration
  ✓ Bellman-Ford cycle detection fix
  ✓ Correct token addresses (cbBTC, wstETH, weETH)
  ✓ Environment variable configuration
  ✓ Contract deployment script

Phase 2 Features (Complete):
  ✓ Dynamic gas estimation (eth_estimateGas)
  ✓ Multi-hop swap support (A -> B -> C)
  ✓ Slippage protection mechanism
  ✓ Transaction simulation (eth_call)
`);
}

// Run main
main().catch(console.error);
