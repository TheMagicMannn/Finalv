// ========================================
// POOL DISCOVERY - REAL FACTORY QUERIES
// Discovers pools from DEX factory contracts
// ========================================

import { ethers } from "ethers";
import { Pool, Token, DEXType } from "../types";
import { DEX_FACTORIES, TOKENS, RPC_URLS } from "../config/constants";

// Factory ABIs
const UNISWAP_V2_FACTORY_ABI = [
  "function allPairsLength() external view returns (uint256)",
  "function allPairs(uint256) external view returns (address)",
  "function getPair(address tokenA, address tokenB) external view returns (address)",
];

const UNISWAP_V3_FACTORY_ABI = [
  "function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address)",
];

const POOL_V2_ABI = [
  "function token0() external view returns (address)",
  "function token1() external view returns (address)",
  "function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function totalSupply() external view returns (uint256)",
];

const POOL_V3_ABI = [
  "function token0() external view returns (address)",
  "function token1() external view returns (address)",
  "function fee() external view returns (uint24)",
  "function liquidity() external view returns (uint128)",
  "function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
];

const ERC20_ABI = [
  "function symbol() external view returns (string)",
  "function decimals() external view returns (uint8)",
  "function name() external view returns (string)",
];

// Known tokens for faster lookup
const KNOWN_TOKENS: Map<string, Token> = new Map(
  Object.values(TOKENS).map(t => [t.address.toLowerCase(), t])
);

// Fee tiers for V3 pools
const V3_FEE_TIERS = [100, 500, 3000, 10000];

export class PoolDiscovery {
  private provider: ethers.JsonRpcProvider;
  private discoveredPools: Pool[] = [];
  private tokenCache: Map<string, Token> = new Map(KNOWN_TOKENS);
  private static instance: PoolDiscovery;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): PoolDiscovery {
    if (!PoolDiscovery.instance) {
      PoolDiscovery.instance = new PoolDiscovery();
    }
    return PoolDiscovery.instance;
  }

  /**
   * Discover all pools from all configured DEXs
   */
  async discoverAllPools(minLiquidityUSD: number = 10000): Promise<Pool[]> {
    console.log("🔍 Starting pool discovery...\n");
    this.discoveredPools = [];

    // Discover V2 pools
    await this.discoverV2Pools(DEX_FACTORIES.uniswapV2, DEXType.UniswapV2, "Uniswap V2");
    await this.discoverV2Pools(DEX_FACTORIES.aerodromeV2, DEXType.AerodromeV2, "Aerodrome V2");
    await this.discoverV2Pools(DEX_FACTORIES.baseSwap, DEXType.BaseSwap, "BaseSwap");

    // Discover V3 pools
    await this.discoverV3Pools(DEX_FACTORIES.uniswapV3, DEXType.UniswapV3, "Uniswap V3");
    await this.discoverV3Pools(DEX_FACTORIES.sushiSwapV3, DEXType.SushiSwapV3, "SushiSwap V3");
    await this.discoverV3Pools(DEX_FACTORIES.pancakeSwapV3, DEXType.PancakeSwapV3, "PancakeSwap V3");
    await this.discoverV3Pools(DEX_FACTORIES.aerodromeV3, DEXType.AerodromeV3, "Aerodrome V3");

    console.log(`\n✅ Total pools discovered: ${this.discoveredPools.length}`);
    return this.discoveredPools;
  }

  /**
   * Discover V2-style pools for known token pairs
   */
  private async discoverV2Pools(
    factoryAddress: string,
    dexType: DEXType,
    dexName: string
  ): Promise<void> {
    if (!factoryAddress || factoryAddress === ethers.ZeroAddress) {
      console.log(`⚠️  ${dexName}: No factory address configured`);
      return;
    }

    console.log(`📊 Discovering ${dexName} pools...`);
    const factory = new ethers.Contract(factoryAddress, UNISWAP_V2_FACTORY_ABI, this.provider);
    const tokens = Object.values(TOKENS);
    let poolCount = 0;

    // Check pairs between all known tokens
    for (let i = 0; i < tokens.length; i++) {
      for (let j = i + 1; j < tokens.length; j++) {
        try {
          const pairAddress = await factory.getPair(tokens[i].address, tokens[j].address);
          
          if (pairAddress && pairAddress !== ethers.ZeroAddress) {
            const pool = await this.fetchV2PoolData(pairAddress, dexType);
            if (pool) {
              this.discoveredPools.push(pool);
              poolCount++;
            }
          }
        } catch (error) {
          // Pair doesn't exist, continue
        }
      }
    }

    console.log(`   Found ${poolCount} pools`);
  }

  /**
   * Fetch V2 pool data
   */
  private async fetchV2PoolData(
    poolAddress: string,
    dexType: DEXType
  ): Promise<Pool | null> {
    try {
      const pool = new ethers.Contract(poolAddress, POOL_V2_ABI, this.provider);
      
      const [token0Addr, token1Addr, reserves] = await Promise.all([
        pool.token0(),
        pool.token1(),
        pool.getReserves(),
      ]);

      const token0 = await this.getTokenInfo(token0Addr);
      const token1 = await this.getTokenInfo(token1Addr);

      if (!token0 || !token1) return null;

      // Skip pools with very low liquidity
      if (reserves.reserve0 === 0n || reserves.reserve1 === 0n) {
        return null;
      }

      return {
        address: poolAddress,
        token0,
        token1,
        dex: dexType,
        reserves: {
          reserve0: BigInt(reserves.reserve0),
          reserve1: BigInt(reserves.reserve1),
        },
        lastUpdated: Date.now(),
      };
    } catch (error) {
      return null;
    }
  }

  /**
   * Discover V3-style pools for known token pairs
   */
  private async discoverV3Pools(
    factoryAddress: string,
    dexType: DEXType,
    dexName: string
  ): Promise<void> {
    if (!factoryAddress || factoryAddress === ethers.ZeroAddress) {
      console.log(`⚠️  ${dexName}: No factory address configured`);
      return;
    }

    console.log(`📊 Discovering ${dexName} pools...`);
    const factory = new ethers.Contract(factoryAddress, UNISWAP_V3_FACTORY_ABI, this.provider);
    const tokens = Object.values(TOKENS);
    let poolCount = 0;

    // Check pairs between all known tokens at all fee tiers
    for (let i = 0; i < tokens.length; i++) {
      for (let j = i + 1; j < tokens.length; j++) {
        for (const feeTier of V3_FEE_TIERS) {
          try {
            const poolAddress = await factory.getPool(
              tokens[i].address,
              tokens[j].address,
              feeTier
            );
            
            if (poolAddress && poolAddress !== ethers.ZeroAddress) {
              const pool = await this.fetchV3PoolData(poolAddress, dexType, feeTier);
              if (pool) {
                this.discoveredPools.push(pool);
                poolCount++;
              }
            }
          } catch (error) {
            // Pool doesn't exist at this fee tier, continue
          }
        }
      }
    }

    console.log(`   Found ${poolCount} pools`);
  }

  /**
   * Fetch V3 pool data
   */
  private async fetchV3PoolData(
    poolAddress: string,
    dexType: DEXType,
    feeTier: number
  ): Promise<Pool | null> {
    try {
      const pool = new ethers.Contract(poolAddress, POOL_V3_ABI, this.provider);
      
      const [token0Addr, token1Addr, liquidity, slot0] = await Promise.all([
        pool.token0(),
        pool.token1(),
        pool.liquidity(),
        pool.slot0(),
      ]);

      const token0 = await this.getTokenInfo(token0Addr);
      const token1 = await this.getTokenInfo(token1Addr);

      if (!token0 || !token1) return null;

      // Skip pools with zero liquidity
      if (liquidity === 0n) {
        return null;
      }

      return {
        address: poolAddress,
        token0,
        token1,
        dex: dexType,
        feeTier,
        liquidity: BigInt(liquidity),
        sqrtPriceX96: BigInt(slot0.sqrtPriceX96),
        tick: slot0.tick,
        lastUpdated: Date.now(),
      };
    } catch (error) {
      return null;
    }
  }

  /**
   * Get token info (from cache or on-chain)
   */
  private async getTokenInfo(address: string): Promise<Token | null> {
    const normalizedAddress = address.toLowerCase();
    
    // Check cache first
    if (this.tokenCache.has(normalizedAddress)) {
      return this.tokenCache.get(normalizedAddress)!;
    }

    try {
      const token = new ethers.Contract(address, ERC20_ABI, this.provider);
      
      const [symbol, decimals, name] = await Promise.all([
        token.symbol(),
        token.decimals(),
        token.name().catch(() => "Unknown"),
      ]);

      const tokenInfo: Token = {
        address,
        symbol,
        decimals: Number(decimals),
        name,
      };

      this.tokenCache.set(normalizedAddress, tokenInfo);
      return tokenInfo;
    } catch (error) {
      return null;
    }
  }

  /**
   * Refresh pool reserves/liquidity
   */
  async refreshPoolData(pool: Pool): Promise<Pool | null> {
    if (pool.reserves) {
      return this.fetchV2PoolData(pool.address, pool.dex);
    } else if (pool.liquidity !== undefined) {
      return this.fetchV3PoolData(pool.address, pool.dex, pool.feeTier || 3000);
    }
    return pool;
  }

  /**
   * Refresh all pools
   */
  async refreshAllPools(): Promise<Pool[]> {
    console.log("🔄 Refreshing pool data...");
    const refreshed: Pool[] = [];

    for (const pool of this.discoveredPools) {
      const updated = await this.refreshPoolData(pool);
      if (updated) {
        refreshed.push(updated);
      }
    }

    this.discoveredPools = refreshed;
    console.log(`   Refreshed ${refreshed.length} pools`);
    return refreshed;
  }

  /**
   * Get pools for a specific token pair
   */
  getPoolsForPair(token0: string, token1: string): Pool[] {
    const addr0 = token0.toLowerCase();
    const addr1 = token1.toLowerCase();

    return this.discoveredPools.filter(pool => {
      const poolAddr0 = pool.token0.address.toLowerCase();
      const poolAddr1 = pool.token1.address.toLowerCase();
      return (
        (poolAddr0 === addr0 && poolAddr1 === addr1) ||
        (poolAddr0 === addr1 && poolAddr1 === addr0)
      );
    });
  }

  /**
   * Get all discovered pools
   */
  getPools(): Pool[] {
    return this.discoveredPools;
  }

  /**
   * Get pools by DEX type
   */
  getPoolsByDex(dexType: DEXType): Pool[] {
    return this.discoveredPools.filter(p => p.dex === dexType);
  }

  /**
   * Get discovery statistics
   */
  getStats(): {
    totalPools: number;
    byDex: { [key: string]: number };
    uniqueTokens: number;
  } {
    const byDex: { [key: string]: number } = {};
    const tokens = new Set<string>();

    for (const pool of this.discoveredPools) {
      const dexName = DEXType[pool.dex];
      byDex[dexName] = (byDex[dexName] || 0) + 1;
      tokens.add(pool.token0.address.toLowerCase());
      tokens.add(pool.token1.address.toLowerCase());
    }

    return {
      totalPools: this.discoveredPools.length,
      byDex,
      uniqueTokens: tokens.size,
    };
  }

  /**
   * Clear discovered pools
   */
  clear(): void {
    this.discoveredPools = [];
  }
}

// Export singleton
export const poolDiscovery = PoolDiscovery.getInstance();
