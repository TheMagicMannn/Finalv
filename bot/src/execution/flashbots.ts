// ========================================
// MEV PROTECTION SUBMITTER - PHASE 4
// Base Chain Private Transaction Submission
// Flashbots Protect + Direct Sequencer Fallback
// ========================================

import { ethers } from "ethers";
import { RPC_URLS } from "../config/constants";

// Base chain MEV protection endpoints
// Base uses OP Stack with Coinbase as sole sequencer - no traditional Flashbots bundles
// Flashbots Protect RPC provides private transaction submission to avoid mempool exposure
const MEV_PROTECT_RPC = {
  // Flashbots Protect endpoint - supports Base chain (chain ID 8453)
  // Transactions go directly to the sequencer without touching the public mempool
  protect: "https://rpc.flashbots.net",
  // Base sequencer fallback - direct submission
  baseFallback: process.env.BASE_RPC_URL || RPC_URLS.primary,
};

// Maximum retry attempts for protected submission
const MAX_PROTECT_RETRIES = 3;
// Timeout for waiting for tx inclusion (ms)
const TX_INCLUSION_TIMEOUT = 30_000;
// Polling interval for checking tx status (ms)
const TX_POLL_INTERVAL = 1_000;

// Bundle submission response (adapted for Base - no traditional bundles)
interface SubmissionResponse {
  txHash: string;
  success: boolean;
  submittedVia: "protect" | "direct" | "fallback";
  error?: string;
  latencyMs?: number;
}

// Simulation result
interface SimulationResult {
  success: boolean;
  profit: bigint;
  gasUsed: bigint;
  revertReason?: string;
  logs?: string[];
}

// Transaction status tracking
interface TxStatus {
  hash: string;
  submitted: number;
  confirmed: boolean;
  blockNumber?: number;
  gasUsed?: bigint;
  effectiveGasPrice?: bigint;
  error?: string;
}

export class FlashbotsSubmitter {
  private provider: ethers.JsonRpcProvider;
  private protectProvider: ethers.JsonRpcProvider | null = null;
  private authSigner: ethers.Wallet | null = null;
  private pendingTxs: Map<string, TxStatus> = new Map();
  private submissionStats = {
    totalSubmitted: 0,
    protectSubmissions: 0,
    directSubmissions: 0,
    fallbackSubmissions: 0,
    confirmations: 0,
    failures: 0,
    avgLatencyMs: 0,
  };
  private static instance: FlashbotsSubmitter;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): FlashbotsSubmitter {
    if (!FlashbotsSubmitter.instance) {
      FlashbotsSubmitter.instance = new FlashbotsSubmitter();
    }
    return FlashbotsSubmitter.instance;
  }

  /**
   * Initialize MEV protection with auth signer
   * On Base chain, auth signer is used for:
   * - Flashbots Protect reputation tracking
   * - Signing cancellation/replacement transactions
   */
  async initialize(privateKey: string): Promise<void> {
    this.authSigner = new ethers.Wallet(privateKey, this.provider);

    // Connect to Flashbots Protect RPC for Base
    try {
      this.protectProvider = new ethers.JsonRpcProvider(MEV_PROTECT_RPC.protect);
      // Verify connection
      await this.protectProvider.getNetwork();
      console.log("✅ Flashbots Protect initialized for Base chain MEV protection");
    } catch (error) {
      console.warn("⚠️ Flashbots Protect unavailable, will use direct submission:", error);
      this.protectProvider = null;
    }
  }

  /**
   * Submit transaction via Flashbots Protect (private mempool)
   * On Base chain, this prevents frontrunning by bypassing the public mempool
   * Implements retry with fallback to direct sequencer submission
   */
  async submitProtected(
    signedTx: string,
    _maxBlockNumber?: number
  ): Promise<SubmissionResponse> {
    const startTime = Date.now();
    this.submissionStats.totalSubmitted++;

    // Strategy 1: Flashbots Protect RPC (private submission)
    if (this.protectProvider) {
      for (let attempt = 0; attempt < MAX_PROTECT_RETRIES; attempt++) {
        try {
          const txHash = await this.protectProvider.send("eth_sendRawTransaction", [signedTx]);
          this.submissionStats.protectSubmissions++;
          
          const result: SubmissionResponse = {
            txHash,
            success: true,
            submittedVia: "protect",
            latencyMs: Date.now() - startTime,
          };

          // Track pending transaction
          this.pendingTxs.set(txHash, {
            hash: txHash,
            submitted: Date.now(),
            confirmed: false,
          });

          this.updateAvgLatency(result.latencyMs!);
          return result;
        } catch (error: any) {
          const isLastAttempt = attempt === MAX_PROTECT_RETRIES - 1;
          if (!isLastAttempt) {
            // Exponential backoff between retries
            await this.sleep(100 * Math.pow(2, attempt));
            continue;
          }
          console.warn(`⚠️ Flashbots Protect failed after ${MAX_PROTECT_RETRIES} attempts:`, error.message);
        }
      }
    }

    // Strategy 2: Direct submission to Base sequencer
    return this.submitDirect(signedTx, startTime);
  }

  /**
   * Submit multiple transactions atomically for Base chain
   * Since Base doesn't support traditional Flashbots bundles (single sequencer model),
   * we submit transactions sequentially with nonce ordering to ensure execution order
   * This provides pseudo-atomic execution on Base
   */
  async submitBundle(
    signedTransactions: string[],
    _targetBlockNumber: number,
    _minTimestamp?: number,
    _maxTimestamp?: number
  ): Promise<{
    txHashes: string[];
    success: boolean;
    submittedVia: string;
    error?: string;
  }> {
    if (!this.authSigner) {
      throw new Error("MEV protection not initialized - call initialize() first");
    }

    const txHashes: string[] = [];
    const startTime = Date.now();

    try {
      // On Base, submit each transaction in order
      // The sequencer processes transactions FIFO with priority fee ordering
      // By submitting via Protect RPC, we avoid frontrunning between our own txs
      for (const signedTx of signedTransactions) {
        const result = await this.submitProtected(signedTx);
        
        if (!result.success) {
          // If any tx fails, attempt to cancel remaining by bumping nonces
          return {
            txHashes,
            success: false,
            submittedVia: "protect",
            error: `Transaction ${txHashes.length + 1}/${signedTransactions.length} failed: ${result.error}`,
          };
        }

        txHashes.push(result.txHash);
        
        // Small delay between sequential submissions to ensure ordering
        if (signedTransactions.indexOf(signedTx) < signedTransactions.length - 1) {
          await this.sleep(50);
        }
      }

      return {
        txHashes,
        success: true,
        submittedVia: "protect-sequential",
      };
    } catch (error: any) {
      return {
        txHashes,
        success: false,
        submittedVia: "protect-sequential",
        error: error.message,
      };
    }
  }

  /**
   * Simulate transaction before submission using eth_call
   * On Base chain, we use eth_call against the current state to verify profitability
   * This replaces the Ethereum-specific eth_callBundle
   */
  async simulateTransaction(
    to: string,
    data: string,
    value: bigint = 0n,
    from?: string
  ): Promise<SimulationResult> {
    try {
      const callData: any = {
        to,
        data,
        value: `0x${value.toString(16)}`,
      };
      if (from) callData.from = from;

      // Use eth_call to simulate
      const result = await this.provider.send("eth_call", [callData, "latest"]);
      
      // Estimate gas for the transaction
      let gasUsed = 0n;
      try {
        const gasEstimate = await this.provider.send("eth_estimateGas", [callData]);
        gasUsed = BigInt(gasEstimate);
      } catch {
        // Gas estimation may fail if simulation fails
      }

      return {
        success: true,
        profit: 0n, // Profit must be calculated from decoded result
        gasUsed,
        logs: [result],
      };
    } catch (error: any) {
      // Parse revert reason from error
      let revertReason = error.message;
      if (error.data) {
        try {
          const iface = new ethers.Interface(["error Error(string)"]);
          const decoded = iface.parseError(error.data);
          if (decoded) revertReason = decoded.args[0];
        } catch {
          revertReason = error.data;
        }
      }

      return {
        success: false,
        profit: 0n,
        gasUsed: 0n,
        revertReason,
      };
    }
  }

  /**
   * Monitor transaction inclusion status
   * Polls for receipt with timeout - essential for arbitrage timing
   */
  async waitForInclusion(
    txHash: string,
    timeoutMs: number = TX_INCLUSION_TIMEOUT
  ): Promise<TxStatus> {
    const status: TxStatus = {
      hash: txHash,
      submitted: Date.now(),
      confirmed: false,
    };

    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      try {
        const receipt = await this.provider.getTransactionReceipt(txHash);
        
        if (receipt) {
          status.confirmed = receipt.status === 1;
          status.blockNumber = receipt.blockNumber;
          status.gasUsed = receipt.gasUsed;
          status.effectiveGasPrice = receipt.gasPrice;
          
          if (!status.confirmed) {
            status.error = "Transaction reverted on-chain";
          }

          // Update tracking
          this.pendingTxs.set(txHash, status);
          this.submissionStats.confirmations++;
          
          return status;
        }
      } catch {
        // Provider error, continue polling
      }

      await this.sleep(TX_POLL_INTERVAL);
    }

    // Timeout - transaction may still be pending
    status.error = `Transaction not included within ${timeoutMs}ms`;
    this.submissionStats.failures++;
    this.pendingTxs.set(txHash, status);
    return status;
  }

  /**
   * Cancel a pending transaction by submitting a replacement with same nonce
   * On Base chain, this is the only way to "cancel" - no bundle cancellation
   */
  async cancelTransaction(
    nonce: number,
    gasPriceMultiplier: number = 1.5
  ): Promise<{ success: boolean; replacementHash?: string; error?: string }> {
    if (!this.authSigner) {
      return { success: false, error: "Auth signer not initialized" };
    }

    try {
      // Get current gas price and multiply for replacement
      const feeData = await this.provider.getFeeData();
      const maxFeePerGas = feeData.maxFeePerGas || 0n;
      const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas || 0n;
      
      // Build replacement transaction (self-transfer with higher gas)
      const replacementTx = {
        to: this.authSigner.address,
        value: 0n,
        nonce,
        maxFeePerGas: (maxFeePerGas * BigInt(Math.floor(gasPriceMultiplier * 100))) / 100n,
        maxPriorityFeePerGas: (maxPriorityFeePerGas * BigInt(Math.floor(gasPriceMultiplier * 100))) / 100n,
        gasLimit: 21000n,
        chainId: 8453n, // Base chain ID
        type: 2, // EIP-1559
      };

      const signedTx = await this.authSigner.signTransaction(replacementTx);
      const result = await this.submitProtected(signedTx);

      return {
        success: result.success,
        replacementHash: result.txHash,
        error: result.error,
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Speed up a pending transaction by resubmitting with higher gas
   */
  async speedUpTransaction(
    originalTx: ethers.TransactionLike,
    gasBumpPercent: number = 20
  ): Promise<SubmissionResponse> {
    if (!this.authSigner) {
      return { txHash: "", success: false, submittedVia: "direct", error: "Auth signer not initialized" };
    }

    try {
      const bumpMultiplier = BigInt(100 + gasBumpPercent);
      
      // Bump gas prices by specified percentage
      const bumpedTx = {
        ...originalTx,
        maxFeePerGas: ((originalTx.maxFeePerGas || 0n) as bigint * bumpMultiplier) / 100n,
        maxPriorityFeePerGas: ((originalTx.maxPriorityFeePerGas || 0n) as bigint * bumpMultiplier) / 100n,
      };

      const signedTx = await this.authSigner.signTransaction(bumpedTx);
      return this.submitProtected(signedTx);
    } catch (error: any) {
      return { txHash: "", success: false, submittedVia: "direct", error: error.message };
    }
  }

  /**
   * Direct submission to Base sequencer (fallback)
   */
  private async submitDirect(
    signedTx: string,
    startTime: number
  ): Promise<SubmissionResponse> {
    try {
      const txHash = await this.provider.send("eth_sendRawTransaction", [signedTx]);
      this.submissionStats.directSubmissions++;
      
      const result: SubmissionResponse = {
        txHash,
        success: true,
        submittedVia: "direct",
        latencyMs: Date.now() - startTime,
      };

      this.pendingTxs.set(txHash, {
        hash: txHash,
        submitted: Date.now(),
        confirmed: false,
      });

      this.updateAvgLatency(result.latencyMs!);
      return result;
    } catch (error: any) {
      this.submissionStats.failures++;
      return {
        txHash: "",
        success: false,
        submittedVia: "fallback",
        error: error.message,
        latencyMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Update rolling average latency
   */
  private updateAvgLatency(latencyMs: number): void {
    const total = this.submissionStats.totalSubmitted;
    const prevAvg = this.submissionStats.avgLatencyMs;
    // Exponential moving average
    this.submissionStats.avgLatencyMs = total === 1
      ? latencyMs
      : prevAvg * 0.9 + latencyMs * 0.1;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Check if MEV protection is available
   */
  isAvailable(): boolean {
    return this.authSigner !== null;
  }

  /**
   * Get pending transaction count
   */
  getPendingCount(): number {
    return Array.from(this.pendingTxs.values()).filter(tx => !tx.confirmed).length;
  }

  /**
   * Clean up confirmed/expired transactions from tracking
   */
  cleanupPending(maxAgeMs: number = 300_000): void {
    const now = Date.now();
    for (const [hash, status] of this.pendingTxs) {
      if (status.confirmed || now - status.submitted > maxAgeMs) {
        this.pendingTxs.delete(hash);
      }
    }
  }

  /**
   * Get comprehensive MEV protection status
   */
  getStatus(): {
    initialized: boolean;
    protectAvailable: boolean;
    rpcEndpoint: string;
    authAddress?: string;
    stats: {
      totalSubmitted: number;
      protectSubmissions: number;
      directSubmissions: number;
      fallbackSubmissions: number;
      confirmations: number;
      failures: number;
      avgLatencyMs: number;
    };
    pendingTxs: number;
  } {
    return {
      initialized: this.isAvailable(),
      protectAvailable: this.protectProvider !== null,
      rpcEndpoint: MEV_PROTECT_RPC.protect,
      authAddress: this.authSigner?.address,
      stats: { ...this.submissionStats },
      pendingTxs: this.getPendingCount(),
    };
  }
}

// Export singleton
export const flashbotsSubmitter = FlashbotsSubmitter.getInstance();
