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
      withdrawalThresholdUSD: 100,   // Withdraw when profit > $100
      coldWalletAddress: "",          // Set during initialization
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
   * Withdraw specific token profits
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

      // Execute withdrawal
      const tx = await this.contract.withdrawProfits(tokenAddress, amount);
      const receipt = await tx.wait();

      // Get token info for logging
      const tokenContract = new ethers.Contract(
        tokenAddress,
        ["function symbol() view returns (string)", "function decimals() view returns (uint8)"],
        this.provider
      );
      const [symbol, decimals] = await Promise.all([
        tokenContract.symbol().catch(() => "UNKNOWN"),
        tokenContract.decimals().catch(() => 18),
      ]);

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
    
    for (const balance of balances) {
      // Skip if below threshold
      if (balance.valueUSD < this.config.withdrawalThresholdUSD) {
        continue;
      }

      // Calculate amount to withdraw (keep reserve)
      const reserveRatio = this.config.keepReserveUSD / balance.valueUSD;
      const withdrawRatio = Math.max(0, 1 - reserveRatio);
      const withdrawAmount = BigInt(Math.floor(Number(balance.balance) * withdrawRatio));

      if (withdrawAmount <= 0n) continue;

      const result = await this.withdrawToken(balance.token, withdrawAmount);
      
      if (result.success && result.txHash) {
        const record = this.withdrawalHistory[this.withdrawalHistory.length - 1];
        withdrawals.push(record);
        totalUSD += record.valueUSD;
      } else {
        errors.push(`${balance.symbol}: ${result.error}`);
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
