// ========================================
// PRICE ORACLE - PHASE 1 IMPLEMENTATION
// Fetches real-time prices from Chainlink
// ========================================

import { ethers } from "ethers";
import { CHAINLINK_FEEDS, RPC_URLS } from "../config/constants";
import { PriceData } from "../types";

// Chainlink Aggregator V3 Interface ABI
const AGGREGATOR_ABI = [
  "function latestRoundData() external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() external view returns (uint8)",
  "function description() external view returns (string memory)",
];

export class PriceOracle {
  private provider: ethers.JsonRpcProvider;
  private priceCache: Map<string, PriceData> = new Map();
  private cacheTimeout = 30000; // 30 seconds cache
  private static instance: PriceOracle;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  // Singleton pattern for global access
  public static getInstance(): PriceOracle {
    if (!PriceOracle.instance) {
      PriceOracle.instance = new PriceOracle();
    }
    return PriceOracle.instance;
  }

  /**
   * Get ETH price in USD from Chainlink
   */
  async getETHPrice(): Promise<number> {
    return this.getPriceFromFeed("ETH", CHAINLINK_FEEDS.ETH_USD);
  }

  /**
   * Get BTC price in USD from Chainlink
   */
  async getBTCPrice(): Promise<number> {
    return this.getPriceFromFeed("BTC", CHAINLINK_FEEDS.BTC_USD);
  }

  /**
   * Get USDC price in USD from Chainlink
   */
  async getUSDCPrice(): Promise<number> {
    return this.getPriceFromFeed("USDC", CHAINLINK_FEEDS.USDC_USD);
  }

  /**
   * Get price from a specific Chainlink feed
   */
  private async getPriceFromFeed(symbol: string, feedAddress: string): Promise<number> {
    // Check cache first
    const cached = this.priceCache.get(symbol);
    if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
      return cached.priceUSD;
    }

    try {
      const aggregator = new ethers.Contract(feedAddress, AGGREGATOR_ABI, this.provider);
      
      const [roundData, decimals] = await Promise.all([
        aggregator.latestRoundData(),
        aggregator.decimals(),
      ]);

      const price = Number(roundData.answer) / Math.pow(10, Number(decimals));

      // Update cache
      this.priceCache.set(symbol, {
        symbol,
        priceUSD: price,
        timestamp: Date.now(),
        source: "Chainlink",
      });

      return price;
    } catch (error) {
      console.error(`Error fetching ${symbol} price from Chainlink:`, error);
      
      // Return cached value if available, even if stale
      if (cached) {
        console.warn(`Using stale cached price for ${symbol}`);
        return cached.priceUSD;
      }
      
      throw new Error(`Failed to fetch ${symbol} price`);
    }
  }

  /**
   * Convert token amount to USD value
   */
  async toUSD(symbol: string, amount: bigint, decimals: number): Promise<number> {
    let price: number;
    
    switch (symbol.toUpperCase()) {
      case "ETH":
      case "WETH":
      case "CBETH":
      case "WSTETH":
      case "WEETH":
        price = await this.getETHPrice();
        break;
      case "BTC":
      case "WBTC":
      case "CBBTC":
        price = await this.getBTCPrice();
        break;
      case "USDC":
      case "USDBC":
      case "DAI":
      case "USDT":
        price = await this.getUSDCPrice();
        break;
      default:
        // For unknown tokens, try ETH price as fallback
        console.warn(`Unknown token ${symbol}, using ETH price as estimate`);
        price = await this.getETHPrice();
    }

    const amountFloat = Number(amount) / Math.pow(10, decimals);
    return amountFloat * price;
  }

  /**
   * Convert USD value to token amount
   */
  async fromUSD(symbol: string, usdAmount: number, decimals: number): Promise<bigint> {
    let price: number;
    
    switch (symbol.toUpperCase()) {
      case "ETH":
      case "WETH":
        price = await this.getETHPrice();
        break;
      case "BTC":
      case "CBBTC":
        price = await this.getBTCPrice();
        break;
      default:
        price = 1; // Stablecoins
    }

    const tokenAmount = (usdAmount / price) * Math.pow(10, decimals);
    return BigInt(Math.floor(tokenAmount));
  }

  /**
   * Get gas cost in USD
   */
  async getGasCostUSD(gasUsed: bigint, gasPriceWei: bigint): Promise<number> {
    const ethPrice = await this.getETHPrice();
    const gasCostETH = Number(gasUsed * gasPriceWei) / 1e18;
    return gasCostETH * ethPrice;
  }

  /**
   * Clear price cache (for testing or manual refresh)
   */
  clearCache(): void {
    this.priceCache.clear();
  }

  /**
   * Get all cached prices
   */
  getCachedPrices(): Map<string, PriceData> {
    return new Map(this.priceCache);
  }
}

// Export singleton instance
export const priceOracle = PriceOracle.getInstance();
