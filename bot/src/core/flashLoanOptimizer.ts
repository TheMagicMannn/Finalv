// ========================================
// FLASH LOAN OPTIMIZER - PHASE 1 & 2 UPDATED
// Binary search loan size optimization with real gas estimation
// ========================================

import { ethers } from "ethers";
import { Pool, SwapStep, ArbitrageOpportunity, Token } from "../types";
import { AAVE_V3, PROFIT_CONFIG, TOKENS } from "../config/constants";
import { priceOracle } from "../utils/priceOracle";
import { gasEstimator } from "../utils/gasEstimator";
import { slippageProtector } from "../utils/slippageProtector";
import { ArbitragePathGenerator } from "./arbitragePathGenerator";

// Aave V3 Flash Loan fee (0.09%)
const FLASH_LOAN_FEE_BPS = 9;

export class FlashLoanOptimizer {
  private pathGenerator: ArbitragePathGenerator;

  constructor(pathGenerator: ArbitragePathGenerator) {
    this.pathGenerator = pathGenerator;
  }

  /**
   * Find optimal flash loan amount using ternary search
   * PHASE 1: Uses real price oracle for USD calculations
   * PHASE 2: Integrated gas estimation and slippage
   */
  async findOptimalLoanAmount(
    path: SwapStep[],
    maxLoanAmount: bigint,
    borrowToken: Token
  ): Promise<{
    optimalAmount: bigint;
    expectedProfit: bigint;
    expectedProfitUSD: number;
    netProfitUSD: number;
    gasCostUSD: number;
    flashLoanFee: bigint;
    slippageImpact: number;
  }> {
    // Use ternary search to find optimal loan amount
    let low = maxLoanAmount / 100n; // Start at 1% of max
    let high = maxLoanAmount;
    
    const iterations = 50; // Precision iterations

    for (let i = 0; i < iterations; i++) {
      const mid1 = low + (high - low) / 3n;
      const mid2 = high - (high - low) / 3n;

      const profit1 = await this.calculateProfit(path, mid1, borrowToken);
      const profit2 = await this.calculateProfit(path, mid2, borrowToken);

      if (profit1.netProfitUSD < profit2.netProfitUSD) {
        low = mid1;
      } else {
        high = mid2;
      }
    }

    const optimalAmount = (low + high) / 2n;
    const result = await this.calculateProfit(path, optimalAmount, borrowToken);

    return {
      optimalAmount,
      ...result,
    };
  }

  /**
   * Calculate profit for a given loan amount
   * PHASE 1: Real ETH price from Chainlink
   * PHASE 2: Dynamic gas estimation and slippage
   */
  private async calculateProfit(
    path: SwapStep[],
    loanAmount: bigint,
    borrowToken: Token
  ): Promise<{
    expectedProfit: bigint;
    expectedProfitUSD: number;
    netProfitUSD: number;
    gasCostUSD: number;
    flashLoanFee: bigint;
    slippageImpact: number;
  }> {
    // Calculate flash loan fee
    const flashLoanFee = (loanAmount * BigInt(FLASH_LOAN_FEE_BPS)) / 10000n;
    const totalDebt = loanAmount + flashLoanFee;

    // Simulate swaps through the path
    let currentAmount = loanAmount;
    const adjustedPath: SwapStep[] = [];

    for (const step of path) {
      // Scale amounts proportionally
      const scaleFactor = Number(loanAmount) / Number(step.amountIn);
      const scaledAmountIn = BigInt(Math.floor(Number(step.amountIn) * scaleFactor));
      const scaledAmountOut = BigInt(Math.floor(Number(step.amountOut) * scaleFactor));

      adjustedPath.push({
        ...step,
        amountIn: currentAmount,
        amountOut: (currentAmount * scaledAmountOut) / scaledAmountIn,
      });

      currentAmount = adjustedPath[adjustedPath.length - 1].amountOut;
    }

    // Calculate slippage impact
    const slippageValidation = slippageProtector.validatePathSlippage(adjustedPath);
    const slippageImpact = slippageValidation.totalSlippage;

    // Apply slippage to final amount
    const slippageMultiplier = 1 - slippageImpact / 100;
    const finalAmountAfterSlippage = BigInt(
      Math.floor(Number(currentAmount) * slippageMultiplier)
    );

    // Calculate raw profit
    const rawProfit = finalAmountAfterSlippage > totalDebt 
      ? finalAmountAfterSlippage - totalDebt 
      : 0n;

    // PHASE 1: Convert to USD using real price oracle
    const expectedProfitUSD = await priceOracle.toUSD(
      borrowToken.symbol,
      rawProfit,
      borrowToken.decimals
    );

    // PHASE 2: Estimate gas cost using dynamic estimation
    const gasEstimate = await gasEstimator.estimateArbitrageGas(
      adjustedPath,
      ethers.ZeroAddress, // Will be replaced with actual wallet
      true // Include flash loan overhead
    );

    const gasCostUSD = gasEstimate.estimatedCostUSD;
    const netProfitUSD = expectedProfitUSD - gasCostUSD;

    return {
      expectedProfit: rawProfit,
      expectedProfitUSD,
      netProfitUSD,
      gasCostUSD,
      flashLoanFee,
      slippageImpact,
    };
  }

  /**
   * Create full arbitrage opportunity from optimized loan
   */
  async createOpportunity(
    path: SwapStep[],
    borrowToken: Token,
    maxLoanAmount: bigint
  ): Promise<ArbitrageOpportunity | null> {
    const optimization = await this.findOptimalLoanAmount(path, maxLoanAmount, borrowToken);

    // Check if profitable after all costs
    if (optimization.netProfitUSD < PROFIT_CONFIG.minProfitUSD) {
      return null;
    }

    // Check profit percentage
    const profitPercent = (optimization.expectedProfitUSD / 
      await priceOracle.toUSD(borrowToken.symbol, optimization.optimalAmount, borrowToken.decimals)) * 100;

    if (profitPercent < PROFIT_CONFIG.minProfitPercent) {
      return null;
    }

    // Scale path to optimal amount
    const scaledPath = this.scalePath(path, optimization.optimalAmount);

    // Get gas estimate
    const gasEstimate = await gasEstimator.estimateArbitrageGas(
      scaledPath,
      ethers.ZeroAddress,
      true
    );

    return {
      id: this.generateOpportunityId(),
      path: scaledPath,
      inputToken: borrowToken,
      inputAmount: optimization.optimalAmount,
      expectedOutput: optimization.optimalAmount + optimization.expectedProfit,
      expectedProfit: optimization.expectedProfit,
      expectedProfitUSD: optimization.expectedProfitUSD,
      profitPercent,
      gasEstimate: gasEstimate.gasLimit,
      gasCostUSD: optimization.gasCostUSD,
      netProfitUSD: optimization.netProfitUSD,
      timestamp: Date.now(),
      confidence: gasEstimate.confidence,
      slippageImpact: optimization.slippageImpact,
    };
  }

  /**
   * Scale swap path to a specific input amount
   */
  private scalePath(path: SwapStep[], targetInput: bigint): SwapStep[] {
    if (path.length === 0) return [];

    const scaleFactor = Number(targetInput) / Number(path[0].amountIn);
    let currentAmount = targetInput;

    return path.map(step => {
      const scaledAmountIn = currentAmount;
      const scaledAmountOut = BigInt(Math.floor(Number(step.amountOut) * scaleFactor));
      
      currentAmount = scaledAmountOut;

      return {
        ...step,
        amountIn: scaledAmountIn,
        amountOut: scaledAmountOut,
      };
    });
  }

  /**
   * Get maximum borrowable amount for a token from Aave
   */
  async getMaxBorrowableAmount(token: Token): Promise<bigint> {
    // In production, this would query Aave's available liquidity
    // For now, return conservative estimates based on token type
    const maxAmounts: { [symbol: string]: bigint } = {
      WETH: ethers.parseEther("1000"),
      USDC: ethers.parseUnits("1000000", 6),
      USDbC: ethers.parseUnits("500000", 6),
      DAI: ethers.parseEther("500000"),
      cbETH: ethers.parseEther("500"),
      cbBTC: ethers.parseUnits("50", 8),
      wstETH: ethers.parseEther("500"),
    };

    return maxAmounts[token.symbol] || ethers.parseEther("100");
  }

  /**
   * Generate unique opportunity ID
   */
  private generateOpportunityId(): string {
    return `arb_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  }

  /**
   * Filter opportunities by profitability threshold
   */
  filterProfitableOpportunities(
    opportunities: ArbitrageOpportunity[]
  ): ArbitrageOpportunity[] {
    return opportunities.filter(opp => 
      opp.netProfitUSD >= PROFIT_CONFIG.minProfitUSD &&
      opp.profitPercent >= PROFIT_CONFIG.minProfitPercent &&
      opp.slippageImpact < 2.0 // Max 2% slippage
    );
  }
}
