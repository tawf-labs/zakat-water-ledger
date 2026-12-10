/**
 * Uji prepare-data dengan CSV fixture kecil memakai id palsu (NEWS001, NEWS002).
 * Fokus: dua baris dalam satu event_group digabung jadi satu JSON, field tertulis
 * disalin persis, sha256 arsip dihitung per baris, kab_kota harus konsisten, dan
 * activityStatus mengambil status paling maju.
 *
 * Fixture ini TIDAK memakai data paper dan tidak menulis ke data/raw atau data/records.
 */
import { expect } from "chai";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { keccak256, toUtf8Bytes } from "ethers";
import {
  activityStatusOf,
  canonicalize,
  mostAdvancedStatus,
  prepareData,
  type PrepareDataPaths,
} from "../scripts/prepare-data";

const HEADER =
  "event_group,kab_kota,kecamatan,desa,jenis_bantuan,volume_air_tertulis," +
  "jumlah_penerima_tertulis,nilai_dana_tertulis,sumber_dana_tertulis,url,id";
const MASTER = "kode_bps,nama_resmi\n3501,Kabupaten Contoh\n3502,Kabupaten Lain\n";
const IRBI = "kode_bps,kelas_risiko\n3501,Tinggi\n3502,Sedang\n";

const dirs: string[] = [];

function fixturePaths(): PrepareDataPaths {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zwl-prepare-"));
  dirs.push(root);
  return {
    rawDir: path.join(root, "raw"),
    recordsDir: path.join(root, "records"),
    manifestPath: path.join(root, "manifest.csv"),
  };
}

function corpusRow(
  eventGroup: string,
  kabKota: string,
  id: string,
  jenisBantuan: string,
  url: string,
  volume = "1000 liter",
): string {
  return [
    eventGroup,
    kabKota,
    "Kecamatan Contoh",
    "Desa Contoh",
    jenisBantuan,
    volume,
    "12",
    "5000000",
    "APBD",
    url,
    id,
  ].join(",");
}

function writeFixture(
  paths: PrepareDataPaths,
  rows: string[],
  archives: Record<string, string>,
): void {
  fs.mkdirSync(path.join(paths.rawDir, "arsip_teks"), { recursive: true });
  fs.writeFileSync(
    path.join(paths.rawDir, "04_korpus_berita_terverifikasi.csv"),
    `${HEADER}\n${rows.join("\n")}\n`,
    "utf8",
  );
  fs.writeFileSync(path.join(paths.rawDir, "01_master_kabkota_jawa.csv"), MASTER, "utf8");
  fs.writeFileSync(path.join(paths.rawDir, "02_irbi_kabkota.csv"), IRBI, "utf8");
  for (const [id, text] of Object.entries(archives)) {
    fs.writeFileSync(path.join(paths.rawDir, "arsip_teks", `${id}.txt`), text, "utf8");
  }
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

describe("prepare-data", () => {
  after(() => {
    for (const dir of dirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("menggabungkan dua baris satu event_group menjadi satu JSON berisi berita terurut", () => {
    const paths = fixturePaths();
    writeFixture(
      paths,
      [
        corpusRow(
          "ETEST1",
          "Kabupaten Contoh",
          "NEWS002",
          "sumur",
          "https://example.test/b",
          '"1.000,5 liter"',
        ),
        corpusRow(
          "ETEST1",
          "Kabupaten Contoh",
          "NEWS001",
          "dropping air",
          "https://example.test/a",
        ),
      ],
      { NEWS001: "isi arsip satu", NEWS002: "isi arsip dua" },
    );

    const count = prepareData(paths);
    expect(count).to.equal(1);
    expect(fs.readdirSync(paths.recordsDir)).to.deep.equal(["ETEST1.json"]);

    const canonical = fs.readFileSync(path.join(paths.recordsDir, "ETEST1.json"), "utf8");
    const record = JSON.parse(canonical);
    expect(canonical).to.equal(`${canonicalize(record)}\n`);
    expect(record.eventId).to.equal("ETEST1");
    expect(record.kab_kota).to.equal("Kabupaten Contoh");
    expect(record.kode_bps).to.equal(3501);
    expect(record.hazardClass).to.equal(2);
    expect(record.bmkgStatus).to.equal(0);
    expect(record.activityStatus).to.equal(3);

    expect(record.berita).to.have.length(2);
    expect(record.berita.map((item: { id: string }) => item.id)).to.deep.equal([
      "NEWS001",
      "NEWS002",
    ]);
    const first = record.berita[0];
    expect(first.url).to.equal("https://example.test/a");
    expect(first.kecamatan).to.equal("Kecamatan Contoh");
    expect(first.desa).to.equal("Desa Contoh");
    expect(first.jenis_bantuan).to.equal("dropping air");
    expect(first.volume_air_tertulis).to.equal("1000 liter");
    expect(first.jumlah_penerima_tertulis).to.equal("12");
    expect(first.nilai_dana_tertulis).to.equal("5000000");
    expect(first.sumber_dana_tertulis).to.equal("APBD");
    expect(first.sha256).to.equal(sha256("isi arsip satu"));
    const second = record.berita[1];
    expect(second.url).to.equal("https://example.test/b");
    expect(second.volume_air_tertulis).to.equal("1.000,5 liter");
    expect(second.sha256).to.equal(sha256("isi arsip dua"));

    const manifest = fs.readFileSync(paths.manifestPath, "utf8").trim().split("\n");
    expect(manifest[0]).to.equal("eventId,kode_bps,hazardClass,activityStatus,docHash");
    expect(manifest).to.have.length(2);
    expect(manifest[1]).to.equal(
      ["ETEST1", "3501", "2", "WaterDelivered", keccak256(toUtf8Bytes(canonical))].join(","),
    );
  });

  it("memetakan kelima nilai jenis_bantuan dan menolak nilai lain", () => {
    const paths = fixturePaths();
    writeFixture(
      paths,
      [
        corpusRow("ETEST1", "Kabupaten Contoh", "NEWS001", "perpipaan", "https://example.test/a"),
        corpusRow(
          "ETEST1",
          "Kabupaten Contoh",
          "NEWS002",
          "tandon (toren penampungan air)",
          "https://example.test/b",
        ),
      ],
      { NEWS001: "isi arsip satu", NEWS002: "isi arsip dua" },
    );

    expect(prepareData(paths)).to.equal(1);
    const record = JSON.parse(fs.readFileSync(path.join(paths.recordsDir, "ETEST1.json"), "utf8"));
    expect(record.activityStatus).to.equal(2);
    expect(activityStatusOf("dropping air")).to.equal(3);
    expect(activityStatusOf("sumur")).to.equal(2);
    expect(activityStatusOf("perpipaan")).to.equal(2);
    expect(activityStatusOf("tandon")).to.equal(2);
    expect(activityStatusOf("tandon (toren penampungan air)")).to.equal(2);
    expect(() => activityStatusOf("Rencana kegiatan")).to.throw("tidak dikenal");
    expect(mostAdvancedStatus([2, 3])).to.equal(3);
    expect(mostAdvancedStatus([0, 1])).to.equal(1); // FundsTransferred
    expect(mostAdvancedStatus([1, 2])).to.equal(2);
    expect(mostAdvancedStatus([0, 1, 2, 3])).to.equal(3);
  });

  it("gagal keras menyebut event bila kab_kota baris tidak konsisten", () => {
    const paths = fixturePaths();
    writeFixture(
      paths,
      [
        corpusRow(
          "ETEST1",
          "Kabupaten Contoh",
          "NEWS001",
          "dropping air",
          "https://example.test/a",
        ),
        corpusRow("ETEST1", "Kabupaten Lain", "NEWS002", "dropping air", "https://example.test/b"),
      ],
      { NEWS001: "isi arsip satu", NEWS002: "isi arsip dua" },
    );

    let message = "";
    try {
      prepareData(paths);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).to.contain("ETEST1");
    expect(message).to.contain("kab_kota");
  });
});
