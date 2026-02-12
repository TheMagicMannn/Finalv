// ========================================
// GRAPH - BELLMAN-FORD CYCLE DETECTION
// PHASE 1 FIX: Correct predecessor tracking
// ========================================

import { Pool, Token, ArbitrageOpportunity, SwapStep } from "../types";

interface GraphEdge {
  fromToken: string;
  toToken: string;
  pool: Pool;
  weight: number; // -ln(rate) for Bellman-Ford
  rate: number;
}

interface GraphNode {
  token: Token;
  distance: number;
  predecessor: string | null;
  predecessorEdge: GraphEdge | null;
}

export class ExchangeGraph {
  private nodes: Map<string, GraphNode> = new Map();
  private edges: GraphEdge[] = [];
  private adjacencyList: Map<string, GraphEdge[]> = new Map();
  
  // PHASE 1 FIX: Class-level predecessors map for cycle reconstruction
  private predecessors: Map<string, { predecessor: string; edge: GraphEdge }> = new Map();

  constructor() {}

  /**
   * Add a token node to the graph
   */
  addNode(token: Token): void {
    if (!this.nodes.has(token.address.toLowerCase())) {
      this.nodes.set(token.address.toLowerCase(), {
        token,
        distance: Infinity,
        predecessor: null,
        predecessorEdge: null,
      });
      this.adjacencyList.set(token.address.toLowerCase(), []);
    }
  }

  /**
   * Add a pool edge to the graph (bidirectional)
   */
  addEdge(pool: Pool, rate0to1: number, rate1to0: number): void {
    const token0Addr = pool.token0.address.toLowerCase();
    const token1Addr = pool.token1.address.toLowerCase();

    // Ensure nodes exist
    this.addNode(pool.token0);
    this.addNode(pool.token1);

    // Add edge 0 -> 1
    if (rate0to1 > 0) {
      const edge0to1: GraphEdge = {
        fromToken: token0Addr,
        toToken: token1Addr,
        pool,
        weight: -Math.log(rate0to1), // Negative log for Bellman-Ford
        rate: rate0to1,
      };
      this.edges.push(edge0to1);
      this.adjacencyList.get(token0Addr)?.push(edge0to1);
    }

    // Add edge 1 -> 0
    if (rate1to0 > 0) {
      const edge1to0: GraphEdge = {
        fromToken: token1Addr,
        toToken: token0Addr,
        pool,
        weight: -Math.log(rate1to0),
        rate: rate1to0,
      };
      this.edges.push(edge1to0);
      this.adjacencyList.get(token1Addr)?.push(edge1to0);
    }
  }

  /**
   * Find negative cycles using Bellman-Ford algorithm
   * PHASE 1 FIX: Correctly stores predecessors during relaxation
   */
  findNegativeCycles(sourceToken: string): string[][] {
    const source = sourceToken.toLowerCase();
    
    // Initialize distances
    for (const [addr, node] of this.nodes) {
      node.distance = addr === source ? 0 : Infinity;
      node.predecessor = null;
      node.predecessorEdge = null;
    }
    
    // Clear predecessors map
    this.predecessors.clear();

    const n = this.nodes.size;

    // Relax edges n-1 times
    for (let i = 0; i < n - 1; i++) {
      let updated = false;
      
      for (const edge of this.edges) {
        const fromNode = this.nodes.get(edge.fromToken);
        const toNode = this.nodes.get(edge.toToken);

        if (!fromNode || !toNode) continue;

        const newDist = fromNode.distance + edge.weight;
        
        if (newDist < toNode.distance) {
          toNode.distance = newDist;
          toNode.predecessor = edge.fromToken;
          toNode.predecessorEdge = edge;
          
          // PHASE 1 FIX: Store predecessor during relaxation
          this.predecessors.set(edge.toToken, {
            predecessor: edge.fromToken,
            edge: edge,
          });
          
          updated = true;
        }
      }

      // Early termination if no updates
      if (!updated) break;
    }

    // Detect negative cycles (n-th iteration)
    const negativeCycleNodes: Set<string> = new Set();
    
    for (const edge of this.edges) {
      const fromNode = this.nodes.get(edge.fromToken);
      const toNode = this.nodes.get(edge.toToken);

      if (!fromNode || !toNode) continue;

      if (fromNode.distance + edge.weight < toNode.distance) {
        // Found a node in negative cycle
        negativeCycleNodes.add(edge.toToken);
        
        // Update predecessor for cycle reconstruction
        this.predecessors.set(edge.toToken, {
          predecessor: edge.fromToken,
          edge: edge,
        });
      }
    }

    // Reconstruct cycles
    const cycles: string[][] = [];
    const visited = new Set<string>();

    for (const startNode of negativeCycleNodes) {
      if (visited.has(startNode)) continue;

      const cycle = this.reconstructCycle(startNode);
      if (cycle && cycle.length > 0) {
        cycles.push(cycle);
        cycle.forEach(node => visited.add(node));
      }
    }

    return cycles;
  }

  /**
   * Reconstruct a cycle from a node in a negative cycle
   * PHASE 1 FIX: Uses address-based lookup with predecessors map
   */
  private reconstructCycle(startNode: string): string[] | null {
    const path: string[] = [];
    const visited = new Set<string>();
    let current = startNode;

    // Walk back through predecessors to find cycle
    while (current && !visited.has(current)) {
      visited.add(current);
      path.push(current);

      // PHASE 1 FIX: Use predecessors map instead of node lookup
      const predInfo = this.predecessors.get(current);
      if (!predInfo) break;
      current = predInfo.predecessor;
    }

    // Find where the cycle starts
    if (!current) return null;

    const cycleStartIndex = path.indexOf(current);
    if (cycleStartIndex === -1) return null;

    // Extract and reverse the cycle
    const cycle = path.slice(cycleStartIndex);
    cycle.reverse();
    cycle.push(cycle[0]); // Close the cycle

    return cycle;
  }

  /**
   * Get the edge (best pool) between two tokens
   * PHASE 1 FIX: Address-based lookup with self-swap prevention
   */
  getBestEdge(fromToken: string, toToken: string): GraphEdge | null {
    const from = fromToken.toLowerCase();
    const to = toToken.toLowerCase();

    // PHASE 1 FIX: Prevent self-swaps
    if (from === to) return null;

    const edges = this.adjacencyList.get(from);
    if (!edges) return null;

    let bestEdge: GraphEdge | null = null;
    let bestRate = 0;

    for (const edge of edges) {
      if (edge.toToken === to && edge.rate > bestRate) {
        bestRate = edge.rate;
        bestEdge = edge;
      }
    }

    return bestEdge;
  }

  /**
   * Convert a token address cycle to swap steps
   */
  cycleToSwapSteps(cycle: string[], inputAmount: bigint): SwapStep[] {
    const steps: SwapStep[] = [];
    let currentAmount = inputAmount;

    for (let i = 0; i < cycle.length - 1; i++) {
      const fromAddr = cycle[i];
      const toAddr = cycle[i + 1];

      const edge = this.getBestEdge(fromAddr, toAddr);
      if (!edge) {
        throw new Error(`No edge found between ${fromAddr} and ${toAddr}`);
      }

      const fromNode = this.nodes.get(fromAddr);
      const toNode = this.nodes.get(toAddr);

      if (!fromNode || !toNode) {
        throw new Error(`Node not found for ${fromAddr} or ${toAddr}`);
      }

      const amountOut = BigInt(Math.floor(Number(currentAmount) * edge.rate));

      steps.push({
        pool: edge.pool,
        tokenIn: fromNode.token,
        tokenOut: toNode.token,
        amountIn: currentAmount,
        amountOut: amountOut,
        dexType: edge.pool.dex,
      });

      currentAmount = amountOut;
    }

    return steps;
  }

  /**
   * Calculate total profit from a cycle
   */
  calculateCycleProfit(cycle: string[]): number {
    let totalLogRate = 0;

    for (let i = 0; i < cycle.length - 1; i++) {
      const edge = this.getBestEdge(cycle[i], cycle[i + 1]);
      if (!edge) return -Infinity;
      totalLogRate += Math.log(edge.rate);
    }

    // Product of rates = e^(sum of log rates)
    return Math.exp(totalLogRate) - 1; // Profit percentage
  }

  /**
   * Get graph statistics
   */
  getStats(): { nodes: number; edges: number } {
    return {
      nodes: this.nodes.size,
      edges: this.edges.length,
    };
  }

  /**
   * Clear the graph
   */
  clear(): void {
    this.nodes.clear();
    this.edges = [];
    this.adjacencyList.clear();
    this.predecessors.clear();
  }

  /**
   * Get all edges from a token
   */
  getEdgesFrom(tokenAddress: string): GraphEdge[] {
    return this.adjacencyList.get(tokenAddress.toLowerCase()) || [];
  }

  /**
   * Get token node
   */
  getNode(tokenAddress: string): GraphNode | undefined {
    return this.nodes.get(tokenAddress.toLowerCase());
  }
}
