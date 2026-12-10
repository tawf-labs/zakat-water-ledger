/**
 * gen-wallets.ts: membuat tiga dompet testnet baru (admin, reporter, verifier).
 * Kunci ditulis hanya ke .env dan salinan cadangan lokal dengan chmod 600.
 * Skrip ini tidak pernah mencetak kunci, hanya tiga alamat.
 * JANGAN pakai dompet ini di mainnet atau mengirim dana sungguhan.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Wallet } from "ethers";

const ROOT = path.resolve(__dirname, "..");
const ENV_FILE = path.join(ROOT, ".env");
const EXAMPLE_FILE = path.join(ROOT, ".env.example");
const BACKUP_DIR = path.join(os.homedir(), ".config", "tawf-secrets");
const BACKUP_FILE = path.join(BACKUP_DIR, "zakat-water-ledger-testnet.env");

const KEY_NAMES = ["PRIVATE_KEY_ADMIN", "PRIVATE_KEY_REPORTER", "PRIVATE_KEY_VERIFIER"] as const;

function isPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length === 0 || (trimmed.startsWith("<") && trimmed.endsWith(">"));
}

function readOrCreateEnv(): string[] {
  if (!fs.existsSync(ENV_FILE)) {
    fs.copyFileSync(EXAMPLE_FILE, ENV_FILE, fs.constants.COPYFILE_EXCL);
  }
  return fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/);
}

function lineForKey(lines: string[], name: string): number {
  return lines.findIndex((line) => new RegExp(`^${name}\\s*=`).test(line));
}

async function main(): Promise<void> {
  const lines = readOrCreateEnv();
  for (const name of KEY_NAMES) {
    const index = lineForKey(lines, name);
    if (index >= 0) {
      const value = lines[index].slice(lines[index].indexOf("=") + 1);
      if (!isPlaceholder(value)) {
        throw new Error(`[gen-wallets] ${name} sudah berisi kunci, menolak menimpa`);
      }
    }
  }

  const wallets = KEY_NAMES.map((name) => ({ name, wallet: Wallet.createRandom() }));

  for (const { name, wallet } of wallets) {
    const line = `${name}=${wallet.privateKey}`;
    const index = lineForKey(lines, name);
    if (index >= 0) {
      lines[index] = line;
    } else {
      lines.push(line);
    }
  }

  const content = `${lines.join("\n").replace(/\n+$/, "")}\n`;
  fs.writeFileSync(ENV_FILE, content, "utf8");

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.writeFileSync(BACKUP_FILE, content, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(BACKUP_FILE, 0o600);

  for (const { name, wallet } of wallets) {
    console.log(`${name}: ${wallet.address}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
