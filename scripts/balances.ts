/**
 * balances.ts: mencetak alamat dan saldo tiga dompet testnet di Ethereum Sepolia
 * dan Arbitrum Sepolia. Tidak pernah mencetak kunci.
 * Jalankan: npx hardhat run --no-compile scripts/balances.ts
 */
import { ethers } from "hardhat";
import type { JsonRpcProvider, Wallet } from "ethers";
import { arbSepoliaRpcUrl, sepoliaRpcUrl } from "./networks";

const KEYS = [
  ["admin", "PRIVATE_KEY_ADMIN"],
  ["reporter", "PRIVATE_KEY_REPORTER"],
  ["verifier", "PRIVATE_KEY_VERIFIER"],
] as const;
const SEPOLIA_ONLY = process.env.ZWL_SEPOLIA_ONLY === "true";

function walletFromEnv(name: string): Wallet {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(`[balances] ${name} tidak ada di .env. Jalankan scripts/gen-wallets.ts dulu.`);
  }
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  return new ethers.Wallet(key);
}

async function main(): Promise<void> {
  const l1 = new ethers.JsonRpcProvider(sepoliaRpcUrl());
  const l2 = SEPOLIA_ONLY ? null : new ethers.JsonRpcProvider(arbSepoliaRpcUrl());

  for (const [label, name] of KEYS) {
    const wallet = walletFromEnv(name);
    const [l1Balance, l2Balance] = await Promise.all([
      l1.getBalance(wallet.address),
      l2 === null ? Promise.resolve(null) : l2.getBalance(wallet.address),
    ]);
    const suffix =
      l2Balance === null ? "" : ` arbitrumSepolia=${ethers.formatEther(l2Balance)} ETH`;
    console.log(
      `[balances] ${label} ${wallet.address} ` +
        `sepolia=${ethers.formatEther(l1Balance)} ETH${suffix}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
