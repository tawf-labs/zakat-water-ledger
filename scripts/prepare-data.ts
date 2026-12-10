/**
 * prepare-data.ts
 *
 * Membuat data/records/E*.json dan data/manifest.csv dari korpus DATA_MASTER.
 * Aturan kanonik: UTF-8, kunci diurutkan secara rekursif, tanpa spasi tambahan,
 * akhir baris LF. docHash = keccak256(bytes JSON kanonik termasuk LF akhir).
 * Angka dan URL dari korpus disalin apa adanya. Tidak ada tebakan.
 *
 * Satu event_group menghasilkan satu JSON. Semua baris berita dalam event_group
 * itu dikumpulkan dalam array "berita" yang diurutkan berdasarkan id. Kab_kota
 * harus sama untuk semua baris dalam satu event_group. ActivityStatus event
 * adalah status paling maju di antara barisnya, dengan urutan Planned <
 * FundsTransferred < FacilityInstalled < WaterDelivered.
 *
 * Jalankan setelah menyalin empat sumber ke data/raw/ (lihat data/raw/README.md).
 * Skrip ini sengaja TIDAK dijalankan pada fase 1 karena data belum tersedia.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { keccak256, toUtf8Bytes } from "ethers";

const ROOT = path.resolve(__dirname, "..");

export interface PrepareDataPaths {
  rawDir: string;
  recordsDir: string;
  manifestPath: string;
}

export const DEFAULT_PATHS: PrepareDataPaths = {
  rawDir: path.join(ROOT, "data", "raw"),
  recordsDir: path.join(ROOT, "data", "records"),
  manifestPath: path.join(ROOT, "data", "manifest.csv"),
};

export interface CsvRow {
  [key: string]: string;
}

export const STATUS_NAMES = [
  "Planned",
  "FundsTransferred",
  "FacilityInstalled",
  "WaterDelivered",
] as const;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((candidate) => candidate.some((cell) => cell.trim().length > 0));
}

export function toObjects(rows: string[][], source: string): CsvRow[] {
  if (rows.length === 0) {
    throw new Error(`[prepare-data] ${source} kosong`);
  }
  const header = rows[0].map((cell) => cell.trim());
  return rows.slice(1).map((cells, index) => {
    const obj: CsvRow = {};
    header.forEach((name, column) => {
      obj[name] = cells[column] ?? "";
    });
    if (Object.values(obj).every((value) => value.trim().length === 0)) {
      throw new Error(`[prepare-data] ${source} baris ${index + 2} kosong`);
    }
    return obj;
  });
}

export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const entries = value as Record<string, unknown>;
  return `{${Object.keys(entries)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(entries[key])}`)
    .join(",")}}`;
}

function readCsv(rawDir: string, file: string): CsvRow[] {
  const full = path.join(rawDir, file);
  if (!fs.existsSync(full)) {
    throw new Error(`[prepare-data] berkas tidak ditemukan: ${full}`);
  }
  return toObjects(parseCsv(fs.readFileSync(full, "utf8")), file);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function hazardClassOf(kelas: string | undefined, eventId: string, code: string): number {
  if (kelas === undefined || kelas.trim().length === 0) {
    return 0; // unknown, sesuai PRD
  }
  if (kelas === "Sedang") return 1;
  if (kelas === "Tinggi") return 2;
  throw new Error(
    `[prepare-data] kelas_risiko tidak dikenal "${kelas}" untuk ${eventId} (${code}), tidak menebak`,
  );
}

/** Pemetaan eksplisit untuk kelima nilai jenis_bantuan di DATA_MASTER. */
export const ACTIVITY_STATUS_BY_JENIS: Record<string, number> = {
  "dropping air": 3, // WaterDelivered
  sumur: 2, // FacilityInstalled
  perpipaan: 2, // FacilityInstalled
  tandon: 2, // FacilityInstalled
  "tandon (toren penampungan air)": 2, // FacilityInstalled
};

export function activityStatusOf(jenis: string): number {
  const status = ACTIVITY_STATUS_BY_JENIS[jenis.trim()];
  if (status === undefined) {
    throw new Error(
      `[prepare-data] jenis_bantuan "${jenis}" tidak dikenal, tidak menebak status kegiatan`,
    );
  }
  return status;
}

/** Status paling maju: Planned < FundsTransferred < FacilityInstalled < WaterDelivered. */
export function mostAdvancedStatus(statuses: number[]): number {
  return statuses.reduce((maximum, status) => Math.max(maximum, status), 0);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface BuiltEvent {
  eventId: string;
  record: Record<string, unknown>;
  code: string;
  hazardClass: number;
  activityStatus: number;
}

export function buildEvent(
  eventId: string,
  rows: CsvRow[],
  codeByName: Map<string, string>,
  riskByCode: Map<string, string>,
  rawDir: string,
): BuiltEvent {
  const kabKotaWritten = rows[0].kab_kota ?? "";
  const kabKota = kabKotaWritten.trim();
  for (const row of rows) {
    const other = (row.kab_kota ?? "").trim();
    if (other !== kabKota) {
      throw new Error(
        `[prepare-data] kab_kota tidak konsisten untuk ${eventId}: "${kabKota}" dan "${other}", tidak menebak`,
      );
    }
  }

  const matches = [...codeByName.entries()].filter(([name]) => name === kabKota);
  if (matches.length !== 1) {
    throw new Error(
      `[prepare-data] kab_kota "${kabKota}" pada ${eventId} tidak cocok tepat satu ` +
        `nama_resmi di master (ditemukan ${matches.length}), tidak menebak`,
    );
  }
  const code = matches[0][1];
  if (!/^\d+$/.test(code)) {
    throw new Error(`[prepare-data] kode_bps "${code}" bukan angka untuk ${eventId}`);
  }
  if (Number(code) > 65535) {
    throw new Error(`[prepare-data] kode_bps ${code} tidak masuk uint16 untuk ${eventId}`);
  }

  const berita = rows.map((row) => {
    const archiveId = (row.id ?? "").trim();
    const archivePath = path.join(rawDir, "arsip_teks", `${archiveId}.txt`);
    if (archiveId.length === 0 || !fs.existsSync(archivePath)) {
      throw new Error(`[prepare-data] arsip teks tidak ditemukan untuk ${eventId}: ${archivePath}`);
    }
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
    return {
      id: row.id ?? "",
      url: row.url ?? "",
      kecamatan: row.kecamatan ?? "",
      desa: row.desa ?? "",
      jenis_bantuan: row.jenis_bantuan ?? "",
      volume_air_tertulis: row.volume_air_tertulis ?? "",
      jumlah_penerima_tertulis: row.jumlah_penerima_tertulis ?? "",
      nilai_dana_tertulis: row.nilai_dana_tertulis ?? "",
      sumber_dana_tertulis: row.sumber_dana_tertulis ?? "",
      sha256,
    };
  });
  berita.sort(
    (a, b) =>
      compareText(a.id, b.id) || compareText(a.url, b.url) || compareText(a.sha256, b.sha256),
  );

  const hazardClass = hazardClassOf(riskByCode.get(code), eventId, code);
  const activityStatus = mostAdvancedStatus(
    rows.map((row) => activityStatusOf(row.jenis_bantuan ?? "")),
  );

  const record: Record<string, unknown> = {
    eventId,
    kab_kota: kabKotaWritten,
    kode_bps: Number(code),
    hazardClass,
    bmkgStatus: 0, // tidak ada di korpus; 0 = unknown menurut PRD
    activityStatus,
    berita,
  };

  return { eventId, record, code, hazardClass, activityStatus };
}

export function prepareData(paths: PrepareDataPaths = DEFAULT_PATHS): number {
  const events = readCsv(paths.rawDir, "04_korpus_berita_terverifikasi.csv");
  const master = readCsv(paths.rawDir, "01_master_kabkota_jawa.csv");
  const irbi = readCsv(paths.rawDir, "02_irbi_kabkota.csv");

  const codeByName = new Map<string, string>();
  for (const row of master) {
    const name = (row.nama_resmi ?? "").trim();
    const code = (row.kode_bps ?? "").trim();
    if (name.length === 0 || code.length === 0) continue;
    const existing = codeByName.get(name);
    if (existing !== undefined && existing !== code) {
      throw new Error(
        `[prepare-data] nama_resmi "${name}" memiliki dua kode_bps (${existing}, ${code}), tidak menebak`,
      );
    }
    codeByName.set(name, code);
  }

  const riskByCode = new Map<string, string>();
  for (const row of irbi) {
    const code = (row.kode_bps ?? "").trim();
    const kelas = (row.kelas_risiko ?? "").trim();
    if (code.length === 0) continue;
    const existing = riskByCode.get(code);
    if (existing !== undefined && existing !== kelas) {
      throw new Error(
        `[prepare-data] kode_bps ${code} memiliki dua kelas_risiko (${existing}, ${kelas}), tidak menebak`,
      );
    }
    riskByCode.set(code, kelas);
  }

  const grouped = new Map<string, CsvRow[]>();
  for (const row of events) {
    const eventId = (row.event_group ?? "").trim();
    if (eventId.length === 0) {
      throw new Error("[prepare-data] baris korpus tanpa event_group");
    }
    const group = grouped.get(eventId);
    if (group === undefined) {
      grouped.set(eventId, [row]);
    } else {
      group.push(row);
    }
  }

  fs.mkdirSync(paths.recordsDir, { recursive: true });

  const seenDocHashes = new Map<string, string>();
  const manifestRows: string[] = ["eventId,kode_bps,hazardClass,activityStatus,docHash"];

  for (const [eventId, rows] of grouped) {
    const built = buildEvent(eventId, rows, codeByName, riskByCode, paths.rawDir);
    const canonical = `${canonicalize(built.record)}\n`;
    const docHash = keccak256(toUtf8Bytes(canonical));
    const earlier = seenDocHashes.get(docHash);
    if (earlier !== undefined) {
      throw new Error(`[prepare-data] docHash duplikat untuk ${eventId} dan ${earlier}`);
    }
    seenDocHashes.set(docHash, eventId);

    fs.writeFileSync(path.join(paths.recordsDir, `${eventId}.json`), canonical, "utf8");
    manifestRows.push(
      [eventId, built.code, built.hazardClass, STATUS_NAMES[built.activityStatus], docHash]
        .map(csvCell)
        .join(","),
    );
  }

  fs.writeFileSync(paths.manifestPath, `${manifestRows.join("\n")}\n`, "utf8");
  console.log(`[prepare-data] ${grouped.size} JSON ditulis di ${paths.recordsDir}`);
  console.log(`[prepare-data] manifest ditulis di ${paths.manifestPath}`);
  if (grouped.size !== 76) {
    console.warn(`[prepare-data] jumlah event ${grouped.size}, paper mengharapkan 76`);
  }
  return grouped.size;
}

if (require.main === module) {
  try {
    prepareData();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
