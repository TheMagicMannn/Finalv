// ========================================
// CURVE MATH - PHASE 3
// Newton-Raphson solver for StableSwap invariant
// ========================================

import { ethers } from "ethers";
import { Pool, Token, DEXType } from "../types";
import { RPC_URLS } from "../config/constants";

// Curve Pool ABI
const CURVE_POOL_ABI = [
  "function A() external view returns (uint256)",
  "function get_virtual_price() external view returns (uint256)",
  "function balances(uint256 i) external view returns (uint256)",
  "function coins(uint256 i) external view returns (address)",
  "function fee() external view returns (uint256)",
  "function get_dy(int128 i, int128 j, uint256 dx) external view returns (uint256)",
  "function get_dx(int128 i, int128 j, uint256 dy) external view returns (uint256)",
  "function exchange(int128 i, int128 j, uint256 dx, uint256 min_dy) external returns (uint256)",
];

// Known Curve pools on Base
const CURVE_POOLS_BASE: { [key: string]: { address: string; tokens: string[]; decimals: number[] } } = {
  "3pool": {
    address: "0x6e53131F68a034873b6bFA15502aF094Ef0c5854", // Curve 3pool on Base
    tokens: [
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC
      "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", // USDbC
      "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", // DAI
    ],
    decimals: [6, 6, 18],
  },
  "cbETH-ETH": {
    address: "0x11C1fBd4b3De66bC0565779b35171a6CF3E71f59",
    tokens: [
      "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22", // cbETH
      "0x4200000000000000000000000000000000000006", // WETH
    ],
    decimals: [18, 18],
  },
};

// Precision for Newton-Raphson
const PRECISION = 10n ** 18n;
const A_PRECISION = 100n;
const MAX_ITERATIONS = 255;

export class CurveMath {
  private provider: ethers.JsonRpcProvider;
  private static instance: CurveMath;

  private constructor() {
    this.provider = new ethers.JsonRpcProvider(RPC_URLS.primary);
  }

  public static getInstance(): CurveMath {
    if (!CurveMath.instance) {
      CurveMath.instance = new CurveMath();
    }
    return CurveMath.instance;
  }

  /**
   * Calculate StableSwap invariant D using Newton-Raphson
   * D = sum(x_i) when A = 0 (constant sum)
   * D^(n+1) / (n^n * prod(x_i)) = D when A = ∞ (constant product)
   * 
   * Invariant: A * n^n * sum(x_i) + D = A * D * n^n + D^(n+1) / (n^n * prod(x_i))
   */
  calculateD(xp: bigint[], amp: bigint): bigint {
    const n = BigInt(xp.length);
    let S = 0n;
    
    for (const x of xp) {
      S += x;
    }
    
    if (S === 0n) return 0n;

    let D = S;
    const Ann = amp * n;

    for (let i = 0; i < MAX_ITERATIONS; i++) {
      let D_P = D;
      
      for (const x of xp) {
        D_P = (D_P * D) / (x * n);
      }
      
      const D_prev = D;
      
      // Newton-Raphson iteration
      // D = (Ann * S + D_P * n) * D / ((Ann - 1) * D + (n + 1) * D_P)
      const numerator = (Ann * S / A_PRECISION + D_P * n) * D;
      const denominator = ((Ann - A_PRECISION) * D / A_PRECISION + (n + 1n) * D_P);
      
      D = numerator / denominator;

      // Check convergence
      if (this.abs(D - D_prev) <= 1n) {
        return D;
      }
    }

    // Did not converge, return best estimate
    return D;
  }

  /**
   * Calculate y given x using Newton-Raphson
   * Solves for y in the StableSwap invariant
   */
  calculateY(
    i: number,  // Index of input token
    j: number,  // Index of output token
    x: bigint,  // New balance of token i
    xp: bigint[], // Current balances (scaled to same precision)
    amp: bigint
  ): bigint {
    const n = BigInt(xp.length);
    const D = this.calculateD(xp, amp);
    
    if (D === 0n) return 0n;

    const Ann = amp * n;
    let c = D;
    let S = 0n;

    for (let k = 0; k < xp.length; k++) {
      let _x: bigint;
      if (k === i) {
        _x = x;
      } else if (k !== j) {
        _x = xp[k];
      } else {
        continue;
      }
      S += _x;
      c = (c * D) / (_x * n);
    }

    c = (c * D * A_PRECISION) / (Ann * n);
    const b = S + (D * A_PRECISION) / Ann;

    // Newton-Raphson for y
    let y = D;
    
    for (let k = 0; k < MAX_ITERATIONS; k++) {
      const y_prev = y;
      // y = (y^2 + c) / (2y + b - D)
      y = (y * y + c) / (2n * y + b - D);

      if (this.abs(y - y_prev) <= 1n) {
        return y;
      }
    }

    return y;
  }

  /**
   * Calculate output amount for a swap
   * This is the main function for getting exchange rates
   */
  async calculateSwapOutput(
    poolAddress: string,
    i: number,
    j: number,
    dx: bigint,
    tokenDecimals: number[]
  ): Promise<{
    dy: bigint;
    fee: bigint;
    priceImpact: number;
  }> {
    const pool = new ethers.Contract(poolAddress, CURVE_POOL_ABI, this.provider);

    try {
      // Get pool parameters
      const [A, fee, ...balances] = await Promise.all([
        pool.A(),
        pool.fee(),
        ...tokenDecimals.map((_, idx) => pool.balances(idx)),
      ]);

      const amp = BigInt(A);
      const feeRate = BigInt(fee);

      // Scale balances to same precision (18 decimals)
      const xp = balances.map((bal: bigint, idx: number) => {
        const scale = 10n ** BigInt(18 - tokenDecimals[idx]);
        return BigInt(bal) * scale;
      });

      // Scale input amount
      const dxScaled = dx * (10n ** BigInt(18 - tokenDecimals[i]));

      // Calculate new balance after swap
      const x = xp[i] + dxScaled;
      
      // Calculate y (new balance of output token)
      const y = this.calculateY(i, j, x, xp, amp);
      
      // Calculate raw output
      let dy = xp[j] - y - 1n; // -1 for rounding
      
      // Apply fee (fee is in basis points * 10^10)
      const dyFee = (dy * feeRate) / 10n ** 10n;
      dy = dy - dyFee;

      // Scale back to output token decimals
      const outputScale = 10n ** BigInt(18 - tokenDecimals[j]);
      dy = dy / outputScale;
      const fee_amount = dyFee / outputScale;

      // Calculate price impact
      const spotRate = Number(xp[j]) / Number(xp[i]);
      const executionRate = Number(dy) / Number(dx);
      const priceImpact = Math.abs((spotRate - executionRate) / spotRate) * 100;

      return {
        dy,
        fee: fee_amount,
        priceImpact,
      };
    } catch (error) {
      // Fallback: try using pool's get_dy function
      try {
        const dy = await pool.get_dy(i, j, dx);
        return {
          dy: BigInt(dy),
          fee: 0n,
          priceImpact: 0,
        };
      } catch {
        return { dy: 0n, fee: 0n, priceImpact: 0 };
      }
    }
  }

  /**
   * Calculate exchange rate between two tokens in a Curve pool
   */
  async calculateRate(
    poolAddress: string,
    tokenIn: Token,
    tokenOut: Token,
    amountIn: bigint
  ): Promise<{
    rate: number;
    amountOut: bigint;
    priceImpact: number;
    fee: bigint;
  }> {
    // Find token indices
    const poolInfo = this.getPoolInfo(poolAddress);
    if (!poolInfo) {
      return { rate: 0, amountOut: 0n, priceImpact: 0, fee: 0n };
    }

    const i = poolInfo.tokens.findIndex(
      t => t.toLowerCase() === tokenIn.address.toLowerCase()
    );
    const j = poolInfo.tokens.findIndex(
      t => t.toLowerCase() === tokenOut.address.toLowerCase()
    );

    if (i === -1 || j === -1) {
      return { rate: 0, amountOut: 0n, priceImpact: 0, fee: 0n };
    }

    const result = await this.calculateSwapOutput(
      poolAddress,
      i,
      j,
      amountIn,
      poolInfo.decimals
    );

    const rate = Number(result.dy) / Number(amountIn);

    return {
      rate,
      amountOut: result.dy,
      priceImpact: result.priceImpact,
      fee: result.fee,
    };
  }

  /**
   * Get pool info for known pools
   */
  private getPoolInfo(address: string): { tokens: string[]; decimals: number[] } | null {
    const normalizedAddress = address.toLowerCase();
    
    for (const pool of Object.values(CURVE_POOLS_BASE)) {
      if (pool.address.toLowerCase() === normalizedAddress) {
        return { tokens: pool.tokens, decimals: pool.decimals };
      }
    }
    
    return null;
  }

  /**
   * Get all known Curve pool addresses
   */
  getKnownPools(): string[] {
    return Object.values(CURVE_POOLS_BASE).map(p => p.address);
  }

  /**
   * Check if a token pair exists in any Curve pool
   */
  findPoolForPair(token0: string, token1: string): string | null {
    const addr0 = token0.toLowerCase();
    const addr1 = token1.toLowerCase();

    for (const pool of Object.values(CURVE_POOLS_BASE)) {
      const tokens = pool.tokens.map(t => t.toLowerCase());
      if (tokens.includes(addr0) && tokens.includes(addr1)) {
        return pool.address;
      }
    }

    return null;
  }

  /**
   * Helper: absolute value for bigint
   */
  private abs(x: bigint): bigint {
    return x < 0n ? -x : x;
  }

  /**
   * Get virtual price of LP token
   */
  async getVirtualPrice(poolAddress: string): Promise<bigint> {
    try {
      const pool = new ethers.Contract(poolAddress, CURVE_POOL_ABI, this.provider);
      return BigInt(await pool.get_virtual_price());
    } catch {
      return PRECISION;
    }
  }

  /**
   * Get amplification coefficient
   */
  async getAmplificationCoefficient(poolAddress: string): Promise<bigint> {
    try {
      const pool = new ethers.Contract(poolAddress, CURVE_POOL_ABI, this.provider);
      return BigInt(await pool.A());
    } catch {
      return 100n; // Default A
    }
  }
}

// Export singleton
export const curveMath = CurveMath.getInstance();
