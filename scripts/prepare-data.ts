/**
 * prepare-data.ts
 *
 * Membuat data/records/E*.json dan data/manifest.csv dari korpus DATA_MASTER.
 * Aturan kanonik: UTF-8, kunci diurutkan secara rekursif, tanpa spasi tambahan,
 * akhir baris LF. docHash = keccak256(bytes JSON kanonik termasuk LF akhir).
 * Angka dan URL dari korpus disalin apa adanya. Tidak ada tebakan.
 *
 * Jalankan setelah menyalin empat sumber ke data/raw/ (lihat data/raw/README.md).
 * Skrip ini sengaja TIDAK dijalankan pada fase 1 karena data belum tersedia.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { keccak256, toUtf8Bytes } from "ethers";

const ROOT = path.resolve(__dirname, "..");
const RAW = path.join(ROOT, "data", "raw");
const RECORDS = path.join(ROOT, "data", "records");
const MANIFEST = path.join(ROOT, "data", "manifest.csv");

interface CsvRow {
  [key: string]: string;
}

function parseCsv(text: string): string[][] {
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

function toObjects(rows: string[][], source: string): CsvRow[] {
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

function canonicalize(value: unknown): string {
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

function readCsv(file: string): CsvRow[] {
  const full = path.join(RAW, file);
  if (!fs.existsSync(full)) {
    throw new Error(`[prepare-data] berkas tidak ditemukan: ${full}`);
  }
  return toObjects(parseCsv(fs.readFileSync(full, "utf8")), file);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function hazardClassOf(kelas: string | undefined, eventId: string, code: string): number {
  if (kelas === undefined || kelas.trim().length === 0) {
    return 0; // unknown, sesuai PRD
  }
  if (kelas === "Sedang") return 1;
  if (kelas === "Tinggi") return 2;
  throw new Error(
    `[prepare-data] kelas_risiko tidak dikenal "${kelas}" untuk ${eventId} (${code}), tidak menebak`,
  );
}

function activityStatusOf(jenis: string): number {
  const text = jenis.toLowerCase();
  if (text.includes("drop")) return 3; // WaterDelivered
  if (/sumur|tandon|perpipaan|pipa/.test(text)) return 2; // FacilityInstalled
  return 0; // Planned, belum ada aturan lain dari peneliti
}

function main(): void {
  const events = readCsv("04_korpus_berita_terverifikasi.csv");
  const master = readCsv("01_master_kabkota_jawa.csv");
  const irbi = readCsv("02_irbi_kabkota.csv");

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

  fs.mkdirSync(RECORDS, { recursive: true });

  const seenEvents = new Set<string>();
  const seenDocHashes = new Map<string, string>();
  const manifestRows: string[] = ["eventId,kode_bps,hazardClass,activityStatus,docHash"];

  for (const row of events) {
    const eventId = (row.event_group ?? "").trim();
    if (eventId.length === 0) {
      throw new Error("[prepare-data] baris korpus tanpa event_group");
    }
    if (seenEvents.has(eventId)) {
      throw new Error(`[prepare-data] event_group duplikat: ${eventId}`);
    }
    seenEvents.add(eventId);

    const kabKota = (row.kab_kota ?? "").trim();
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

    const archiveId = (row.id ?? "").trim();
    const archiveRel = path.posix.join("arsip_teks", `${archiveId}.txt`);
    const archivePath = path.join(RAW, "arsip_teks", `${archiveId}.txt`);
    if (archiveId.length === 0 || !fs.existsSync(archivePath)) {
      throw new Error(`[prepare-data] arsip teks tidak ditemukan untuk ${eventId}: ${archivePath}`);
    }
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");

    const hazardClass = hazardClassOf(riskByCode.get(code), eventId, code);
    const activityStatus = activityStatusOf(row.jenis_bantuan ?? "");

    const record = {
      eventId,
      kab_kota: row.kab_kota ?? "",
      kecamatan: row.kecamatan ?? "",
      desa: row.desa ?? "",
      jenis_bantuan: row.jenis_bantuan ?? "",
      volume_air_tertulis: row.volume_air_tertulis ?? "",
      jumlah_penerima_tertulis: row.jumlah_penerima_tertulis ?? "",
      nilai_dana_tertulis: row.nilai_dana_tertulis ?? "",
      sumber_dana_tertulis: row.sumber_dana_tertulis ?? "",
      url: row.url ?? "",
      arsip_teks: { file: archiveRel, sha256 },
      kode_bps: Number(code),
      hazardClass,
      bmkgStatus: 0, // tidak ada di korpus; 0 = unknown menurut PRD
      activityStatus,
    };

    const canonical = `${canonicalize(record)}\n`;
    const docHash = keccak256(toUtf8Bytes(canonical));
    const earlier = seenDocHashes.get(docHash);
    if (earlier !== undefined) {
      throw new Error(`[prepare-data] docHash duplikat untuk ${eventId} dan ${earlier}`);
    }
    seenDocHashes.set(docHash, eventId);

    fs.writeFileSync(path.join(RECORDS, `${eventId}.json`), canonical, "utf8");
    manifestRows.push(
      [
        eventId,
        code,
        hazardClass,
        ["Planned", "FundsTransferred", "FacilityInstalled", "WaterDelivered"][activityStatus],
        docHash,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  fs.writeFileSync(MANIFEST, `${manifestRows.join("\n")}\n`, "utf8");
  console.log(`[prepare-data] ${seenEvents.size} JSON ditulis di ${RECORDS}`);
  console.log(`[prepare-data] manifest ditulis di ${MANIFEST}`);
  if (seenEvents.size !== 76) {
    console.warn(`[prepare-data] jumlah event ${seenEvents.size}, paper mengharapkan 76`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
