// ========================================
// DYNAMIC GAS MANAGER - PHASE 4
// EIP-1559 gas pricing with eth_feeHistory,
// EWMA prediction, and spike detection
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

// Fee history data from eth_feeHistory
interface FeeHistoryData {
  baseFeePerGas: bigint[];
  gasUsedRatio: number[];
  reward: bigint[][]; // Priority fee percentiles
  oldestBlock: number;
}

export class DynamicGasManager {
  private provider: ethers.JsonRpcProvider;
  private gasHistory: GasDataPoint[] = [];
  private maxHistorySize = 200;
  private ewmaBaseFee: bigint = 0n;
  private ewmaAlpha = 0.1; // EWMA smoothing factor (lower = smoother)
  private feeHistoryCache: FeeHistoryData | null = null;
  private feeHistoryCacheTime = 0;
  private feeHistoryCacheTTL = 4000; // 4 seconds (2 Base blocks)
  private spikeThreshold = 2.0; // 200% of EWMA = spike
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
   * Initialize with eth_feeHistory for production-grade base fee and priority fee data
   * Uses 20-block lookback with 25th, 50th, 75th percentile priority fees
   */
  async initialize(): Promise<void> {
    try {
      // Primary: Use eth_feeHistory for accurate data (block count, percentiles, newest block)
      const feeHistory = await this.fetchFeeHistory(20, [25, 50, 75]);
      
      if (feeHistory && feeHistory.baseFeePerGas.length > 0) {
        // Populate gas history from fee history data
        const oldestBlock = feeHistory.oldestBlock;
        for (let i = 0; i < feeHistory.baseFeePerGas.length; i++) {
          this.gasHistory.push({
            blockNumber: oldestBlock + i,
            baseFee: feeHistory.baseFeePerGas[i],
            timestamp: Math.floor(Date.now() / 1000) - (feeHistory.baseFeePerGas.length - i) * 2,
          });
        }

        // Initialize EWMA with the average of historical base fees
        this.ewmaBaseFee = this.gasHistory.reduce((sum, dp) => sum + dp.baseFee, 0n) 
          / BigInt(this.gasHistory.length);
        
        console.log(`✅ Gas manager initialized via eth_feeHistory: ${this.gasHistory.length} blocks, EWMA: ${ethers.formatUnits(this.ewmaBaseFee, "gwei")} gwei`);
        return;
      }
    } catch (e) {
      console.warn("⚠️ eth_feeHistory unavailable, falling back to block scanning:", e);
    }

    // Fallback: Fetch individual blocks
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

    if (this.gasHistory.length > 0) {
      this.ewmaBaseFee = this.gasHistory[this.gasHistory.length - 1].baseFee;
    }
    
    console.log(`✅ Gas manager initialized with ${this.gasHistory.length} blocks of history`);
  }

  /**
   * Fetch fee history from RPC using eth_feeHistory
   * Returns base fees and priority fee percentiles for recent blocks
   */
  private async fetchFeeHistory(
    blockCount: number,
    rewardPercentiles: number[]
  ): Promise<FeeHistoryData | null> {
    // Return cached data if fresh
    if (this.feeHistoryCache && Date.now() - this.feeHistoryCacheTime < this.feeHistoryCacheTTL) {
      return this.feeHistoryCache;
    }

    try {
      const result = await this.provider.send("eth_feeHistory", [
        `0x${blockCount.toString(16)}`,
        "latest",
        rewardPercentiles,
      ]);

      const feeHistory: FeeHistoryData = {
        baseFeePerGas: result.baseFeePerGas.map((f: string) => BigInt(f)),
        gasUsedRatio: result.gasUsedRatio.map((r: number | string) => Number(r)),
        reward: (result.reward || []).map((block: string[]) => 
          block.map((r: string) => BigInt(r))
        ),
        oldestBlock: Number(result.oldestBlock),
      };

      // Cache the result
      this.feeHistoryCache = feeHistory;
      this.feeHistoryCacheTime = Date.now();
      return feeHistory;
    } catch (error) {
      return null;
    }
  }

  /**
   * Get gas recommendation using eth_feeHistory percentile data
   * Uses percentile-based priority fees instead of simple multipliers
   */
  async getGasRecommendation(urgency: GasUrgency): Promise<GasRecommendation> {
    // Get fresh fee history with percentile data
    const feeHistory = await this.fetchFeeHistory(10, [10, 25, 50, 75, 90]);
    
    // Get current block's base fee
    const latestBlock = await this.provider.getBlock("latest");
    const currentBaseFee = latestBlock?.baseFeePerGas || 0n;
    
    // Predict next base fee using EWMA
    const predictedBaseFee = this.predictNextBaseFee(currentBaseFee);
    
    // Calculate max fee: predicted base fee * urgency multiplier
    // Use BigInt-safe multiplication (multiply by 100, then divide by 100)
    const baseFeeMultiplierBps = BigInt(Math.floor(this.baseFeeMultipliers[urgency] * 10000));
    const maxFeePerGas = (predictedBaseFee * baseFeeMultiplierBps) / 10000n;
    
    // Calculate priority fee from percentile data (production-grade)
    let maxPriorityFeePerGas: bigint;
    
    if (feeHistory && feeHistory.reward.length > 0) {
      // Use percentile-based priority fee from eth_feeHistory
      // [10th, 25th, 50th, 75th, 90th] percentiles
      maxPriorityFeePerGas = this.getPriorityFeeFromPercentile(feeHistory, urgency);
    } else {
      // Fallback: use provider's suggestion with urgency multiplier
      const feeData = await this.provider.getFeeData();
      const basePriorityFee = feeData.maxPriorityFeePerGas || ethers.parseUnits("0.001", "gwei");
      const urgencyMultiplierBps = BigInt(Math.floor(this.urgencyMultipliers[urgency] * 10000));
      const congestionBps = BigInt(Math.floor(this.getCongestionMultiplier() * 10000));
      maxPriorityFeePerGas = (basePriorityFee * urgencyMultiplierBps * congestionBps) / (10000n * 10000n);
    }

    // Ensure maxFeePerGas covers baseFee + priorityFee
    const adjustedMaxFee = maxFeePerGas > predictedBaseFee + maxPriorityFeePerGas
      ? maxFeePerGas
      : predictedBaseFee + maxPriorityFeePerGas;

    // Estimate wait time
    const { waitBlocks, waitSeconds, confidence } = this.estimateWaitTime(
      adjustedMaxFee,
      maxPriorityFeePerGas,
      urgency
    );

    return {
      maxFeePerGas: adjustedMaxFee,
      maxPriorityFeePerGas,
      estimatedWaitBlocks: waitBlocks,
      estimatedWaitSeconds: waitSeconds,
      confidence,
    };
  }

  /**
   * Extract priority fee from eth_feeHistory percentile data
   * Maps urgency to appropriate percentile tier
   */
  private getPriorityFeeFromPercentile(
    feeHistory: FeeHistoryData,
    urgency: GasUrgency
  ): bigint {
    // Percentile indices: [0]=10th, [1]=25th, [2]=50th, [3]=75th, [4]=90th
    const percentileIndex: Record<GasUrgency, number> = {
      [GasUrgency.LOW]: 0,      // 10th percentile
      [GasUrgency.MEDIUM]: 2,   // 50th percentile (median)
      [GasUrgency.HIGH]: 3,     // 75th percentile
      [GasUrgency.URGENT]: 4,   // 90th percentile
    };

    const idx = percentileIndex[urgency];
    
    // Get priority fees for the selected percentile across recent blocks
    const fees: bigint[] = [];
    for (const blockReward of feeHistory.reward) {
      if (blockReward[idx] !== undefined) {
        fees.push(blockReward[idx]);
      }
    }

    if (fees.length === 0) return ethers.parseUnits("0.001", "gwei");

    // Use the median of recent percentile values for stability
    fees.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const medianFee = fees[Math.floor(fees.length / 2)];

    // Ensure minimum priority fee (Base chain has very low priority fees)
    const minPriorityFee = ethers.parseUnits("0.001", "gwei");
    return medianFee > minPriorityFee ? medianFee : minPriorityFee;
  }

  /**
   * Get optimal gas for arbitrage with dynamic urgency selection
   * Evaluates profit-to-gas ratio, gas trends, and competition to select urgency
   */
  async getArbitrageGas(
    expectedProfitWei: bigint,
    gasLimit: bigint
  ): Promise<GasRecommendation & { worthExecuting: boolean; urgencyUsed: GasUrgency }> {
    // Detect gas spikes - pause execution during spikes unless very profitable
    const isSpike = this.detectGasSpike();
    
    // Calculate gas costs for each urgency level
    const urgencyLevels = [GasUrgency.LOW, GasUrgency.MEDIUM, GasUrgency.HIGH, GasUrgency.URGENT];
    const recommendations: Map<GasUrgency, GasRecommendation> = new Map();
    
    for (const urgency of urgencyLevels) {
      recommendations.set(urgency, await this.getGasRecommendation(urgency));
    }

    // Find optimal urgency: maximize (netProfit) while meeting minimum profitability
    let bestUrgency = GasUrgency.MEDIUM;
    let bestNetProfit = -1n;

    for (const [urgency, rec] of recommendations) {
      const gasCost = rec.maxFeePerGas * gasLimit;
      const netProfit = expectedProfitWei - gasCost;
      
      if (netProfit <= 0n) continue;
      
      // During gas spike, only execute with LOW urgency or very high profit
      if (isSpike && urgency !== GasUrgency.LOW && netProfit < gasCost * 5n) {
        continue;
      }

      // For URGENT: only use if profit justifies the premium (>5x gas cost)
      if (urgency === GasUrgency.URGENT && netProfit < gasCost * 5n) continue;
      
      // For HIGH: use if profit is significant (>3x gas cost) to beat competition
      if (urgency === GasUrgency.HIGH && netProfit < gasCost * 3n) continue;
      
      // For MEDIUM: use as default if profitable
      // For LOW: use for marginal profits
      
      // Select urgency that maximizes net profit
      // For equal profits, prefer higher urgency (faster inclusion = less competition risk)
      if (netProfit > bestNetProfit || 
          (netProfit === bestNetProfit && urgencyLevels.indexOf(urgency) > urgencyLevels.indexOf(bestUrgency))) {
        bestNetProfit = netProfit;
        bestUrgency = urgency;
      }
    }

    const recommendation = recommendations.get(bestUrgency)!;
    const gasCost = recommendation.maxFeePerGas * gasLimit;
    const worthExecuting = expectedProfitWei > gasCost;

    return {
      ...recommendation,
      worthExecuting,
      urgencyUsed: bestUrgency,
    };
  }

  /**
   * Predict next base fee using EWMA (Exponential Weighted Moving Average)
   * More accurate than simple averaging - tracks trends with configurable smoothing
   * Combined with EIP-1559 elasticity model for block-level prediction
   */
  private predictNextBaseFee(currentBaseFee: bigint): bigint {
    if (this.gasHistory.length < 2) {
      this.ewmaBaseFee = currentBaseFee;
      return currentBaseFee;
    }

    // Update EWMA: newEWMA = alpha * currentValue + (1 - alpha) * previousEWMA
    // Using BigInt-safe math: multiply by 10000 for precision
    const alphaBps = BigInt(Math.floor(this.ewmaAlpha * 10000));
    const oneMinusAlphaBps = 10000n - alphaBps;
    
    this.ewmaBaseFee = (currentBaseFee * alphaBps + this.ewmaBaseFee * oneMinusAlphaBps) / 10000n;
    
    // EIP-1559 block-level prediction based on gas utilization
    // Fetch the most recent gas used ratio to predict next block's base fee change
    if (this.feeHistoryCache && this.feeHistoryCache.gasUsedRatio.length > 0) {
      const lastGasRatio = this.feeHistoryCache.gasUsedRatio[this.feeHistoryCache.gasUsedRatio.length - 1];
      
      // EIP-1559 formula: base fee changes by up to 12.5% based on gas utilization
      // If block is > 50% full, base fee increases; if < 50%, it decreases
      const targetUtilization = 0.5;
      const deviation = lastGasRatio - targetUtilization;
      
      // Max change: 12.5% (1/8) per block
      const maxChangeBps = 1250n; // 12.5% in basis points
      const changeBps = BigInt(Math.floor(deviation * 2 * Number(maxChangeBps)));
      
      // Apply EIP-1559 change to EWMA for prediction
      const predicted = this.ewmaBaseFee + (this.ewmaBaseFee * changeBps) / 10000n;
      
      // Ensure non-negative
      return predicted > 0n ? predicted : this.ewmaBaseFee;
    }

    return this.ewmaBaseFee;
  }

  /**
   * Detect gas price spikes using EWMA deviation
   * Returns true if current gas is significantly above the trend
   */
  detectGasSpike(): boolean {
    if (this.gasHistory.length < 10 || this.ewmaBaseFee === 0n) return false;
    
    const latestFee = this.gasHistory[this.gasHistory.length - 1].baseFee;
    const ratio = Number(latestFee * 10000n / this.ewmaBaseFee) / 10000;
    
    return ratio > this.spikeThreshold;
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
   * Get comprehensive gas statistics including EWMA and spike detection
   */
  getStats(): {
    historySize: number;
    avgBaseFee: string;
    minBaseFee: string;
    maxBaseFee: string;
    ewmaBaseFee: string;
    congestionLevel: string;
    isSpike: boolean;
  } {
    if (this.gasHistory.length === 0) {
      return {
        historySize: 0,
        avgBaseFee: "0",
        minBaseFee: "0",
        maxBaseFee: "0",
        ewmaBaseFee: "0",
        congestionLevel: "unknown",
        isSpike: false,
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
      ewmaBaseFee: ethers.formatUnits(this.ewmaBaseFee, "gwei"),
      congestionLevel,
      isSpike: this.detectGasSpike(),
    };
  }
}

// Export singleton
export const dynamicGasManager = DynamicGasManager.getInstance();
