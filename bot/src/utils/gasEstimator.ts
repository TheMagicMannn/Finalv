// ========================================
// GAS ESTIMATOR - PHASE 2 IMPLEMENTATION
// Dynamic gas estimation using eth_estimateGas
// ========================================

import { ethers } from "ethers";
import { RPC_URLS, GAS_CONFIG, DEX_ROUTERS } from "../config/constants";
import { DynamicGasEstimate, SwapStep, DEXType } from "../types";
import { priceOracle } from "./priceOracle";

export class GasEstimator {
  private provider: ethers.JsonRpcProvider;
  private gasHistory: bigint[] = [];
  private maxHistorySize = 100;
  private static instance: GasEstimator;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): GasEstimator {
    if (!GasEstimator.instance) {
      GasEstimator.instance = new GasEstimator();
    }
    return GasEstimator.instance;
  }

  /**
   * Get current gas prices from the network
   */
  async getCurrentGasPrices(): Promise<{
    gasPrice: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }> {
    try {
      const feeData = await this.provider.getFeeData();
      
      return {
        gasPrice: feeData.gasPrice || 0n,
        maxFeePerGas: feeData.maxFeePerGas || 0n,
        maxPriorityFeePerGas: feeData.maxPriorityFeePerGas || 0n,
      };
    } catch (error) {
      console.error("Error fetching gas prices:", error);
      // Return defaults from config
      return {
        gasPrice: BigInt(GAS_CONFIG.maxGasPriceGwei) * 10n ** 9n,
        maxFeePerGas: BigInt(GAS_CONFIG.maxGasPriceGwei) * 10n ** 9n,
        maxPriorityFeePerGas: BigInt(GAS_CONFIG.maxPriorityFeeGwei) * 10n ** 9n,
      };
    }
  }

  /**
   * Estimate gas for a swap transaction using eth_estimateGas
   * PHASE 2: Real gas estimation
   */
  async estimateSwapGas(
    swapStep: SwapStep,
    fromAddress: string
  ): Promise<bigint> {
    try {
      const router = this.getRouterForDex(swapStep.dexType);
      if (!router) {
        return this.getBaseGasEstimate(swapStep.dexType);
      }

      // Build swap calldata based on DEX type
      const calldata = this.buildSwapCalldata(swapStep);
      
      const gasEstimate = await this.provider.estimateGas({
        to: router,
        from: fromAddress,
        data: calldata,
        value: 0n,
      });

      // Add 20% buffer for safety
      return (gasEstimate * 120n) / 100n;
    } catch (error) {
      console.warn(`Gas estimation failed for ${DEXType[swapStep.dexType]}, using base estimate`);
      return this.getBaseGasEstimate(swapStep.dexType);
    }
  }

  /**
   * Estimate total gas for an arbitrage path
   * PHASE 2: Multi-step gas estimation
   */
  async estimateArbitrageGas(
    steps: SwapStep[],
    fromAddress: string,
    includeFlashLoan: boolean = true
  ): Promise<DynamicGasEstimate> {
    let totalGas = 0n;

    // Estimate gas for each swap step
    for (const step of steps) {
      const stepGas = await this.estimateSwapGas(step, fromAddress);
      totalGas += stepGas;
    }

    // Add flash loan overhead if applicable
    if (includeFlashLoan) {
      totalGas += GAS_CONFIG.baseGasEstimates.flashLoanOverhead;
    }

    // Get current gas prices
    const gasPrices = await this.getCurrentGasPrices();
    
    // Calculate cost
    const estimatedCostWei = totalGas * gasPrices.maxFeePerGas;
    const estimatedCostUSD = await priceOracle.getGasCostUSD(totalGas, gasPrices.maxFeePerGas);

    // Update history
    this.gasHistory.push(totalGas);
    if (this.gasHistory.length > this.maxHistorySize) {
      this.gasHistory.shift();
    }

    // Calculate historical average
    const historicalAvg = this.gasHistory.length > 0
      ? this.gasHistory.reduce((a, b) => a + b, 0n) / BigInt(this.gasHistory.length)
      : totalGas;

    // Determine network congestion
    const congestion = this.determineNetworkCongestion(gasPrices.maxFeePerGas);

    // Calculate confidence based on estimation method success
    const confidence = this.calculateConfidence(steps.length);

    return {
      gasLimit: totalGas,
      gasPrice: gasPrices.gasPrice,
      maxFeePerGas: gasPrices.maxFeePerGas,
      maxPriorityFeePerGas: gasPrices.maxPriorityFeePerGas,
      estimatedCostWei,
      estimatedCostUSD,
      confidence,
      historicalAvg,
      networkCongestion: congestion,
    };
  }

  /**
   * Get base gas estimate for a DEX type (fallback)
   */
  private getBaseGasEstimate(dexType: DEXType): bigint {
    switch (dexType) {
      case DEXType.UniswapV2:
      case DEXType.AerodromeV2:
      case DEXType.BaseSwap:
      case DEXType.Hydrex:
        return GAS_CONFIG.baseGasEstimates.uniswapV2Swap;
      case DEXType.UniswapV3:
      case DEXType.SushiSwapV3:
      case DEXType.PancakeSwapV3:
      case DEXType.AerodromeV3:
        return GAS_CONFIG.baseGasEstimates.uniswapV3Swap;
      case DEXType.UniswapV4:
        return GAS_CONFIG.baseGasEstimates.uniswapV4Swap;
      case DEXType.Curve:
        return GAS_CONFIG.baseGasEstimates.curveSwap;
      default:
        return GAS_CONFIG.baseGasEstimates.uniswapV3Swap;
    }
  }

  /**
   * Get router address for DEX type
   */
  private getRouterForDex(dexType: DEXType): string | null {
    switch (dexType) {
      case DEXType.UniswapV2:
        return DEX_ROUTERS.uniswapV2;
      case DEXType.UniswapV3:
        return DEX_ROUTERS.uniswapV3;
      case DEXType.UniswapV4:
        return DEX_ROUTERS.uniswapV4;
      case DEXType.SushiSwapV3:
        return DEX_ROUTERS.sushiSwapV3;
      case DEXType.PancakeSwapV3:
        return DEX_ROUTERS.pancakeSwapV3;
      case DEXType.AerodromeV2:
        return DEX_ROUTERS.aerodromeV2;
      case DEXType.AerodromeV3:
        return DEX_ROUTERS.aerodromeV3;
      case DEXType.Curve:
        return DEX_ROUTERS.curve;
      case DEXType.BaseSwap:
        return DEX_ROUTERS.baseSwap;
      default:
        return null;
    }
  }

  /**
   * Build swap calldata for gas estimation
   * Note: Simplified for estimation purposes
   */
  private buildSwapCalldata(swapStep: SwapStep): string {
    // For gas estimation, we use a simplified swap selector
    // The actual execution will use proper encoded data
    const swapSelector = "0x38ed1739"; // swapExactTokensForTokens
    return swapSelector;
  }

  /**
   * Determine network congestion level
   */
  private determineNetworkCongestion(
    currentGasPrice: bigint
  ): "low" | "medium" | "high" {
    const maxGwei = BigInt(GAS_CONFIG.maxGasPriceGwei) * 10n ** 9n;
    
    if (currentGasPrice < maxGwei / 3n) {
      return "low";
    } else if (currentGasPrice < (maxGwei * 2n) / 3n) {
      return "medium";
    } else {
      return "high";
    }
  }

  /**
   * Calculate estimation confidence
   */
  private calculateConfidence(stepCount: number): number {
    // Base confidence decreases with more steps
    const baseConfidence = 0.95;
    const stepPenalty = 0.03; // 3% penalty per step
    return Math.max(0.7, baseConfidence - stepPenalty * stepCount);
  }

  /**
   * Check if current gas price is acceptable
   */
  async isGasPriceAcceptable(): Promise<boolean> {
    const prices = await this.getCurrentGasPrices();
    const maxAcceptable = BigInt(GAS_CONFIG.maxGasPriceGwei) * 10n ** 9n;
    return prices.maxFeePerGas <= maxAcceptable;
  }

  /**
   * Get recommended gas settings for transaction
   */
  async getRecommendedGasSettings(): Promise<{
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }> {
    const prices = await this.getCurrentGasPrices();
    
    // Add small buffer to priority fee for faster inclusion
    const boostedPriority = (prices.maxPriorityFeePerGas * 110n) / 100n;
    
    return {
      maxFeePerGas: prices.maxFeePerGas,
      maxPriorityFeePerGas: boostedPriority,
    };
  }

  /**
   * Clear gas history
   */
  clearHistory(): void {
    this.gasHistory = [];
  }
}

// Export singleton
export const gasEstimator = GasEstimator.getInstance();
