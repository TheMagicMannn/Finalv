// ========================================
// TRANSACTION SIMULATOR - PHASE 2 IMPLEMENTATION
// Simulates transactions before execution using eth_call
// ========================================

import { ethers } from "ethers";
import { RPC_URLS, CONTRACT_ADDRESS } from "../config/constants";
import { SwapStep, SimulationResult, ArbitrageOpportunity, DEXType } from "../types";
import { priceOracle } from "./priceOracle";

// Flash Loan Contract ABI (minimal for simulation) - matches Arbitrage.sol
const FLASH_LOAN_ABI = [
  "function executeArbitrage(address asset, uint256 amount, bytes calldata params) external",
  "function simulateArbitrage(address asset, uint256 amount, bytes calldata params) external view returns (bool success, uint256 profit, string memory reason)",
];

export class TransactionSimulator {
  private provider: ethers.JsonRpcProvider;
  private contractAddress: string;
  private static instance: TransactionSimulator;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.contractAddress = CONTRACT_ADDRESS;
  }

  public static getInstance(): TransactionSimulator {
    if (!TransactionSimulator.instance) {
      TransactionSimulator.instance = new TransactionSimulator();
    }
    return TransactionSimulator.instance;
  }

  /**
   * Set the contract address for simulation
   */
  setContractAddress(address: string): void {
    this.contractAddress = address;
  }

  /**
   * Simulate an arbitrage opportunity using eth_call
   * PHASE 2: Transaction simulation before execution
   */
  async simulateArbitrage(
    opportunity: ArbitrageOpportunity
  ): Promise<SimulationResult> {
    if (!this.contractAddress) {
      return {
        success: false,
        gasUsed: 0n,
        profit: 0n,
        revertReason: "Contract address not configured",
      };
    }

    try {
      // Encode the arbitrage parameters
      const params = this.encodeArbitrageParams(opportunity);
      
      // Create contract interface
      const contract = new ethers.Contract(
        this.contractAddress,
        FLASH_LOAN_ABI,
        this.provider
      );

      // Perform static call simulation
      const result = await contract.simulateArbitrage.staticCall(
        opportunity.inputToken.address,
        opportunity.inputAmount,
        params
      );

      return {
        success: result.success,
        profit: result.profit,
        gasUsed: 0n, // Will be estimated separately
        revertReason: result.success ? undefined : result.reason,
      };
    } catch (error: any) {
      return this.parseSimulationError(error);
    }
  }

  /**
   * Simulate using raw eth_call for more control
   */
  async simulateRawCall(
    to: string,
    data: string,
    from?: string,
    value?: bigint
  ): Promise<SimulationResult> {
    try {
      const result = await this.provider.call({
        to,
        data,
        from: from || ethers.ZeroAddress,
        value: value || 0n,
      });

      // Estimate gas for the same call
      const gasEstimate = await this.provider.estimateGas({
        to,
        data,
        from: from || ethers.ZeroAddress,
        value: value || 0n,
      });

      return {
        success: true,
        returnData: result,
        gasUsed: gasEstimate,
        profit: this.decodeProfit(result),
      };
    } catch (error: any) {
      return this.parseSimulationError(error);
    }
  }

  /**
   * Simulate a swap path step by step
   */
  async simulateSwapPath(
    steps: SwapStep[],
    fromAddress: string
  ): Promise<{
    success: boolean;
    stepResults: SimulationResult[];
    totalGas: bigint;
    finalAmount: bigint;
    failedAt?: number;
  }> {
    const stepResults: SimulationResult[] = [];
    let totalGas = 0n;
    let currentAmount = steps[0]?.amountIn || 0n;
    let failedAt: number | undefined;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const result = await this.simulateSwapStep(step, fromAddress);
      stepResults.push(result);

      if (!result.success) {
        failedAt = i;
        break;
      }

      totalGas += result.gasUsed;
      currentAmount = result.profit; // For swaps, profit field holds output amount
    }

    return {
      success: failedAt === undefined,
      stepResults,
      totalGas,
      finalAmount: currentAmount,
      failedAt,
    };
  }

  /**
   * Simulate a single swap step
   */
  private async simulateSwapStep(
    step: SwapStep,
    fromAddress: string
  ): Promise<SimulationResult> {
    const routerAddress = this.getRouterForDex(step.dexType);
    if (!routerAddress) {
      return {
        success: false,
        gasUsed: 0n,
        profit: 0n,
        revertReason: `No router for DEX type ${DEXType[step.dexType]}`,
      };
    }

    const swapData = this.encodeSwapCall(step);
    
    return this.simulateRawCall(routerAddress, swapData, fromAddress);
  }

  /**
   * Encode swap call data based on DEX type
   */
  private encodeSwapCall(step: SwapStep): string {
    const iface = new ethers.Interface([
      "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external returns (uint256[] memory amounts)",
      "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMin, uint160 sqrtPriceLimitX96)) external returns (uint256 amountOut)",
    ]);

    const deadline = Math.floor(Date.now() / 1000) + 300; // 5 minutes

    switch (step.dexType) {
      case DEXType.UniswapV2:
      case DEXType.AerodromeV2:
      case DEXType.BaseSwap:
      case DEXType.Hydrex:
        return iface.encodeFunctionData("swapExactTokensForTokens", [
          step.amountIn,
          step.amountOut * 95n / 100n, // 5% slippage tolerance
          [step.tokenIn.address, step.tokenOut.address],
          this.contractAddress || ethers.ZeroAddress,
          deadline,
        ]);

      case DEXType.UniswapV3:
      case DEXType.SushiSwapV3:
      case DEXType.PancakeSwapV3:
      case DEXType.AerodromeV3:
        return iface.encodeFunctionData("exactInputSingle", [{
          tokenIn: step.tokenIn.address,
          tokenOut: step.tokenOut.address,
          fee: step.pool.feeTier || 3000,
          recipient: this.contractAddress || ethers.ZeroAddress,
          deadline,
          amountIn: step.amountIn,
          amountOutMin: step.amountOut * 95n / 100n,
          sqrtPriceLimitX96: 0n,
        }]);

      default:
        // Fallback to V2 style
        return iface.encodeFunctionData("swapExactTokensForTokens", [
          step.amountIn,
          step.amountOut * 95n / 100n,
          [step.tokenIn.address, step.tokenOut.address],
          this.contractAddress || ethers.ZeroAddress,
          deadline,
        ]);
    }
  }

  /**
   * Get router address for DEX type
   */
  private getRouterForDex(dexType: DEXType): string | null {
    // Import from constants
    const { DEX_ROUTERS } = require("../config/constants");
    
    const routerMap: { [key in DEXType]?: string } = {
      [DEXType.UniswapV2]: DEX_ROUTERS.uniswapV2,
      [DEXType.UniswapV3]: DEX_ROUTERS.uniswapV3,
      [DEXType.UniswapV4]: DEX_ROUTERS.uniswapV4,
      [DEXType.SushiSwapV3]: DEX_ROUTERS.sushiSwapV3,
      [DEXType.PancakeSwapV3]: DEX_ROUTERS.pancakeSwapV3,
      [DEXType.AerodromeV2]: DEX_ROUTERS.aerodromeV2,
      [DEXType.AerodromeV3]: DEX_ROUTERS.aerodromeV3,
      [DEXType.Curve]: DEX_ROUTERS.curve,
      [DEXType.BaseSwap]: DEX_ROUTERS.baseSwap,
    };

    return routerMap[dexType] || null;
  }

  /**
   * Encode arbitrage parameters for the flash loan contract
   */
  private encodeArbitrageParams(opportunity: ArbitrageOpportunity): string {
    const abiCoder = new ethers.AbiCoder();
    
    // Encode swap steps
    const swapData = opportunity.path.map(step => ({
      pool: step.pool.address,
      tokenIn: step.tokenIn.address,
      tokenOut: step.tokenOut.address,
      amountIn: step.amountIn,
      minAmountOut: step.amountOut * 95n / 100n,
      dexType: step.dexType,
    }));

    return abiCoder.encode(
      ["tuple(address pool, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint8 dexType)[]"],
      [swapData]
    );
  }

  /**
   * Parse simulation error to extract revert reason
   */
  private parseSimulationError(error: any): SimulationResult {
    let revertReason = "Unknown error";

    if (error.reason) {
      revertReason = error.reason;
    } else if (error.data) {
      // Try to decode error data
      try {
        const iface = new ethers.Interface([
          "error Error(string)",
          "error Panic(uint256)",
        ]);
        const decoded = iface.parseError(error.data);
        if (decoded) {
          revertReason = decoded.args[0].toString();
        }
      } catch {
        revertReason = `Revert: ${error.data}`;
      }
    } else if (error.message) {
      revertReason = error.message;
    }

    return {
      success: false,
      gasUsed: 0n,
      profit: 0n,
      revertReason,
    };
  }

  /**
   * Decode profit from return data
   */
  private decodeProfit(data: string): bigint {
    try {
      const abiCoder = new ethers.AbiCoder();
      const decoded = abiCoder.decode(["uint256"], data);
      return decoded[0];
    } catch {
      return 0n;
    }
  }

  /**
   * Validate opportunity is still profitable after simulation
   */
  async validateProfitability(
    opportunity: ArbitrageOpportunity,
    minProfitUSD: number
  ): Promise<{
    isValid: boolean;
    simulatedProfit: bigint;
    simulatedProfitUSD: number;
    reason?: string;
  }> {
    const simulation = await this.simulateArbitrage(opportunity);

    if (!simulation.success) {
      return {
        isValid: false,
        simulatedProfit: 0n,
        simulatedProfitUSD: 0,
        reason: simulation.revertReason,
      };
    }

    const profitUSD = await priceOracle.toUSD(
      opportunity.inputToken.symbol,
      simulation.profit,
      opportunity.inputToken.decimals
    );

    return {
      isValid: profitUSD >= minProfitUSD,
      simulatedProfit: simulation.profit,
      simulatedProfitUSD: profitUSD,
      reason: profitUSD < minProfitUSD 
        ? `Simulated profit $${profitUSD.toFixed(2)} below minimum $${minProfitUSD}`
        : undefined,
    };
  }
}

// Export singleton
export const transactionSimulator = TransactionSimulator.getInstance();
