// ========================================
// LIQUIDITY FILTER - PHASE 3
// Filters pools by minimum liquidity threshold
// ========================================

import { Pool, DEXType } from "../types";
import { priceOracle } from "../utils/priceOracle";

// Minimum liquidity thresholds
const DEFAULT_MIN_LIQUIDITY_USD = 10000; // $10k default

export class LiquidityFilter {
  private minLiquidityUSD: number;
  private static instance: LiquidityFilter;

  private constructor() {
    this.minLiquidityUSD = DEFAULT_MIN_LIQUIDITY_USD;
  }

  public static getInstance(): LiquidityFilter {
    if (!LiquidityFilter.instance) {
      LiquidityFilter.instance = new LiquidityFilter();
    }
    return LiquidityFilter.instance;
  }

  /**
   * Set minimum liquidity threshold
   */
  setMinLiquidity(minUSD: number): void {
    this.minLiquidityUSD = minUSD;
  }

  /**
   * Filter pools by minimum liquidity
   */
  async filterByLiquidity(pools: Pool[]): Promise<Pool[]> {
    const filtered: Pool[] = [];
    const ethPrice = await priceOracle.getETHPrice();

    for (const pool of pools) {
      const liquidityUSD = await this.estimateLiquidityUSD(pool, ethPrice);
      
      if (liquidityUSD >= this.minLiquidityUSD) {
        filtered.push(pool);
      }
    }

    return filtered;
  }

  /**
   * Estimate pool liquidity in USD
   */
  async estimateLiquidityUSD(pool: Pool, ethPrice?: number): Promise<number> {
    if (!ethPrice) {
      ethPrice = await priceOracle.getETHPrice();
    }

    // V2 pools: estimate from reserves
    if (pool.reserves) {
      return this.estimateV2LiquidityUSD(pool, ethPrice);
    }

    // V3 pools: estimate from liquidity and price
    if (pool.liquidity !== undefined && pool.sqrtPriceX96) {
      return this.estimateV3LiquidityUSD(pool, ethPrice);
    }

    return 0;
  }

  /**
   * Estimate V2 pool liquidity
   */
  private estimateV2LiquidityUSD(pool: Pool, ethPrice: number): number {
    if (!pool.reserves) return 0;

    const { reserve0, reserve1 } = pool.reserves;
    
    // Calculate value of each reserve
    const value0 = this.tokenValueUSD(
      reserve0,
      pool.token0.decimals,
      pool.token0.symbol,
      ethPrice
    );
    
    const value1 = this.tokenValueUSD(
      reserve1,
      pool.token1.decimals,
      pool.token1.symbol,
      ethPrice
    );

    // Total liquidity is 2x one side (since they should be equal value)
    return value0 + value1;
  }

  /**
   * Estimate V3 pool liquidity
   */
  private estimateV3LiquidityUSD(pool: Pool, ethPrice: number): number {
    if (!pool.liquidity || !pool.sqrtPriceX96) return 0;

    // V3 liquidity is more complex - approximate using sqrt(x*y) = L
    // Total value ≈ 2 * L * sqrt(price) for balanced position
    
    const sqrtPrice = Number(pool.sqrtPriceX96) / 2 ** 96;
    const price = sqrtPrice * sqrtPrice;
    
    const liquidity = Number(pool.liquidity);
    
    // Adjust for token decimals
    const decimalAdjustment = Math.pow(
      10,
      (pool.token0.decimals + pool.token1.decimals) / 2 - 18
    );
    
    // Estimate total value
    const estimatedValue = 2 * liquidity * sqrtPrice * decimalAdjustment;
    
    // Convert to USD based on token types
    const isEthPair = this.isEthToken(pool.token0.symbol) || 
                       this.isEthToken(pool.token1.symbol);
    
    if (isEthPair) {
      return estimatedValue * ethPrice;
    }
    
    // For stablecoin pairs, value is approximately the liquidity itself
    const isStablePair = this.isStablecoin(pool.token0.symbol) && 
                          this.isStablecoin(pool.token1.symbol);
    
    if (isStablePair) {
      return estimatedValue;
    }

    // Default: assume ETH-like value
    return estimatedValue * ethPrice;
  }

  /**
   * Calculate token value in USD
   */
  private tokenValueUSD(
    amount: bigint,
    decimals: number,
    symbol: string,
    ethPrice: number
  ): number {
    const amountFloat = Number(amount) / Math.pow(10, decimals);

    if (this.isStablecoin(symbol)) {
      return amountFloat;
    }

    if (this.isEthToken(symbol)) {
      return amountFloat * ethPrice;
    }

    // For other tokens, estimate based on typical value
    // This is a rough approximation
    return amountFloat * ethPrice; // Assume ETH-like value
  }

  /**
   * Check if token is a stablecoin
   */
  private isStablecoin(symbol: string): boolean {
    const stables = ["USDC", "USDBC", "USDT", "DAI", "FRAX", "LUSD", "SUSD"];
    return stables.includes(symbol.toUpperCase());
  }

  /**
   * Check if token is ETH or ETH derivative
   */
  private isEthToken(symbol: string): boolean {
    const ethTokens = ["ETH", "WETH", "CBETH", "WSTETH", "WEETH", "RETH", "STETH"];
    return ethTokens.includes(symbol.toUpperCase());
  }

  /**
   * Get pools sorted by liquidity
   */
  async sortByLiquidity(pools: Pool[], descending: boolean = true): Promise<Pool[]> {
    const ethPrice = await priceOracle.getETHPrice();
    
    const poolsWithLiquidity = await Promise.all(
      pools.map(async (pool) => ({
        pool,
        liquidity: await this.estimateLiquidityUSD(pool, ethPrice),
      }))
    );

    poolsWithLiquidity.sort((a, b) => 
      descending ? b.liquidity - a.liquidity : a.liquidity - b.liquidity
    );

    return poolsWithLiquidity.map(p => p.pool);
  }

  /**
   * Get liquidity statistics
   */
  async getLiquidityStats(pools: Pool[]): Promise<{
    totalLiquidity: number;
    avgLiquidity: number;
    minLiquidity: number;
    maxLiquidity: number;
    poolsAboveThreshold: number;
    poolsBelowThreshold: number;
  }> {
    const ethPrice = await priceOracle.getETHPrice();
    
    const liquidities = await Promise.all(
      pools.map(pool => this.estimateLiquidityUSD(pool, ethPrice))
    );

    const totalLiquidity = liquidities.reduce((a, b) => a + b, 0);
    const avgLiquidity = totalLiquidity / liquidities.length;
    const minLiquidity = Math.min(...liquidities);
    const maxLiquidity = Math.max(...liquidities);
    
    const poolsAboveThreshold = liquidities.filter(l => l >= this.minLiquidityUSD).length;
    const poolsBelowThreshold = liquidities.filter(l => l < this.minLiquidityUSD).length;

    return {
      totalLiquidity,
      avgLiquidity,
      minLiquidity,
      maxLiquidity,
      poolsAboveThreshold,
      poolsBelowThreshold,
    };
  }
}

// Export singleton
export const liquidityFilter = LiquidityFilter.getInstance();
