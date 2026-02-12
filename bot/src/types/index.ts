// ========================================
// TYPE DEFINITIONS FOR ARBITRAGE BOT
// ========================================

export interface Token {
  address: string;
  symbol: string;
  decimals: number;
  name?: string;
}

export interface Pool {
  address: string;
  token0: Token;
  token1: Token;
  dex: DEXType;
  feeTier?: number;
  reserves?: {
    reserve0: bigint;
    reserve1: bigint;
  };
  liquidity?: bigint;
  sqrtPriceX96?: bigint;
  tick?: number;
  lastUpdated?: number;
}

export enum DEXType {
  UniswapV2 = 0,
  UniswapV3 = 1,
  UniswapV4 = 2,
  Curve = 3,
  AerodromeV2 = 4,
  AerodromeV3 = 5,
  SushiSwapV3 = 6,
  PancakeSwapV3 = 7,
  BaseSwap = 8,
  Hydrex = 9,
}

export interface SwapStep {
  pool: Pool;
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
  amountOut: bigint;
  dexType: DEXType;
}

export interface ArbitrageOpportunity {
  id: string;
  path: SwapStep[];
  inputToken: Token;
  inputAmount: bigint;
  expectedOutput: bigint;
  expectedProfit: bigint;
  expectedProfitUSD: number;
  profitPercent: number;
  gasEstimate: bigint;
  gasCostUSD: number;
  netProfitUSD: number;
  timestamp: number;
  confidence: number;
  slippageImpact: number;
}

export interface GasEstimate {
  gasLimit: bigint;
  gasPrice: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  estimatedCostWei: bigint;
  estimatedCostUSD: number;
}

export interface PriceData {
  symbol: string;
  priceUSD: number;
  timestamp: number;
  source: string;
}

export interface ExecutionResult {
  success: boolean;
  txHash?: string;
  actualProfit?: bigint;
  actualProfitUSD?: number;
  gasUsed?: bigint;
  error?: string;
  blockNumber?: number;
}

export interface StrategyConfig {
  name: string;
  enabled: boolean;
  minProfitUSD: number;
  maxGasGwei: number;
  maxSlippagePercent: number;
}

export interface BotConfig {
  rpcUrl: string;
  backupRpcUrl: string;
  privateKey: string;
  contractAddress: string;
  strategies: StrategyConfig[];
  minProfitUSD: number;
  maxGasPriceGwei: number;
  scanIntervalMs: number;
  enableAutoExecution: boolean;
  telegramBotToken?: string;
  telegramChatId?: string;
}

// Slippage Protection Types (Phase 2)
export interface SlippageConfig {
  maxSlippagePercent: number;
  toleranceBps: number;
  dynamicSlippage: boolean;
}

export interface SlippageEstimate {
  priceImpact: number;
  expectedSlippage: number;
  minAmountOut: bigint;
  maxSlippageExceeded: boolean;
}

// Gas Estimation Types (Phase 2)
export interface DynamicGasEstimate extends GasEstimate {
  confidence: number;
  historicalAvg: bigint;
  networkCongestion: 'low' | 'medium' | 'high';
}

// Multi-hop Types (Phase 2)
export interface MultiHopPath {
  tokens: Token[];
  pools: Pool[];
  totalHops: number;
  estimatedOutput: bigint;
  priceImpact: number;
}

// Transaction Simulation Types (Phase 2)
export interface SimulationResult {
  success: boolean;
  returnData?: string;
  gasUsed: bigint;
  profit: bigint;
  revertReason?: string;
  stateChanges?: StateChange[];
}

export interface StateChange {
  address: string;
  slot: string;
  oldValue: string;
  newValue: string;
}
