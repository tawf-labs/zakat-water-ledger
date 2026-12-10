/**
 * fund.ts: mendanai tiga dompet testnet di Ethereum Sepolia lalu menjembatani
 * ETH ke Arbitrum Sepolia lewat Inbox resmi Arbitrum.
 * Jalankan: npx hardhat run --network sepolia scripts/fund.ts
 * Rencana saja: ZWL_FUND_DRY_RUN=true npx hardhat run --network sepolia scripts/fund.ts
 * Tidak pernah mencetak kunci. JANGAN kirim dana sungguhan.
 */
import hre, { ethers } from "hardhat";
import type { JsonRpcProvider, Signer } from "ethers";
import { arbSepoliaRpcUrl } from "./networks";

// Delayed Inbox untuk Arbitrum Sepolia, deployed di Ethereum Sepolia.
// Sumber resmi: https://docs.arbitrum.io/arbitrum-essentials/reference/contract-addresses
// Tabel "Cross-chain messaging contracts", kolom "Arbitrum Sepolia", baris "Delayed Inbox".
// Inbox yang deployed memakai depositEth() tanpa argumen. Fungsi itu mencreditkan
// msg.sender di L2, jadi EOA yang memanggil menerima ETH di alamat yang sama.
// Sumber implementasi: https://github.com/OffchainLabs/nitro-contracts/blob/main/src/bridge/Inbox.sol
export const INBOX_ADDRESS = "0xaAe29B0366299461418F5324a79Afc425BE5ae21";
export const INBOX_ABI = ["function depositEth() payable returns (uint256)"];
export const DEPOSIT_ETH_SELECTOR = "0x439370b1";

export interface DepositRequest {
  to: string;
  data: string;
  value: bigint;
}

export function encodeDepositEth(): string {
  return new ethers.Interface(INBOX_ABI).encodeFunctionData("depositEth");
}

export function buildDepositRequest(amountWei: bigint): DepositRequest {
  return { to: INBOX_ADDRESS, data: encodeDepositEth(), value: amountWei };
}

export function l2RecipientForEoa(caller: string): string {
  return ethers.getAddress(caller);
}

const FUND_AMOUNT_ETH = process.env.SEPOLIA_FUND_AMOUNT || "0.01";
const BRIDGE_AMOUNT_ETH = process.env.ARBITRUM_BRIDGE_AMOUNT || "0.005";
const MAX_ETH_PER_TX = ethers.parseEther("0.5");
const DRY_RUN = process.env.ZWL_FUND_DRY_RUN === "true";
const MAINNET_CHAIN_IDS = new Set([1n, 42161n]);
const SEPOLIA_CHAIN_ID = 11155111n;
const ARB_SEPOLIA_CHAIN_ID = 421614n;

function parseBoundedEth(label: string, raw: string): bigint {
  const wei = ethers.parseEther(raw);
  if (wei <= 0n || wei > MAX_ETH_PER_TX) {
    throw new Error(
      `[fund] ${label}=${raw} di luar batas aman (harus > 0 dan <= ${ethers.formatEther(MAX_ETH_PER_TX)} ETH)`,
    );
  }
  return wei;
}

async function printBalances(
  phase: string,
  accounts: Signer[],
  l2: JsonRpcProvider,
): Promise<void> {
  for (const account of accounts) {
    const l1 = await ethers.provider.getBalance(await account.getAddress());
    const l2Balance = await l2.getBalance(await account.getAddress());
    console.log(
      `[fund] ${phase} ${await account.getAddress()} ` +
        `sepolia=${ethers.formatEther(l1)} ETH ` +
        `arbitrumSepolia=${ethers.formatEther(l2Balance)} ETH`,
    );
  }
}

async function main(): Promise<void> {
  if (hre.network.name !== "sepolia") {
    throw new Error("[fund] skrip ini hanya boleh dijalankan dengan --network sepolia");
  }

  const signers = await ethers.getSigners();
  if (signers.length < 3) {
    throw new Error("[fund] dibutuhkan tiga signer: admin, reporter, verifier");
  }
  const [admin, reporter, verifier] = signers;
  const accounts: Signer[] = [admin, reporter, verifier];
  const l2 = new ethers.JsonRpcProvider(arbSepoliaRpcUrl());
  const l1Network = await ethers.provider.getNetwork();
  const l2Network = await l2.getNetwork();
  if (MAINNET_CHAIN_IDS.has(l1Network.chainId) || MAINNET_CHAIN_IDS.has(l2Network.chainId)) {
    throw new Error(
      `[fund] menolak berjalan di mainnet (l1=${l1Network.chainId}, l2=${l2Network.chainId})`,
    );
  }
  if (l1Network.chainId !== SEPOLIA_CHAIN_ID || l2Network.chainId !== ARB_SEPOLIA_CHAIN_ID) {
    throw new Error(
      `[fund] chainId tidak sesuai testnet (l1=${l1Network.chainId}, l2=${l2Network.chainId})`,
    );
  }

  const fundWei = parseBoundedEth("SEPOLIA_FUND_AMOUNT", FUND_AMOUNT_ETH);
  const bridgeWei = parseBoundedEth("ARBITRUM_BRIDGE_AMOUNT", BRIDGE_AMOUNT_ETH);

  console.log(`[fund] mode=${DRY_RUN ? "dry-run" : "live"} sepolia inbox=${INBOX_ADDRESS}`);
  console.log(
    `[fund] rencana: admin -> reporter ${FUND_AMOUNT_ETH} ETH, ` +
      `admin -> verifier ${FUND_AMOUNT_ETH} ETH di Ethereum Sepolia`,
  );
  console.log(
    `[fund] rencana: tiap akun memanggil depositEth() dari dompetnya sendiri untuk ` +
      `${BRIDGE_AMOUNT_ETH} ETH ke Arbitrum Sepolia, L2 mencreditkan alamat yang sama`,
  );

  if (DRY_RUN) {
    await printBalances("before", accounts, l2);
    return;
  }

  await printBalances("before", accounts, l2);

  for (const recipient of [reporter, verifier]) {
    const tx = await admin.sendTransaction({
      to: await recipient.getAddress(),
      value: fundWei,
    });
    await tx.wait();
    console.log(`[fund] sepolia -> ${await recipient.getAddress()} tx=${tx.hash}`);
  }

  // Setiap akun mengirim transaksi sendiri. depositEth() tanpa argumen memakai
  // msg.sender sebagai penerima di L2, jadi tidak ada alamat tujuan yang salah.
  for (const account of accounts) {
    const tx = await account.sendTransaction(buildDepositRequest(bridgeWei));
    await tx.wait();
    const recipient = l2RecipientForEoa(await account.getAddress());
    console.log(`[fund] jembatan -> ${recipient} tx=${tx.hash}`);
  }

  await printBalances("after", accounts, l2);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
