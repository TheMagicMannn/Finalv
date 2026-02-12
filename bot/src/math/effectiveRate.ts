// ========================================
// EFFECTIVE RATE CALCULATOR - PHASE 3
// Unified rate calculation across all DEX types
// ========================================

import { Pool, Token, DEXType } from "../types";
import { uniswapV4Calculator } from "./uniswapV4";
import { curveMath } from "./curve";

// V3 tick math constants
const Q96 = 2n ** 96n;
const MAX_TICK = 887272;
const MIN_TICK = -887272;

export class EffectiveRateCalculator {
  private static instance: EffectiveRateCalculator;

  private constructor() {}

  public static getInstance(): EffectiveRateCalculator {
    if (!EffectiveRateCalculator.instance) {
      EffectiveRateCalculator.instance = new EffectiveRateCalculator();
    }
    return EffectiveRateCalculator.instance;
  }

  /**
   * Calculate effective exchange rate for any pool type
   */
  async calculateRate(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): Promise<{
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    gasEstimate: bigint;
  }> {
    switch (pool.dex) {
      case DEXType.UniswapV4:
        return this.calculateV4Rate(pool, amountIn, zeroForOne);
      
      case DEXType.UniswapV3:
      case DEXType.SushiSwapV3:
      case DEXType.PancakeSwapV3:
      case DEXType.AerodromeV3:
        return this.calculateV3Rate(pool, amountIn, zeroForOne);
      
      case DEXType.Curve:
        return this.calculateCurveRate(pool, amountIn, zeroForOne);
      
      case DEXType.UniswapV2:
      case DEXType.AerodromeV2:
      case DEXType.BaseSwap:
      case DEXType.Hydrex:
      default:
        return this.calculateV2Rate(pool, amountIn, zeroForOne);
    }
  }

  /**
   * Calculate V2 AMM rate (constant product)
   * x * y = k
   */
  private calculateV2Rate(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): {
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    gasEstimate: bigint;
  } {
    if (!pool.reserves) {
      return { rate: 0, amountOut: 0n, priceImpact: 0, gasEstimate: 150000n };
    }

    const { reserve0, reserve1 } = pool.reserves;
    const fee = this.getV2Fee(pool.dex);

    let reserveIn: bigint;
    let reserveOut: bigint;
    let tokenInDecimals: number;
    let tokenOutDecimals: number;

    if (zeroForOne) {
      reserveIn = reserve0;
      reserveOut = reserve1;
      tokenInDecimals = pool.token0.decimals;
      tokenOutDecimals = pool.token1.decimals;
    } else {
      reserveIn = reserve1;
      reserveOut = reserve0;
      tokenInDecimals = pool.token1.decimals;
      tokenOutDecimals = pool.token0.decimals;
    }

    // Apply fee
    const amountInWithFee = amountIn * BigInt(Math.floor((1 - fee) * 10000)) / 10000n;

    // Calculate output: dy = y * dx / (x + dx)
    const numerator = reserveOut * amountInWithFee;
    const denominator = reserveIn + amountInWithFee;
    const amountOut = numerator / denominator;

    // Calculate rate
    const rate = Number(amountOut) / Number(amountIn);

    // Calculate price impact
    const spotPrice = Number(reserveOut) / Number(reserveIn);
    const adjustedSpotPrice = spotPrice * Math.pow(10, tokenInDecimals - tokenOutDecimals);
    const executionRate = rate * Math.pow(10, tokenInDecimals - tokenOutDecimals);
    const priceImpact = Math.abs((adjustedSpotPrice - executionRate) / adjustedSpotPrice) * 100;

    return {
      rate,
      amountOut,
      priceImpact,
      gasEstimate: 150000n,
    };
  }

  /**
   * Calculate V3 AMM rate with tick-crossing simulation
   */
  private calculateV3Rate(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): {
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    gasEstimate: bigint;
  } {
    if (!pool.sqrtPriceX96 || !pool.liquidity || pool.liquidity === 0n) {
      return { rate: 0, amountOut: 0n, priceImpact: 0, gasEstimate: 200000n };
    }

    const sqrtPriceX96 = pool.sqrtPriceX96;
    const liquidity = pool.liquidity;
    const fee = pool.feeTier ? pool.feeTier / 1000000 : 0.003;

    // Apply fee to input
    const amountInAfterFee = amountIn * BigInt(Math.floor((1 - fee) * 1000000)) / 1000000n;

    // Calculate using V3 math
    let amountOut: bigint;
    let newSqrtPriceX96: bigint;

    if (zeroForOne) {
      // Selling token0 for token1
      // ΔsqrtP = Δx / L
      const deltaSqrtPrice = (amountInAfterFee * Q96) / liquidity;
      newSqrtPriceX96 = sqrtPriceX96 > deltaSqrtPrice ? sqrtPriceX96 - deltaSqrtPrice : 1n;
      
      // Δy = L * (sqrtP_old - sqrtP_new)
      amountOut = (liquidity * (sqrtPriceX96 - newSqrtPriceX96)) / Q96;
    } else {
      // Selling token1 for token0
      // Δy = L * Δ(1/sqrtP)
      // newSqrtP = sqrtP + Δy * sqrtP / L
      const deltaNumerator = amountInAfterFee * sqrtPriceX96;
      const deltaDenominator = liquidity;
      newSqrtPriceX96 = sqrtPriceX96 + deltaNumerator / deltaDenominator;
      
      // Δx = L * (1/sqrtP_old - 1/sqrtP_new) = L * Q96 * (newSqrtP - sqrtP) / (sqrtP * newSqrtP)
      amountOut = (liquidity * Q96 * (newSqrtPriceX96 - sqrtPriceX96)) / 
                  (sqrtPriceX96 * newSqrtPriceX96);
    }

    const rate = Number(amountOut) / Number(amountIn);

    // Calculate price impact
    const sqrtPrice = Number(sqrtPriceX96) / Number(Q96);
    const spotPrice = sqrtPrice * sqrtPrice;
    const decimalAdjustment = Math.pow(10, pool.token1.decimals - pool.token0.decimals);
    const adjustedSpotPrice = spotPrice * decimalAdjustment;
    
    const executionRate = zeroForOne
      ? rate * Math.pow(10, pool.token0.decimals - pool.token1.decimals)
      : rate * Math.pow(10, pool.token1.decimals - pool.token0.decimals);
    
    const expectedRate = zeroForOne ? adjustedSpotPrice : 1 / adjustedSpotPrice;
    const priceImpact = Math.abs((expectedRate - executionRate) / expectedRate) * 100;

    // Estimate gas based on potential tick crossings
    const ticksCrossed = this.estimateTicksCrossed(pool, amountIn, zeroForOne);
    const gasEstimate = 150000n + BigInt(ticksCrossed) * 50000n;

    return {
      rate,
      amountOut,
      priceImpact,
      gasEstimate,
    };
  }

  /**
   * Calculate V4 rate using dedicated calculator
   */
  private async calculateV4Rate(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): Promise<{
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    gasEstimate: bigint;
  }> {
    const tokenIn = zeroForOne ? pool.token0 : pool.token1;
    const tokenOut = zeroForOne ? pool.token1 : pool.token0;
    const fee = pool.feeTier || 3000;

    return uniswapV4Calculator.calculateRate(
      tokenIn,
      tokenOut,
      fee,
      amountIn,
      zeroForOne
    );
  }

  /**
   * Calculate Curve rate using Newton-Raphson solver
   */
  private async calculateCurveRate(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): Promise<{
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    gasEstimate: bigint;
  }> {
    const tokenIn = zeroForOne ? pool.token0 : pool.token1;
    const tokenOut = zeroForOne ? pool.token1 : pool.token0;

    const result = await curveMath.calculateRate(
      pool.address,
      tokenIn,
      tokenOut,
      amountIn
    );

    return {
      rate: result.rate,
      amountOut: result.amountOut,
      priceImpact: result.priceImpact,
      gasEstimate: 300000n, // Curve swaps are more expensive
    };
  }

  /**
   * Get V2 fee for different DEXs
   */
  private getV2Fee(dexType: DEXType): number {
    switch (dexType) {
      case DEXType.UniswapV2:
      case DEXType.BaseSwap:
      case DEXType.Hydrex:
        return 0.003; // 0.3%
      case DEXType.AerodromeV2:
        return 0.003; // Variable, but typically 0.3%
      default:
        return 0.003;
    }
  }

  /**
   * Estimate number of tick crossings for gas estimation
   */
  private estimateTicksCrossed(
    pool: Pool,
    amountIn: bigint,
    zeroForOne: boolean
  ): number {
    if (!pool.liquidity || !pool.sqrtPriceX96 || pool.liquidity === 0n) {
      return 0;
    }

    // Rough estimate based on amount relative to liquidity
    const ratio = Number(amountIn) / Number(pool.liquidity);
    const tickSpacing = this.getTickSpacing(pool.feeTier || 3000);
    
    // Each tick crossing covers approximately tickSpacing worth of price movement
    // This is a simplified estimate
    return Math.ceil(ratio * 100 / tickSpacing);
  }

  /**
   * Get tick spacing for fee tier
   */
  private getTickSpacing(feeTier: number): number {
    const spacings: { [key: number]: number } = {
      100: 1,
      500: 10,
      3000: 60,
      10000: 200,
    };
    return spacings[feeTier] || 60;
  }

  /**
   * Calculate marginal rate (derivative of rate)
   * Used for liquidity fragmentation strategy
   */
  calculateMarginalRate(pool: Pool, zeroForOne: boolean): number {
    if (!pool.reserves) {
      if (pool.sqrtPriceX96 && pool.liquidity) {
        // V3 marginal rate
        const sqrtPrice = Number(pool.sqrtPriceX96) / Number(Q96);
        const price = sqrtPrice * sqrtPrice;
        return zeroForOne ? price : 1 / price;
      }
      return 0;
    }

    const { reserve0, reserve1 } = pool.reserves;
    if (reserve0 === 0n || reserve1 === 0n) return 0;

    // V2 marginal rate: dy/dx = y/x (at the margin)
    const rate = zeroForOne
      ? Number(reserve1) / Number(reserve0)
      : Number(reserve0) / Number(reserve1);

    return rate;
  }

  /**
   * Calculate slope (second derivative) for liquidity comparison
   */
  calculateSlope(pool: Pool, zeroForOne: boolean): number {
    if (!pool.reserves) return 0;

    const { reserve0, reserve1 } = pool.reserves;
    if (reserve0 === 0n || reserve1 === 0n) return 0;

    // V2 slope: d²y/dx² = -2y/x² (constant product)
    const x = Number(zeroForOne ? reserve0 : reserve1);
    const y = Number(zeroForOne ? reserve1 : reserve0);

    return -2 * y / (x * x);
  }
}

// Export singleton
export const effectiveRateCalculator = EffectiveRateCalculator.getInstance();
