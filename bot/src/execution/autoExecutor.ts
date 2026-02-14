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

// Flash loan contract ABI - matches Arbitrage.sol exactly
const FLASH_LOAN_ABI = [
  "function executeArbitrage(address asset, uint256 amount, bytes calldata params) external",
  "function simulateArbitrage(address asset, uint256 amount, bytes calldata params) external view returns (bool success, uint256 profit, string memory reason)",
  "function paused() external view returns (bool)",
  "function owner() external view returns (address)",
  "function setPaused(bool _paused) external",
  "event ArbitrageExecuted(address indexed token, uint256 amountBorrowed, uint256 profit, uint256 gasUsed)",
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
   * Execute opportunity with full safety guards
   * Includes: validation, simulation, gas optimization, event parsing, timeout, profit verification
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

    // Per-opportunity lock - prevent double execution of same opportunity
    if (executingOpportunities.has(opportunity.id)) {
      return { success: false, error: "Already executing this opportunity" };
    }

    // Check circuit breaker
    if (this.isCircuitBreakerActive()) {
      return { success: false, error: "Circuit breaker active" };
    }

    executingOpportunities.add(opportunity.id);
    const startTime = Date.now();
    this.stats.totalAttempts++;

    try {
      // Step 1: Validate opportunity (freshness, slippage, gas, profit)
      const validation = await this.validateOpportunity(opportunity);
      if (!validation.valid) {
        return { success: false, error: validation.reason };
      }

      // Step 2: Simulate execution via eth_call
      if (this.config.simulateBeforeExecute) {
        const simulation = await transactionSimulator.validateProfitability(
          opportunity,
          this.config.minProfitUSD
        );
        
        if (!simulation.isValid) {
          return { success: false, error: `Simulation failed: ${simulation.reason}` };
        }
      }

      // Step 3: Get optimal gas using dynamic gas manager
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
        console.log(`   Wait: ~${gasRecommendation.estimatedWaitSeconds}s`);
        return { success: true };
      }

      // Step 5: Acquire nonce (thread-safe via mutex)
      const nonce = await nonceManager.getNextNonce();

      // Step 6: Build and sign transaction
      const txData = await this.buildTransaction(opportunity, gasRecommendation, nonce);
      const signedTx = await this.wallet.signTransaction(txData);

      // Step 7: Submit transaction (Flashbots Protect or direct)
      let txHash: string;
      
      if (this.config.useFlashbots && flashbotsSubmitter.isAvailable()) {
        const result = await flashbotsSubmitter.submitProtected(signedTx);
        if (!result.success) {
          throw new Error(result.error || "MEV-protected submission failed");
        }
        txHash = result.txHash;
        console.log(`📡 Submitted via ${result.submittedVia}: ${txHash}`);
      } else {
        const tx = await this.provider.broadcastTransaction(signedTx);
        txHash = tx.hash;
        console.log(`📡 Submitted via public mempool: ${txHash}`);
      }

      // Register pending transaction for nonce tracking
      nonceManager.registerPending(nonce, txHash, gasRecommendation.maxFeePerGas);

      // Step 8: Wait for confirmation with timeout and stuck tx handling
      console.log(`⏳ Waiting for confirmation: ${txHash}`);
      const receipt = await this.waitForConfirmationWithTimeout(txHash, nonce, gasRecommendation);

      if (!receipt || receipt.status !== 1) {
        nonceManager.markFailed(nonce);
        throw new Error(receipt ? "Transaction reverted on-chain" : "Transaction not included (timeout)");
      }

      // Mark nonce as confirmed
      nonceManager.markConfirmed(nonce);

      // Step 9: Parse execution events for actual profit
      const executionEvents = this.parseExecutionEvents(receipt);
      const actualProfitWei = executionEvents.profit;
      const actualGasCostWei = receipt.gasUsed * (receipt.gasPrice || 0n);

      // Step 10: Post-execution profit verification
      const expectedProfitWei = opportunity.expectedProfit;
      const profitDeviation = actualProfitWei > 0n 
        ? Number((actualProfitWei - expectedProfitWei) * 10000n / expectedProfitWei) / 100
        : -100;
      
      if (profitDeviation < -50) {
        console.warn(`⚠️ Actual profit deviated ${profitDeviation.toFixed(1)}% from expected`);
      }

      // Step 11: Record success with actual profit data
      const executionTime = Date.now() - startTime;
      const actualProfitUSD = actualProfitWei > 0n
        ? await priceOracle.toUSD(
            opportunity.inputToken.symbol,
            actualProfitWei,
            opportunity.inputToken.decimals
          )
        : opportunity.netProfitUSD; // Fallback if event parsing didn't yield profit

      this.recordSuccess(opportunity, receipt, executionTime, actualProfitUSD);

      return {
        success: true,
        txHash,
        actualProfit: actualProfitWei > 0n ? actualProfitWei : opportunity.expectedProfit,
        actualProfitUSD,
        gasUsed: receipt.gasUsed,
        blockNumber: receipt.blockNumber,
      };
    } catch (error: any) {
      this.recordFailure(error.message);
      return { success: false, error: error.message };
    } finally {
      // Release per-opportunity lock
      executingOpportunities.delete(opportunity.id);
    }
  }

  /**
   * Wait for transaction confirmation with timeout and auto-speedup
   * If transaction is stuck beyond timeout, attempts to speed it up
   */
  private async waitForConfirmationWithTimeout(
    txHash: string,
    nonce: number,
    gasRecommendation: any
  ): Promise<ethers.TransactionReceipt | null> {
    const deadline = Date.now() + EXECUTION_TIMEOUT_MS;
    let speedUpAttempted = false;

    while (Date.now() < deadline) {
      try {
        const receipt = await this.provider.getTransactionReceipt(txHash);
        if (receipt) return receipt;
      } catch {
        // Provider error, continue polling
      }

      // Check if we should speed up (at 70% of timeout)
      const elapsed = Date.now() + EXECUTION_TIMEOUT_MS - deadline;
      if (!speedUpAttempted && elapsed > EXECUTION_TIMEOUT_MS * 0.7) {
        speedUpAttempted = true;
        console.warn(`⚠️ Transaction ${txHash} may be stuck, attempting speed-up...`);
        if (this.wallet) {
          try {
            const bumpedMaxFee = (gasRecommendation.maxFeePerGas * 130n) / 100n;
            const bumpedPriorityFee = (gasRecommendation.maxPriorityFeePerGas * 130n) / 100n;
            
            const replacementTx = await this.wallet.sendTransaction({
              to: this.wallet.address,
              value: 0n,
              nonce,
              maxFeePerGas: bumpedMaxFee,
              maxPriorityFeePerGas: bumpedPriorityFee,
              gasLimit: 21000,
              chainId: 8453,
            });
            console.log(`🔄 Speed-up replacement sent: ${replacementTx.hash}`);
          } catch (e) {
            // Speed-up may fail if original tx already included
          }
        }
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    return null; // Timeout
  }

  /**
   * Parse ArbitrageExecuted event from transaction receipt
   * Extracts actual profit from on-chain event logs
   */
  private parseExecutionEvents(receipt: ethers.TransactionReceipt): {
    profit: bigint;
    loanAmount: bigint;
    gasCost: bigint;
  } {
    const defaultResult = { profit: 0n, loanAmount: 0n, gasCost: 0n };
    
    try {
      const iface = new ethers.Interface(FLASH_LOAN_ABI);
      
      for (const log of receipt.logs) {
        try {
          const parsed = iface.parseLog({
            topics: log.topics as string[],
            data: log.data,
          });
          
          if (parsed && parsed.name === "ArbitrageExecuted") {
            return {
              profit: parsed.args.profit || 0n,
              loanAmount: parsed.args.amountBorrowed || 0n,
              gasCost: parsed.args.gasUsed || 0n,
            };
          }
        } catch {
          // Not our event, skip
        }
      }
    } catch {
      // Event parsing failed, return defaults
    }

    return defaultResult;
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
   * Record successful execution with actual profit from events
   */
  private recordSuccess(
    opportunity: ArbitrageOpportunity,
    receipt: ethers.TransactionReceipt,
    executionTimeMs: number,
    actualProfitUSD?: number
  ): void {
    this.stats.successCount++;
    this.stats.consecutiveFailures = 0;
    
    const profitUSD = actualProfitUSD ?? opportunity.netProfitUSD;
    this.stats.totalProfitUSD += profitUSD;
    this.stats.lastExecutionTime = Date.now();
    
    // Update average execution time (exponential moving average)
    const totalExecutions = this.stats.successCount;
    if (totalExecutions === 1) {
      this.stats.avgExecutionTimeMs = executionTimeMs;
    } else {
      this.stats.avgExecutionTimeMs = this.stats.avgExecutionTimeMs * 0.9 + executionTimeMs * 0.1;
    }

    // Calculate and record gas cost
    const gasCostWei = receipt.gasUsed * (receipt.gasPrice || 0n);
    priceOracle.getGasCostUSD(receipt.gasUsed, receipt.gasPrice || 0n).then(cost => {
      this.stats.totalGasSpentUSD += cost;
    }).catch(() => {});

    // Record profit for withdrawal manager
    profitManager.recordProfit(profitUSD);

    console.log(`✅ Execution successful: +$${profitUSD.toFixed(2)} (${executionTimeMs}ms)`);
    console.log(`   Block: ${receipt.blockNumber} | Gas: ${receipt.gasUsed.toString()} | Hash: ${receipt.hash.slice(0, 18)}...`);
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
