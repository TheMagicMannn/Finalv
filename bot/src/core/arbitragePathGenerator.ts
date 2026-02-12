// ========================================
// ARBITRAGE PATH GENERATOR - PHASE 2 REFACTORED
// Supports multi-hop swaps (A -> B -> C)
// ========================================

import { Pool, Token, SwapStep, MultiHopPath, DEXType } from "../types";
import { TOKENS } from "../config/constants";
import { ExchangeGraph } from "./graph";

export class ArbitragePathGenerator {
  private pools: Pool[] = [];
  private tokenPairs: Map<string, Pool[]> = new Map();
  private graph: ExchangeGraph;
  private maxHops: number = 4;

  constructor() {
    this.graph = new ExchangeGraph();
  }

  /**
   * Add pools to the path generator
   */
  addPools(pools: Pool[]): void {
    this.pools = pools;
    this.buildTokenPairIndex();
    this.buildGraph();
  }

  /**
   * Build index of pools by token pair
   */
  private buildTokenPairIndex(): void {
    this.tokenPairs.clear();
    
    for (const pool of this.pools) {
      const key = this.getPairKey(pool.token0.address, pool.token1.address);
      
      if (!this.tokenPairs.has(key)) {
        this.tokenPairs.set(key, []);
      }
      this.tokenPairs.get(key)!.push(pool);
    }
  }

  /**
   * Build exchange graph from pools
   */
  private buildGraph(): void {
    this.graph.clear();
    
    for (const pool of this.pools) {
      const rate0to1 = this.calculateRate(pool, true);
      const rate1to0 = this.calculateRate(pool, false);
      this.graph.addEdge(pool, rate0to1, rate1to0);
    }
  }

  /**
   * Calculate exchange rate for a pool
   */
  private calculateRate(pool: Pool, token0ToToken1: boolean): number {
    if (pool.reserves) {
      const { reserve0, reserve1 } = pool.reserves;
      if (reserve0 === 0n || reserve1 === 0n) return 0;
      
      // Account for fees
      const feeFactor = this.getFeeFactor(pool);
      
      if (token0ToToken1) {
        return (Number(reserve1) / Number(reserve0)) * feeFactor;
      } else {
        return (Number(reserve0) / Number(reserve1)) * feeFactor;
      }
    }
    
    // V3 pools with sqrtPriceX96
    if (pool.sqrtPriceX96) {
      const sqrtPrice = Number(pool.sqrtPriceX96) / 2 ** 96;
      const price = sqrtPrice ** 2;
      const feeFactor = this.getFeeFactor(pool);
      
      if (token0ToToken1) {
        return price * feeFactor;
      } else {
        return (1 / price) * feeFactor;
      }
    }
    
    return 1;
  }

  /**
   * Get fee factor for a pool (1 - fee)
   */
  private getFeeFactor(pool: Pool): number {
    if (pool.feeTier) {
      return 1 - pool.feeTier / 1000000;
    }
    
    // Default fees by DEX type
    switch (pool.dex) {
      case DEXType.UniswapV2:
      case DEXType.BaseSwap:
      case DEXType.Hydrex:
        return 0.997; // 0.3% fee
      case DEXType.AerodromeV2:
        return 0.997;
      case DEXType.Curve:
        return 0.9996; // 0.04% fee
      default:
        return 0.997;
    }
  }

  /**
   * Generate pair key for indexing
   */
  private getPairKey(token0: string, token1: string): string {
    const [a, b] = [token0.toLowerCase(), token1.toLowerCase()].sort();
    return `${a}-${b}`;
  }

  /**
   * Find direct arbitrage opportunities (2-hop: same pair, different pools)
   */
  findDirectArbitrageOpportunities(): MultiHopPath[] {
    const opportunities: MultiHopPath[] = [];
    
    for (const [pairKey, pools] of this.tokenPairs) {
      if (pools.length < 2) continue;
      
      // Check all pool combinations for the same pair
      for (let i = 0; i < pools.length; i++) {
        for (let j = i + 1; j < pools.length; j++) {
          const path = this.evaluateDirectArbitrage(pools[i], pools[j]);
          if (path && path.estimatedOutput > 0n) {
            opportunities.push(path);
          }
        }
      }
    }
    
    return opportunities.sort((a, b) => 
      Number(b.estimatedOutput - a.estimatedOutput)
    );
  }

  /**
   * Evaluate direct arbitrage between two pools
   */
  private evaluateDirectArbitrage(pool1: Pool, pool2: Pool): MultiHopPath | null {
    // Calculate rates for both directions
    const rate1_0to1 = this.calculateRate(pool1, true);
    const rate1_1to0 = this.calculateRate(pool1, false);
    const rate2_0to1 = this.calculateRate(pool2, true);
    const rate2_1to0 = this.calculateRate(pool2, false);
    
    // Check if buying from pool1 and selling to pool2 is profitable
    const profitA = rate1_0to1 * rate2_1to0;
    const profitB = rate1_1to0 * rate2_0to1;
    
    if (profitA > 1.001) {
      // Buy token1 from pool1, sell to pool2
      return {
        tokens: [pool1.token0, pool1.token1, pool1.token0],
        pools: [pool1, pool2],
        totalHops: 2,
        estimatedOutput: 0n, // Will be calculated with actual amounts
        priceImpact: (profitA - 1) * 100,
      };
    }
    
    if (profitB > 1.001) {
      // Buy token0 from pool1, sell to pool2
      return {
        tokens: [pool1.token1, pool1.token0, pool1.token1],
        pools: [pool1, pool2],
        totalHops: 2,
        estimatedOutput: 0n,
        priceImpact: (profitB - 1) * 100,
      };
    }
    
    return null;
  }

  /**
   * Find multi-hop arbitrage opportunities using Bellman-Ford
   * PHASE 2: Multi-hop support
   */
  findMultiHopOpportunities(startToken: Token): MultiHopPath[] {
    const opportunities: MultiHopPath[] = [];
    
    // Find negative cycles starting from the given token
    const cycles = this.graph.findNegativeCycles(startToken.address);
    
    for (const cycle of cycles) {
      if (cycle.length < 3 || cycle.length > this.maxHops + 1) continue;
      
      const path = this.cycleToMultiHopPath(cycle);
      if (path) {
        opportunities.push(path);
      }
    }
    
    return opportunities.sort((a, b) => b.priceImpact - a.priceImpact);
  }

  /**
   * Convert a token address cycle to MultiHopPath
   */
  private cycleToMultiHopPath(cycle: string[]): MultiHopPath | null {
    const tokens: Token[] = [];
    const pools: Pool[] = [];
    let totalProfit = 1;

    for (let i = 0; i < cycle.length - 1; i++) {
      const fromAddr = cycle[i];
      const toAddr = cycle[i + 1];
      
      const node = this.graph.getNode(fromAddr);
      if (!node) return null;
      tokens.push(node.token);
      
      const edge = this.graph.getBestEdge(fromAddr, toAddr);
      if (!edge) return null;
      pools.push(edge.pool);
      totalProfit *= Math.exp(-edge.weight); // Convert from log space
    }

    // Add final token
    const lastNode = this.graph.getNode(cycle[cycle.length - 1]);
    if (lastNode) tokens.push(lastNode.token);

    return {
      tokens,
      pools,
      totalHops: pools.length,
      estimatedOutput: 0n, // Will be calculated with actual amounts
      priceImpact: (totalProfit - 1) * 100,
    };
  }

  /**
   * Find triangular arbitrage opportunities
   * PHASE 2: A -> B -> C -> A patterns
   */
  findTriangularArbitrage(baseToken: Token): MultiHopPath[] {
    const opportunities: MultiHopPath[] = [];
    const baseAddr = baseToken.address.toLowerCase();
    
    // Get all tokens connected to base token
    const connectedTokens = this.getConnectedTokens(baseAddr);
    
    for (const tokenB of connectedTokens) {
      // Get tokens connected to tokenB (excluding base)
      const tokenBConnections = this.getConnectedTokens(tokenB).filter(
        t => t !== baseAddr
      );
      
      for (const tokenC of tokenBConnections) {
        // Check if tokenC connects back to base
        if (!this.hasConnection(tokenC, baseAddr)) continue;
        
        // Evaluate A -> B -> C -> A path
        const path = this.evaluateTriangularPath(baseAddr, tokenB, tokenC);
        if (path && path.priceImpact > 0.1) {
          opportunities.push(path);
        }
      }
    }
    
    return opportunities.sort((a, b) => b.priceImpact - a.priceImpact);
  }

  /**
   * Get all tokens connected to a given token
   */
  private getConnectedTokens(tokenAddr: string): string[] {
    const edges = this.graph.getEdgesFrom(tokenAddr);
    return [...new Set(edges.map(e => e.toToken))];
  }

  /**
   * Check if two tokens have a direct connection
   */
  private hasConnection(from: string, to: string): boolean {
    return this.graph.getBestEdge(from, to) !== null;
  }

  /**
   * Evaluate a triangular arbitrage path
   */
  private evaluateTriangularPath(
    tokenA: string,
    tokenB: string,
    tokenC: string
  ): MultiHopPath | null {
    const edgeAB = this.graph.getBestEdge(tokenA, tokenB);
    const edgeBC = this.graph.getBestEdge(tokenB, tokenC);
    const edgeCA = this.graph.getBestEdge(tokenC, tokenA);
    
    if (!edgeAB || !edgeBC || !edgeCA) return null;
    
    const totalRate = edgeAB.rate * edgeBC.rate * edgeCA.rate;
    
    if (totalRate <= 1.001) return null; // Not profitable enough
    
    const nodeA = this.graph.getNode(tokenA);
    const nodeB = this.graph.getNode(tokenB);
    const nodeC = this.graph.getNode(tokenC);
    
    if (!nodeA || !nodeB || !nodeC) return null;
    
    return {
      tokens: [nodeA.token, nodeB.token, nodeC.token, nodeA.token],
      pools: [edgeAB.pool, edgeBC.pool, edgeCA.pool],
      totalHops: 3,
      estimatedOutput: 0n,
      priceImpact: (totalRate - 1) * 100,
    };
  }

  /**
   * Calculate actual output for a multi-hop path
   */
  calculatePathOutput(path: MultiHopPath, inputAmount: bigint): bigint {
    let currentAmount = inputAmount;
    
    for (let i = 0; i < path.pools.length; i++) {
      const pool = path.pools[i];
      const tokenIn = path.tokens[i];
      const isToken0ToToken1 = 
        tokenIn.address.toLowerCase() === pool.token0.address.toLowerCase();
      
      currentAmount = this.calculateSwapOutput(pool, currentAmount, isToken0ToToken1);
    }
    
    return currentAmount;
  }

  /**
   * Calculate output for a single swap
   */
  private calculateSwapOutput(
    pool: Pool,
    amountIn: bigint,
    isToken0ToToken1: boolean
  ): bigint {
    if (!pool.reserves) {
      // Estimate using rate
      const rate = this.calculateRate(pool, isToken0ToToken1);
      return BigInt(Math.floor(Number(amountIn) * rate));
    }
    
    const { reserve0, reserve1 } = pool.reserves;
    const feeFactor = this.getFeeFactor(pool);
    const amountInWithFee = BigInt(Math.floor(Number(amountIn) * feeFactor));
    
    if (isToken0ToToken1) {
      // x * y = k formula
      const k = reserve0 * reserve1;
      const newReserve0 = reserve0 + amountInWithFee;
      const newReserve1 = k / newReserve0;
      return reserve1 - newReserve1;
    } else {
      const k = reserve0 * reserve1;
      const newReserve1 = reserve1 + amountInWithFee;
      const newReserve0 = k / newReserve1;
      return reserve0 - newReserve0;
    }
  }

  /**
   * Convert MultiHopPath to SwapSteps
   */
  pathToSwapSteps(path: MultiHopPath, inputAmount: bigint): SwapStep[] {
    const steps: SwapStep[] = [];
    let currentAmount = inputAmount;
    
    for (let i = 0; i < path.pools.length; i++) {
      const pool = path.pools[i];
      const tokenIn = path.tokens[i];
      const tokenOut = path.tokens[i + 1];
      const isToken0ToToken1 = 
        tokenIn.address.toLowerCase() === pool.token0.address.toLowerCase();
      
      const amountOut = this.calculateSwapOutput(pool, currentAmount, isToken0ToToken1);
      
      steps.push({
        pool,
        tokenIn,
        tokenOut,
        amountIn: currentAmount,
        amountOut,
        dexType: pool.dex,
      });
      
      currentAmount = amountOut;
    }
    
    return steps;
  }

  /**
   * Get graph statistics
   */
  getStats(): { pools: number; pairs: number; graphStats: { nodes: number; edges: number } } {
    return {
      pools: this.pools.length,
      pairs: this.tokenPairs.size,
      graphStats: this.graph.getStats(),
    };
  }

  /**
   * Set maximum hops for path finding
   */
  setMaxHops(maxHops: number): void {
    this.maxHops = Math.min(Math.max(2, maxHops), 6);
  }

  /**
   * Get pools for a specific token pair
   */
  getPoolsForPair(token0: string, token1: string): Pool[] {
    const key = this.getPairKey(token0, token1);
    return this.tokenPairs.get(key) || [];
  }
}
