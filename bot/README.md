# SupergayV2 Flash Loan Arbitrage Bot

A production-ready DeFi arbitrage bot for Base Chain using flash loans from Aave V3 and Balancer.

## 🚀 Features

### Phase 1 (Complete) ✓
- **Chainlink Price Oracle**: Real-time ETH, BTC, USDC prices from Chainlink
- **Fixed Bellman-Ford Algorithm**: Correct cycle reconstruction for arbitrage detection
- **Correct Token Addresses**: cbETH checksum, cbBTC (replaced WBTC), wstETH, weETH
- **Environment Configuration**: All sensitive keys moved to `.env` file
- **Deployment Script**: Fixed Aave V3 PoolAddressesProvider address

### Phase 2 (Complete) ✓
- **Dynamic Gas Estimation**: Uses `eth_estimateGas` instead of hardcoded values
- **Multi-hop Swaps**: Support for A → B → C arbitrage paths (triangular arbitrage)
- **Slippage Protection**: Dynamic slippage calculation and validation
- **Transaction Simulation**: `eth_call` dry-runs before execution

## 📁 Project Structure

```
bot/
├── contracts/
│   └── Arbitrage.sol           # Flash loan arbitrage smart contract
├── scripts/
│   └── deploy.ts               # Hardhat deployment script
├── src/
│   ├── config/
│   │   └── constants.ts        # Configuration (reads from .env)
│   ├── core/
│   │   ├── graph.ts            # Bellman-Ford algorithm (Phase 1 fixed)
│   │   ├── arbitragePathGenerator.ts  # Multi-hop paths (Phase 2)
│   │   └── flashLoanOptimizer.ts      # Optimal loan calculation
│   ├── strategies/
│   │   ├── aaveV2Flashloan.ts
│   │   ├── aaveV3Flashloan.ts
│   │   ├── balancerFlashloan.ts
│   │   └── stableVolatileArbitrage.ts
│   ├── utils/
│   │   ├── priceOracle.ts      # Chainlink integration (Phase 1)
│   │   ├── gasEstimator.ts     # Dynamic gas (Phase 2)
│   │   ├── slippageProtector.ts # Slippage protection (Phase 2)
│   │   └── transactionSimulator.ts # eth_call simulation (Phase 2)
│   ├── types/
│   │   └── index.ts            # TypeScript definitions
│   ├── index.ts                # CLI entry point
│   └── productionBot.ts        # Production scanner
├── .env.example                # Environment template
├── package.json
├── tsconfig.json
└── hardhat.config.ts
```

## 🛠️ Installation

```bash
# Clone and navigate to bot directory
cd bot

# Install dependencies
npm install

# Copy environment file
cp .env.example .env

# Configure your .env file
nano .env
```

## ⚙️ Configuration

Edit `.env` with your values:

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

### Deploy Contract
```bash
npm run deploy
```

### Run Production Bot
```bash
npm run start:production
```

## 📊 Supported DEXs

| DEX | Type | Status |
|-----|------|--------|
| Uniswap V4 | Pool Manager | ✅ Configured |
| Uniswap V3 | Factory | ✅ Configured |
| Uniswap V2 | Factory | ✅ Configured |
| SushiSwap V3 | Factory | ✅ Configured |
| PancakeSwap V3 | Factory | ✅ Configured |
| Aerodrome V2 | Factory | ✅ Configured |
| Aerodrome V3 | Factory | ✅ Configured |
| Curve | Factory | ⚠️ Partial |
| BaseSwap | Factory | ⚠️ Warning |

## 💰 Flash Loan Providers

| Provider | Fee | Tokens |
|----------|-----|--------|
| Aave V3 | 0.09% | WETH, USDC, USDbC, DAI, cbETH, cbBTC, wstETH |
| Balancer | 0% | WETH, USDC, DAI |

## 🎯 Arbitrage Strategies

### 1. Multi-Hop Cyclic Arbitrage
Detects profitable cycles using Bellman-Ford algorithm:
- Formula: `∏Rᵢ > 1 ⟺ Σln(Rᵢ) > 0`
- Max hops: 4
- Rating: 82% (Production Ready)

### 2. Fee-Tier Mispricing
Same token pair with different fee tiers:
- Max hops: 2
- Rating: 80% (Production Ready)

### 3. Liquidity Fragmentation
Cross-DEX slope-based arbitrage:
- Max hops: 2
- Rating: 78% (Production Ready)

### 4. Stable-Volatile Arbitrage
Exploits curve shape differences:
- Max hops: 2-4
- Rating: 68% (Mostly Working)

## 🔐 Security

- All API keys stored in `.env` (not in code)
- Router whitelist validation
- Minimum profit enforcement
- Emergency pause functionality
- Reentrancy protection

## ⚠️ Risks

- **Smart Contract Risk**: The contract handles flash loans and multi-DEX swaps
- **MEV Risk**: Front-running and sandwich attacks
- **Gas Spikes**: Network congestion can eliminate profits
- **Price Oracle Lag**: Chainlink updates may lag market prices

## 📈 Monitoring

The production bot provides:
- Real-time scan statistics
- Opportunity logging
- Telegram alerts for executed trades
- Gas price monitoring

## 🧪 Testing

```bash
# Run on Hardhat fork
npm test

# Deploy to testnet first
npx hardhat run scripts/deploy.ts --network base-sepolia
```

## 📝 License

MIT

## 🤝 Contributing

1. Fork the repository
2. Create feature branch
3. Commit changes
4. Push to branch
5. Create Pull Request

---

**⚠️ Disclaimer**: This software is for educational purposes. Use at your own risk. Always test on testnets first and never invest more than you can afford to lose.
