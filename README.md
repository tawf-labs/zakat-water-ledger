# Zakat Water Ledger

[![CI](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml)

Prototipe untuk RQ3 paper *Does Green Zakat Reach the Driest Districts?*: bukti bahwa catatan dua lapis, on-chain dan off-chain, dapat mendeteksi pelanggaran integritas pada laporan publik BAZNAS. Tanpa UI, tanpa mainnet, tanpa data pribadi mustahik.

## Struktur

```
contracts/ZakatWaterLedger.sol   kontrak utama (MIT, Solidity ^0.8.24, OZ v5 AccessControl)
scripts/prepare-data.ts          korpus CSV + arsip teks menjadi data/records/*.json dan data/manifest.csv
scripts/deploy.ts                deploy dan tulis deployments/<network>.json
scripts/seed.ts                  20 kejadian pertama dari manifest ke kontrak yang sudah di-deploy
scripts/run-scenarios.ts         S1-S4, gas, waktu, dua CSV hasil
test/ZakatWaterLedger.test.ts    uji unit F1-F7, peran, S1-S4 (fixture palsu, bukan data paper)
data/raw/                        salinan korpus DATA_MASTER diletakkan di sini oleh peneliti (lihat data/raw/README.md)
data/records/                    JSON kanonik hasil prepare-data
data/manifest.csv                eventId,kode_bps,hazardClass,activityStatus,docHash
results/scenarios.csv            hasil S1-S4
results/gas-timing.csv           median dan rentang 10 ulangan per fungsi
deployments/<network>.json       alamat, tx deploy, blok, compiler, commit
```

## Reproduksi

CI berjalan pada `pull_request` dan `push` ke `main` memakai runner `self-hosted, tawf-light`. Node diambil dari `.nvmrc`. Jalankan langkah yang sama sebelum membuka PR.

```bash
npm ci
npm run lint                                       # solhint pada contracts, Prettier pada scripts dan test
npx hardhat compile --force                        # gagal bila ada warning
npx hardhat test                                   # hardhat-gas-reporter aktif
npx tsc --noEmit                                   # cek tipe TypeScript

# Fase 1 (dry run lokal, tanpa kunci, tanpa Sepolia):
npx hardhat run scripts/run-scenarios.ts --network hardhat
# menghasilkan results/scenarios.csv dan results/gas-timing.csv dengan baris lokal

# Setelah data nyata tersedia:
# 1. salin 04_korpus_berita_terverifikasi.csv, arsip_teks/, 01_master_kabkota_jawa.csv,
#    02_irbi_kabkota.csv ke data/raw/
npm run prepare-data                               # 76 JSON + manifest.csv, gagal keras jika kab_kota tidak cocok
npm run test                                       # uji ulang memakai fixture; data paper dipakai di run-scenarios

# Fase 2 (hanya setelah disetujui, JANGAN di fase 1):
# cp .env.example .env  lalu isi dari secrets, jangan pernah commit
npx hardhat run scripts/deploy.ts --network sepolia
npx hardhat verify --network sepolia <alamat>
npx hardhat run scripts/seed.ts --network sepolia
npx hardhat run scripts/run-scenarios.ts --network sepolia
```

`run-scenarios.ts` selalu men-deploy kontrak baru agar S1-S4 berawal dari keadaan bersih. Baris `scenarios.csv` memakai `TEST001`-`TEST004` selama fase 1. Untuk paper, ganti fixture dengan 4 event nyata dari `data/manifest.csv` setelah data tiba.

## Field on-chain dan off-chain

On-chain: `eventId` (bytes32 dari event_group), `districtCode` (uint16 kode BPS), `hazardClass` (0 unknown, 1 Sedang, 2 Tinggi), `bmkgStatus` (0 unknown, 1 Waspada, 2 Siaga, 3 Awas), `activityStatus` (Planned, FundsTransferred, FacilityInstalled, WaterDelivered), `docHash` (keccak256 JSON kanonik), `evidenceHash`, `reporter`, `verifier`, `waktu` (uint64), `versi` (uint32).

Off-chain JSON berisi kecamatan, desa, jenis bantuan, angka persis dari korpus, sumber dana, URL persis, SHA-256 setiap `arsip_teks/<id>.txt`, kode BPS, kelas risiko, status BMKG, dan status kegiatan. `docHash` tidak disimpan di dalam JSON karena tidak mungkin meng-hash bytes yang memuat hashnya sendiri. `docHash` hanya ada di `manifest.csv` dan di kontrak.

## Pengelompokan berita per `event_group`

`prepare-data.ts` menulis satu JSON per `event_group`, bukan satu JSON per baris berita. Korpus memiliki 110 baris berita tetapi 76 `event_group`, jadi beberapa baris berbagi satu kejadian. Field tingkat event adalah `eventId`, `kab_kota`, `kode_bps`, `hazardClass`, `bmkgStatus`, dan `activityStatus`. Array `berita` memuat satu item per baris berita, diurutkan berdasarkan `id` secara deterministik. Tiap item berisi `id`, `url`, field tertulis dari korpus (`kecamatan`, `desa`, `jenis_bantuan`, `volume_air_tertulis`, `jumlah_penerima_tertulis`, `nilai_dana_tertulis`, `sumber_dana_tertulis`) yang disalin persis, serta `sha256` dari `arsip_teks/<id>.txt`.

`kab_kota` harus sama untuk semua baris dalam satu `event_group`. Jika ada yang berbeda, skrip berhenti dengan pesan yang menyebut `event_group` dan nilai yang bertentangan, tanpa menebak kode BPS. `kode_bps` dan `hazardClass` mengikuti `kab_kota` tersebut. `activityStatus` kejadian diambil dari status **paling maju** di antara barisnya, dengan urutan `Planned` (0) < `FundsTransferred` (1) < `FacilityInstalled` (2) < `WaterDelivered` (3). Aturan penurunan status dari `jenis_bantuan` tetap seperti PRD: mengandung `drop` menjadi `WaterDelivered`, mengandung `sumur`, `tandon`, `perpipaan`, atau `pipa` menjadi `FacilityInstalled`, selain itu `Planned`. `FundsTransferred` tersedia dalam urutan agregasi bila suatu saat ada aturan penurunan untuknya. `docHash` dihitung dari JSON kanonik lengkap termasuk array `berita`, sehingga perubahan pada satu berita mengubah hash kejadian.

## Flag dan keputusan desain

Lihat `~/.cache/tawf-lead/zwl.md` untuk ringkasan keputusan. Ringkasnya:

- Versi hanya ditambah (append only). `amendRecord` tidak menimpa versi lama.
- `attest(eventId, version, evidenceHash)` boleh menargetkan versi lama maupun versi terbaru, karena verifikasi lapangan bisa terjadi setelah amandemen. Parameter `version` dalam PRD dipahami sebagai alamat versi yang ditandatangani.
- Attestasi menghapus bit `NO_FIELD_EVIDENCE` **hanya pada versi yang ditandatangani**. Versi lain tidak berubah. `flagsOf(eventId)` mengembalikan flag versi terbaru.
- `AMENDED_AFTER_ATTESTATION` ditempatkan pada versi baru bila versi sebelumnya sudah memiliki `evidenceHash` bukan nol.
- `NO_FIELD_EVIDENCE` dipasang saat submit/amend untuk `WaterDelivered` atau `FacilityInstalled`, dan dihapus oleh attestasi versi yang bersangkutan.
- `verifyDocument` mengembalikan `false` untuk event yang tidak dikenal, bukan revert, agar aman dipakai publik.

## Format CSV hasil

`results/scenarios.csv`: `scenario,type,event_id,expected,observed,pass,tx_hash,gas_used,confirm_seconds,etherscan_url`

`results/gas-timing.csv`: `function,network,n,gas_median,gas_min,gas_max,seconds_median,seconds_min,seconds_max`

Waktu konfirmasi diukur dari sebelum pengiriman transaksi sampai receipt dengan 1 konfirmasi. Median dan rentang dihitung dari 10 ulangan per fungsi. Di Jaringan lokal `etherscan_url` dikosongkan.

## Pertanyaan riset terbuka

Pertanyaan untuk penulis paper tercatat di [issue #1](https://github.com/tawf-labs/zakat-water-ledger/issues/1). Tambahkan komentar di sana bila ada keputusan baru. Gunakan template `research-question.md` untuk pertanyaan baru.

## Lisensi

MIT. Lihat `LICENSE` (MIT, Tawf Labs).
