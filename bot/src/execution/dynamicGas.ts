// ========================================
// DYNAMIC GAS MANAGER - PHASE 4
// EIP-1559 gas pricing with urgency levels
// ========================================

import { ethers } from "ethers";
import { RPC_URLS, GAS_CONFIG } from "../config/constants";

// Gas urgency levels
export enum GasUrgency {
  LOW = "low",         // Wait for cheap gas
  MEDIUM = "medium",   // Standard priority
  HIGH = "high",       // Fast inclusion
  URGENT = "urgent",   // Immediate inclusion (highest priority)
}

// Gas price recommendation
interface GasRecommendation {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  estimatedWaitBlocks: number;
  estimatedWaitSeconds: number;
  confidence: number;
}

// Historical gas data point
interface GasDataPoint {
  blockNumber: number;
  baseFee: bigint;
  timestamp: number;
}

export class DynamicGasManager {
  private provider: ethers.JsonRpcProvider;
  private gasHistory: GasDataPoint[] = [];
  private maxHistorySize = 100;
  private static instance: DynamicGasManager;

  // Urgency multipliers for priority fee
  private urgencyMultipliers: Record<GasUrgency, number> = {
    [GasUrgency.LOW]: 1.0,
    [GasUrgency.MEDIUM]: 1.5,
    [GasUrgency.HIGH]: 2.5,
    [GasUrgency.URGENT]: 5.0,
  };

  // Base fee multipliers for max fee
  private baseFeeMultipliers: Record<GasUrgency, number> = {
    [GasUrgency.LOW]: 1.1,
    [GasUrgency.MEDIUM]: 1.25,
    [GasUrgency.HIGH]: 1.5,
    [GasUrgency.URGENT]: 2.0,
  };

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): DynamicGasManager {
    if (!DynamicGasManager.instance) {
      DynamicGasManager.instance = new DynamicGasManager();
    }
    return DynamicGasManager.instance;
  }

  /**
   * Initialize and start tracking gas prices
   */
  async initialize(): Promise<void> {
    // Fetch recent blocks to build history
    const currentBlock = await this.provider.getBlockNumber();
    
    for (let i = Math.max(0, currentBlock - 20); i <= currentBlock; i++) {
      try {
        const block = await this.provider.getBlock(i);
        if (block && block.baseFeePerGas) {
          this.gasHistory.push({
            blockNumber: i,
            baseFee: block.baseFeePerGas,
            timestamp: block.timestamp,
          });
        }
      } catch {
        // Ignore errors for historical blocks
      }
    }

    console.log(`✓ Gas manager initialized with ${this.gasHistory.length} blocks of history`);
  }

  /**
   * Get gas recommendation for given urgency
   */
  async getGasRecommendation(urgency: GasUrgency): Promise<GasRecommendation> {
    // Get current fee data
    const feeData = await this.provider.getFeeData();
    const currentBaseFee = feeData.maxFeePerGas || 0n;
    
    // Predict next base fee
    const predictedBaseFee = this.predictNextBaseFee(currentBaseFee);
    
    // Calculate max fee based on urgency
    const baseFeeMultiplier = this.baseFeeMultipliers[urgency];
    const maxFeePerGas = BigInt(Math.floor(Number(predictedBaseFee) * baseFeeMultiplier));
    
    // Calculate priority fee based on urgency and network congestion
    const basePriorityFee = feeData.maxPriorityFeePerGas || ethers.parseUnits("1", "gwei");
    const urgencyMultiplier = this.urgencyMultipliers[urgency];
    const congestionMultiplier = this.getCongestionMultiplier();
    
    const maxPriorityFeePerGas = BigInt(
      Math.floor(Number(basePriorityFee) * urgencyMultiplier * congestionMultiplier)
    );

    // Estimate wait time
    const { waitBlocks, waitSeconds, confidence } = this.estimateWaitTime(
      maxFeePerGas,
      maxPriorityFeePerGas,
      urgency
    );

    return {
      maxFeePerGas,
      maxPriorityFeePerGas,
      estimatedWaitBlocks: waitBlocks,
      estimatedWaitSeconds: waitSeconds,
      confidence,
    };
  }

  /**
   * Get optimal gas for arbitrage (balances cost vs speed)
   */
  async getArbitrageGas(
    expectedProfitWei: bigint,
    gasLimit: bigint
  ): Promise<GasRecommendation & { worthExecuting: boolean }> {
    // Start with MEDIUM urgency
    let urgency = GasUrgency.MEDIUM;
    
    // Get base recommendation
    const recommendation = await this.getGasRecommendation(urgency);
    
    // Calculate gas cost
    const gasCost = recommendation.maxFeePerGas * gasLimit;
    
    // Calculate profit after gas
    const netProfit = expectedProfitWei - gasCost;
    
    // Determine if worth executing
    const worthExecuting = netProfit > 0n;
    
    // If marginal, try lower urgency
    if (netProfit > 0n && netProfit < gasCost / 2n) {
      urgency = GasUrgency.LOW;
      const lowRec = await this.getGasRecommendation(urgency);
      const lowGasCost = lowRec.maxFeePerGas * gasLimit;
      
      if (expectedProfitWei - lowGasCost > netProfit) {
        return { ...lowRec, worthExecuting: true };
      }
    }
    
    // If very profitable, use high urgency to beat competition
    if (netProfit > gasCost * 3n) {
      urgency = GasUrgency.HIGH;
      const highRec = await this.getGasRecommendation(urgency);
      return { ...highRec, worthExecuting: true };
    }

    return { ...recommendation, worthExecuting };
  }

  /**
   * Predict next base fee using EIP-1559 formula
   */
  private predictNextBaseFee(currentBaseFee: bigint): bigint {
    if (this.gasHistory.length < 2) {
      return currentBaseFee;
    }

    // Get recent trend
    const recentFees = this.gasHistory.slice(-10);
    const avgBaseFee = recentFees.reduce(
      (sum, dp) => sum + dp.baseFee,
      0n
    ) / BigInt(recentFees.length);

    // EIP-1559: base fee can change by up to 12.5% per block
    const maxChange = currentBaseFee / 8n;
    
    // If trending up, predict higher
    if (avgBaseFee > currentBaseFee) {
      return currentBaseFee + maxChange / 2n;
    }
    
    // If trending down, predict lower
    if (avgBaseFee < currentBaseFee) {
      return currentBaseFee - maxChange / 2n;
    }

    return currentBaseFee;
  }

  /**
   * Get network congestion multiplier
   */
  private getCongestionMultiplier(): number {
    if (this.gasHistory.length < 5) return 1.0;

    // Compare recent base fees to historical average
    const recent = this.gasHistory.slice(-5);
    const historical = this.gasHistory.slice(-50, -5);

    if (historical.length === 0) return 1.0;

    const recentAvg = Number(
      recent.reduce((sum, dp) => sum + dp.baseFee, 0n) / BigInt(recent.length)
    );
    const historicalAvg = Number(
      historical.reduce((sum, dp) => sum + dp.baseFee, 0n) / BigInt(historical.length)
    );

    const ratio = recentAvg / historicalAvg;

    // Map ratio to multiplier (1.0 = normal, >1 = congested)
    if (ratio > 2.0) return 2.0;
    if (ratio > 1.5) return 1.5;
    if (ratio > 1.2) return 1.2;
    if (ratio < 0.8) return 0.8;
    return 1.0;
  }

  /**
   * Estimate wait time for transaction inclusion
   */
  private estimateWaitTime(
    maxFeePerGas: bigint,
    maxPriorityFeePerGas: bigint,
    urgency: GasUrgency
  ): {
    waitBlocks: number;
    waitSeconds: number;
    confidence: number;
  } {
    // Base wait times per urgency level
    const baseWaitBlocks: Record<GasUrgency, number> = {
      [GasUrgency.LOW]: 10,
      [GasUrgency.MEDIUM]: 3,
      [GasUrgency.HIGH]: 1,
      [GasUrgency.URGENT]: 0,
    };

    // Base block time on Base chain (~2 seconds)
    const blockTime = 2;

    const waitBlocks = baseWaitBlocks[urgency];
    const waitSeconds = waitBlocks * blockTime;

    // Confidence based on urgency and gas headroom
    const confidence = urgency === GasUrgency.URGENT ? 0.95 :
                       urgency === GasUrgency.HIGH ? 0.90 :
                       urgency === GasUrgency.MEDIUM ? 0.85 : 0.75;

    return { waitBlocks, waitSeconds, confidence };
  }

  /**
   * Update gas history with new block
   */
  async updateWithBlock(blockNumber: number): Promise<void> {
    try {
      const block = await this.provider.getBlock(blockNumber);
      if (block && block.baseFeePerGas) {
        this.gasHistory.push({
          blockNumber,
          baseFee: block.baseFeePerGas,
          timestamp: block.timestamp,
        });

        // Trim history
        if (this.gasHistory.length > this.maxHistorySize) {
          this.gasHistory = this.gasHistory.slice(-this.maxHistorySize);
        }
      }
    } catch {
      // Ignore errors
    }
  }

  /**
   * Check if current gas price is acceptable
   */
  async isGasPriceAcceptable(maxGweiThreshold?: number): Promise<boolean> {
    const threshold = maxGweiThreshold || GAS_CONFIG.maxGasPriceGwei;
    const feeData = await this.provider.getFeeData();
    const currentGwei = Number(feeData.maxFeePerGas || 0n) / 1e9;
    return currentGwei <= threshold;
  }

  /**
   * Get current gas price in Gwei
   */
  async getCurrentGasGwei(): Promise<number> {
    const feeData = await this.provider.getFeeData();
    return Number(feeData.maxFeePerGas || 0n) / 1e9;
  }

  /**
   * Get gas statistics
   */
  getStats(): {
    historySize: number;
    avgBaseFee: string;
    minBaseFee: string;
    maxBaseFee: string;
    congestionLevel: string;
  } {
    if (this.gasHistory.length === 0) {
      return {
        historySize: 0,
        avgBaseFee: "0",
        minBaseFee: "0",
        maxBaseFee: "0",
        congestionLevel: "unknown",
      };
    }

    const fees = this.gasHistory.map(dp => dp.baseFee);
    const avgBaseFee = fees.reduce((a, b) => a + b, 0n) / BigInt(fees.length);
    const minBaseFee = fees.reduce((a, b) => (a < b ? a : b));
    const maxBaseFee = fees.reduce((a, b) => (a > b ? a : b));
    
    const congestion = this.getCongestionMultiplier();
    const congestionLevel = congestion > 1.5 ? "high" :
                            congestion > 1.2 ? "medium" :
                            congestion < 0.9 ? "low" : "normal";

    return {
      historySize: this.gasHistory.length,
      avgBaseFee: ethers.formatUnits(avgBaseFee, "gwei"),
      minBaseFee: ethers.formatUnits(minBaseFee, "gwei"),
      maxBaseFee: ethers.formatUnits(maxBaseFee, "gwei"),
      congestionLevel,
    };
  }
}

// Export singleton
export const dynamicGasManager = DynamicGasManager.getInstance();
