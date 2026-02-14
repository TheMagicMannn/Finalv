// ========================================
// MEV PROTECTION SUBMITTER - PHASE 4
// Base Chain Private Transaction Submission
// Direct Sequencer + Private RPC Strategy
// ========================================
//
// BASE CHAIN MEV ARCHITECTURE:
// Base uses OP Stack with Coinbase as the sole sequencer.
// Unlike Ethereum, Base does NOT have a traditional public mempool.
// Transactions sent to the RPC go directly to the sequencer.
//
// MEV Protection Strategy for Base:
// 1. Primary: Submit via user's private RPC (QuickNode/Alchemy) → direct to sequencer
// 2. Fallback: Submit via Base public RPC
// 3. Transaction ordering: Sequencer uses priority-fee ordering (EIP-1559)
// 4. Anti-frontrun: Private RPC means no mempool exposure to third-party bots
//
// NOTE: Flashbots Protect (rpc.flashbots.net) is Ethereum mainnet only.
// Base's single-sequencer model inherently provides some MEV protection.
// ========================================

import { ethers } from "ethers";
import { RPC_URLS } from "../config/constants";

// Base chain MEV protection endpoints
// Primary: User's private RPC (QuickNode) - transactions go directly to Coinbase sequencer
// Fallback: Base public RPC
const MEV_PROTECT_RPC = {
  // Primary private RPC - direct sequencer access with no public mempool exposure
  primary: process.env.BASE_RPC_URL || RPC_URLS.primary,
  // Backup RPC for redundancy
  backup: process.env.BACKUP_RPC_URL || "https://mainnet.base.org",
  // Base public RPC as last resort
  publicFallback: "https://mainnet.base.org",
};

// Maximum retry attempts for protected submission
const MAX_SUBMIT_RETRIES = 3;
// Timeout for waiting for tx inclusion (ms)
const TX_INCLUSION_TIMEOUT = 30_000;
// Polling interval for checking tx status (ms)
const TX_POLL_INTERVAL = 1_000;
// Maximum age for pending tx before considering it stuck (ms)
const MAX_PENDING_AGE_MS = 300_000;

// Submission response
interface SubmissionResponse {
  txHash: string;
  success: boolean;
  submittedVia: "private-rpc" | "backup-rpc" | "public-fallback";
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
  private primaryProvider: ethers.JsonRpcProvider;
  private backupProvider: ethers.JsonRpcProvider | null = null;
  private fallbackProvider: ethers.JsonRpcProvider | null = null;
  private authSigner: ethers.Wallet | null = null;
  private pendingTxs: Map<string, TxStatus> = new Map();
  private submissionStats = {
    totalSubmitted: 0,
    privateRpcSubmissions: 0,
    backupRpcSubmissions: 0,
    fallbackSubmissions: 0,
    confirmations: 0,
    failures: 0,
    avgLatencyMs: 0,
  };
  private static instance: FlashbotsSubmitter;

  private constructor() {
    this.primaryProvider = new ethers.JsonRpcProvider(MEV_PROTECT_RPC.primary);
  }

  public static getInstance(): FlashbotsSubmitter {
    if (!FlashbotsSubmitter.instance) {
      FlashbotsSubmitter.instance = new FlashbotsSubmitter();
    }
    return FlashbotsSubmitter.instance;
  }

  /**
   * Initialize MEV protection with auth signer
   * On Base chain, private RPC submission provides MEV protection
   * by sending transactions directly to the Coinbase sequencer
   * without exposing them to third-party mempool scanners.
   */
  async initialize(privateKey: string): Promise<void> {
    this.authSigner = new ethers.Wallet(privateKey, this.primaryProvider);

    // Verify primary RPC connection
    try {
      const network = await this.primaryProvider.getNetwork();
      if (network.chainId !== 8453n) {
        console.warn(`⚠️ Primary RPC chain ID ${network.chainId} != 8453 (Base)`);
      }
      console.log(`✅ Primary private RPC connected (Chain ID: ${network.chainId})`);
    } catch (error) {
      console.warn("⚠️ Primary RPC connection check failed:", error);
    }

    // Initialize backup provider
    if (MEV_PROTECT_RPC.backup && MEV_PROTECT_RPC.backup !== MEV_PROTECT_RPC.primary) {
      try {
        this.backupProvider = new ethers.JsonRpcProvider(MEV_PROTECT_RPC.backup);
        await this.backupProvider.getNetwork();
        console.log("✅ Backup RPC initialized");
      } catch {
        console.warn("⚠️ Backup RPC unavailable");
        this.backupProvider = null;
      }
    }

    // Initialize public fallback
    try {
      this.fallbackProvider = new ethers.JsonRpcProvider(MEV_PROTECT_RPC.publicFallback);
      console.log("✅ Public fallback RPC initialized");
    } catch {
      this.fallbackProvider = null;
    }

    console.log("✅ Base chain MEV protection initialized (private RPC → sequencer)");
  }

  /**
   * Submit transaction via private RPC (direct to sequencer)
   * On Base chain, private RPC submission bypasses any external mempool scanning.
   * The Coinbase sequencer processes transactions in priority-fee order.
   * Implements retry cascade: Private RPC → Backup RPC → Public Fallback
   */
  async submitProtected(
    signedTx: string,
    _maxBlockNumber?: number
  ): Promise<SubmissionResponse> {
    const startTime = Date.now();
    this.submissionStats.totalSubmitted++;

    // Strategy 1: Submit via primary private RPC (QuickNode → Coinbase sequencer)
    for (let attempt = 0; attempt < MAX_SUBMIT_RETRIES; attempt++) {
      try {
        const txHash = await this.primaryProvider.send("eth_sendRawTransaction", [signedTx]);
        this.submissionStats.privateRpcSubmissions++;

        const result: SubmissionResponse = {
          txHash,
          success: true,
          submittedVia: "private-rpc",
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
        const isLastAttempt = attempt === MAX_SUBMIT_RETRIES - 1;
        if (!isLastAttempt) {
          // Exponential backoff between retries
          await this.sleep(100 * Math.pow(2, attempt));
          continue;
        }
        console.warn(`⚠️ Private RPC submission failed after ${MAX_SUBMIT_RETRIES} attempts:`, error.message);
      }
    }

    // Strategy 2: Submit via backup RPC
    if (this.backupProvider) {
      try {
        const txHash = await this.backupProvider.send("eth_sendRawTransaction", [signedTx]);
        this.submissionStats.backupRpcSubmissions++;

        const result: SubmissionResponse = {
          txHash,
          success: true,
          submittedVia: "backup-rpc",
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
        console.warn("⚠️ Backup RPC submission failed:", error.message);
      }
    }

    // Strategy 3: Submit via public fallback (least MEV-protected)
    return this.submitViaFallback(signedTx, startTime);
  }

  /**
   * Submit multiple transactions with sequential ordering for Base chain
   * Since Base uses a single sequencer with priority-fee ordering,
   * we submit transactions sequentially with ascending nonces.
   * Using private RPC ensures no external observer can front-run between our txs.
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

    try {
      // On Base, submit each transaction in order via private RPC
      // The sequencer processes transactions FIFO with priority fee ordering
      // Private RPC ensures no third-party can front-run between our submissions
      for (let i = 0; i < signedTransactions.length; i++) {
        const result = await this.submitProtected(signedTransactions[i]);

        if (!result.success) {
          return {
            txHashes,
            success: false,
            submittedVia: "private-rpc-sequential",
            error: `Transaction ${i + 1}/${signedTransactions.length} failed: ${result.error}`,
          };
        }

        txHashes.push(result.txHash);

        // Small delay between sequential submissions to preserve ordering at sequencer
        if (i < signedTransactions.length - 1) {
          await this.sleep(50);
        }
      }

      return {
        txHashes,
        success: true,
        submittedVia: "private-rpc-sequential",
      };
    } catch (error: any) {
      return {
        txHashes,
        success: false,
        submittedVia: "private-rpc-sequential",
        error: error.message,
      };
    }
  }

  /**
   * Simulate transaction before submission using eth_call
   * Uses eth_call against the current state to verify profitability
   * and detect reverts before spending gas.
   */
  async simulateTransaction(
    to: string,
    data: string,
    value: bigint = 0n,
    from?: string
  ): Promise<SimulationResult> {
    try {
      const callData: ethers.TransactionRequest = {
        to,
        data,
        value,
      };
      if (from) callData.from = from;

      // Use eth_call to simulate against current state
      const result = await this.primaryProvider.call(callData);

      // Estimate gas for the transaction
      let gasUsed = 0n;
      try {
        gasUsed = await this.primaryProvider.estimateGas(callData);
      } catch {
        // Gas estimation may fail for complex interactions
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
        const receipt = await this.primaryProvider.getTransactionReceipt(txHash);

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
   * On Base chain, this is the standard cancellation pattern:
   * send a 0-value self-transfer with the same nonce and higher gas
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
      const feeData = await this.primaryProvider.getFeeData();
      const maxFeePerGas = feeData.maxFeePerGas || 0n;
      const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas || 0n;

      const bumpMultiplier = BigInt(Math.floor(gasPriceMultiplier * 100));

      // Build replacement transaction (self-transfer with higher gas)
      const replacementTx = {
        to: this.authSigner.address,
        value: 0n,
        nonce,
        maxFeePerGas: (maxFeePerGas * bumpMultiplier) / 100n,
        maxPriorityFeePerGas: (maxPriorityFeePerGas * bumpMultiplier) / 100n,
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
   * Uses EIP-1559 fee bumping rules (min 10% increase per EIP-1559 spec)
   */
  async speedUpTransaction(
    originalTx: ethers.TransactionLike,
    gasBumpPercent: number = 20
  ): Promise<SubmissionResponse> {
    if (!this.authSigner) {
      return { txHash: "", success: false, submittedVia: "private-rpc", error: "Auth signer not initialized" };
    }

    try {
      const bumpMultiplier = BigInt(100 + gasBumpPercent);

      // Bump gas prices by specified percentage (min 10% per EIP-1559 replacement rules)
      const effectiveBump = gasBumpPercent < 10 ? 110n : bumpMultiplier;

      const bumpedTx = {
        ...originalTx,
        maxFeePerGas: ((originalTx.maxFeePerGas || 0n) as bigint * effectiveBump) / 100n,
        maxPriorityFeePerGas: ((originalTx.maxPriorityFeePerGas || 0n) as bigint * effectiveBump) / 100n,
      };

      const signedTx = await this.authSigner.signTransaction(bumpedTx);
      return this.submitProtected(signedTx);
    } catch (error: any) {
      return { txHash: "", success: false, submittedVia: "private-rpc", error: error.message };
    }
  }

  /**
   * Submit via public fallback (last resort, least MEV-protected)
   */
  private async submitViaFallback(
    signedTx: string,
    startTime: number
  ): Promise<SubmissionResponse> {
    const provider = this.fallbackProvider || this.primaryProvider;

    try {
      const txHash = await provider.send("eth_sendRawTransaction", [signedTx]);
      this.submissionStats.fallbackSubmissions++;

      const result: SubmissionResponse = {
        txHash,
        success: true,
        submittedVia: "public-fallback",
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
        submittedVia: "public-fallback",
        error: error.message,
        latencyMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Update rolling average latency (exponential moving average)
   */
  private updateAvgLatency(latencyMs: number): void {
    const total = this.submissionStats.totalSubmitted;
    const prevAvg = this.submissionStats.avgLatencyMs;
    this.submissionStats.avgLatencyMs = total === 1
      ? latencyMs
      : prevAvg * 0.9 + latencyMs * 0.1;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Check if MEV protection is available (auth signer initialized)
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
  cleanupPending(maxAgeMs: number = MAX_PENDING_AGE_MS): void {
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
    protectionStrategy: string;
    primaryRpc: string;
    backupAvailable: boolean;
    authAddress?: string;
    stats: {
      totalSubmitted: number;
      privateRpcSubmissions: number;
      backupRpcSubmissions: number;
      fallbackSubmissions: number;
      confirmations: number;
      failures: number;
      avgLatencyMs: number;
    };
    pendingTxs: number;
  } {
    return {
      initialized: this.isAvailable(),
      protectionStrategy: "Base Private RPC → Coinbase Sequencer (no public mempool)",
      primaryRpc: MEV_PROTECT_RPC.primary ? `${MEV_PROTECT_RPC.primary.slice(0, 40)}...` : "not set",
      backupAvailable: this.backupProvider !== null,
      authAddress: this.authSigner?.address,
      stats: { ...this.submissionStats },
      pendingTxs: this.getPendingCount(),
    };
  }
}

// Export singleton
export const flashbotsSubmitter = FlashbotsSubmitter.getInstance();
