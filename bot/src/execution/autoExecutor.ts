// ========================================
// AUTO EXECUTOR - PHASE 4
// Safe automatic trade execution with circuit breaker
// ========================================

import { ethers } from "ethers";
import { ArbitrageOpportunity, ExecutionResult } from "../types";
import { RPC_URLS, CONTRACT_ADDRESS, PROFIT_CONFIG } from "../config/constants";
import { flashbotsSubmitter } from "./flashbots";
import { nonceManager } from "./nonceManager";
import { dynamicGasManager, GasUrgency } from "./dynamicGas";
import { profitManager } from "./profitManager";
import { transactionSimulator } from "../utils/transactionSimulator";
import { slippageProtector } from "../utils/slippageProtector";
import { priceOracle } from "../utils/priceOracle";

// Executor configuration
interface ExecutorConfig {
  enabled: boolean;
  maxConcurrentTxs: number;
  minProfitUSD: number;
  maxSlippagePercent: number;
  useFlashbots: boolean;
  defaultUrgency: GasUrgency;
  circuitBreakerThreshold: number;  // Consecutive failures to trigger
  circuitBreakerCooldownMs: number; // Cooldown after trigger
  simulateBeforeExecute: boolean;
  dryRunMode: boolean;              // Log but don't execute
}

// Execution statistics
interface ExecutionStats {
  totalAttempts: number;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  totalProfitUSD: number;
  totalGasSpentUSD: number;
  avgExecutionTimeMs: number;
  circuitBreakerTriggered: boolean;
  lastExecutionTime: number;
}

// Execution queue item
interface QueuedExecution {
  opportunity: ArbitrageOpportunity;
  priority: number;
  timestamp: number;
  retryCount: number;
}

// Flash loan contract ABI - includes events for profit extraction
const FLASH_LOAN_ABI = [
  "function executeArbitrage(address token, uint256 amount, bytes calldata params) external returns (uint256)",
  "function simulateArbitrage(address token, uint256 amount, bytes calldata params) external view returns (uint256, uint256, uint256)",
  "event ArbitrageExecuted(address indexed token, uint256 loanAmount, uint256 profit, uint256 gasCost)",
  "event ProfitWithdrawn(address indexed token, uint256 amount)",
];

// Per-opportunity execution lock to prevent double-execution
const executingOpportunities: Set<string> = new Set();
// Execution timeout (ms)
const EXECUTION_TIMEOUT_MS = 45_000;

export class AutoExecutor {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private contract: ethers.Contract | null = null;
  private config: ExecutorConfig;
  private stats: ExecutionStats;
  private executionQueue: QueuedExecution[] = [];
  private isProcessing = false;
  private circuitBreakerUntil = 0;
  private static instance: AutoExecutor;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.config = {
      enabled: false,
      maxConcurrentTxs: 1,
      minProfitUSD: PROFIT_CONFIG.minProfitUSD,
      maxSlippagePercent: 2.0,
      useFlashbots: true,
      defaultUrgency: GasUrgency.HIGH,
      circuitBreakerThreshold: 5,
      circuitBreakerCooldownMs: 5 * 60 * 1000, // 5 minutes
      simulateBeforeExecute: true,
      dryRunMode: false,
    };
    this.stats = this.createEmptyStats();
  }

  public static getInstance(): AutoExecutor {
    if (!AutoExecutor.instance) {
      AutoExecutor.instance = new AutoExecutor();
    }
    return AutoExecutor.instance;
  }

  /**
   * Initialize auto executor
   */
  async initialize(
    wallet: ethers.Wallet,
    config?: Partial<ExecutorConfig>
  ): Promise<void> {
    this.wallet = wallet;
    
    if (config) {
      this.config = { ...this.config, ...config };
    }

    // Initialize contract
    if (CONTRACT_ADDRESS) {
      this.contract = new ethers.Contract(
        CONTRACT_ADDRESS,
        FLASH_LOAN_ABI,
        wallet
      );
    }

    // Initialize dependent services
    await nonceManager.initialize(wallet);
    await dynamicGasManager.initialize();
    
    if (this.config.useFlashbots) {
      await flashbotsSubmitter.initialize(wallet.privateKey);
    }

    await profitManager.initialize(wallet);

    console.log(`✓ Auto executor initialized`);
    console.log(`  Enabled: ${this.config.enabled}`);
    console.log(`  Flashbots: ${this.config.useFlashbots}`);
    console.log(`  Min profit: $${this.config.minProfitUSD}`);
    console.log(`  Dry run: ${this.config.dryRunMode}`);
  }

  /**
   * Configure executor
   */
  configure(config: Partial<ExecutorConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /**
   * Enable/disable executor
   */
  setEnabled(enabled: boolean): void {
    this.config.enabled = enabled;
    console.log(`Auto executor ${enabled ? "enabled" : "disabled"}`);
  }

  /**
   * Queue opportunity for execution
   */
  queueExecution(opportunity: ArbitrageOpportunity): void {
    // Check if circuit breaker is active
    if (this.isCircuitBreakerActive()) {
      console.log("⚠️ Circuit breaker active, skipping execution");
      return;
    }

    // Check if already queued
    const existing = this.executionQueue.find(q => q.opportunity.id === opportunity.id);
    if (existing) return;

    // Calculate priority based on profit
    const priority = opportunity.netProfitUSD;

    this.executionQueue.push({
      opportunity,
      priority,
      timestamp: Date.now(),
      retryCount: 0,
    });

    // Sort by priority (highest first)
    this.executionQueue.sort((a, b) => b.priority - a.priority);

    // Start processing if not already
    if (!this.isProcessing) {
      this.processQueue();
    }
  }

  /**
   * Execute opportunity immediately
   */
  async execute(
    opportunity: ArbitrageOpportunity,
    urgency?: GasUrgency
  ): Promise<ExecutionResult> {
    if (!this.config.enabled && !this.config.dryRunMode) {
      return { success: false, error: "Executor not enabled" };
    }

    if (!this.wallet || !this.contract) {
      return { success: false, error: "Not initialized" };
    }

    // Check circuit breaker
    if (this.isCircuitBreakerActive()) {
      return { success: false, error: "Circuit breaker active" };
    }

    const startTime = Date.now();
    this.stats.totalAttempts++;

    try {
      // Step 1: Validate opportunity
      const validation = await this.validateOpportunity(opportunity);
      if (!validation.valid) {
        return { success: false, error: validation.reason };
      }

      // Step 2: Simulate if enabled
      if (this.config.simulateBeforeExecute) {
        const simulation = await transactionSimulator.validateProfitability(
          opportunity,
          this.config.minProfitUSD
        );
        
        if (!simulation.isValid) {
          return { success: false, error: `Simulation failed: ${simulation.reason}` };
        }
      }

      // Step 3: Get optimal gas settings
      const gasRecommendation = await dynamicGasManager.getArbitrageGas(
        opportunity.expectedProfit,
        opportunity.gasEstimate
      );

      if (!gasRecommendation.worthExecuting) {
        return { success: false, error: "Not profitable after gas costs" };
      }

      // Step 4: Dry run check
      if (this.config.dryRunMode) {
        console.log(`🔍 [DRY RUN] Would execute: ${opportunity.id}`);
        console.log(`   Profit: $${opportunity.netProfitUSD.toFixed(2)}`);
        console.log(`   Gas: ${ethers.formatUnits(gasRecommendation.maxFeePerGas, "gwei")} gwei`);
        return { success: true };
      }

      // Step 5: Get nonce
      const nonce = await nonceManager.getNextNonce();

      // Step 6: Build transaction
      const txData = await this.buildTransaction(opportunity, gasRecommendation, nonce);

      // Step 7: Sign transaction
      const signedTx = await this.wallet.signTransaction(txData);

      // Step 8: Submit transaction
      let txHash: string;
      
      if (this.config.useFlashbots && flashbotsSubmitter.isAvailable()) {
        const result = await flashbotsSubmitter.submitProtected(signedTx);
        if (!result.success) {
          throw new Error(result.error || "Flashbots submission failed");
        }
        txHash = result.txHash;
      } else {
        const tx = await this.provider.broadcastTransaction(signedTx);
        txHash = tx.hash;
      }

      // Register pending transaction
      nonceManager.registerPending(nonce, txHash, gasRecommendation.maxFeePerGas);

      // Step 9: Wait for confirmation
      console.log(`⏳ Waiting for confirmation: ${txHash}`);
      const receipt = await this.provider.waitForTransaction(txHash, 1, 60000);

      if (!receipt || receipt.status !== 1) {
        throw new Error("Transaction failed");
      }

      // Step 10: Record success
      const executionTime = Date.now() - startTime;
      this.recordSuccess(opportunity, receipt, executionTime);

      return {
        success: true,
        txHash,
        actualProfit: opportunity.expectedProfit,
        actualProfitUSD: opportunity.netProfitUSD,
        gasUsed: receipt.gasUsed,
        blockNumber: receipt.blockNumber,
      };
    } catch (error: any) {
      this.recordFailure(error.message);
      return { success: false, error: error.message };
    }
  }

  /**
   * Validate opportunity before execution
   */
  private async validateOpportunity(opportunity: ArbitrageOpportunity): Promise<{
    valid: boolean;
    reason?: string;
  }> {
    // Check minimum profit
    if (opportunity.netProfitUSD < this.config.minProfitUSD) {
      return { valid: false, reason: `Profit $${opportunity.netProfitUSD.toFixed(2)} below minimum` };
    }

    // Check slippage
    const slippageCheck = slippageProtector.validatePathSlippage(opportunity.path);
    if (!slippageCheck.isValid) {
      return { valid: false, reason: `Slippage ${slippageCheck.totalSlippage.toFixed(2)}% too high` };
    }

    if (slippageCheck.totalSlippage > this.config.maxSlippagePercent) {
      return { valid: false, reason: `Slippage exceeds max ${this.config.maxSlippagePercent}%` };
    }

    // Check gas price
    if (!(await dynamicGasManager.isGasPriceAcceptable())) {
      return { valid: false, reason: "Gas price too high" };
    }

    // Check opportunity age (max 30 seconds)
    const age = Date.now() - opportunity.timestamp;
    if (age > 30000) {
      return { valid: false, reason: "Opportunity too old" };
    }

    return { valid: true };
  }

  /**
   * Build transaction data
   */
  private async buildTransaction(
    opportunity: ArbitrageOpportunity,
    gasRecommendation: any,
    nonce: number
  ): Promise<ethers.TransactionRequest> {
    if (!this.contract) throw new Error("Contract not initialized");

    // Encode arbitrage parameters
    const params = this.encodeParams(opportunity);

    // Build transaction
    const populatedTx = await this.contract.executeArbitrage.populateTransaction(
      opportunity.inputToken.address,
      opportunity.inputAmount,
      params
    );

    return {
      ...populatedTx,
      nonce,
      maxFeePerGas: gasRecommendation.maxFeePerGas,
      maxPriorityFeePerGas: gasRecommendation.maxPriorityFeePerGas,
      gasLimit: opportunity.gasEstimate * 120n / 100n, // 20% buffer
      chainId: 8453, // Base
    };
  }

  /**
   * Encode arbitrage parameters
   */
  private encodeParams(opportunity: ArbitrageOpportunity): string {
    const abiCoder = new ethers.AbiCoder();
    
    const swapData = opportunity.path.map(step => ({
      pool: step.pool.address,
      tokenIn: step.tokenIn.address,
      tokenOut: step.tokenOut.address,
      amountIn: step.amountIn,
      minAmountOut: (step.amountOut * 95n) / 100n,
      dexType: step.dexType,
    }));

    return abiCoder.encode(
      ["tuple(address pool, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint8 dexType)[]"],
      [swapData]
    );
  }

  /**
   * Process execution queue
   */
  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    while (this.executionQueue.length > 0 && this.config.enabled) {
      const queued = this.executionQueue.shift();
      if (!queued) break;

      // Skip if opportunity too old
      if (Date.now() - queued.timestamp > 30000) {
        continue;
      }

      const result = await this.execute(queued.opportunity);

      if (!result.success && queued.retryCount < 2) {
        // Re-queue with lower priority
        queued.retryCount++;
        queued.priority *= 0.8;
        this.executionQueue.push(queued);
      }

      // Small delay between executions
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    this.isProcessing = false;
  }

  /**
   * Record successful execution
   */
  private recordSuccess(
    opportunity: ArbitrageOpportunity,
    receipt: ethers.TransactionReceipt,
    executionTimeMs: number
  ): void {
    this.stats.successCount++;
    this.stats.consecutiveFailures = 0;
    this.stats.totalProfitUSD += opportunity.netProfitUSD;
    this.stats.lastExecutionTime = Date.now();
    
    // Update average execution time
    const totalExecutions = this.stats.successCount + this.stats.failureCount;
    this.stats.avgExecutionTimeMs = 
      (this.stats.avgExecutionTimeMs * (totalExecutions - 1) + executionTimeMs) / totalExecutions;

    // Calculate gas cost
    const gasCostWei = receipt.gasUsed * receipt.gasPrice;
    priceOracle.getGasCostUSD(receipt.gasUsed, receipt.gasPrice).then(cost => {
      this.stats.totalGasSpentUSD += cost;
    });

    // Record profit
    profitManager.recordProfit(opportunity.netProfitUSD);

    console.log(`✅ Execution successful: +$${opportunity.netProfitUSD.toFixed(2)}`);
  }

  /**
   * Record failed execution
   */
  private recordFailure(error: string): void {
    this.stats.failureCount++;
    this.stats.consecutiveFailures++;
    this.stats.lastExecutionTime = Date.now();

    console.log(`❌ Execution failed: ${error}`);

    // Check circuit breaker
    if (this.stats.consecutiveFailures >= this.config.circuitBreakerThreshold) {
      this.triggerCircuitBreaker();
    }
  }

  /**
   * Trigger circuit breaker
   */
  private triggerCircuitBreaker(): void {
    this.circuitBreakerUntil = Date.now() + this.config.circuitBreakerCooldownMs;
    this.stats.circuitBreakerTriggered = true;
    
    console.log(`🔴 CIRCUIT BREAKER TRIGGERED - Pausing for ${this.config.circuitBreakerCooldownMs / 1000}s`);
    console.log(`   Consecutive failures: ${this.stats.consecutiveFailures}`);
  }

  /**
   * Check if circuit breaker is active
   */
  isCircuitBreakerActive(): boolean {
    if (Date.now() < this.circuitBreakerUntil) {
      return true;
    }
    
    // Reset if cooldown passed
    if (this.stats.circuitBreakerTriggered && Date.now() >= this.circuitBreakerUntil) {
      this.stats.circuitBreakerTriggered = false;
      this.stats.consecutiveFailures = 0;
      console.log(`🟢 Circuit breaker reset`);
    }
    
    return false;
  }

  /**
   * Reset circuit breaker manually
   */
  resetCircuitBreaker(): void {
    this.circuitBreakerUntil = 0;
    this.stats.circuitBreakerTriggered = false;
    this.stats.consecutiveFailures = 0;
    console.log(`🟢 Circuit breaker manually reset`);
  }

  /**
   * Get execution statistics
   */
  getStats(): ExecutionStats {
    return { ...this.stats };
  }

  /**
   * Get configuration
   */
  getConfig(): ExecutorConfig {
    return { ...this.config };
  }

  /**
   * Create empty stats object
   */
  private createEmptyStats(): ExecutionStats {
    return {
      totalAttempts: 0,
      successCount: 0,
      failureCount: 0,
      consecutiveFailures: 0,
      totalProfitUSD: 0,
      totalGasSpentUSD: 0,
      avgExecutionTimeMs: 0,
      circuitBreakerTriggered: false,
      lastExecutionTime: 0,
    };
  }

  /**
   * Reset statistics
   */
  resetStats(): void {
    this.stats = this.createEmptyStats();
  }

  /**
   * Get queue size
   */
  getQueueSize(): number {
    return this.executionQueue.length;
  }

  /**
   * Clear execution queue
   */
  clearQueue(): void {
    this.executionQueue = [];
  }

  /**
   * Check if executor is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }
}

// Export singleton
export const autoExecutor = AutoExecutor.getInstance();
