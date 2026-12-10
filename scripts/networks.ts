/**
 * networks.ts: pemetaan jaringan testnet ke explorer dan direktori hasil.
 * Dipakai bersama oleh run-scenarios.ts, seed.ts, fund.ts, dan balances.ts.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const RESULTS = path.join(ROOT, "results");

const EXPLORER_BASE: Record<string, string> = {
  sepolia: "https://sepolia.etherscan.io",
  arbitrumSepolia: "https://sepolia.arbiscan.io",
};

export function explorerTxUrl(networkName: string, transactionHash: string): string {
  const base = EXPLORER_BASE[networkName];
  if (base === undefined || transactionHash.length === 0) {
    return "";
  }
  return `${base}/tx/${transactionHash}`;
}

export function resultPath(networkName: string, filename: string): string {
  const dir = path.join(RESULTS, networkName);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, filename);
}

export function arbSepoliaRpcUrl(): string {
  return process.env.ARBITRUM_SEPOLIA_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
}

export function sepoliaRpcUrl(): string {
  return process.env.SEPOLIA_RPC_URL || "https://rpc.sepolia.org";
}
