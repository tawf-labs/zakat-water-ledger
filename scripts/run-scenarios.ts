/**
 * run-scenarios.ts
 *
 * Menjalankan S1-S4 dan pengukuran gas/waktu memakai data nyata dari DATA_MASTER.
 * Skrip ini selalu membaca data/manifest.csv dan data/records/<eventId>.json.
 * Tidak ada mode fixture di skrip ini. Fixture TEST001 dan seterusnya hanya dipakai
 * di test/ZakatWaterLedger.test.ts untuk uji unit kontrak.
 *
 * Jalankan lokal:  npx hardhat run scripts/run-scenarios.ts --network hardhat
 * Jalankan paper:  npx hardhat run scripts/run-scenarios.ts --network sepolia
 * Hasil ditulis ke results/<network>/scenarios.csv, gas-timing.csv,
 * role-tests.csv, dan scenario-events.json.
 *
 * Rejection sengaja dikirim sebagai transaksi dengan gasLimit manual agar
 * transaksi benar-benar masuk ke chain dan meninggalkan tx hash, gasUsed, dan
 * tautan explorer. Alasan revert dibaca lewat staticCall sebelum pengiriman.
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { ethers, network } from "hardhat";
import type { ContractTransactionResponse, Interface, TransactionReceipt } from "ethers";
import { encodeBytes32String, keccak256, toUtf8Bytes, Wallet } from "ethers";
import type { ZakatWaterLedger__factory } from "../typechain-types";
import { canonicalize, parseCsv, toObjects } from "./prepare-data";
import { explorerTxUrl, resultPath } from "./networks";

const ROOT = path.resolve(__dirname, "..");
const MANIFEST_PATH = path.join(ROOT, "data", "manifest.csv");
const RECORDS_DIR = path.join(ROOT, "data", "records");
const REPETITIONS = 10;
const REVERT_GAS_LIMIT = 300000n;
const EXPECTED_HEADER = ["eventId", "kode_bps", "hazardClass", "activityStatus", "docHash"];
const STATUS: Record<string, number> = {
  Planned: 0,
  FundsTransferred: 1,
  FacilityInstalled: 2,
  WaterDelivered: 3,
};

const id = (value: string): string => encodeBytes32String(value);

interface BeritaItem {
  id?: string;
  jumlah_penerima_tertulis?: string;
  sha256?: string;
}

interface ManifestRow {
  eventId: string;
  districtCode: number;
  hazardClass: number;
  activityStatus: string;
  docHash: string;
  evidenceHash: string;
  record: Record<string, unknown>;
}

interface Selection {
  s1: ManifestRow;
  s2: ManifestRow;
  s3: ManifestRow;
  s4: ManifestRow;
  timing: ManifestRow[];
  roleRows: ManifestRow[];
  reasons: Record<string, string>;
}

interface TimedTx {
  transactionHash: string;
  gasUsed: bigint;
  seconds: number;
  reverted: boolean;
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
  tx_hash_submit?: string;
  gas_used_submit?: number;
  tx_hash_attest?: string;
  gas_used_attest?: number;
  tx_hash_amend?: string;
  gas_used_amend?: number;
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

interface RoleRow {
  test: string;
  event_id: string;
  expected: string;
  observed: string;
  pass: boolean;
  tx_hash: string;
  gas_used: number;
  confirm_seconds: number;
  etherscan_url: string;
  tx_hash_submit?: string;
  gas_used_submit?: number;
  tx_hash_revert?: string;
  gas_used_revert?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function canonicalHash(value: unknown): string {
  return keccak256(toUtf8Bytes(`${canonicalize(value)}\n`));
}

function firstBerita(row: ManifestRow): BeritaItem {
  const berita = row.record.berita;
  if (!Array.isArray(berita) || berita.length === 0) {
    throw new Error(`[scenarios] ${row.eventId} tidak memiliki array berita`);
  }
  return berita[0] as BeritaItem;
}

/** Hash bukti berasal dari SHA-256 arsip nyata di JSON. DATA_MASTER tidak memuat bukti lapangan. */
function evidenceHashOf(record: Record<string, unknown>, eventId: string): string {
  const berita = record.berita;
  const first = Array.isArray(berita) && berita.length > 0 ? (berita[0] as BeritaItem) : undefined;
  const sha256 = first?.sha256;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error(`[scenarios] sha256 arsip tidak valid untuk ${eventId}`);
  }
  return `0x${sha256}`;
}

function loadRows(): ManifestRow[] {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(
      `[scenarios] manifest tidak ditemukan: ${MANIFEST_PATH}. Jalankan npm run prepare-data terlebih dahulu.`,
    );
  }
  const objects = toObjects(parseCsv(fs.readFileSync(MANIFEST_PATH, "utf8")), "manifest.csv");
  if (objects.length === 0) {
    throw new Error("[scenarios] manifest kosong");
  }
  if (Object.keys(objects[0]).join(",") !== EXPECTED_HEADER.join(",")) {
    throw new Error(
      `[scenarios] header manifest tidak sesuai: ${Object.keys(objects[0]).join(",")}`,
    );
  }

  return objects.map((cells) => {
    const eventId = (cells.eventId ?? "").trim();
    const activityStatus = (cells.activityStatus ?? "").trim();
    const docHash = (cells.docHash ?? "").trim();
    const districtCode = Number(cells.kode_bps);
    const hazardClass = Number(cells.hazardClass);
    if (eventId.length === 0 || !(activityStatus in STATUS)) {
      throw new Error(`[scenarios] baris manifest tidak valid: ${eventId} ${activityStatus}`);
    }
    if (!/^0x[0-9a-f]{64}$/i.test(docHash) || !Number.isInteger(districtCode)) {
      throw new Error(`[scenarios] docHash atau kode_bps tidak valid untuk ${eventId}`);
    }
    const file = path.join(RECORDS_DIR, `${eventId}.json`);
    if (!fs.existsSync(file)) {
      throw new Error(`[scenarios] JSON tidak ditemukan untuk ${eventId}: ${file}`);
    }
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (canonicalHash(record) !== docHash) {
      throw new Error(`[scenarios] docHash manifest tidak cocok dengan JSON kanonik ${eventId}`);
    }
    return {
      eventId,
      districtCode,
      hazardClass,
      activityStatus,
      docHash,
      record,
      evidenceHash: evidenceHashOf(record, eventId),
    };
  });
}

function isEditable(row: ManifestRow): boolean {
  const value = firstBerita(row).jumlah_penerima_tertulis ?? "";
  return /\d/.test(value);
}

/** Meniru S4a: ubah satu angka nyata pada salinan JSON, lalu hitung ulang hash kanonik. */
function editedRecord(row: ManifestRow): { hash: string; before: string; after: string } {
  const copy = JSON.parse(JSON.stringify(row.record)) as {
    berita: Array<{ jumlah_penerima_tertulis?: string }>;
  };
  const item = copy.berita[0];
  const text = item.jumlah_penerima_tertulis ?? "";
  const match = text.match(/\d+/);
  if (item === undefined || match === null) {
    throw new Error(`[scenarios] tidak ada angka nyata untuk diubah pada ${row.eventId}`);
  }
  const before = match[0];
  const after = String(Number(before) + 1);
  item.jumlah_penerima_tertulis = text.replace(before, after);
  const hash = canonicalHash(copy);
  if (hash === row.docHash) {
    throw new Error(`[scenarios] edit tidak mengubah docHash untuk ${row.eventId}`);
  }
  return { hash, before, after };
}

function selectRows(rows: ManifestRow[]): Selection {
  const s1 = rows[0];
  if (s1 === undefined) {
    throw new Error("[scenarios] manifest tidak memuat event");
  }
  const s2 = rows.find(
    (row) => row.activityStatus === "WaterDelivered" && row.eventId !== s1.eventId,
  );
  if (s2 === undefined) {
    throw new Error("[scenarios] tidak ada event WaterDelivered kedua untuk S2");
  }
  const used = new Set([s1.eventId, s2.eventId]);
  const s3 = rows.find((row) => !used.has(row.eventId));
  if (s3 === undefined) {
    throw new Error("[scenarios] tidak ada event ketiga untuk S3");
  }
  used.add(s3.eventId);
  const s4 = rows.find((row) => !used.has(row.eventId) && isEditable(row));
  if (s4 === undefined) {
    throw new Error("[scenarios] tidak ada event keempat dengan angka nyata untuk S4a");
  }
  used.add(s4.eventId);

  const remaining = rows.filter((row) => !used.has(row.eventId));
  const timing = remaining.filter(isEditable).slice(0, REPETITIONS);
  if (timing.length !== REPETITIONS) {
    throw new Error(
      `[scenarios] butuh ${REPETITIONS} event untuk pengukuran, dapat ${timing.length}`,
    );
  }
  const timingIds = new Set(timing.map((row) => row.eventId));
  const roleRows = remaining.filter((row) => !timingIds.has(row.eventId)).slice(0, 2);
  if (roleRows.length !== 2) {
    throw new Error("[scenarios] butuh dua event tambahan untuk uji peran");
  }

  return {
    s1,
    s2,
    s3,
    s4,
    timing,
    roleRows,
    reasons: {
      S1: `${s1.eventId}: event pertama di manifest, status ${s1.activityStatus}, attestasi oleh verifier sehingga tanpa flag`,
      S2: `${s2.eventId}: event WaterDelivered pertama setelah S1, tidak di-attest agar NO_FIELD_EVIDENCE muncul`,
      S3: `${s3.eventId}: event berbeda dari S1 agar docHash S1 dapat dipakai ulang dan memicu DocumentAlreadyUsed`,
      S4: `${s4.eventId}: event dengan jumlah_penerima_tertulis berangka nyata yang diubah pada salinan JSON untuk S4a`,
      timing: timing.map((row) => row.eventId).join(","),
      roles: roleRows.map((row) => row.eventId).join(","),
    },
  };
}

async function send(transaction: Promise<ContractTransactionResponse>): Promise<TimedTx> {
  const started = performance.now();
  const response = await transaction;
  let receipt: TransactionReceipt | null;
  try {
    receipt = await response.wait(1); // 1 konfirmasi
  } catch (error) {
    // Ethers v6 melempar CALL_EXCEPTION untuk receipt dengan status 0.
    // Objek error membawa receipt tersebut. Transaksi revert sengaja tetap dicatat.
    receipt =
      (error as { receipt?: TransactionReceipt }).receipt ??
      (await ethers.provider.getTransactionReceipt(response.hash));
  }
  if (receipt === null) {
    throw new Error("receipt tidak tersedia");
  }
  return {
    transactionHash: response.hash,
    gasUsed: receipt.gasUsed,
    seconds: (performance.now() - started) / 1000,
    reverted: receipt.status === 0,
  };
}

async function revertReason(call: () => Promise<unknown>, iface: Interface): Promise<string> {
  try {
    await call();
    return "tidak ada revert";
  } catch (error) {
    // RPC publik sering hanya memberi "execution reverted". Data error tetap
    // membawa selector custom error, jadi decode dengan ABI kontrak.
    const data = (error as { data?: string }).data;
    if (typeof data === "string" && data.startsWith("0x")) {
      try {
        const parsed = iface.parseError(data);
        if (parsed !== null) {
          return `${parsed.name}(${parsed.args.map(String).join(", ")})`;
        }
      } catch {
        // Biarkan pesan asli dipakai bila decode gagal.
      }
    }
    return errorMessage(error);
  }
}

/** RPC publik bisa memberi state lama sesaat setelah transaksi masuk. */
async function viewUntil<T>(
  call: () => Promise<T>,
  matches: (value: T) => boolean,
  attempts = 8,
): Promise<T> {
  let value = await call();
  for (let index = 0; index < attempts && !matches(value); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    value = await call();
  }
  return value;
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
  fs.writeFileSync(resultPath(network.name, filename), `${lines.join("\n")}\n`, "utf8");
}

function submitArgs(
  row: ManifestRow,
  docHash: string,
): [string, number, number, number, number, string] {
  return [
    id(row.eventId),
    row.districtCode,
    row.hazardClass,
    0,
    STATUS[row.activityStatus],
    docHash,
  ];
}

async function main(): Promise<void> {
  const signers = await ethers.getSigners();
  if (signers.length < 3) {
    throw new Error("run-scenarios membutuhkan tiga signer: admin, reporter, verifier");
  }
  const [admin, reporter, verifier] = signers;
  const rows = loadRows();
  const selection = selectRows(rows);
  const { s1, s2, s3, s4 } = selection;
  console.log(`[scenarios] network=${network.name} event=${rows.length} mode=data-nyata`);
  for (const [key, value] of Object.entries(selection.reasons)) {
    console.log(`[scenarios] ${key}: ${value}`);
  }

  const factory = (await ethers.getContractFactory(
    "ZakatWaterLedger",
    admin,
  )) as unknown as ZakatWaterLedger__factory;
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log(`[scenarios] kontrak=${address}`);

  await (await contract.grantReporter(reporter.address)).wait();
  await (await contract.grantVerifier(verifier.address)).wait();

  const scenarios: ScenarioRow[] = [];

  const s1Submit = await send(
    contract.connect(reporter).submitRecord(...submitArgs(s1, s1.docHash)),
  );
  const s1Attest = await send(
    contract.connect(verifier).attest(id(s1.eventId), 1, s1.evidenceHash),
  );
  const s1Flags = await contract.flagsOf(id(s1.eventId));
  scenarios.push({
    scenario: "S1",
    type: "attested",
    event_id: s1.eventId,
    expected: "diterima, menunggu verifikasi fisik, tanpa flag",
    observed: `flags=${s1Flags}, attester=${verifier.address}, evidenceHash dari SHA-256 arsip ${s1.eventId}`,
    pass: s1Flags === 0n,
    tx_hash: s1Attest.transactionHash,
    gas_used: Number(s1Attest.gasUsed),
    confirm_seconds: s1Attest.seconds,
    etherscan_url: explorerTxUrl(network.name, s1Attest.transactionHash),
    tx_hash_submit: s1Submit.transactionHash,
    gas_used_submit: Number(s1Submit.gasUsed),
    tx_hash_attest: s1Attest.transactionHash,
    gas_used_attest: Number(s1Attest.gasUsed),
  });

  const s2Submit = await send(
    contract.connect(reporter).submitRecord(...submitArgs(s2, s2.docHash)),
  );
  const s2Flags = await contract.flagsOf(id(s2.eventId));
  scenarios.push({
    scenario: "S2",
    type: "flag",
    event_id: s2.eventId,
    expected: "flag NO_FIELD_EVIDENCE (1)",
    observed: `status=${s2.activityStatus}, flags=${s2Flags}`,
    pass: s2.activityStatus === "WaterDelivered" && s2Flags === 1n,
    tx_hash: s2Submit.transactionHash,
    gas_used: Number(s2Submit.gasUsed),
    confirm_seconds: s2Submit.seconds,
    etherscan_url: explorerTxUrl(network.name, s2Submit.transactionHash),
  });

  // S3: cari alasan dengan staticCall, lalu kirim transaksi nyata dengan gasLimit manual.
  const s3Args = submitArgs(s3, s1.docHash);
  const s3Reason = await revertReason(
    () => contract.connect(reporter).submitRecord.staticCall(...s3Args),
    contract.interface,
  );
  const s3Tx = await send(
    contract.connect(reporter).submitRecord(...s3Args, { gasLimit: REVERT_GAS_LIMIT }),
  );
  const s3Pass = s3Reason.includes("DocumentAlreadyUsed") && s3Tx.reverted;
  scenarios.push({
    scenario: "S3",
    type: "rejection (on chain trace)",
    event_id: s3.eventId,
    expected: "revert DocumentAlreadyUsed dari docHash event S1",
    observed: `${s3Reason}, status=${s3Tx.reverted ? "revert" : "success"}, gasUsed=${s3Tx.gasUsed}`,
    pass: s3Pass,
    tx_hash: s3Tx.transactionHash,
    gas_used: Number(s3Tx.gasUsed),
    confirm_seconds: s3Tx.seconds,
    etherscan_url: explorerTxUrl(network.name, s3Tx.transactionHash),
  });

  const edited = editedRecord(s4);
  const s4Submit = await send(
    contract.connect(reporter).submitRecord(...submitArgs(s4, s4.docHash)),
  );
  const beforeEdit = await viewUntil(
    () => contract.verifyDocument(id(s4.eventId), s4.docHash),
    (value) => value === true,
  );
  const afterEdit = await viewUntil(
    () => contract.verifyDocument(id(s4.eventId), edited.hash),
    (value) => value === false,
  );
  const s4Attest = await send(
    contract.connect(verifier).attest(id(s4.eventId), 1, s4.evidenceHash),
  );
  const s4Amend = await send(
    contract
      .connect(reporter)
      .amendRecord(
        id(s4.eventId),
        edited.hash,
        STATUS[s4.activityStatus],
        "koreksi jumlah penerima dari arsip",
      ),
  );
  const s4Flags = await contract.flagsOf(id(s4.eventId));
  const oldVersion = await contract.getVersion(id(s4.eventId), 1);
  const s4Pass =
    beforeEdit &&
    !afterEdit &&
    (s4Flags & 2n) === 2n &&
    (oldVersion.docHash as string) === s4.docHash;
  scenarios.push({
    scenario: "S4",
    type: "integrity (S4a + S4b)",
    event_id: s4.eventId,
    expected:
      "verifyDocument false setelah edit angka nyata; AMENDED_AFTER_ATTESTATION; versi 1 tetap terbaca",
    observed:
      `${s4.eventId}: ${edited.before} menjadi ${edited.after} pada salinan JSON, ` +
      `before=${beforeEdit}, after=${afterEdit}, flags=${s4Flags}, ` +
      `versi1.docHash=${(oldVersion.docHash as string).slice(0, 12)}`,
    pass: s4Pass,
    tx_hash: s4Amend.transactionHash,
    gas_used: Number(s4Amend.gasUsed),
    confirm_seconds: s4Amend.seconds,
    etherscan_url: explorerTxUrl(network.name, s4Amend.transactionHash),
    tx_hash_submit: s4Submit.transactionHash,
    gas_used_submit: Number(s4Submit.gasUsed),
    tx_hash_attest: s4Attest.transactionHash,
    gas_used_attest: Number(s4Attest.gasUsed),
    tx_hash_amend: s4Amend.transactionHash,
    gas_used_amend: Number(s4Amend.gasUsed),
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
      "tx_hash_submit",
      "gas_used_submit",
      "tx_hash_attest",
      "gas_used_attest",
      "tx_hash_amend",
      "gas_used_amend",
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
      row.tx_hash_submit ?? "",
      row.gas_used_submit ?? "",
      row.tx_hash_attest ?? "",
      row.gas_used_attest ?? "",
      row.tx_hash_amend ?? "",
      row.gas_used_amend ?? "",
    ]),
  );

  fs.writeFileSync(
    resultPath(network.name, "scenario-events.json"),
    `${JSON.stringify(
      {
        source: "DATA_MASTER lewat data/manifest.csv dan data/records",
        evidenceHash: "SHA-256 arsip asli pada JSON, bukan bukti lapangan rekaan",
        bmkgStatus: "0 = unknown, tidak ada di korpus",
        selection: selection.reasons,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  // Uji peran dengan jejak transaksi nyata dan gasLimit manual.
  const [selfRow, noRoleRow] = selection.roleRows;
  await (await contract.grantVerifier(reporter.address)).wait();
  const selfSubmit = await send(
    contract.connect(reporter).submitRecord(...submitArgs(selfRow, selfRow.docHash)),
  );
  const selfReason = await revertReason(
    () =>
      contract.connect(reporter).attest.staticCall(id(selfRow.eventId), 1, selfRow.evidenceHash),
    contract.interface,
  );
  const selfTx = await send(
    contract
      .connect(reporter)
      .attest(id(selfRow.eventId), 1, selfRow.evidenceHash, { gasLimit: REVERT_GAS_LIMIT }),
  );
  const noRoleReason = await revertReason(
    () =>
      contract
        .connect(verifier)
        .submitRecord.staticCall(...submitArgs(noRoleRow, noRoleRow.docHash)),
    contract.interface,
  );
  const noRoleTx = await send(
    contract
      .connect(verifier)
      .submitRecord(...submitArgs(noRoleRow, noRoleRow.docHash), { gasLimit: REVERT_GAS_LIMIT }),
  );

  const roleRowsData: RoleRow[] = [
    {
      test: "SelfAttestation",
      event_id: selfRow.eventId,
      expected: "revert SelfAttestation bila reporter mengattest catatannya sendiri",
      observed: `${selfReason}, status=${selfTx.reverted ? "revert" : "success"}, gasUsed=${selfTx.gasUsed}`,
      pass: selfReason.includes("SelfAttestation") && selfTx.reverted,
      tx_hash: selfTx.transactionHash,
      gas_used: Number(selfTx.gasUsed),
      confirm_seconds: selfTx.seconds,
      etherscan_url: explorerTxUrl(network.name, selfTx.transactionHash),
      tx_hash_submit: selfSubmit.transactionHash,
      gas_used_submit: Number(selfSubmit.gasUsed),
      tx_hash_revert: selfTx.transactionHash,
      gas_used_revert: Number(selfTx.gasUsed),
    },
    {
      test: "NoReporterRole",
      event_id: noRoleRow.eventId,
      expected: "revert AccessControl bila alamat tanpa REPORTER_ROLE mengirim submitRecord",
      observed: `${noRoleReason}, status=${noRoleTx.reverted ? "revert" : "success"}, gasUsed=${noRoleTx.gasUsed}`,
      pass: noRoleReason.includes("AccessControl") && noRoleTx.reverted,
      tx_hash: noRoleTx.transactionHash,
      gas_used: Number(noRoleTx.gasUsed),
      confirm_seconds: noRoleTx.seconds,
      etherscan_url: explorerTxUrl(network.name, noRoleTx.transactionHash),
    },
  ];
  writeCsv(
    "role-tests.csv",
    [
      "test",
      "event_id",
      "expected",
      "observed",
      "pass",
      "tx_hash",
      "gas_used",
      "confirm_seconds",
      "etherscan_url",
      "tx_hash_submit",
      "gas_used_submit",
      "tx_hash_revert",
      "gas_used_revert",
    ],
    roleRowsData.map((row) => [
      row.test,
      row.event_id,
      row.expected,
      row.observed,
      row.pass,
      row.tx_hash,
      row.gas_used,
      row.confirm_seconds.toFixed(6),
      row.etherscan_url,
      row.tx_hash_submit ?? "",
      row.gas_used_submit ?? "",
      row.tx_hash_revert ?? "",
      row.gas_used_revert ?? "",
    ]),
  );

  // Pengukuran: 10 ulangan per fungsi, 1 konfirmasi, median dan rentang.
  const timingRows: TimingRow[] = [];
  async function measure(name: string, run: (index: number) => Promise<TimedTx>): Promise<void> {
    const gasValues: number[] = [];
    const secondsValues: number[] = [];
    for (let index = 0; index < REPETITIONS; index += 1) {
      const result = await run(index);
      if (result.reverted) {
        throw new Error(`[scenarios] transaksi ${name} ke-${index + 1} revert`);
      }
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

  // Alamat segar tanpa peran, dibuat di sini dan tidak disimpan.
  const freshReporters = Array.from({ length: REPETITIONS }, () => Wallet.createRandom().address);
  const freshVerifiers = Array.from({ length: REPETITIONS }, () => Wallet.createRandom().address);
  for (const account of [...freshReporters, ...freshVerifiers]) {
    if (await contract.hasRole(await contract.REPORTER_ROLE(), account)) {
      throw new Error(`[scenarios] alamat ${account} sudah punya REPORTER_ROLE`);
    }
    if (await contract.hasRole(await contract.VERIFIER_ROLE(), account)) {
      throw new Error(`[scenarios] alamat ${account} sudah punya VERIFIER_ROLE`);
    }
  }
  await measure("grantReporter", async (index) =>
    send(contract.grantReporter(freshReporters[index])),
  );
  await measure("grantVerifier", async (index) =>
    send(contract.grantVerifier(freshVerifiers[index])),
  );

  await measure("submitRecord", async (index) => {
    const row = selection.timing[index];
    return send(contract.connect(reporter).submitRecord(...submitArgs(row, row.docHash)));
  });
  await measure("attest", async (index) => {
    const row = selection.timing[index];
    return send(contract.connect(verifier).attest(id(row.eventId), 1, row.evidenceHash));
  });
  await measure("amendRecord", async (index) => {
    const row = selection.timing[index];
    return send(
      contract
        .connect(reporter)
        .amendRecord(
          id(row.eventId),
          editedRecord(row).hash,
          STATUS[row.activityStatus],
          "pengukuran",
        ),
    );
  });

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

  console.log(
    `[scenarios] hasil tersimpan di results/${network.name}/scenarios.csv, ` +
      `gas-timing.csv, role-tests.csv, scenario-events.json`,
  );
  for (const row of scenarios) {
    console.log(
      `[scenarios] ${row.scenario} pass=${row.pass} gas=${row.gas_used} tx=${row.tx_hash}`,
    );
  }
  for (const row of roleRowsData) {
    console.log(`[roles] ${row.test} pass=${row.pass} tx=${row.tx_hash}`);
  }
  for (const row of timingRows) {
    console.log(
      `[timing] ${row.function} median=${Math.round(row.gas_median)} gas, ` +
        `${row.seconds_median}s (${row.gas_min}..${row.gas_max}, ${row.seconds_min}..${row.seconds_max}s)`,
    );
  }
}

main().catch((error: unknown) => {
  if (process.env.ZWL_DEBUG === "true") {
    console.error(error);
  } else {
    console.error(errorMessage(error));
  }
  process.exitCode = 1;
});
