// ========================================
// SLIPPAGE PROTECTOR - PHASE 2 IMPLEMENTATION
// Protects against excessive slippage during swaps
// ========================================

import { ethers } from "ethers";
import { SLIPPAGE_CONFIG, RPC_URLS } from "../config/constants";
import { Pool, SwapStep, SlippageEstimate, DEXType } from "../types";

export class SlippageProtector {
  private static instance: SlippageProtector;
  private provider: ethers.JsonRpcProvider;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): SlippageProtector {
    if (!SlippageProtector.instance) {
      SlippageProtector.instance = new SlippageProtector();
    }
    return SlippageProtector.instance;
  }

  /**
   * Calculate price impact for a swap
   * PHASE 2: Accurate slippage estimation
   */
  calculatePriceImpact(
    amountIn: bigint,
    pool: Pool,
    isToken0ToToken1: boolean
  ): number {
    if (!pool.reserves) {
      console.warn("No reserves data for pool, using estimate");
      return this.estimatePriceImpact(amountIn, pool);
    }

    const { reserve0, reserve1 } = pool.reserves;
    
    if (isToken0ToToken1) {
      // Selling token0 for token1
      const k = reserve0 * reserve1;
      const newReserve0 = reserve0 + amountIn;
      const newReserve1 = k / newReserve0;
      const amountOut = reserve1 - newReserve1;
      
      // Spot price vs execution price
      const spotPrice = Number(reserve1) / Number(reserve0);
      const executionPrice = Number(amountOut) / Number(amountIn);
      
      return ((spotPrice - executionPrice) / spotPrice) * 100;
    } else {
      // Selling token1 for token0
      const k = reserve0 * reserve1;
      const newReserve1 = reserve1 + amountIn;
      const newReserve0 = k / newReserve1;
      const amountOut = reserve0 - newReserve0;
      
      const spotPrice = Number(reserve0) / Number(reserve1);
      const executionPrice = Number(amountOut) / Number(amountIn);
      
      return ((spotPrice - executionPrice) / spotPrice) * 100;
    }
  }

  /**
   * Estimate price impact when reserves are unknown
   */
  private estimatePriceImpact(amountIn: bigint, pool: Pool): number {
    // Use liquidity if available
    if (pool.liquidity && pool.liquidity > 0n) {
      const impactRatio = Number(amountIn) / Number(pool.liquidity);
      // Approximation: impact ≈ 2 * (amountIn / liquidity) for constant product
      return impactRatio * 200;
    }
    
    // Conservative estimate for unknown pools
    return 1.0;
  }

  /**
   * Calculate slippage for V3 pools with tick data
   * PHASE 2: V3 tick-aware slippage
   */
  calculateV3Slippage(
    amountIn: bigint,
    pool: Pool,
    isToken0ToToken1: boolean
  ): number {
    if (!pool.sqrtPriceX96 || !pool.liquidity) {
      return this.estimatePriceImpact(amountIn, pool);
    }

    // Simplified V3 slippage model
    // Full implementation would simulate tick crossings
    const liquidity = pool.liquidity;
    const sqrtPrice = pool.sqrtPriceX96;
    
    // Calculate price impact using sqrt model
    const amountInFloat = Number(amountIn);
    const liquidityFloat = Number(liquidity);
    const sqrtPriceFloat = Number(sqrtPrice) / 2 ** 96;
    
    // Approximate impact for V3
    const deltaSqrtPrice = amountInFloat / (liquidityFloat * 2);
    const newSqrtPrice = isToken0ToToken1 
      ? sqrtPriceFloat + deltaSqrtPrice 
      : sqrtPriceFloat - deltaSqrtPrice;
    
    const priceChange = Math.abs(
      (newSqrtPrice ** 2 - sqrtPriceFloat ** 2) / sqrtPriceFloat ** 2
    );
    
    return priceChange * 100;
  }

  /**
   * Get full slippage estimate for a swap step
   */
  estimateSlippage(swapStep: SwapStep): SlippageEstimate {
    const isV3 = [
      DEXType.UniswapV3,
      DEXType.SushiSwapV3,
      DEXType.PancakeSwapV3,
      DEXType.AerodromeV3,
    ].includes(swapStep.dexType);

    const isToken0ToToken1 = 
      swapStep.tokenIn.address.toLowerCase() === 
      swapStep.pool.token0.address.toLowerCase();

    let priceImpact: number;
    
    if (isV3) {
      priceImpact = this.calculateV3Slippage(
        swapStep.amountIn,
        swapStep.pool,
        isToken0ToToken1
      );
    } else {
      priceImpact = this.calculatePriceImpact(
        swapStep.amountIn,
        swapStep.pool,
        isToken0ToToken1
      );
    }

    // Add buffer for expected slippage
    const expectedSlippage = priceImpact * 1.2; // 20% buffer
    
    // Calculate minimum amount out with slippage tolerance
    const toleranceBps = BigInt(SLIPPAGE_CONFIG.toleranceBps);
    const minAmountOut = (swapStep.amountOut * (10000n - toleranceBps)) / 10000n;
    
    // Check if slippage exceeds max allowed
    const maxSlippageExceeded = expectedSlippage > SLIPPAGE_CONFIG.maxSlippagePercent;

    return {
      priceImpact,
      expectedSlippage,
      minAmountOut,
      maxSlippageExceeded,
    };
  }

  /**
   * Validate entire arbitrage path for slippage
   */
  validatePathSlippage(steps: SwapStep[]): {
    isValid: boolean;
    totalSlippage: number;
    stepEstimates: SlippageEstimate[];
    failedSteps: number[];
  } {
    const stepEstimates: SlippageEstimate[] = [];
    const failedSteps: number[] = [];
    let totalSlippage = 0;

    for (let i = 0; i < steps.length; i++) {
      const estimate = this.estimateSlippage(steps[i]);
      stepEstimates.push(estimate);
      totalSlippage += estimate.expectedSlippage;

      if (estimate.maxSlippageExceeded) {
        failedSteps.push(i);
      }
    }

    // Path is valid if total slippage is acceptable
    const isValid = 
      failedSteps.length === 0 && 
      totalSlippage <= SLIPPAGE_CONFIG.maxSlippagePercent * steps.length;

    return {
      isValid,
      totalSlippage,
      stepEstimates,
      failedSteps,
    };
  }

  /**
   * Calculate dynamic slippage tolerance based on market conditions
   * PHASE 2: Adaptive slippage
   */
  getDynamicSlippageTolerance(
    volatility: number = 0.02,
    urgency: "low" | "medium" | "high" = "medium"
  ): number {
    const baseSlippage = SLIPPAGE_CONFIG.maxSlippagePercent;
    
    // Adjust for volatility (higher volatility = more slippage tolerance)
    const volatilityMultiplier = 1 + volatility * 10;
    
    // Adjust for urgency
    const urgencyMultiplier = {
      low: 0.8,
      medium: 1.0,
      high: 1.5,
    }[urgency];

    return Math.min(
      baseSlippage * volatilityMultiplier * urgencyMultiplier,
      5.0 // Cap at 5%
    );
  }

  /**
   * Adjust amounts for slippage protection
   */
  applySlippageProtection(
    steps: SwapStep[],
    toleranceBps: number = SLIPPAGE_CONFIG.toleranceBps
  ): SwapStep[] {
    return steps.map(step => ({
      ...step,
      amountOut: (step.amountOut * BigInt(10000 - toleranceBps)) / 10000n,
    }));
  }

  /**
   * Calculate optimal input amount to minimize slippage
   */
  calculateOptimalInputAmount(
    maxInput: bigint,
    pool: Pool,
    targetSlippagePercent: number = 0.5
  ): bigint {
    if (!pool.reserves) {
      // Conservative 10% of max input
      return maxInput / 10n;
    }

    const { reserve0, reserve1 } = pool.reserves;
    const smallerReserve = reserve0 < reserve1 ? reserve0 : reserve1;
    
    // Optimal amount is approximately sqrt(targetSlippage) * reserve
    // For 0.5% slippage, this is about 7% of reserves
    const optimalRatio = Math.sqrt(targetSlippagePercent / 100);
    const optimalAmount = BigInt(Math.floor(Number(smallerReserve) * optimalRatio));
    
    return optimalAmount < maxInput ? optimalAmount : maxInput;
  }
}

// Export singleton
export const slippageProtector = SlippageProtector.getInstance();
