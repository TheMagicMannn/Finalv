# SupergayV2 Arbitrage Bot - Product Requirements Document

## Overview

A comprehensive DeFi flash loan arbitrage bot for Base Chain with a supporting analysis dashboard.

## Repository Structure

- `/app/bot/` - Complete arbitrage bot codebase (TypeScript + Solidity)
- `/app/frontend/` - Analysis dashboard (React)

## Completed Phases

### Phase 1: Critical Fixes ✅

| Task | Status | File(s) |
|------|--------|---------|
| Fix Bellman-Ford cycle reconstruction | ✅ Complete | `bot/src/core/graph.ts` |
| Deploy FlashLoanArbitrage.sol | ✅ Script Ready | `bot/scripts/deploy.ts` |
| Integrate Chainlink price oracle | ✅ Complete | `bot/src/utils/priceOracle.ts` |
| Fix wrong token addresses | ✅ Complete | `bot/src/config/constants.ts` |
| Move API keys to .env | ✅ Complete | `bot/.env.example` |

### Phase 2: Gas, Slippage & Multi-hop ✅

| Task | Status | File(s) |
|------|--------|---------|
| Dynamic gas estimation | ✅ Complete | `bot/src/utils/gasEstimator.ts` |
| Multi-hop swap support | ✅ Complete | `bot/src/core/arbitragePathGenerator.ts` |
| Slippage protection | ✅ Complete | `bot/src/utils/slippageProtector.ts` |
| Transaction simulation | ✅ Complete | `bot/src/utils/transactionSimulator.ts` |
| Real pool discovery (no mock data) | ✅ Complete | `bot/src/pools/discovery.ts`, `bot/src/pools/registry.ts` |

## Bot Code Files (18 TypeScript Files, ~4900 LOC)

```
bot/src/
├── config/
│   └── constants.ts          # All configuration (env-based)
├── core/
│   ├── graph.ts              # Bellman-Ford (fixed predecessors)
│   ├── arbitragePathGenerator.ts  # Multi-hop paths
│   └── flashLoanOptimizer.ts # Optimal loan calculation
├── pools/
│   ├── discovery.ts          # Real factory queries (V2 & V3)
│   ├── registry.ts           # Pool caching & persistence
│   └── index.ts              # Module exports
├── strategies/
│   ├── aaveV2Flashloan.ts
│   ├── aaveV3Flashloan.ts
│   ├── balancerFlashloan.ts
│   └── stableVolatileArbitrage.ts
├── utils/
│   ├── priceOracle.ts        # Chainlink feeds
│   ├── gasEstimator.ts       # eth_estimateGas
│   ├── slippageProtector.ts  # Slippage validation
│   └── transactionSimulator.ts # eth_call dry-runs
├── types/
│   └── index.ts              # TypeScript definitions
├── index.ts                  # CLI entry point
└── productionBot.ts          # Production scanner
```

## Upcoming Tasks

### Phase 3: Math & Rate Accuracy (High Priority)

- [ ] Implement real Uniswap V4 rate calculation
- [ ] Replace Curve approximation with Newton-Raphson solver
- [ ] Fix BaseSwap factory duplication
- [ ] Populate CURVE_POOLS with real addresses
- [ ] Add minimum liquidity filter ($10k TVL)

### Phase 4: Pool & Execution (High Priority)

- [ ] Real-time pool state refresh via WebSocket
- [ ] Pool staleness checks
- [ ] Enable auto-execution with safety guards
- [ ] Flashbots/private mempool submission
- [ ] Transaction nonce management

### Phase 5: MEV & Monitoring (Medium Priority)

- [ ] Dynamic EIP-1559 gas pricing
- [ ] Profit auto-withdrawal
- [ ] Telegram bot integration
- [ ] Performance dashboard
- [ ] Backtesting engine
- [ ] Circuit breaker

## Tech Stack

### Bot
- **Runtime**: Node.js, TypeScript
- **Blockchain**: ethers.js v6
- **Smart Contracts**: Solidity 0.8.20, Hardhat
- **Flash Loans**: Aave V3, Balancer

### Dashboard
- **Frontend**: React, TailwindCSS
- **Components**: Shadcn/UI
- **Animations**: Framer Motion

## Key Features

- **Real Pool Discovery**: Queries DEX factory contracts on-chain (no mock data)
- **Chainlink Price Oracle**: Live ETH/BTC/USDC prices
- **Dynamic Gas Estimation**: Uses eth_estimateGas
- **Slippage Protection**: Per-swap slippage calculation
- **Transaction Simulation**: eth_call before execution
- **Multi-hop Arbitrage**: A → B → C triangular paths
- **Pool Caching**: JSON-based persistence with refresh

## Deployment Checklist

1. [ ] Copy `.env.example` to `.env`
2. [ ] Set `BASE_RPC_URL` to your RPC endpoint
3. [ ] Set `PRIVATE_KEY` for deployment
4. [ ] Run `npm install` in `/app/bot/`
5. [ ] Run `npm run deploy`
6. [ ] Verify contract on BaseScan
7. [ ] Fund contract with tokens
8. [ ] Run `npm run start:production`

## Change Log

### December 2024
- **Phase 1 Complete**: Fixed Bellman-Ford, integrated Chainlink, secured credentials
- **Phase 2 Complete**: Gas estimation, multi-hop, slippage, simulation
- **Pool Discovery**: Removed ALL mock data, implemented real factory queries
- **Pool Registry**: Added caching with JSON persistence

## Notes

- Auto-execution is disabled by default for safety
- Always test on testnet before mainnet
- Monitor gas prices - high gas can eliminate profits
- Keep RPC rate limits in mind for production scanning
- Pool discovery queries known tokens against DEX factories
