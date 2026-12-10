import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";

dotenv.config();

function envPrivateKeys(): string[] {
  const keys = [
    process.env.PRIVATE_KEY_ADMIN,
    process.env.PRIVATE_KEY_REPORTER,
    process.env.PRIVATE_KEY_VERIFIER,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  return keys.map((key) => (key.startsWith("0x") ? key : `0x${key}`));
}

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
      // Hanya untuk run-scenarios. S3 dan uji peran mengirim transaksi yang
      // sengaja revert agar meninggalkan jejak on chain. Uji unit memakai
      // pengaturan bawaan sehingga matcher revert tetap bekerja.
      throwOnTransactionFailures: process.env.ZWL_ALLOW_REVERTS !== "true",
    },
    sepolia: {
      chainId: 11155111,
      url: process.env.SEPOLIA_RPC_URL || "https://rpc.sepolia.org",
      accounts: envPrivateKeys(),
    },
    arbitrumSepolia: {
      chainId: 421614,
      url: process.env.ARBITRUM_SEPOLIA_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc",
      accounts: envPrivateKeys(),
    },
  },
  etherscan: {
    // Single Etherscan v2 key, shared by Sepolia and Arbiscan Sepolia.
    apiKey: process.env.ETHERSCAN_API_KEY || "",
    customChains: [
      {
        network: "arbitrumSepolia",
        chainId: 421614,
        urls: {
          apiURL: "https://api.etherscan.io/v2/api",
          browserURL: "https://sepolia.arbiscan.io",
        },
      },
    ],
  },
  gasReporter: {
    enabled: process.env.REPORT_GAS !== "false",
    currency: "USD",
    coinmarketcap: process.env.COINMARKETCAP_API_KEY,
    outputFile: undefined,
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};

export default config;
