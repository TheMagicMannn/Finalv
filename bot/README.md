# SupergayV2 Flash Loan Arbitrage Bot

A production-ready DeFi arbitrage bot for Base Chain using flash loans from Aave V3 and Balancer.

## 🚀 Features

### Phase 1 (Complete) ✓
- **Chainlink Price Oracle**: Real-time ETH, BTC, USDC prices
- **Fixed Bellman-Ford Algorithm**: Correct cycle reconstruction
- **Correct Token Addresses**: cbETH, cbBTC, wstETH, weETH
- **Environment Configuration**: All sensitive keys in `.env`

### Phase 2 (Complete) ✓
- **Dynamic Gas Estimation**: Uses `eth_estimateGas`
- **Multi-hop Swaps**: A → B → C arbitrage paths
- **Slippage Protection**: Per-swap slippage validation
- **Transaction Simulation**: `eth_call` dry-runs
- **Real Pool Discovery**: Factory contract queries

### Phase 3 (Complete) ✓
- **Uniswap V4 Rate Calculator**: Real rate calculation using PoolManager + StateView
- **Curve Newton-Raphson Solver**: Accurate StableSwap invariant calculation
- **Effective Rate Calculator**: Unified rate calculation across all DEX types
- **WebSocket Pool Monitor**: Real-time pool updates via newBlock subscription
- **Liquidity Filter**: Minimum $10k TVL threshold

## 📁 Project Structure

```
bot/src/
├── config/
│   └── constants.ts          # All configuration (env-based)
├── core/
│   ├── graph.ts              # Bellman-Ford (fixed)
│   ├── arbitragePathGenerator.ts  # Multi-hop paths
│   └── flashLoanOptimizer.ts # Loan optimization
├── math/                     # Phase 3 NEW
│   ├── uniswapV4.ts          # V4 rate calculator
│   ├── curve.ts              # Newton-Raphson solver
│   ├── effectiveRate.ts      # Unified rate calculator
│   └── index.ts
├── pools/
│   ├── discovery.ts          # Factory queries
│   ├── registry.ts           # Pool caching
│   ├── websocket.ts          # Real-time updates (Phase 3)
│   ├── liquidityFilter.ts    # TVL filtering (Phase 3)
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
├── productionBot.ts          # Production scanner v1
└── productionBotV2.ts        # WebSocket-enabled scanner (Phase 3)
```

## 🛠️ Installation

```bash
cd bot
npm install
cp .env.example .env
nano .env  # Configure your settings
```

## ⚙️ Configuration

Edit `.env`:

```env
# Required
BASE_RPC_URL=https://your-base-rpc-url
PRIVATE_KEY=your_private_key_here

# Optional
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_CHAT_ID=your_telegram_chat_id
MAX_GAS_PRICE_GWEI=50
MIN_PROFIT_USD=10
```

## 🚀 Usage

### Check Status
```bash
npm start
```

### Scan for Opportunities
```bash
npm start -- --scan
```

### Run Production Bot (Polling)
```bash
npm run start:production
```

### Run Production Bot V2 (WebSocket) ⭐
```bash
npm run start:v2
```

### Deploy Contract
```bash
npm run deploy
```

## 📊 Supported DEXs

| DEX | Type | Math | Status |
|-----|------|------|--------|
| Uniswap V4 | Pool Manager | Phase 3 | ✅ Full Support |
| Uniswap V3 | Concentrated | Built-in | ✅ Full Support |
| Uniswap V2 | Constant Product | Built-in | ✅ Full Support |
| SushiSwap V3 | Concentrated | Built-in | ✅ Full Support |
| PancakeSwap V3 | Concentrated | Built-in | ✅ Full Support |
| Aerodrome V2 | Constant Product | Built-in | ✅ Full Support |
| Aerodrome V3 | Concentrated | Built-in | ✅ Full Support |
| Curve | StableSwap | Phase 3 | ✅ Newton-Raphson |
| BaseSwap | Constant Product | Built-in | ✅ Full Support |

## 💰 Flash Loan Providers

| Provider | Fee | Tokens |
|----------|-----|--------|
| Aave V3 | 0.09% | WETH, USDC, USDbC, DAI, cbETH, cbBTC, wstETH |
| Balancer | 0% | WETH, USDC, DAI |

## 🔧 Phase 3 Features

### WebSocket Pool Monitoring

```typescript
import { wsPoolMonitor } from "./pools/websocket";

// Connect to WebSocket
await wsPoolMonitor.connect();

// Add pools to monitor
wsPoolMonitor.addPools(pools);

// Listen for events
wsPoolMonitor.on("newBlock", (blockNumber) => {
  console.log(`New block: ${blockNumber}`);
});

wsPoolMonitor.on("significantChange", async (event) => {
  // Trigger immediate scan
  await scanForArbitrage(event.pool);
});
```

### Uniswap V4 Rate Calculation

```typescript
import { uniswapV4Calculator } from "./math/uniswapV4";

const result = await uniswapV4Calculator.calculateRate(
  tokenIn,
  tokenOut,
  3000, // fee
  amountIn,
  true  // zeroForOne
);

console.log(`Rate: ${result.rate}`);
console.log(`Amount out: ${result.amountOut}`);
console.log(`Price impact: ${result.priceImpact}%`);
```

### Curve Newton-Raphson Solver

```typescript
import { curveMath } from "./math/curve";

const result = await curveMath.calculateRate(
  poolAddress,
  tokenIn,
  tokenOut,
  amountIn
);

console.log(`Output: ${result.amountOut}`);
console.log(`Fee: ${result.fee}`);
```

### Liquidity Filter

```typescript
import { liquidityFilter } from "./pools/liquidityFilter";

// Set minimum liquidity
liquidityFilter.setMinLiquidity(10000); // $10k

// Filter pools
const filteredPools = await liquidityFilter.filterByLiquidity(pools);
```

## 🔐 Security

- All API keys in `.env` file
- Router whitelist validation
- Minimum profit enforcement
- Emergency pause functionality
- Reentrancy protection
- Simulation before execution

## ⚠️ Risks

- **Smart Contract Risk**: Flash loans and multi-DEX swaps
- **MEV Risk**: Front-running and sandwich attacks
- **Gas Spikes**: Network congestion
- **Price Oracle Lag**: Chainlink update delays

## 📈 Monitoring

Production Bot V2 provides:
- Real-time block processing
- Pool update counters
- Significant change detection
- WebSocket connection status
- Opportunity statistics

## 📝 License

MIT

---

**⚠️ Disclaimer**: Educational purposes only. Test on testnets first.
