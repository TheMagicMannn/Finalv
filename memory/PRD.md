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

### Phase 2: Gas, Slippage & Simulation ✅

| Task | Status | File(s) |
|------|--------|---------|
| Dynamic gas estimation | ✅ Complete | `bot/src/utils/gasEstimator.ts` |
| Multi-hop swap support | ✅ Complete | `bot/src/core/arbitragePathGenerator.ts` |
| Slippage protection | ✅ Complete | `bot/src/utils/slippageProtector.ts` |
| Transaction simulation | ✅ Complete | `bot/src/utils/transactionSimulator.ts` |

## Upcoming Tasks

### Phase 3: Math & Rate Accuracy (High Priority)

- [ ] Implement real Uniswap V4 rate calculation
- [ ] Replace Curve approximation with Newton-Raphson solver
- [ ] Add V3 tick-crossing simulation for large trades
- [ ] Implement eth_call simulation validation

### Phase 4: Pool & Data Quality (High Priority)

- [ ] Fix BaseSwap factory duplication
- [ ] Populate CURVE_POOLS with real addresses
- [ ] Add minimum liquidity filter ($10k TVL)
- [ ] Implement real-time pool state refresh
- [ ] Add pool staleness checks

### Phase 5: Execution & MEV (High Priority)

- [ ] Enable auto-execution with safety guards
- [ ] Implement Flashbots/private mempool submission
- [ ] Add transaction nonce management
- [ ] Implement dynamic EIP-1559 gas pricing
- [ ] Add profit auto-withdrawal

### Phase 6: Monitoring & Optimization (Medium Priority)

- [ ] Set up Telegram bot integration
- [ ] Add performance dashboard
- [ ] Implement backtest engine
- [ ] Add strategy-specific profit tracking
- [ ] Implement circuit breaker
- [ ] Clean up unused files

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

## Key Files Reference

### Bot Core
- `bot/src/core/graph.ts` - Bellman-Ford algorithm
- `bot/src/core/arbitragePathGenerator.ts` - Multi-hop paths
- `bot/src/core/flashLoanOptimizer.ts` - Loan optimization

### Strategies
- `bot/src/strategies/aaveV3Flashloan.ts`
- `bot/src/strategies/balancerFlashloan.ts`
- `bot/src/strategies/stableVolatileArbitrage.ts`

### Utilities
- `bot/src/utils/priceOracle.ts` - Chainlink prices
- `bot/src/utils/gasEstimator.ts` - Dynamic gas
- `bot/src/utils/slippageProtector.ts` - Slippage checks
- `bot/src/utils/transactionSimulator.ts` - eth_call simulation

### Configuration
- `bot/src/config/constants.ts` - All constants
- `bot/.env.example` - Environment template
- `bot/contracts/Arbitrage.sol` - Flash loan contract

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
- **Phase 2 Complete**: Added gas estimation, multi-hop support, slippage protection, tx simulation
- **Bot Codebase**: Complete bot code files created with all Phase 1 & 2 features

## Notes

- Auto-execution is disabled by default for safety
- Always test on testnet before mainnet
- Monitor gas prices - high gas can eliminate profits
- Keep RPC rate limits in mind for production scanning
