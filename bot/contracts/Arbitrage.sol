// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@aave/core-v3/contracts/flashloan/base/FlashLoanSimpleReceiverBase.sol";
import "@aave/core-v3/contracts/interfaces/IPoolAddressesProvider.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

// V3 Pool interface for querying fee tier
interface IUniswapV3Pool {
    function fee() external view returns (uint24);
    function token0() external view returns (address);
    function token1() external view returns (address);
}

// Curve pool interface for dynamic coin indexing
interface ICurvePool {
    function coins(uint256 index) external view returns (address);
    function exchange(int128 i, int128 j, uint256 dx, uint256 min_dy) external returns (uint256);
}

// V4 PoolManager key structures
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}


/**
 * @title FlashLoanArbitrage
 * @notice Execute arbitrage using Aave V3 flash loans across multiple DEXs
 * @dev PHASE 1 FIX: Removed duplicate updateRouter function, fixed router key handling
 */
contract FlashLoanArbitrage is FlashLoanSimpleReceiverBase, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // DEX Types
    enum DexType {
        UniswapV2,      // 0
        UniswapV3,      // 1
        UniswapV4,      // 2
        Curve,          // 3
        AerodromeV2,    // 4
        AerodromeV3,    // 5
        SushiSwapV3,    // 6
        PancakeSwapV3,  // 7
        BaseSwap,       // 8
        Hydrex          // 9
    }

    // Swap step structure
    struct SwapStep {
        address pool;
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 minAmountOut;
        DexType dexType;
    }

    // Router addresses
    mapping(string => address) public routers;
    
    // Whitelisted routers for security
    mapping(address => bool) public whitelistedRouters;
    
    // Minimum profit required (in wei of the borrowed token)
    uint256 public minProfitBps = 10; // 0.1%
    
    // Emergency pause
    bool public paused;
    
    // Events
    event ArbitrageExecuted(
        address indexed token,
        uint256 amountBorrowed,
        uint256 profit,
        uint256 gasUsed
    );
    event RouterUpdated(string indexed dexName, address router);
    event ProfitWithdrawn(address indexed token, uint256 amount);
    event EmergencyPause(bool paused);

    constructor(
        address _poolAddressesProvider
    ) FlashLoanSimpleReceiverBase(IPoolAddressesProvider(_poolAddressesProvider)) Ownable(msg.sender) {
        // Initialize default routers for Base mainnet
        routers["uniswapV2"] = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;
        routers["uniswapV3"] = 0x2626664c2603336E57B271c5C0b26F421741e481;
        routers["uniswapV4"] = 0x6fF5693b99212Da76ad316178A184AB56D299b43;
        routers["sushiSwapV3"] = 0xFb7eF66a7e61Ff5E5D2E19E2e5CC7B16B0c1B96E;
        routers["pancakeSwapV3"] = 0x1b81D678ffb9C0263b24A97847620C99d213eB14;
        routers["aerodromeV2"] = 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43;
        routers["aerodromeV3"] = 0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5;
        routers["baseSwap"] = 0x327Df1E6de05895d2ab08513aaDD9313Fe505d86;
        
        // Whitelist all routers
        whitelistedRouters[routers["uniswapV2"]] = true;
        whitelistedRouters[routers["uniswapV3"]] = true;
        whitelistedRouters[routers["uniswapV4"]] = true;
        whitelistedRouters[routers["sushiSwapV3"]] = true;
        whitelistedRouters[routers["pancakeSwapV3"]] = true;
        whitelistedRouters[routers["aerodromeV2"]] = true;
        whitelistedRouters[routers["aerodromeV3"]] = true;
        whitelistedRouters[routers["baseSwap"]] = true;
    }

    /**
     * @notice Execute flash loan arbitrage
     * @param asset The token to borrow
     * @param amount The amount to borrow
     * @param params Encoded swap steps
     */
    function executeArbitrage(
        address asset,
        uint256 amount,
        bytes calldata params
    ) external onlyOwner nonReentrant {
        require(!paused, "Contract is paused");
        require(amount > 0, "Amount must be > 0");
        
        // Request flash loan from Aave
        POOL.flashLoanSimple(
            address(this),
            asset,
            amount,
            params,
            0 // referralCode
        );
    }

    /**
     * @notice Aave flash loan callback
     * @dev Called by Aave pool after receiving flash loan
     */
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external override returns (bool) {
        require(msg.sender == address(POOL), "Caller must be Aave Pool");
        require(initiator == address(this), "Initiator must be this contract");
        
        uint256 gasStart = gasleft();
        
        // Decode and execute swap steps
        SwapStep[] memory steps = abi.decode(params, (SwapStep[]));
        
        uint256 currentBalance = amount;
        
        for (uint256 i = 0; i < steps.length; i++) {
            currentBalance = _executeSwap(steps[i], currentBalance);
        }
        
        // Calculate total debt (loan + fee)
        uint256 totalDebt = amount + premium;
        
        // Verify profit
        uint256 finalBalance = IERC20(asset).balanceOf(address(this));
        require(finalBalance >= totalDebt, "Insufficient funds to repay");
        
        uint256 profit = finalBalance - totalDebt;
        uint256 minProfit = (amount * minProfitBps) / 10000;
        require(profit >= minProfit, "Profit below minimum threshold");
        
        // Approve repayment - reset to 0 first (SafeERC20 pattern)
        IERC20(asset).safeApprove(address(POOL), 0);
        IERC20(asset).safeApprove(address(POOL), totalDebt);
        
        uint256 gasUsed = gasStart - gasleft();
        emit ArbitrageExecuted(asset, amount, profit, gasUsed);
        
        return true;
    }

    /**
     * @notice Simulate arbitrage (view function for testing)
     * @param asset The token to simulate borrowing
     * @param amount The amount to simulate
     * @param params Encoded swap steps
     * @return success Whether the arbitrage would succeed
     * @return profit Expected profit amount
     * @return reason Failure reason if unsuccessful
     */
    function simulateArbitrage(
        address asset,
        uint256 amount,
        bytes calldata params
    ) external view returns (bool success, uint256 profit, string memory reason) {
        if (paused) {
            return (false, 0, "Contract is paused");
        }
        
        // Decode steps
        SwapStep[] memory steps = abi.decode(params, (SwapStep[]));
        
        if (steps.length == 0) {
            return (false, 0, "No swap steps provided");
        }
        
        // Note: This is a simplified simulation
        // Real simulation would need to call each DEX's quote functions
        
        // Calculate flash loan premium (0.09%)
        uint256 premium = (amount * 9) / 10000;
        uint256 totalDebt = amount + premium;
        
        // Estimate output (simplified - assumes 0.3% slippage per hop)
        uint256 estimatedOutput = amount;
        for (uint256 i = 0; i < steps.length; i++) {
            estimatedOutput = (estimatedOutput * 997) / 1000; // 0.3% fee per hop
        }
        
        if (estimatedOutput < totalDebt) {
            return (false, 0, "Expected output less than debt");
        }
        
        profit = estimatedOutput - totalDebt;
        uint256 minProfit = (amount * minProfitBps) / 10000;
        
        if (profit < minProfit) {
            return (false, profit, "Profit below minimum threshold");
        }
        
        return (true, profit, "");
    }

    /**
     * @notice Execute a single swap step
     * @dev Routes to appropriate DEX handler based on type
     * @dev Determines correct approval target (router vs pool) per DEX type
     */
    function _executeSwap(
        SwapStep memory step,
        uint256 amountIn
    ) internal returns (uint256 amountOut) {
        // Determine approval target: routers for V2/V3, Universal Router for V4, pool for Curve
        address approvalTarget = _getApprovalTarget(step.dexType, step.pool);
        
        // Safe approve pattern: reset to 0 first to prevent ERC20 approve race condition
        // Some tokens (USDT) require approval to be 0 before setting a new value
        IERC20(step.tokenIn).safeApprove(approvalTarget, 0);
        IERC20(step.tokenIn).safeApprove(approvalTarget, amountIn);
        
        if (step.dexType == DexType.UniswapV2 || 
            step.dexType == DexType.AerodromeV2 ||
            step.dexType == DexType.BaseSwap ||
            step.dexType == DexType.Hydrex) {
            amountOut = _swapV2(step, amountIn);
        } else if (step.dexType == DexType.UniswapV3 ||
                   step.dexType == DexType.SushiSwapV3 ||
                   step.dexType == DexType.PancakeSwapV3 ||
                   step.dexType == DexType.AerodromeV3) {
            amountOut = _swapV3(step, amountIn);
        } else if (step.dexType == DexType.UniswapV4) {
            amountOut = _swapV4(step, amountIn);
        } else if (step.dexType == DexType.Curve) {
            amountOut = _swapCurve(step, amountIn);
        } else {
            revert("Unsupported DEX type");
        }
        
        require(amountOut >= step.minAmountOut, "Slippage exceeded");
        
        // Reset approval after swap for safety
        IERC20(step.tokenIn).safeApprove(approvalTarget, 0);
        
        return amountOut;
    }

    /**
     * @notice Get correct approval target for a DEX type
     * @dev Router-based DEXes need approval to router, not pool
     * @dev Curve and direct-pool DEXes need approval to pool
     */
    function _getApprovalTarget(DexType dexType, address pool) internal view returns (address) {
        if (dexType == DexType.Curve) {
            return pool; // Curve pools handle swaps directly
        }
        // All other DEX types use their router
        address router = _getRouterForDex(dexType);
        require(router != address(0), "No router for DEX type");
        return router;
    }

    /**
     * @notice Execute V2-style swap (Uniswap V2, Aerodrome V2, etc.)
     */
    function _swapV2(
        SwapStep memory step,
        uint256 amountIn
    ) internal returns (uint256) {
        address router = _getRouterForDex(step.dexType);
        require(whitelistedRouters[router], "Router not whitelisted");
        
        address[] memory path = new address[](2);
        path[0] = step.tokenIn;
        path[1] = step.tokenOut;
        
        // Call swapExactTokensForTokens
        bytes memory data = abi.encodeWithSignature(
            "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)",
            amountIn,
            step.minAmountOut,
            path,
            address(this),
            block.timestamp + 300
        );
        
        (bool success, bytes memory result) = router.call(data);
        require(success, "V2 swap failed");
        
        uint256[] memory amounts = abi.decode(result, (uint256[]));
        return amounts[amounts.length - 1];
    }

    /**
     * @notice Execute V3-style swap (Uniswap V3, SushiSwap V3, etc.)
     * @dev Queries actual fee tier from pool contract instead of hardcoding
     */
    function _swapV3(
        SwapStep memory step,
        uint256 amountIn
    ) internal returns (uint256) {
        address router = _getRouterForDex(step.dexType);
        require(whitelistedRouters[router], "Router not whitelisted");
        
        // Query the actual fee tier from the V3 pool contract
        // Each V3 pool is deployed with a specific fee tier (500, 3000, 10000, etc.)
        uint24 fee;
        try IUniswapV3Pool(step.pool).fee() returns (uint24 _fee) {
            fee = _fee;
        } catch {
            // Fallback fee tiers by DEX type
            if (step.dexType == DexType.AerodromeV3) {
                fee = 100; // Aerodrome uses 1bp concentrated pools
            } else {
                fee = 3000; // Standard 0.3% for Uniswap/Sushi/PancakeSwap
            }
        }
        
        // V3 exactInputSingle params struct
        bytes memory data = abi.encodeWithSignature(
            "exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))",
            step.tokenIn,
            step.tokenOut,
            fee,
            address(this),
            block.timestamp + 300,
            amountIn,
            step.minAmountOut,
            0 // sqrtPriceLimitX96 - 0 means no limit
        );
        
        (bool success, bytes memory result) = router.call(data);
        require(success, "V3 swap failed");
        
        return abi.decode(result, (uint256));
    }

    /**
     * @notice Execute V4-style swap via Uniswap V4 Universal Router
     * @dev Uses balance-diff verification for robust output detection
     * @dev Encodes V4_SWAP command with SWAP_EXACT_IN_SINGLE + SETTLE + TAKE actions
     */
    function _swapV4(
        SwapStep memory step,
        uint256 amountIn
    ) internal returns (uint256) {
        address router = routers["uniswapV4"];
        require(whitelistedRouters[router], "Router not whitelisted");
        
        // Record output token balance before swap for verification
        uint256 balanceBefore = IERC20(step.tokenOut).balanceOf(address(this));
        
        // Determine swap direction: V4 requires sorted currency pairs (currency0 < currency1)
        bool zeroForOne = uint160(step.tokenIn) < uint160(step.tokenOut);
        address currency0 = zeroForOne ? step.tokenIn : step.tokenOut;
        address currency1 = zeroForOne ? step.tokenOut : step.tokenIn;
        
        // Build V4 swap via Universal Router
        // Command byte 0x10 = V4_SWAP
        bytes memory commands = new bytes(1);
        commands[0] = bytes1(0x10);
        
        // V4 action sequence: SWAP_EXACT_IN_SINGLE(0x06) + SETTLE_ALL(0x0c) + TAKE_ALL(0x09)
        // This atomically: executes the swap, settles input tokens, takes output tokens
        bytes memory actions = new bytes(3);
        actions[0] = bytes1(0x06); // SWAP_EXACT_IN_SINGLE
        actions[1] = bytes1(0x0c); // SETTLE_ALL
        actions[2] = bytes1(0x09); // TAKE_ALL
        
        // Encode params for each action
        bytes[] memory actionParams = new bytes[](3);
        
        // SWAP_EXACT_IN_SINGLE: PoolKey + swap parameters
        // PoolKey(currency0, currency1, fee, tickSpacing, hooks)
        actionParams[0] = abi.encode(
            currency0,
            currency1,
            uint24(3000),       // Default fee tier for V4 pools
            int24(60),          // Standard tick spacing for 30bps fee
            address(0),         // No hooks
            zeroForOne,
            uint128(amountIn),
            uint128(step.minAmountOut),
            uint160(0),         // No sqrt price limit
            bytes("")           // No hook data
        );
        
        // SETTLE_ALL: settle the input currency
        actionParams[1] = abi.encode(
            zeroForOne ? currency0 : currency1,
            uint256(amountIn)
        );
        
        // TAKE_ALL: receive the output currency
        actionParams[2] = abi.encode(
            zeroForOne ? currency1 : currency0,
            uint256(step.minAmountOut)
        );
        
        // Encode V4_SWAP input: (actions, actionParams)
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, actionParams);
        
        // Execute via Universal Router
        (bool success,) = router.call(
            abi.encodeWithSignature(
                "execute(bytes,bytes[],uint256)",
                commands,
                inputs,
                block.timestamp + 300
            )
        );
        require(success, "V4 swap via Universal Router failed");
        
        // Verify output via balance difference (robust against encoding variations)
        uint256 balanceAfter = IERC20(step.tokenOut).balanceOf(address(this));
        require(balanceAfter > balanceBefore, "V4 swap produced zero output");
        
        return balanceAfter - balanceBefore;
    }

    /**
     * @notice Execute Curve swap with dynamic coin index resolution
     * @dev Queries pool.coins() to determine correct indices for tokenIn/tokenOut
     * @dev Supports both int128 and uint256 exchange() variants
     */
    function _swapCurve(
        SwapStep memory step,
        uint256 amountIn
    ) internal returns (uint256) {
        // Dynamically determine coin indices by querying the pool
        // Curve pools store coins at sequential indices (0, 1, 2, ...)
        int128 indexIn = -1;
        int128 indexOut = -1;
        
        for (uint256 idx = 0; idx < 8; idx++) {
            try ICurvePool(step.pool).coins(idx) returns (address coin) {
                if (coin == step.tokenIn) indexIn = int128(int256(idx));
                if (coin == step.tokenOut) indexOut = int128(int256(idx));
            } catch {
                break; // No more coins in this pool
            }
        }
        
        require(indexIn >= 0 && indexOut >= 0, "Curve: tokens not found in pool");
        require(indexIn != indexOut, "Curve: same token in/out");
        
        // Try int128 variant first (StableSwap pools - most common)
        (bool success, bytes memory result) = step.pool.call(
            abi.encodeWithSignature(
                "exchange(int128,int128,uint256,uint256)",
                indexIn,
                indexOut,
                amountIn,
                step.minAmountOut
            )
        );
        
        if (!success) {
            // Try uint256 variant (CryptoSwap and newer Curve pools)
            (success, result) = step.pool.call(
                abi.encodeWithSignature(
                    "exchange(uint256,uint256,uint256,uint256)",
                    uint256(int256(indexIn)),
                    uint256(int256(indexOut)),
                    amountIn,
                    step.minAmountOut
                )
            );
        }
        
        require(success, "Curve swap failed");
        
        return abi.decode(result, (uint256));
    }

    /**
     * @notice Get router address for DEX type
     */
    function _getRouterForDex(DexType dexType) internal view returns (address) {
        if (dexType == DexType.UniswapV2) return routers["uniswapV2"];
        if (dexType == DexType.UniswapV3) return routers["uniswapV3"];
        if (dexType == DexType.UniswapV4) return routers["uniswapV4"];
        if (dexType == DexType.SushiSwapV3) return routers["sushiSwapV3"];
        if (dexType == DexType.PancakeSwapV3) return routers["pancakeSwapV3"];
        if (dexType == DexType.AerodromeV2) return routers["aerodromeV2"];
        // PHASE 1 FIX: Use correct key for AerodromeV3
        if (dexType == DexType.AerodromeV3) return routers["aerodromeV3"];
        if (dexType == DexType.BaseSwap) return routers["baseSwap"];
        return address(0);
    }

    // ========== Admin Functions ==========

    /**
     * @notice Update router address
     * @dev PHASE 1 FIX: Single function, no duplicate
     */
    function updateRouter(
        string calldata dexName,
        address newRouter
    ) external onlyOwner {
        require(newRouter != address(0), "Invalid router address");
        
        // Remove old router from whitelist
        address oldRouter = routers[dexName];
        if (oldRouter != address(0)) {
            whitelistedRouters[oldRouter] = false;
        }
        
        // Update and whitelist new router
        routers[dexName] = newRouter;
        whitelistedRouters[newRouter] = true;
        
        emit RouterUpdated(dexName, newRouter);
    }

    /**
     * @notice Update minimum profit threshold
     */
    function setMinProfitBps(uint256 _minProfitBps) external onlyOwner {
        require(_minProfitBps <= 1000, "Max 10%");
        minProfitBps = _minProfitBps;
    }

    /**
     * @notice Toggle emergency pause
     */
    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit EmergencyPause(_paused);
    }

    /**
     * @notice Withdraw profits
     */
    function withdrawProfits(
        address token,
        uint256 amount
    ) external onlyOwner {
        uint256 balance = IERC20(token).balanceOf(address(this));
        require(amount <= balance, "Insufficient balance");
        
        IERC20(token).safeTransfer(owner(), amount);
        emit ProfitWithdrawn(token, amount);
    }

    /**
     * @notice Emergency token rescue
     */
    function rescueTokens(
        address token,
        uint256 amount
    ) external onlyOwner {
        IERC20(token).safeTransfer(owner(), amount);
    }

    /**
     * @notice Batch withdraw profits for multiple tokens
     * @dev Gas-efficient: withdraws all specified tokens in one transaction
     * @param tokens Array of token addresses to withdraw
     * @param amounts Array of amounts to withdraw (use 0 for full balance)
     */
    function batchWithdrawProfits(
        address[] calldata tokens,
        uint256[] calldata amounts
    ) external onlyOwner {
        require(tokens.length == amounts.length, "Array length mismatch");
        
        for (uint256 i = 0; i < tokens.length; i++) {
            uint256 balance = IERC20(tokens[i]).balanceOf(address(this));
            uint256 withdrawAmount = amounts[i] == 0 ? balance : amounts[i];
            
            if (withdrawAmount > 0 && withdrawAmount <= balance) {
                IERC20(tokens[i]).safeTransfer(owner(), withdrawAmount);
                emit ProfitWithdrawn(tokens[i], withdrawAmount);
            }
        }
    }

    /**
     * @notice Emergency ETH rescue with event emission
     */
    function rescueETH() external onlyOwner {
        uint256 balance = address(this).balance;
        require(balance > 0, "No ETH balance");
        payable(owner()).transfer(balance);
    }

    receive() external payable {}
}
