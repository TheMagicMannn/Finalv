// ========================================
// PROFIT MANAGER - PHASE 4
// Auto-withdrawal and profit tracking
// ========================================

import { ethers } from "ethers";
import { RPC_URLS, TOKENS, CONTRACT_ADDRESS } from "../config/constants";
import { priceOracle } from "../utils/priceOracle";

// Profit configuration
interface ProfitConfig {
  withdrawalThresholdUSD: number;  // Minimum profit to trigger withdrawal
  coldWalletAddress: string;        // Address to send profits to
  keepReserveUSD: number;           // Keep this much in contract for gas
  autoWithdrawEnabled: boolean;
  checkIntervalMs: number;
}

// Token balance with USD value
interface TokenBalance {
  token: string;
  symbol: string;
  balance: bigint;
  decimals: number;
  valueUSD: number;
}

// Withdrawal record
interface WithdrawalRecord {
  txHash: string;
  token: string;
  amount: bigint;
  valueUSD: number;
  timestamp: number;
  toAddress: string;
}

// Contract ABI for profit withdrawal (including batch and ETH withdrawal)
const PROFIT_WITHDRAWAL_ABI = [
  "function withdrawProfits(address token, uint256 amount) external",
  "function batchWithdrawProfits(address[] tokens, uint256[] amounts) external",
  "function rescueTokens(address token, uint256 amount) external",
  "function rescueETH() external",
  "function owner() external view returns (address)",
  "event ProfitWithdrawn(address indexed token, uint256 amount)",
];

export class ProfitManager {
  private provider: ethers.JsonRpcProvider;
  private wallet: ethers.Wallet | null = null;
  private contract: ethers.Contract | null = null;
  private config: ProfitConfig;
  private withdrawalHistory: WithdrawalRecord[] = [];
  private totalProfitUSD = 0;
  private totalWithdrawnUSD = 0;
  private checkInterval: NodeJS.Timeout | null = null;
  private static instance: ProfitManager;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
    this.config = {
      withdrawalThresholdUSD: parseFloat(process.env.PROFIT_WITHDRAWAL_THRESHOLD_ETH || "100"),
      coldWalletAddress: process.env.PROFIT_WITHDRAWAL_ADDRESS || "",
      keepReserveUSD: 50,             // Keep $50 for gas
      autoWithdrawEnabled: false,
      checkIntervalMs: 60000,         // Check every minute
    };
  }

  public static getInstance(): ProfitManager {
    if (!ProfitManager.instance) {
      ProfitManager.instance = new ProfitManager();
    }
    return ProfitManager.instance;
  }

  /**
   * Initialize profit manager
   */
  async initialize(
    wallet: ethers.Wallet,
    config?: Partial<ProfitConfig>
  ): Promise<void> {
    this.wallet = wallet;
    
    // Merge config
    if (config) {
      this.config = { ...this.config, ...config };
    }
    
    // Default cold wallet to the owner's wallet
    if (!this.config.coldWalletAddress) {
      this.config.coldWalletAddress = wallet.address;
    }

    // Initialize contract if available
    if (CONTRACT_ADDRESS) {
      this.contract = new ethers.Contract(
        CONTRACT_ADDRESS,
        PROFIT_WITHDRAWAL_ABI,
        wallet
      );
    }

    console.log(`✓ Profit manager initialized`);
    console.log(`  Withdrawal threshold: $${this.config.withdrawalThresholdUSD}`);
    console.log(`  Cold wallet: ${this.config.coldWalletAddress.slice(0, 10)}...`);
    console.log(`  Auto-withdraw: ${this.config.autoWithdrawEnabled ? "enabled" : "disabled"}`);

    // Start auto-withdrawal if enabled
    if (this.config.autoWithdrawEnabled) {
      this.startAutoWithdraw();
    }
  }

  /**
   * Configure profit manager
   */
  configure(config: Partial<ProfitConfig>): void {
    this.config = { ...this.config, ...config };
    
    // Restart auto-withdraw if setting changed
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    
    if (this.config.autoWithdrawEnabled) {
      this.startAutoWithdraw();
    }
  }

  /**
   * Get all token balances in contract
   */
  async getContractBalances(): Promise<TokenBalance[]> {
    if (!CONTRACT_ADDRESS) return [];

    const balances: TokenBalance[] = [];
    const tokens = Object.values(TOKENS);

    for (const token of tokens) {
      try {
        const tokenContract = new ethers.Contract(
          token.address,
          ["function balanceOf(address) view returns (uint256)"],
          this.provider
        );

        const balance = await tokenContract.balanceOf(CONTRACT_ADDRESS);
        
        if (balance > 0n) {
          const valueUSD = await priceOracle.toUSD(
            token.symbol,
            balance,
            token.decimals
          );

          balances.push({
            token: token.address,
            symbol: token.symbol,
            balance,
            decimals: token.decimals,
            valueUSD,
          });
        }
      } catch {
        // Token might not exist or other error
      }
    }

    // Also check ETH balance
    const ethBalance = await this.provider.getBalance(CONTRACT_ADDRESS);
    if (ethBalance > 0n) {
      const ethValueUSD = await priceOracle.toUSD("ETH", ethBalance, 18);
      balances.push({
        token: ethers.ZeroAddress,
        symbol: "ETH",
        balance: ethBalance,
        decimals: 18,
        valueUSD: ethValueUSD,
      });
    }

    return balances.sort((a, b) => b.valueUSD - a.valueUSD);
  }

  /**
   * Get total contract value in USD
   */
  async getTotalContractValueUSD(): Promise<number> {
    const balances = await this.getContractBalances();
    return balances.reduce((sum, b) => sum + b.valueUSD, 0);
  }

  /**
   * Withdraw specific token profits from contract
   * Handles both ERC20 tokens and native ETH
   */
  async withdrawToken(
    tokenAddress: string,
    amount: bigint,
    toAddress?: string
  ): Promise<{
    success: boolean;
    txHash?: string;
    error?: string;
  }> {
    if (!this.wallet || !this.contract) {
      return { success: false, error: "Not initialized" };
    }

    const destination = toAddress || this.config.coldWalletAddress;

    try {
      // Check if we're the owner
      const owner = await this.contract.owner();
      if (owner.toLowerCase() !== this.wallet.address.toLowerCase()) {
        return { success: false, error: "Not contract owner" };
      }

      let tx: ethers.TransactionResponse;
      let symbol: string;
      let decimals: number;

      if (tokenAddress === ethers.ZeroAddress) {
        // ETH withdrawal via rescueETH
        tx = await this.contract.rescueETH();
        symbol = "ETH";
        decimals = 18;
      } else {
        // ERC20 withdrawal
        tx = await this.contract.withdrawProfits(tokenAddress, amount);
        
        // Get token info for logging
        const tokenContract = new ethers.Contract(
          tokenAddress,
          ["function symbol() view returns (string)", "function decimals() view returns (uint8)"],
          this.provider
        );
        [symbol, decimals] = await Promise.all([
          tokenContract.symbol().catch(() => "UNKNOWN"),
          tokenContract.decimals().catch(() => 18),
        ]);
      }

      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) {
        return { success: false, error: "Transaction reverted" };
      }

      const valueUSD = await priceOracle.toUSD(symbol, amount, decimals);

      // Record withdrawal
      const record: WithdrawalRecord = {
        txHash: receipt.hash,
        token: tokenAddress,
        amount,
        valueUSD,
        timestamp: Date.now(),
        toAddress: destination,
      };
      this.withdrawalHistory.push(record);
      this.totalWithdrawnUSD += valueUSD;

      console.log(`✅ Withdrew ${ethers.formatUnits(amount, decimals)} ${symbol} ($${valueUSD.toFixed(2)})`);

      return { success: true, txHash: receipt.hash };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Withdraw all profits above threshold
   * Uses BigInt-safe math to avoid Number overflow for large token balances
   * Supports batch withdrawal for gas efficiency
   */
  async withdrawAllProfits(): Promise<{
    success: boolean;
    withdrawals: WithdrawalRecord[];
    totalUSD: number;
    errors: string[];
  }> {
    const withdrawals: WithdrawalRecord[] = [];
    const errors: string[] = [];
    let totalUSD = 0;

    const balances = await this.getContractBalances();
    
    // Separate ERC20 tokens for batch withdrawal and ETH
    const erc20Withdrawals: { token: string; amount: bigint; symbol: string }[] = [];
    let ethWithdrawal: { amount: bigint } | null = null;

    for (const balance of balances) {
      // Skip if below threshold
      if (balance.valueUSD < this.config.withdrawalThresholdUSD) {
        continue;
      }

      // Calculate amount to withdraw using BigInt-safe math
      // reserveRatio = keepReserveUSD / valueUSD (as percentage in basis points)
      const reserveRatioBps = balance.valueUSD > 0
        ? BigInt(Math.floor((this.config.keepReserveUSD / balance.valueUSD) * 10000))
        : 10000n;
      
      // Clamp reserve ratio to [0, 10000] bps
      const clampedReserveBps = reserveRatioBps > 10000n ? 10000n : reserveRatioBps;
      const withdrawBps = 10000n - clampedReserveBps;
      
      // BigInt-safe withdrawal calculation: amount * withdrawBps / 10000
      const withdrawAmount = (balance.balance * withdrawBps) / 10000n;

      if (withdrawAmount <= 0n) continue;

      if (balance.token === ethers.ZeroAddress) {
        ethWithdrawal = { amount: withdrawAmount };
      } else {
        erc20Withdrawals.push({
          token: balance.token,
          amount: withdrawAmount,
          symbol: balance.symbol,
        });
      }
    }

    // Try batch withdrawal for ERC20 tokens (gas-efficient)
    if (erc20Withdrawals.length > 1 && this.contract) {
      try {
        const tokens = erc20Withdrawals.map(w => w.token);
        const amounts = erc20Withdrawals.map(w => w.amount);
        
        const tx = await this.contract.batchWithdrawProfits(tokens, amounts);
        const receipt = await tx.wait();
        
        if (receipt && receipt.status === 1) {
          for (const w of erc20Withdrawals) {
            const decimals = balances.find(b => b.token === w.token)?.decimals || 18;
            const valueUSD = await priceOracle.toUSD(w.symbol, w.amount, decimals);
            
            const record: WithdrawalRecord = {
              txHash: receipt.hash,
              token: w.token,
              amount: w.amount,
              valueUSD,
              timestamp: Date.now(),
              toAddress: this.config.coldWalletAddress,
            };
            withdrawals.push(record);
            this.withdrawalHistory.push(record);
            totalUSD += valueUSD;
            this.totalWithdrawnUSD += valueUSD;
          }
          console.log(`✅ Batch withdrew ${erc20Withdrawals.length} tokens ($${totalUSD.toFixed(2)} total)`);
        }
      } catch (batchError: any) {
        // Fallback to individual withdrawals if batch fails
        console.warn("⚠️ Batch withdrawal failed, falling back to individual:", batchError.message);
        for (const w of erc20Withdrawals) {
          const result = await this.withdrawToken(w.token, w.amount);
          if (result.success && result.txHash) {
            const record = this.withdrawalHistory[this.withdrawalHistory.length - 1];
            withdrawals.push(record);
            totalUSD += record.valueUSD;
          } else {
            errors.push(`${w.symbol}: ${result.error}`);
          }
        }
      }
    } else {
      // Single token or no contract - withdraw individually
      for (const w of erc20Withdrawals) {
        const result = await this.withdrawToken(w.token, w.amount);
        if (result.success && result.txHash) {
          const record = this.withdrawalHistory[this.withdrawalHistory.length - 1];
          withdrawals.push(record);
          totalUSD += record.valueUSD;
        } else {
          errors.push(`${w.symbol}: ${result.error}`);
        }
      }
    }

    // Withdraw ETH separately
    if (ethWithdrawal) {
      const result = await this.withdrawToken(ethers.ZeroAddress, ethWithdrawal.amount);
      if (result.success && result.txHash) {
        const record = this.withdrawalHistory[this.withdrawalHistory.length - 1];
        withdrawals.push(record);
        totalUSD += record.valueUSD;
      } else {
        errors.push(`ETH: ${result.error}`);
      }
    }

    return {
      success: errors.length === 0,
      withdrawals,
      totalUSD,
      errors,
    };
  }

  /**
   * Record profit from successful arbitrage
   */
  recordProfit(profitUSD: number): void {
    this.totalProfitUSD += profitUSD;
  }

  /**
   * Start automatic profit withdrawal
   */
  private startAutoWithdraw(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
    }

    this.checkInterval = setInterval(async () => {
      try {
        const totalValue = await this.getTotalContractValueUSD();
        
        if (totalValue > this.config.withdrawalThresholdUSD + this.config.keepReserveUSD) {
          console.log(`\n💰 Auto-withdrawing profits (total: $${totalValue.toFixed(2)})...`);
          await this.withdrawAllProfits();
        }
      } catch (error) {
        console.error("Auto-withdraw check failed:", error);
      }
    }, this.config.checkIntervalMs);

    console.log(`✓ Auto-withdrawal started (checking every ${this.config.checkIntervalMs / 1000}s)`);
  }

  /**
   * Stop automatic profit withdrawal
   */
  stopAutoWithdraw(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
  }

  /**
   * Get profit statistics
   */
  getStats(): {
    totalProfitUSD: number;
    totalWithdrawnUSD: number;
    pendingProfitUSD: number;
    withdrawalCount: number;
    config: ProfitConfig;
  } {
    return {
      totalProfitUSD: this.totalProfitUSD,
      totalWithdrawnUSD: this.totalWithdrawnUSD,
      pendingProfitUSD: this.totalProfitUSD - this.totalWithdrawnUSD,
      withdrawalCount: this.withdrawalHistory.length,
      config: this.config,
    };
  }

  /**
   * Get withdrawal history
   */
  getWithdrawalHistory(): WithdrawalRecord[] {
    return [...this.withdrawalHistory];
  }

  /**
   * Export profit report
   */
  exportReport(): string {
    const stats = this.getStats();
    const history = this.getWithdrawalHistory();

    let report = `
=== PROFIT REPORT ===
Generated: ${new Date().toISOString()}

SUMMARY
-------
Total Profit: $${stats.totalProfitUSD.toFixed(2)}
Total Withdrawn: $${stats.totalWithdrawnUSD.toFixed(2)}
Pending: $${stats.pendingProfitUSD.toFixed(2)}
Withdrawals: ${stats.withdrawalCount}

CONFIGURATION
-------------
Threshold: $${stats.config.withdrawalThresholdUSD}
Reserve: $${stats.config.keepReserveUSD}
Cold Wallet: ${stats.config.coldWalletAddress}
Auto-withdraw: ${stats.config.autoWithdrawEnabled}

WITHDRAWAL HISTORY
------------------
`;

    for (const w of history) {
      report += `${new Date(w.timestamp).toISOString()} | $${w.valueUSD.toFixed(2)} | ${w.txHash.slice(0, 10)}...\n`;
    }

    return report;
  }
}

// Export singleton
export const profitManager = ProfitManager.getInstance();
