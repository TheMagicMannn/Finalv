// ========================================
// DEPLOYMENT SCRIPT - PHASE 1 FIXED
// Correct Aave V3 addresses for Base mainnet
// ========================================

import { ethers } from "hardhat";
import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";

dotenv.config();

// PHASE 1 FIX: Correct Aave V3 PoolAddressesProvider for Base mainnet
const AAVE_V3_POOL_ADDRESSES_PROVIDER = "0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D";

async function main() {
  console.log("🚀 Starting FlashLoanArbitrage deployment to Base mainnet...\n");

  // Validate environment
  if (!process.env.PRIVATE_KEY) {
    throw new Error("❌ PRIVATE_KEY not set in .env file");
  }

  if (!process.env.BASE_RPC_URL) {
    throw new Error("❌ BASE_RPC_URL not set in .env file");
  }

  // Get signer
  const [deployer] = await ethers.getSigners();
  console.log("📍 Deployer address:", deployer.address);

  // Check balance
  const balance = await ethers.provider.getBalance(deployer.address);
  const balanceEth = ethers.formatEther(balance);
  console.log("💰 Deployer balance:", balanceEth, "ETH");

  if (balance < ethers.parseEther("0.01")) {
    throw new Error("❌ Insufficient balance for deployment. Need at least 0.01 ETH");
  }

  // Get network info
  const network = await ethers.provider.getNetwork();
  console.log("🔗 Network:", network.name, "(Chain ID:", network.chainId.toString(), ")\n");

  // Verify we're on Base
  if (network.chainId !== 8453n) {
    console.warn("⚠️  Warning: Not on Base mainnet (Chain ID 8453)");
    console.warn("   Current chain ID:", network.chainId.toString());
  }

  // Deploy contract
  console.log("📦 Deploying FlashLoanArbitrage contract...");
  console.log("   Using Aave V3 PoolAddressesProvider:", AAVE_V3_POOL_ADDRESSES_PROVIDER);

  const FlashLoanArbitrage = await ethers.getContractFactory("FlashLoanArbitrage");
  
  // Estimate gas
  const deploymentData = FlashLoanArbitrage.getDeployTransaction(AAVE_V3_POOL_ADDRESSES_PROVIDER);
  const estimatedGas = await ethers.provider.estimateGas({
    ...deploymentData,
    from: deployer.address,
  });
  console.log("   Estimated gas:", estimatedGas.toString());

  // Get current gas price
  const feeData = await ethers.provider.getFeeData();
  console.log("   Gas price:", ethers.formatUnits(feeData.gasPrice || 0n, "gwei"), "gwei");

  // Deploy
  const contract = await FlashLoanArbitrage.deploy(AAVE_V3_POOL_ADDRESSES_PROVIDER, {
    maxFeePerGas: feeData.maxFeePerGas,
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas,
  });

  console.log("   Transaction hash:", contract.deploymentTransaction()?.hash);
  console.log("   Waiting for confirmation...\n");

  await contract.waitForDeployment();

  const contractAddress = await contract.getAddress();
  console.log("✅ FlashLoanArbitrage deployed successfully!");
  console.log("   Contract address:", contractAddress);

  // Verify deployment
  console.log("\n🔍 Verifying deployment...");
  
  const deployedCode = await ethers.provider.getCode(contractAddress);
  if (deployedCode === "0x") {
    throw new Error("❌ Contract deployment verification failed - no code at address");
  }
  console.log("   ✓ Contract code verified");

  // Check owner
  const owner = await contract.owner();
  console.log("   ✓ Contract owner:", owner);

  // Check routers are set
  const uniswapV2Router = await contract.routers("uniswapV2");
  console.log("   ✓ UniswapV2 router:", uniswapV2Router);

  // Update .env file with contract address
  console.log("\n📝 Updating .env file...");
  updateEnvFile(contractAddress);

  // Summary
  console.log("\n" + "=".repeat(60));
  console.log("📋 DEPLOYMENT SUMMARY");
  console.log("=".repeat(60));
  console.log("Contract Address:", contractAddress);
  console.log("Deployer:", deployer.address);
  console.log("Network: Base Mainnet (8453)");
  console.log("Aave Provider:", AAVE_V3_POOL_ADDRESSES_PROVIDER);
  console.log("=".repeat(60));

  // Verification instructions
  console.log("\n📌 Next Steps:");
  console.log("1. Verify contract on BaseScan:");
  console.log(`   npx hardhat verify --network base ${contractAddress} "${AAVE_V3_POOL_ADDRESSES_PROVIDER}"`);
  console.log("\n2. Fund the contract with tokens for arbitrage");
  console.log("\n3. Start the bot:");
  console.log("   npm run start:production");

  return contractAddress;
}

/**
 * Update .env file with deployed contract address
 */
function updateEnvFile(contractAddress: string): void {
  const envPath = path.join(__dirname, "..", ".env");
  
  try {
    let envContent = "";
    
    if (fs.existsSync(envPath)) {
      envContent = fs.readFileSync(envPath, "utf-8");
    }

    // Update or add FLASH_LOAN_CONTRACT_ADDRESS
    const envKey = "FLASH_LOAN_CONTRACT_ADDRESS";
    const newLine = `${envKey}=${contractAddress}`;

    if (envContent.includes(envKey)) {
      // Replace existing
      envContent = envContent.replace(
        new RegExp(`${envKey}=.*`),
        newLine
      );
    } else {
      // Add new
      envContent += `\n${newLine}\n`;
    }

    fs.writeFileSync(envPath, envContent);
    console.log("   ✓ Updated FLASH_LOAN_CONTRACT_ADDRESS in .env");
  } catch (error) {
    console.warn("   ⚠️  Could not update .env file automatically");
    console.warn(`   Please add manually: FLASH_LOAN_CONTRACT_ADDRESS=${contractAddress}`);
  }
}

// Execute deployment
main()
  .then((address) => {
    console.log("\n✅ Deployment completed successfully!");
    process.exit(0);
  })
  .catch((error) => {
    console.error("\n❌ Deployment failed:");
    console.error(error);
    process.exit(1);
  });
