// ========================================
// NONCE MANAGER - PHASE 4
// Handles rapid successive transaction execution
// ========================================

import { ethers } from "ethers";
import { RPC_URLS } from "../config/constants";

interface PendingTransaction {
  nonce: number;
  txHash: string;
  timestamp: number;
  gasPrice: bigint;
  status: "pending" | "confirmed" | "failed" | "replaced";
}

export class NonceManager {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private currentNonce: number = -1;
  private pendingTransactions: Map<number, PendingTransaction> = new Map();
  private confirmedNonces: Set<number> = new Set();
  private mutex: Promise<void> = Promise.resolve();
  private monitorInterval: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private txTimeoutMs = 60_000; // 60 seconds before considering tx stuck
  private autoSpeedUpEnabled = true;
  private speedUpGasBumpPercent = 20; // 20% gas bump for speed-ups
  private static instance: NonceManager;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): NonceManager {
    if (!NonceManager.instance) {
      NonceManager.instance = new NonceManager();
    }
    return NonceManager.instance;
  }

  /**
   * Initialize with wallet
   */
  async initialize(wallet: ethers.Wallet): Promise<void> {
    this.wallet = wallet;
    await this.syncNonce();
    
    // Start monitoring pending transactions
    this.startPendingMonitor();
    
    console.log(`✓ Nonce manager initialized (current nonce: ${this.currentNonce})`);
  }

  /**
   * Sync nonce from blockchain
   */
  async syncNonce(): Promise<void> {
    if (!this.wallet) throw new Error("Wallet not initialized");
    
    const onChainNonce = await this.provider.getTransactionCount(
      this.wallet.address,
      "pending"
    );
    
    // Use the higher of on-chain nonce or our tracked nonce
    this.currentNonce = Math.max(this.currentNonce, onChainNonce);
  }

  /**
   * Get next available nonce (thread-safe)
   */
  async getNextNonce(): Promise<number> {
    // Mutex to prevent race conditions
    const unlock = await this.acquireLock();
    
    try {
      // Sync if we haven't initialized
      if (this.currentNonce === -1) {
        await this.syncNonce();
      }
      
      const nonce = this.currentNonce;
      this.currentNonce++;
      
      return nonce;
    } finally {
      unlock();
    }
  }

  /**
   * Reserve multiple nonces for batch transactions
   */
  async reserveNonces(count: number): Promise<number[]> {
    const unlock = await this.acquireLock();
    
    try {
      if (this.currentNonce === -1) {
        await this.syncNonce();
      }
      
      const nonces: number[] = [];
      for (let i = 0; i < count; i++) {
        nonces.push(this.currentNonce + i);
      }
      
      this.currentNonce += count;
      return nonces;
    } finally {
      unlock();
    }
  }

  /**
   * Register pending transaction
   */
  registerPending(
    nonce: number,
    txHash: string,
    gasPrice: bigint
  ): void {
    this.pendingTransactions.set(nonce, {
      nonce,
      txHash,
      timestamp: Date.now(),
      gasPrice,
      status: "pending",
    });
  }

  /**
   * Mark transaction as confirmed
   */
  markConfirmed(nonce: number): void {
    const pending = this.pendingTransactions.get(nonce);
    if (pending) {
      pending.status = "confirmed";
      this.confirmedNonces.add(nonce);
    }
  }

  /**
   * Mark transaction as failed
   */
  markFailed(nonce: number): void {
    const pending = this.pendingTransactions.get(nonce);
    if (pending) {
      pending.status = "failed";
    }
  }

  /**
   * Check if nonce is available for replacement
   */
  canReplaceNonce(nonce: number): boolean {
    const pending = this.pendingTransactions.get(nonce);
    if (!pending) return false;
    
    // Can only replace pending transactions
    if (pending.status !== "pending") return false;
    
    // Must be at least 10 seconds old
    const age = Date.now() - pending.timestamp;
    return age > 10000;
  }

  /**
   * Get pending transaction for nonce
   */
  getPendingTransaction(nonce: number): PendingTransaction | undefined {
    return this.pendingTransactions.get(nonce);
  }

  /**
   * Replace stuck transaction with higher gas
   */
  async replaceTransaction(
    nonce: number,
    newGasPrice: bigint
  ): Promise<{
    success: boolean;
    newTxHash?: string;
    error?: string;
  }> {
    if (!this.wallet) {
      return { success: false, error: "Wallet not initialized" };
    }

    const pending = this.pendingTransactions.get(nonce);
    if (!pending) {
      return { success: false, error: "No pending transaction for nonce" };
    }

    // New gas must be at least 10% higher
    const minGasPrice = (pending.gasPrice * 110n) / 100n;
    if (newGasPrice < minGasPrice) {
      return { 
        success: false, 
        error: `Gas price must be at least ${minGasPrice.toString()}` 
      };
    }

    try {
      // Send zero-value transaction to self with same nonce
      const tx = await this.wallet.sendTransaction({
        to: this.wallet.address,
        value: 0n,
        nonce,
        maxFeePerGas: newGasPrice,
        maxPriorityFeePerGas: newGasPrice / 10n,
      });

      // Update pending transaction
      pending.status = "replaced";
      
      // Register new pending transaction
      this.registerPending(nonce, tx.hash, newGasPrice);

      return { success: true, newTxHash: tx.hash };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Cancel stuck transaction
   */
  async cancelTransaction(nonce: number): Promise<{
    success: boolean;
    txHash?: string;
    error?: string;
  }> {
    if (!this.wallet) {
      return { success: false, error: "Wallet not initialized" };
    }

    const pending = this.pendingTransactions.get(nonce);
    if (!pending) {
      return { success: false, error: "No pending transaction for nonce" };
    }

    // Use 50% higher gas to ensure replacement
    const cancelGasPrice = (pending.gasPrice * 150n) / 100n;

    return this.replaceTransaction(nonce, cancelGasPrice);
  }

  /**
   * Start monitoring pending transactions with stored interval reference
   */
  private startPendingMonitor(): void {
    if (this.monitorInterval) return; // Already running
    
    this.isRunning = true;
    this.monitorInterval = setInterval(async () => {
      if (!this.isRunning) return;
      await this.checkPendingTransactions();
      await this.detectAndRecoverGaps();
    }, 5000); // Check every 5 seconds
  }

  /**
   * Stop the nonce manager and clean up resources
   */
  stop(): void {
    this.isRunning = false;
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    console.log("🛑 Nonce manager stopped");
  }

  /**
   * Detect nonce gaps (skipped nonces that block subsequent txs)
   * Gaps occur when a tx is dropped but the nonce was already incremented
   */
  private async detectAndRecoverGaps(): Promise<void> {
    if (!this.wallet) return;

    try {
      // Get the on-chain confirmed nonce
      const confirmedNonce = await this.provider.getTransactionCount(
        this.wallet.address,
        "latest"  // "latest" = confirmed, not pending
      );
      const pendingNonce = await this.provider.getTransactionCount(
        this.wallet.address,
        "pending"
      );

      // Check for gaps between confirmed and pending nonce
      for (let nonce = confirmedNonce; nonce < pendingNonce; nonce++) {
        const pending = this.pendingTransactions.get(nonce);
        
        if (!pending) {
          // Nonce is consumed on-chain but we don't have a record - possible gap
          // This shouldn't happen in normal operation, but recover gracefully
          console.warn(`⚠️ Nonce gap detected at ${nonce} - no pending record`);
          continue;
        }

        // Check if a pending tx has been stuck too long
        if (pending.status === "pending" && Date.now() - pending.timestamp > this.txTimeoutMs) {
          console.warn(`⚠️ Stuck transaction at nonce ${nonce} (${Math.floor((Date.now() - pending.timestamp) / 1000)}s old)`);
          
          // Auto speed-up if enabled
          if (this.autoSpeedUpEnabled) {
            const bumpedGas = (pending.gasPrice * BigInt(100 + this.speedUpGasBumpPercent)) / 100n;
            console.log(`🔄 Auto-speeding up nonce ${nonce} with ${this.speedUpGasBumpPercent}% gas bump`);
            await this.replaceTransaction(nonce, bumpedGas);
          }
        }
      }

      // If our tracked nonce is behind on-chain, sync up
      if (this.currentNonce < pendingNonce) {
        console.log(`📐 Nonce sync: local=${this.currentNonce} -> on-chain=${pendingNonce}`);
        this.currentNonce = pendingNonce;
      }
    } catch (error) {
      // Gap detection is best-effort, don't block normal operation
    }
  }

  /**
   * Check and update pending transaction statuses
   */
  private async checkPendingTransactions(): Promise<void> {
    for (const [nonce, pending] of this.pendingTransactions) {
      if (pending.status !== "pending") continue;

      try {
        const receipt = await this.provider.getTransactionReceipt(pending.txHash);
        
        if (receipt) {
          if (receipt.status === 1) {
            this.markConfirmed(nonce);
          } else {
            this.markFailed(nonce);
          }
        } else {
          // Check if transaction is still in mempool
          const tx = await this.provider.getTransaction(pending.txHash);
          if (!tx) {
            // Transaction dropped from mempool
            pending.status = "failed";
          }
        }
      } catch {
        // Ignore errors, will retry next cycle
      }
    }

    // Clean up old confirmed transactions
    this.cleanupOldTransactions();
  }

  /**
   * Clean up old transaction records
   */
  private cleanupOldTransactions(): void {
    const maxAge = 30 * 60 * 1000; // 30 minutes
    const now = Date.now();

    for (const [nonce, pending] of this.pendingTransactions) {
      if (pending.status !== "pending" && now - pending.timestamp > maxAge) {
        this.pendingTransactions.delete(nonce);
        this.confirmedNonces.delete(nonce);
      }
    }
  }

  /**
   * Get comprehensive nonce statistics
   */
  getStats(): {
    currentNonce: number;
    pendingCount: number;
    confirmedCount: number;
    failedCount: number;
    isRunning: boolean;
    autoSpeedUp: boolean;
    oldestPendingAge: number;
  } {
    let pendingCount = 0;
    let confirmedCount = 0;
    let failedCount = 0;
    let oldestPendingAge = 0;

    for (const pending of this.pendingTransactions.values()) {
      switch (pending.status) {
        case "pending":
          pendingCount++;
          const age = Date.now() - pending.timestamp;
          if (age > oldestPendingAge) oldestPendingAge = age;
          break;
        case "confirmed":
          confirmedCount++;
          break;
        case "failed":
        case "replaced":
          failedCount++;
          break;
      }
    }

    return {
      currentNonce: this.currentNonce,
      pendingCount,
      confirmedCount,
      failedCount,
      isRunning: this.isRunning,
      autoSpeedUp: this.autoSpeedUpEnabled,
      oldestPendingAge: Math.floor(oldestPendingAge / 1000),
    };
  }

  /**
   * Reset nonce manager (use after blockchain reorg or critical failure)
   */
  async reset(): Promise<void> {
    this.stop(); // Stop monitor first
    this.pendingTransactions.clear();
    this.confirmedNonces.clear();
    this.currentNonce = -1;
    await this.syncNonce();
    this.startPendingMonitor(); // Restart monitor
    console.log(`🔄 Nonce manager reset (nonce: ${this.currentNonce})`);
  }

  /**
   * Acquire mutex lock
   */
  private async acquireLock(): Promise<() => void> {
    let unlock: () => void;
    const newMutex = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    
    const previousMutex = this.mutex;
    this.mutex = newMutex;
    
    await previousMutex;
    return unlock!;
  }
}

// Export singleton
export const nonceManager = NonceManager.getInstance();
