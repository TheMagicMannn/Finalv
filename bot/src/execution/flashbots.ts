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
   * Simulate bundle before submission
   */
  async simulateBundle(
    signedTransactions: string[],
    blockNumber: number,
    stateBlockNumber?: number
  ): Promise<SimulationResult> {
    if (!this.authSigner) {
      throw new Error("Flashbots not initialized");
    }

    try {
      const simulationPayload = {
        jsonrpc: "2.0",
        id: 1,
        method: "eth_callBundle",
        params: [
          {
            txs: signedTransactions,
            blockNumber: `0x${blockNumber.toString(16)}`,
            stateBlockNumber: stateBlockNumber 
              ? `0x${stateBlockNumber.toString(16)}` 
              : "latest",
          },
        ],
      };

      const signature = await this.signPayload(simulationPayload);

      const response = await fetch(FLASHBOTS_RPC.baseBuilder, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Flashbots-Signature": `${this.authSigner.address}:${signature}`,
        },
        body: JSON.stringify(simulationPayload),
      });

      const result = await response.json();

      if (result.error) {
        return {
          success: false,
          profit: 0n,
          gasUsed: 0n,
          revertReason: result.error.message,
        };
      }

      // Parse simulation results
      const bundleResults = result.result.results;
      let totalGasUsed = 0n;
      let profit = 0n;
      const logs: string[] = [];

      for (const txResult of bundleResults) {
        if (txResult.error) {
          return {
            success: false,
            profit: 0n,
            gasUsed: 0n,
            revertReason: txResult.error,
          };
        }
        totalGasUsed += BigInt(txResult.gasUsed);
        logs.push(...(txResult.logs || []));
      }

      // Calculate profit from coinbase transfer
      if (result.result.coinbaseDiff) {
        profit = BigInt(result.result.coinbaseDiff);
      }

      return {
        success: true,
        profit,
        gasUsed: totalGasUsed,
        logs,
      };
    } catch (error: any) {
      return {
        success: false,
        profit: 0n,
        gasUsed: 0n,
        revertReason: error.message,
      };
    }
  }

  /**
   * Get bundle stats (for monitoring inclusion)
   */
  async getBundleStats(bundleHash: string): Promise<{
    isHighPriority: boolean;
    isSimulated: boolean;
    consideredByBuildersAt: number[];
    sealedByBuildersAt: number[];
  } | null> {
    if (!this.authSigner) return null;

    try {
      const payload = {
        jsonrpc: "2.0",
        id: 1,
        method: "flashbots_getBundleStats",
        params: [bundleHash],
      };

      const signature = await this.signPayload(payload);

      const response = await fetch(FLASHBOTS_RPC.baseBuilder, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Flashbots-Signature": `${this.authSigner.address}:${signature}`,
        },
        body: JSON.stringify(payload),
      });

      const result = await response.json();
      return result.result;
    } catch {
      return null;
    }
  }

  /**
   * Cancel pending bundle
   */
  async cancelBundle(bundleHash: string): Promise<boolean> {
    if (!this.authSigner) return false;

    try {
      const payload = {
        jsonrpc: "2.0",
        id: 1,
        method: "eth_cancelBundle",
        params: [{ bundleHash }],
      };

      const signature = await this.signPayload(payload);

      const response = await fetch(FLASHBOTS_RPC.baseBuilder, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Flashbots-Signature": `${this.authSigner.address}:${signature}`,
        },
        body: JSON.stringify(payload),
      });

      const result = await response.json();
      return !result.error;
    } catch {
      return false;
    }
  }

  /**
   * Sign payload for Flashbots authentication
   */
  private async signPayload(payload: any): Promise<string> {
    if (!this.authSigner) throw new Error("Auth signer not initialized");
    
    const body = JSON.stringify(payload);
    const messageHash = ethers.id(body);
    return this.authSigner.signMessage(ethers.getBytes(messageHash));
  }

  /**
   * Regular submission fallback
   */
  private async submitRegular(signedTx: string): Promise<{
    txHash: string;
    success: boolean;
    error?: string;
  }> {
    try {
      const txHash = await this.provider.send("eth_sendRawTransaction", [signedTx]);
      return { txHash, success: true };
    } catch (error: any) {
      return { txHash: "", success: false, error: error.message };
    }
  }

  /**
   * Check if Flashbots is available
   */
  isAvailable(): boolean {
    return this.flashbotsProvider !== null && this.authSigner !== null;
  }

  /**
   * Get Flashbots status
   */
  getStatus(): {
    initialized: boolean;
    rpcEndpoint: string;
    authAddress?: string;
  } {
    return {
      initialized: this.isAvailable(),
      rpcEndpoint: FLASHBOTS_RPC.base,
      authAddress: this.authSigner?.address,
    };
  }
}

// Export singleton
export const flashbotsSubmitter = FlashbotsSubmitter.getInstance();
