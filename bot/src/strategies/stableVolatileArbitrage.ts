// ========================================
// STABLE-VOLATILE ARBITRAGE STRATEGY - PHASE 1 FIXED
// Corrected token addresses, uses real price oracle
// ========================================

import { ethers } from "ethers";
import { Pool, Token, ArbitrageOpportunity, SwapStep, DEXType } from "../types";
import { TOKENS, RPC_URLS } from "../config/constants";
import { priceOracle } from "../utils/priceOracle";
import { gasEstimator } from "../utils/gasEstimator";
import { slippageProtector } from "../utils/slippageProtector";
import { ArbitragePathGenerator } from "../core/arbitragePathGenerator";
import { FlashLoanOptimizer } from "../core/flashLoanOptimizer";

// PHASE 1 FIX: Correct token addresses for stable-volatile pairs
const STABLE_TOKENS: Token[] = [
  TOKENS.USDC,
  TOKENS.USDbC,
  TOKENS.DAI,
];

// PHASE 1 FIX: Added wstETH and weETH, corrected cbETH checksum
const VOLATILE_TOKENS: Token[] = [
  TOKENS.WETH,
  TOKENS.cbETH, // Fixed checksum
  TOKENS.cbBTC, // Replaced WBTC with cbBTC
  TOKENS.wstETH, // Added
  TOKENS.weETH, // Added
];

// Curve-style pools (stable AMM)
const STABLE_POOL_DEXES = [DEXType.Curve];

// Volatile AMM pools
const VOLATILE_POOL_DEXES = [
  DEXType.UniswapV2,
  DEXType.UniswapV3,
  DEXType.UniswapV4,
  DEXType.AerodromeV2,
  DEXType.AerodromeV3,
  DEXType.SushiSwapV3,
  DEXType.PancakeSwapV3,
];

export class StableVolatileArbitrageStrategy {
  private pathGenerator: ArbitragePathGenerator;
  private optimizer: FlashLoanOptimizer;
  private pools: Pool[] = [];
  private stablePools: Pool[] = [];
  private volatilePools: Pool[] = [];

  constructor() {
    this.pathGenerator = new ArbitragePathGenerator();
    this.optimizer = new FlashLoanOptimizer(this.pathGenerator);
  }

  /**
   * Initialize strategy with pools
   * PHASE 1 FIX: Removed restrictive preferredDex filter
   */
  initialize(pools: Pool[]): void {
    this.pools = pools;
    this.pathGenerator.addPools(pools);
    
    // Categorize pools by AMM type
    this.stablePools = pools.filter(p => STABLE_POOL_DEXES.includes(p.dex));
    this.volatilePools = pools.filter(p => VOLATILE_POOL_DEXES.includes(p.dex));
    
    console.log(`📊 Initialized with ${this.stablePools.length} stable pools and ${this.volatilePools.length} volatile pools`);
  }

  /**
   * Find stable-volatile arbitrage opportunities
   * PHASE 1: Uses real price oracle, fixed token addresses
   */
  async findOpportunities(): Promise<ArbitrageOpportunity[]> {
    const opportunities: ArbitrageOpportunity[] = [];
    
    // PHASE 1 FIX: Get real prices from Chainlink
    const ethPrice = await priceOracle.getETHPrice();
    console.log(`📊 Current ETH price: $${ethPrice.toFixed(2)}`);

    // Strategy: Find price differences between stable and volatile pools
    // for the same token pair
    for (const stableToken of STABLE_TOKENS) {
      for (const volatileToken of VOLATILE_TOKENS) {
        // Find pools for this pair in both categories
        const stablePairPools = this.findPoolsForPair(
          stableToken,
          volatileToken,
          this.stablePools
        );
        
        const volatilePairPools = this.findPoolsForPair(
          stableToken,
          volatileToken,
          this.volatilePools
        );

        if (stablePairPools.length === 0 || volatilePairPools.length === 0) {
          continue;
        }

        // Check for arbitrage between stable and volatile pools
        for (const stablePool of stablePairPools) {
          for (const volatilePool of volatilePairPools) {
            const opportunity = await this.evaluateStableVolatileArbitrage(
              stablePool,
              volatilePool,
              stableToken,
              volatileToken
            );
            
            if (opportunity) {
              opportunities.push(opportunity);
            }
          }
        }
      }
    }

    // Also find multi-hop paths: Stable -> Stable -> Volatile -> Stable
    const multiHopOpportunities = await this.findMultiHopStableVolatile();
    opportunities.push(...multiHopOpportunities);

    // Filter and sort
    const filtered = this.optimizer.filterProfitableOpportunities(opportunities);
    return filtered.sort((a, b) => b.netProfitUSD - a.netProfitUSD);
  }

  /**
   * Find pools for a specific token pair
   * PHASE 1 FIX: Removed preferredDex filter that was too restrictive
   */
  private findPoolsForPair(
    token0: Token,
    token1: Token,
    poolSet: Pool[]
  ): Pool[] {
    const addr0 = token0.address.toLowerCase();
    const addr1 = token1.address.toLowerCase();

    return poolSet.filter(pool => {
      const poolAddr0 = pool.token0.address.toLowerCase();
      const poolAddr1 = pool.token1.address.toLowerCase();
      
      return (
        (poolAddr0 === addr0 && poolAddr1 === addr1) ||
        (poolAddr0 === addr1 && poolAddr1 === addr0)
      );
    });
  }

  /**
   * Evaluate arbitrage between a stable and volatile pool
   */
  private async evaluateStableVolatileArbitrage(
    stablePool: Pool,
    volatilePool: Pool,
    stableToken: Token,
    volatileToken: Token
  ): Promise<ArbitrageOpportunity | null> {
    // Calculate rates for both pools
    const stableRate = this.calculatePoolRate(stablePool, stableToken, volatileToken);
    const volatileRate = this.calculatePoolRate(volatilePool, stableToken, volatileToken);

    if (stableRate === 0 || volatileRate === 0) return null;

    // Check both directions for arbitrage
    const profitDirection1 = stableRate / volatileRate - 1;
    const profitDirection2 = volatileRate / stableRate - 1;

    const minProfitThreshold = 0.001; // 0.1% minimum

    if (profitDirection1 > minProfitThreshold) {
      // Buy from volatile, sell to stable
      return this.createOpportunity(
        volatilePool,
        stablePool,
        volatileToken,
        stableToken,
        profitDirection1
      );
    } else if (profitDirection2 > minProfitThreshold) {
      // Buy from stable, sell to volatile
      return this.createOpportunity(
        stablePool,
        volatilePool,
        stableToken,
        volatileToken,
        profitDirection2
      );
    }

    return null;
  }

  /**
   * Calculate exchange rate for a pool
   */
  private calculatePoolRate(
    pool: Pool,
    tokenIn: Token,
    tokenOut: Token
  ): number {
    const isToken0ToToken1 = 
      tokenIn.address.toLowerCase() === pool.token0.address.toLowerCase();

    if (pool.reserves) {
      const { reserve0, reserve1 } = pool.reserves;
      if (reserve0 === 0n || reserve1 === 0n) return 0;

      // Account for decimals
      const rate = isToken0ToToken1
        ? (Number(reserve1) / Math.pow(10, pool.token1.decimals)) /
          (Number(reserve0) / Math.pow(10, pool.token0.decimals))
        : (Number(reserve0) / Math.pow(10, pool.token0.decimals)) /
          (Number(reserve1) / Math.pow(10, pool.token1.decimals));

      // Apply fee
      const feeFactor = this.getFeeFactor(pool);
      return rate * feeFactor;
    }

    // V3 pools
    if (pool.sqrtPriceX96) {
      const sqrtPrice = Number(pool.sqrtPriceX96) / 2 ** 96;
      const price = sqrtPrice ** 2;
      const feeFactor = this.getFeeFactor(pool);
      
      // Adjust for decimals
      const decimalAdjustment = Math.pow(10, pool.token1.decimals - pool.token0.decimals);
      const adjustedPrice = price * decimalAdjustment;

      return isToken0ToToken1 
        ? adjustedPrice * feeFactor 
        : (1 / adjustedPrice) * feeFactor;
    }

    return 0;
  }

  /**
   * Get fee factor for pool
   */
  private getFeeFactor(pool: Pool): number {
    if (pool.feeTier) {
      return 1 - pool.feeTier / 1000000;
    }

    switch (pool.dex) {
      case DEXType.Curve:
        return 0.9996; // 0.04%
      case DEXType.UniswapV2:
      case DEXType.AerodromeV2:
        return 0.997; // 0.3%
      default:
        return 0.997;
    }
  }

  /**
   * Create arbitrage opportunity
   */
  private async createOpportunity(
    buyPool: Pool,
    sellPool: Pool,
    buyToken: Token,
    sellToken: Token,
    profitPercent: number
  ): Promise<ArbitrageOpportunity | null> {
    // PHASE 1: Get real USD prices
    const ethPrice = await priceOracle.getETHPrice();

    // Create swap steps
    const defaultAmount = ethers.parseUnits("1000", buyToken.decimals);
    
    const step1: SwapStep = {
      pool: buyPool,
      tokenIn: buyToken,
      tokenOut: sellToken,
      amountIn: defaultAmount,
      amountOut: BigInt(Math.floor(Number(defaultAmount) * (1 + profitPercent))),
      dexType: buyPool.dex,
    };

    const step2: SwapStep = {
      pool: sellPool,
      tokenIn: sellToken,
      tokenOut: buyToken,
      amountIn: step1.amountOut,
      amountOut: BigInt(Math.floor(Number(step1.amountOut) * (1 + profitPercent / 2))),
      dexType: sellPool.dex,
    };

    const path = [step1, step2];

    // PHASE 2: Validate slippage
    const slippageCheck = slippageProtector.validatePathSlippage(path);
    if (!slippageCheck.isValid) {
      return null;
    }

    // PHASE 2: Estimate gas
    const gasEstimate = await gasEstimator.estimateArbitrageGas(
      path,
      ethers.ZeroAddress,
      true
    );

    const expectedProfitUSD = await priceOracle.toUSD(
      buyToken.symbol,
      step2.amountOut - defaultAmount,
      buyToken.decimals
    );

    if (expectedProfitUSD < 10 || expectedProfitUSD - gasEstimate.estimatedCostUSD < 5) {
      return null;
    }

    return {
      id: `sv_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      path,
      inputToken: buyToken,
      inputAmount: defaultAmount,
      expectedOutput: step2.amountOut,
      expectedProfit: step2.amountOut - defaultAmount,
      expectedProfitUSD,
      profitPercent: profitPercent * 100,
      gasEstimate: gasEstimate.gasLimit,
      gasCostUSD: gasEstimate.estimatedCostUSD,
      netProfitUSD: expectedProfitUSD - gasEstimate.estimatedCostUSD,
      timestamp: Date.now(),
      confidence: 0.85,
      slippageImpact: slippageCheck.totalSlippage,
    };
  }

  /**
   * Find multi-hop stable-volatile paths
   * PHASE 2: Multi-hop support
   */
  private async findMultiHopStableVolatile(): Promise<ArbitrageOpportunity[]> {
    const opportunities: ArbitrageOpportunity[] = [];

    // Pattern: USDC -> cbETH -> WETH -> USDC (stable->stable->volatile)
    for (const baseStable of STABLE_TOKENS) {
      const paths = this.pathGenerator.findTriangularArbitrage(baseStable);
      
      for (const path of paths) {
        // Check if path involves both stable and volatile tokens
        const hasStable = path.tokens.some(t => 
          STABLE_TOKENS.some(st => st.address.toLowerCase() === t.address.toLowerCase())
        );
        const hasVolatile = path.tokens.some(t => 
          VOLATILE_TOKENS.some(vt => vt.address.toLowerCase() === t.address.toLowerCase())
        );

        if (hasStable && hasVolatile && path.priceImpact > 0.1) {
          const swapSteps = this.pathGenerator.pathToSwapSteps(
            path,
            ethers.parseUnits("1000", baseStable.decimals)
          );

          const opp = await this.optimizer.createOpportunity(
            swapSteps,
            baseStable,
            ethers.parseUnits("100000", baseStable.decimals)
          );

          if (opp) {
            opportunities.push(opp);
          }
        }
      }
    }

    return opportunities;
  }

  /**
   * Get strategy info
   */
  getInfo(): {
    name: string;
    description: string;
    supportedStableTokens: string[];
    supportedVolatileTokens: string[];
    poolStats: { stable: number; volatile: number };
  } {
    return {
      name: "Stable-Volatile Arbitrage",
      description: "Exploits price differences between stable AMM curves and volatile AMMs",
      supportedStableTokens: STABLE_TOKENS.map(t => t.symbol),
      supportedVolatileTokens: VOLATILE_TOKENS.map(t => t.symbol),
      poolStats: {
        stable: this.stablePools.length,
        volatile: this.volatilePools.length,
      },
    };
  }
}
