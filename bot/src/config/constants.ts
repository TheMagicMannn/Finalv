// ========================================
// CONSTANTS CONFIGURATION - PHASE 1 FIXED
// All hardcoded values moved to environment variables
// ========================================

import * as dotenv from "dotenv";
dotenv.config();

// Chain Configuration
export const CHAIN_ID = 8453; // Base Mainnet
export const CHAIN_NAME = "Base";

// RPC Configuration - Now from environment
export const RPC_URLS = {
  primary: process.env.BASE_RPC_URL || "",
  backup: process.env.BACKUP_RPC_URL || "",
  mainnet: process.env.BASE_MAINNET_RPC_URL || "",
};

// Validate RPC is configured
if (!RPC_URLS.primary) {
  console.warn("⚠️ BASE_RPC_URL not configured in .env file");
}

// DEX Router Addresses (Base Mainnet)
export const DEX_ROUTERS = {
  uniswapV2: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
  uniswapV3: "0x2626664c2603336E57B271c5C0b26F421741e481",
  uniswapV4: "0x6ff5693b99212da76ad316178a184ab56d299b43", // Universal Router
  sushiSwapV3: "0xFB7eF66a7e61fF5e5D2e19e2e5cC7B16B0C1B96e",
  pancakeSwapV3: "0x1b81D678ffb9C0263b24A97847620C99d213eB14",
  aerodromeV2: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43",
  aerodromeV3: "0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5",
  curve: "0x0000000000000000000000000000000000000000", // To be configured
  baseSwap: "0x327Df1E6de05895d2ab08513aaDD9313Fe505d86",
};

// DEX Factory Addresses (Base Mainnet)
export const DEX_FACTORIES = {
  uniswapV2: "0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6",
  uniswapV3: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
  sushiSwapV3: "0xc35DADB65012eC5796536bD9864eD8773aBc74C4",
  pancakeSwapV3: "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865",
  aerodromeV2: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da",
  aerodromeV3: "0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A",
  baseSwap: "0xFDa619b6d20975be80A10332cD39b9a4b0FAa8BB",
};

// Aave V3 Configuration (Base Mainnet) - PHASE 1 FIXED
export const AAVE_V3 = {
  poolAddressesProvider: "0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D",
  pool: "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5",
  dataProvider: "0x2d8A3C5677189723C4cB8873CfC9C8976FDF38Ac",
};

// Chainlink Price Feeds (Base Mainnet) - PHASE 1 ADDED
export const CHAINLINK_FEEDS = {
  ETH_USD: "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
  BTC_USD: "0x64c911996D3c6aC71E9b8e4fA7dDf1d8C1A9d8f9", // cbBTC/USD
  USDC_USD: "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B",
};

// Token Addresses (Base Mainnet) - PHASE 1 FIXED
export const TOKENS = {
  WETH: {
    address: "0x4200000000000000000000000000000000000006",
    symbol: "WETH",
    decimals: 18,
  },
  USDC: {
    address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    symbol: "USDC",
    decimals: 6,
  },
  USDbC: {
    address: "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA",
    symbol: "USDbC",
    decimals: 6,
  },
  DAI: {
    address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
    symbol: "DAI",
    decimals: 18,
  },
  cbETH: {
    // PHASE 1 FIX: Correct checksum address
    address: "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22",
    symbol: "cbETH",
    decimals: 18,
  },
  cbBTC: {
    // PHASE 1 FIX: Replaced WBTC with cbBTC
    address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
    symbol: "cbBTC",
    decimals: 8,
  },
  wstETH: {
    // PHASE 1 ADDED
    address: "0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452",
    symbol: "wstETH",
    decimals: 18,
  },
  weETH: {
    // PHASE 1 ADDED
    address: "0x04C0599Ae5A44757c0af6F9eC3b93da8976c150A",
    symbol: "weETH",
    decimals: 18,
  },
  AERO: {
    address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
    symbol: "AERO",
    decimals: 18,
  },
};

// Flash Loan Tokens (Aave V3 Borrowable)
export const FLASH_LOAN_TOKENS = [
  TOKENS.WETH,
  TOKENS.USDC,
  TOKENS.USDbC,
  TOKENS.DAI,
  TOKENS.cbETH,
  TOKENS.cbBTC,
  TOKENS.wstETH,
];

// Gas Configuration - Now from environment with defaults
export const GAS_CONFIG = {
  maxGasPriceGwei: parseInt(process.env.MAX_GAS_PRICE_GWEI || "50"),
  maxPriorityFeeGwei: parseInt(process.env.MAX_PRIORITY_FEE_GWEI || "2"),
  // Base gas estimates per DEX type (will be overridden by dynamic estimation)
  baseGasEstimates: {
    uniswapV2Swap: 150000n,
    uniswapV3Swap: 200000n,
    uniswapV4Swap: 250000n,
    curveSwap: 300000n,
    flashLoanOverhead: 100000n,
  },
};

// Profit Configuration - Now from environment
export const PROFIT_CONFIG = {
  minProfitUSD: parseFloat(process.env.MIN_PROFIT_USD || "10"),
  minProfitPercent: parseFloat(process.env.MIN_PROFIT_PERCENT || "0.5"),
};

// Slippage Configuration (Phase 2)
export const SLIPPAGE_CONFIG = {
  maxSlippagePercent: parseFloat(process.env.MAX_SLIPPAGE_PERCENT || "0.5"),
  toleranceBps: parseInt(process.env.SLIPPAGE_TOLERANCE_BPS || "50"),
  dynamicSlippage: true,
};

// API Keys - From environment only
export const API_KEYS = {
  moralis: process.env.MORALIS_API_KEY || "",
};

// Telegram Configuration
export const TELEGRAM_CONFIG = {
  botToken: process.env.TELEGRAM_BOT_TOKEN || "",
  chatId: process.env.TELEGRAM_CHAT_ID || "",
};

// Contract Address - Set after deployment
export const CONTRACT_ADDRESS = process.env.FLASH_LOAN_CONTRACT_ADDRESS || "";
