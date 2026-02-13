# SupergayV2 Arbitrage Bot - Product Requirements Document

## Overview

A production-ready DeFi flash loan arbitrage bot for Base Chain with WebSocket-enabled real-time monitoring.

## Repository Structure

- `/app/bot/` - Complete arbitrage bot (25 TypeScript files, ~7200 LOC)
- `/app/frontend/` - Analysis dashboard (React)

## Completed Phases

### Phase 1: Critical Fixes ✅

| Task | Status | File(s) |
|------|--------|---------|
| Fix Bellman-Ford cycle reconstruction | ✅ Complete | `src/core/graph.ts` |
| Integrate Chainlink price oracle | ✅ Complete | `src/utils/priceOracle.ts` |
| Fix wrong token addresses | ✅ Complete | `src/config/constants.ts` |
| Move API keys to .env | ✅ Complete | `.env.example` |
| Deploy script ready | ✅ Complete | `scripts/deploy.ts` |

### Phase 2: Gas, Slippage & Multi-hop ✅

| Task | Status | File(s) |
|------|--------|---------|
| Dynamic gas estimation | ✅ Complete | `src/utils/gasEstimator.ts` |
| Multi-hop swap support | ✅ Complete | `src/core/arbitragePathGenerator.ts` |
| Slippage protection | ✅ Complete | `src/utils/slippageProtector.ts` |
| Transaction simulation | ✅ Complete | `src/utils/transactionSimulator.ts` |
| Real pool discovery | ✅ Complete | `src/pools/discovery.ts` |

### Phase 3: Math, Filters & WebSocket ✅

| Task | Status | File(s) |
|------|--------|---------|
| Uniswap V4 rate calculation | ✅ Complete | `src/math/uniswapV4.ts` |
| Curve Newton-Raphson solver | ✅ Complete | `src/math/curve.ts` |
| Effective rate calculator | ✅ Complete | `src/math/effectiveRate.ts` |
| WebSocket pool monitoring | ✅ Complete | `src/pools/websocket.ts` |
| Liquidity filter ($10k min) | ✅ Complete | `src/pools/liquidityFilter.ts` |
| Production Bot V2 | ✅ Complete | `src/productionBotV2.ts` |

## Bot Code Structure (25 files, ~7200 LOC)

```
bot/src/
├── config/
│   └── constants.ts          # Environment-based config
├── core/
│   ├── graph.ts              # Bellman-Ford algorithm
│   ├── arbitragePathGenerator.ts  # Multi-hop paths
│   └── flashLoanOptimizer.ts # Optimal loan calculation
├── math/                     # Phase 3
│   ├── uniswapV4.ts          # V4 PoolManager rate calc
│   ├── curve.ts              # Newton-Raphson StableSwap
│   ├── effectiveRate.ts      # Unified rate calculator
│   └── index.ts
├── pools/
│   ├── discovery.ts          # Factory contract queries
│   ├── registry.ts           # Pool caching & persistence
│   ├── websocket.ts          # Real-time block subscription
│   ├── liquidityFilter.ts    # TVL filtering
│   └── index.ts
├── strategies/
│   ├── aaveV2Flashloan.ts
│   ├── aaveV3Flashloan.ts
│   ├── balancerFlashloan.ts
│   └── stableVolatileArbitrage.ts
├── utils/
│   ├── priceOracle.ts        # Chainlink feeds
│   ├── gasEstimator.ts       # eth_estimateGas
│   ├── slippageProtector.ts  # Slippage validation
│   └── transactionSimulator.ts
├── types/
│   └── index.ts
├── index.ts                  # CLI entry point
├── productionBot.ts          # Polling-based scanner
└── productionBotV2.ts        # WebSocket-enabled scanner
```

## Upcoming Tasks

### Phase 4: Execution & MEV ✅

| Task | Status | File(s) |
|------|--------|---------|
| Auto-execution with safety guards | ✅ Complete | `src/execution/autoExecutor.ts` |
| MEV-protected submission (Base chain) | ✅ Complete | `src/execution/flashbots.ts` |
| Transaction nonce management | ✅ Complete | `src/execution/nonceManager.ts` |
| Dynamic EIP-1559 gas pricing | ✅ Complete | `src/execution/dynamicGas.ts` |
| Profit auto-withdrawal | ✅ Complete | `src/execution/profitManager.ts` |
| Smart contract fixes (V3/V4/Curve) | ✅ Complete | `contracts/Arbitrage.sol` |
| Production Bot V3 integration | ✅ Complete | `src/productionBotV3.ts` |

### Phase 5: Monitoring (Medium Priority)

- [ ] Telegram bot integration (keys ready)
- [ ] Performance dashboard
- [ ] Backtesting engine
- [ ] Circuit breaker

## Key Features

- **25 TypeScript Files**: ~7200 lines of production code
- **Real Pool Discovery**: Factory contract queries (no mock data)
- **WebSocket Monitoring**: Real-time block/pool updates
- **Chainlink Price Oracle**: Live ETH/BTC/USDC prices
- **Uniswap V4 Support**: PoolManager + StateView integration
- **Curve Support**: Newton-Raphson StableSwap solver
- **Dynamic Gas**: eth_estimateGas with network monitoring
- **Slippage Protection**: Per-swap and path validation
- **Liquidity Filter**: Minimum $10k TVL threshold
- **Transaction Simulation**: eth_call before execution

## Commands

```bash
npm start              # Check status
npm start -- --scan    # Scan for opportunities
npm run start:production  # Run polling bot
npm run start:v2       # Run WebSocket bot
npm run start:v3       # Run full auto-execution bot (Phase 4)
npm run deploy         # Deploy contract
```

## Change Log

### December 2024
- **Phase 1**: Bellman-Ford fix, Chainlink integration, credentials secured
- **Phase 2**: Gas estimation, multi-hop, slippage, simulation
- **Phase 3**: V4 math, Curve solver, WebSocket monitoring, liquidity filter

### July 2025
- **Phase 4**: Auto-execution, MEV protection, nonce management, dynamic gas, profit withdrawal
  - Fixed Arbitrage.sol: V3 dynamic fee, V4 Universal Router swap, Curve dynamic indices, approval race fix, batch withdrawal
  - Fixed flashbots.ts: Base chain MEV endpoints (replaced wrong Ethereum endpoints), retry logic, tx monitoring
  - Enhanced dynamicGas.ts: eth_feeHistory percentile pricing, EWMA prediction, spike detection
  - Enhanced nonceManager.ts: stop/cleanup, gap detection, auto-speedup
  - Fixed profitManager.ts: BigInt-safe math, ETH withdrawal, batch withdrawal
  - Enhanced autoExecutor.ts: event parsing, execution timeout, profit verification, per-opportunity lock
  - Implemented quickScan in productionBotV3.ts
- **Total**: 28+ TypeScript files, ~9500+ LOC production code
