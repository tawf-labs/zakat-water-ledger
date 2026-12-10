/**
 * run-scenarios.ts
 *
 * Menjalankan S1-S4 dan pengukuran gas/waktu. Selalu men-deploy kontrak baru.
 * Jalankan lokal: npx hardhat run scripts/run-scenarios.ts --network hardhat
 * Jalankan paper: npx hardhat run scripts/run-scenarios.ts --network sepolia
 *
 * Fase 1 memakai fixture TEST001..TEST004 yang jelas-jelas palsu. Untuk paper,
 * ganti EMPAT_ID di bawah dengan eventId nyata dari data/manifest.csv setelah data tiba.
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { ethers, network } from "hardhat";
import type { ContractTransactionResponse } from "ethers";
import { encodeBytes32String, keccak256, toUtf8Bytes } from "ethers";
import type { ZakatWaterLedger__factory } from "../typechain-types";

const ROOT = path.resolve(__dirname, "..");
const RESULTS = path.join(ROOT, "results");
const REPETITIONS = 10;

const id = (value: string): string => encodeBytes32String(value);
const hash = (value: string): string => keccak256(toUtf8Bytes(value));

/** Ganti dengan empat event nyata dari manifest.csv untuk menjalankan paper. */
const REAL_EVENT_IDS_FOR_PAPER = ["E001", "E002", "E003", "E004"];
const PAPER_MODE = process.env.ZWL_PAPER === "true";
const EVENT_IDS = PAPER_MODE ? REAL_EVENT_IDS_FOR_PAPER : ["TEST001", "TEST002", "TEST003", "TEST004"];

interface TimedTx {
  transactionHash: string;
  gasUsed: bigint;
  seconds: number;
}

interface ScenarioRow {
  scenario: string;
  type: string;
  event_id: string;
  expected: string;
  observed: string;
  pass: boolean;
  tx_hash: string;
  gas_used: number;
  confirm_seconds: number;
  etherscan_url: string;
}

interface TimingRow {
  function: string;
  network: string;
  n: number;
  gas_median: number;
  gas_min: number;
  gas_max: number;
  seconds_median: number;
  seconds_min: number;
  seconds_max: number;
}

async function send(transaction: Promise<ContractTransactionResponse>): Promise<TimedTx> {
  const started = performance.now();
  const response = await transaction;
  const receipt = await response.wait(1); // 1 konfirmasi
  if (receipt === null) {
    throw new Error("receipt tidak tersedia");
  }
  return {
    transactionHash: response.hash,
    gasUsed: receipt.gasUsed,
    seconds: (performance.now() - started) / 1000,
  };
}

function explorer(transactionHash: string): string {
  return network.name === "sepolia" && transactionHash.length > 0
    ? `https://sepolia.etherscan.io/tx/${transactionHash}`
    : "";
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function csvCell(value: string | number | boolean): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(
  filename: string,
  header: string[],
  rows: Array<Array<string | number | boolean>>,
): void {
  const lines = [header.join(","), ...rows.map((row) => row.map(csvCell).join(","))];
  fs.writeFileSync(path.join(RESULTS, filename), `${lines.join("\n")}\n`, "utf8");
}

async function main(): Promise<void> {
  fs.mkdirSync(RESULTS, { recursive: true });
  const signers = await ethers.getSigners();
  if (signers.length < 3) {
    throw new Error("run-scenarios membutuhkan tiga signer: admin, reporter, verifier");
  }
  const [admin, reporter, verifier] = signers;
  const factory = (await ethers.getContractFactory(
    "ZakatWaterLedger",
    admin,
  )) as unknown as ZakatWaterLedger__factory;
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log(`[scenarios] network=${network.name} kontrak=${address} mode=${PAPER_MODE ? "paper" : "fixture"}`);

  await (await contract.grantReporter(reporter.address)).wait();
  await (await contract.grantVerifier(verifier.address)).wait();

  const doc1 = hash("TEST-DOC-001-ORIGINAL");
  const evidence = hash("TEST-FIELD-EVIDENCE-001");
  const scenarios: ScenarioRow[] = [];

  // S1: submit dan attest oleh akun berbeda, tanpa flag.
  const s1 = id(EVENT_IDS[0]);
  const s1Submit = await send(
    contract.connect(reporter).submitRecord(s1, 3501, 2, 0, 3, doc1),
  );
  const s1Attest = await send(contract.connect(verifier).attest(s1, 1, evidence));
  const s1Flags = await contract.flagsOf(s1);
  const s1Pass = s1Flags === 0n;
  scenarios.push({
    scenario: "S1",
    type: "attested",
    event_id: EVENT_IDS[0],
    expected: "diterima, menunggu verifikasi fisik, tanpa flag",
    observed: `flags=${s1Flags}, attester=${verifier.address}`,
    pass: s1Pass,
    tx_hash: s1Attest.transactionHash,
    gas_used: Number(s1Submit.gasUsed + s1Attest.gasUsed),
    confirm_seconds: s1Submit.seconds + s1Attest.seconds,
    etherscan_url: explorer(s1Attest.transactionHash),
  });

  // S2: WaterDelivered tanpa attest -> NO_FIELD_EVIDENCE.
  const s2 = id(EVENT_IDS[1]);
  const s2Submit = await send(
    contract.connect(reporter).submitRecord(s2, 3502, 2, 0, 3, hash("TEST-DOC-002-WATER")),
  );
  const s2Flags = await contract.flagsOf(s2);
  scenarios.push({
    scenario: "S2",
    type: "flag",
    event_id: EVENT_IDS[1],
    expected: "flag NO_FIELD_EVIDENCE (1)",
    observed: `flags=${s2Flags}`,
    pass: s2Flags === 1n,
    tx_hash: s2Submit.transactionHash,
    gas_used: Number(s2Submit.gasUsed),
    confirm_seconds: s2Submit.seconds,
    etherscan_url: explorer(s2Submit.transactionHash),
  });

  // S3: event kedua memakai docHash event pertama -> ditolak tanpa mengirim tx yang gagal.
  const s3 = id(EVENT_IDS[2]);
  let s3Observed = "tidak ada revert";
  try {
    await contract
      .connect(reporter)
      .submitRecord.staticCall(s3, 3503, 1, 0, 0, doc1);
  } catch (error) {
    s3Observed = error instanceof Error ? error.message : String(error);
  }
  const s3Pass = s3Observed.includes("DocumentAlreadyUsed");
  scenarios.push({
    scenario: "S3",
    type: "rejection",
    event_id: EVENT_IDS[2],
    expected: "revert DocumentAlreadyUsed",
    observed: s3Pass ? `revert DocumentAlreadyUsed(${EVENT_IDS[0]})` : s3Observed,
    pass: s3Pass,
    tx_hash: "",
    gas_used: 0,
    confirm_seconds: 0,
    etherscan_url: "",
  });

  // S4a: ubah angka di JSON off-chain lalu verifyDocument -> false.
  // S4b: amendRecord setelah attest -> AMENDED_AFTER_ATTESTATION, versi lama tetap terbaca.
  const s4 = id(EVENT_IDS[3]);
  const doc4 = hash("TEST-DOC-004-ORIGINAL");
  const s4Submit = await send(
    contract.connect(reporter).submitRecord(s4, 3504, 2, 0, 3, doc4),
  );
  const beforeEdit = await contract.verifyDocument(s4, doc4);
  const afterEdit = await contract.verifyDocument(s4, hash("TEST-DOC-004-EDITED-DITAMBAH-ANGKA"));
  await send(contract.connect(verifier).attest(s4, 1, hash("TEST-FIELD-EVIDENCE-004")));
  const doc4Amended = hash("TEST-DOC-004-AMENDED");
  const s4Amend = await send(
    contract.connect(reporter).amendRecord(s4, doc4Amended, 2, "koreksi angka menurut arsip"),
  );
  const s4Flags = await contract.flagsOf(s4);
  const oldVersion = await contract.getVersion(s4, 1);
  const s4Pass =
    beforeEdit &&
    !afterEdit &&
    (s4Flags & 2n) === 2n &&
    (oldVersion.docHash as string) === doc4;
  scenarios.push({
    scenario: "S4",
    type: "integrity (S4a + S4b)",
    event_id: EVENT_IDS[3],
    expected:
      "verifyDocument false setelah edit off-chain; AMENDED_AFTER_ATTESTATION; versi 1 tetap terbaca",
    observed:
      `before=${beforeEdit}, after=${afterEdit}, flags=${s4Flags}, ` +
      `versi1.docHash=${(oldVersion.docHash as string).slice(0, 12)}...`,
    pass: s4Pass,
    tx_hash: s4Amend.transactionHash,
    gas_used: Number(s4Submit.gasUsed + s4Amend.gasUsed),
    confirm_seconds: s4Submit.seconds + s4Amend.seconds,
    etherscan_url: explorer(s4Amend.transactionHash),
  });

  writeCsv(
    "scenarios.csv",
    [
      "scenario",
      "type",
      "event_id",
      "expected",
      "observed",
      "pass",
      "tx_hash",
      "gas_used",
      "confirm_seconds",
      "etherscan_url",
    ],
    scenarios.map((row) => [
      row.scenario,
      row.type,
      row.event_id,
      row.expected,
      row.observed,
      row.pass,
      row.tx_hash,
      row.gas_used,
      row.confirm_seconds.toFixed(6),
      row.etherscan_url,
    ]),
  );

  // Pengukuran: 10 ulangan per fungsi, median dan rentang.
  const timingRows: TimingRow[] = [];
  async function measure(
    name: string,
    run: (index: number) => Promise<TimedTx>,
  ): Promise<void> {
    const gasValues: number[] = [];
    const secondsValues: number[] = [];
    for (let index = 0; index < REPETITIONS; index += 1) {
      const result = await run(index);
      gasValues.push(Number(result.gasUsed));
      secondsValues.push(result.seconds);
    }
    timingRows.push({
      function: name,
      network: network.name,
      n: REPETITIONS,
      gas_median: median(gasValues),
      gas_min: Math.min(...gasValues),
      gas_max: Math.max(...gasValues),
      seconds_median: Number(median(secondsValues).toFixed(6)),
      seconds_min: Number(Math.min(...secondsValues).toFixed(6)),
      seconds_max: Number(Math.max(...secondsValues).toFixed(6)),
    });
  }

  await measure("grantReporter", async () => send(contract.grantReporter(reporter.address)));
  await measure("grantVerifier", async () => send(contract.grantVerifier(verifier.address)));

  const timingId = (index: number): string => id(`TIMING${String(index + 1).padStart(3, "0")}`);
  await measure("submitRecord", async (index) =>
    send(
      contract
        .connect(reporter)
        .submitRecord(timingId(index), 3600, 2, 0, 3, hash(`TIMING-DOC-${index}`)),
    ),
  );
  await measure("attest", async (index) =>
    send(
      contract
        .connect(verifier)
        .attest(timingId(index), 1, hash(`TIMING-EVIDENCE-${index}`)),
    ),
  );
  await measure("amendRecord", async (index) =>
    send(
      contract
        .connect(reporter)
        .amendRecord(timingId(index), hash(`TIMING-AMENDED-${index}`), 2, "pengukuran"),
    ),
  );

  writeCsv(
    "gas-timing.csv",
    [
      "function",
      "network",
      "n",
      "gas_median",
      "gas_min",
      "gas_max",
      "seconds_median",
      "seconds_min",
      "seconds_max",
    ],
    timingRows.map((row) => [
      row.function,
      row.network,
      row.n,
      Math.round(row.gas_median),
      row.gas_min,
      row.gas_max,
      row.seconds_median,
      row.seconds_min,
      row.seconds_max,
    ]),
  );

  console.log("[scenarios] hasil tersimpan di results/scenarios.csv dan results/gas-timing.csv");
  for (const row of scenarios) {
    console.log(`[scenarios] ${row.scenario} pass=${row.pass} gas=${row.gas_used}`);
  }
  for (const row of timingRows) {
    console.log(
      `[timing] ${row.function} median=${Math.round(row.gas_median)} gas, ` +
        `${row.seconds_median}s (${row.gas_min}..${row.gas_max}, ${row.seconds_min}..${row.seconds_max}s)`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
