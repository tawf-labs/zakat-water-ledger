# Zakat Water Ledger

[![CI](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml)

Prototipe untuk RQ3 paper *Does Green Zakat Reach the Driest Districts?*: bukti bahwa catatan dua lapis, on chain dan off chain, dapat mendeteksi pelanggaran integritas pada laporan publik BAZNAS. Tanpa UI, tanpa mainnet, tanpa data pribadi mustahik. Ethereum Sepolia adalah satu satunya jaringan untuk hasil paper. Arbitrum Sepolia tidak dipakai untuk tabel paper.

## Struktur

```
contracts/ZakatWaterLedger.sol   kontrak utama (MIT, Solidity ^0.8.24, OZ v5 AccessControl)
scripts/prepare-data.ts          korpus CSV dan arsip teks menjadi data/records/*.json dan data/manifest.csv
scripts/deploy.ts                deploy dan tulis deployments/<network>.json
scripts/seed.ts                  20 kejadian pertama dari manifest ke kontrak yang sudah di-deploy
scripts/run-scenarios.ts         S1-S4, uji peran, gas, waktu, CSV hasil per jaringan
scripts/balances.ts              alamat dan saldo tiga dompet testnet, tidak pernah mencetak kunci
scripts/gen-wallets.ts           tiga dompet testnet baru, kunci hanya ke .env dan cadangan lokal
scripts/fund.ts                  pendanaan testnet, bukan bagian dari tabel paper
scripts/networks.ts              pemetaan explorer dan direktori hasil per jaringan
test/ZakatWaterLedger.test.ts    uji unit F1-F7, peran, S1-S4 memakai fixture TEST001 dan seterusnya
test/prepare-data.test.ts        uji pengelompokan dan pemetaan jenis_bantuan memakai fixture kecil
data/raw/                        tiga CSV DATA_MASTER, teks berita lengkap tidak disimpan di repo
data/records/                    76 JSON kanonik hasil prepare-data
data/manifest.csv                eventId,kode_bps,hazardClass,activityStatus,docHash
results/<network>/scenarios.csv  hasil S1-S4, satu folder per jaringan
results/<network>/gas-timing.csv median dan rentang 10 ulangan per fungsi
results/<network>/role-tests.csv jejak transaksi SelfAttestation dan tanpa peran
results/<network>/scenario-events.json event yang dipilih dan alasannya
deployments/<network>.json       alamat, tx deploy, blok, compiler, commit
```

Teks berita lengkap di `data/raw/arsip_teks/` dan `DATA_MASTER_README.md` sengaja tidak di-commit karena hak cipta. JSON hanya menyimpan SHA-256 tiap arsip. Kunci, nilai `.env`, dan private key tidak pernah dicetak atau di-commit.

## Urutan perintah

Jalankan dari root repo dengan Node sesuai `.nvmrc`.

### 1. Pasang dependensi dan cek kode

```bash
npm ci
npm run lint
npx hardhat compile --force        # harus tanpa warning
npx tsc --noEmit
npx hardhat test
```

### 2. Siapkan data nyata

Letakkan tiga berkas di `data/raw/`:

- `04_korpus_berita_terverifikasi.csv`
- `01_master_kabkota_jawa.csv`
- `02_irbi_kabkota.csv`

dan folder `arsip_teks/<id>.txt`. Lalu jalankan:

```bash
npm run prepare-data
```

Hasilnya adalah 76 JSON di `data/records/` dan `data/manifest.csv`. Skrip berhenti dengan pesan jelas bila `kab_kota` tidak cocok dengan `nama_resmi` di master, bila arsip teks hilang, atau bila `jenis_bantuan` tidak dikenal. Pemetaan eksplisit kelima nilai yang ada di korpus:

| jenis_bantuan | activityStatus |
| --- | --- |
| dropping air | WaterDelivered |
| tandon | FacilityInstalled |
| tandon (toren penampungan air) | FacilityInstalled |
| sumur | FacilityInstalled |
| perpipaan | FacilityInstalled |

### 3. Uji alur penuh di Hardhat lokal dengan data nyata

```bash
ZWL_ALLOW_REVERTS=true npx hardhat run scripts/run-scenarios.ts --network hardhat
```

Flag `ZWL_ALLOW_REVERTS` hanya untuk Hardhat agar transaksi yang sengaja revert tetap ditambang. Uji unit tidak memakai flag ini. `run-scenarios.ts` selalu membaca manifest dan JSON. Bila manifest tidak ada, skrip berhenti dengan pesan yang menyuruh menjalankan `npm run prepare-data`. Tidak ada mode fixture di skrip ini. Fixture `TEST001` dan seterusnya hanya ada di `test/ZakatWaterLedger.test.ts`.

Hasil lokal ditulis ke `results/hardhat/scenarios.csv`, `gas-timing.csv`, `role-tests.csv`, dan `scenario-events.json`. Konfigurasi Hardhat lokal mengizinkan transaksi yang sengaja revert agar S3 dan uji peran tetap meninggalkan tx hash dan gasUsed.

### 4. Ethereum Sepolia

Isi `.env` dari `.env.example` dengan `SEPOLIA_RPC_URL`, tiga private key testnet, dan `ETHERSCAN_API_KEY`. Jangan pernah memakai kunci mainnet. Endpoint RPC di `.env` tidak terjangkau saat pengukuran, jadi pakai override publik berikut.

```bash
export SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
ZWL_SEPOLIA_ONLY=true npx hardhat run --no-compile scripts/balances.ts   # alamat dan saldo saja
npx hardhat compile --force
npx hardhat run scripts/deploy.ts --network sepolia
npx hardhat verify --network sepolia <alamat>
npx hardhat run scripts/seed.ts --network sepolia
npx hardhat run scripts/run-scenarios.ts --network sepolia
npx hardhat verify --network sepolia <alamat kontrak skenario>
```

Verifikasi memakai Etherscan API v2 lewat plugin `hardhat-verify` dengan satu `ETHERSCAN_API_KEY` dan chainId 11155111. Compile dengan `--force` perlu dilakukan sebelum verifikasi agar artifact tersedia di worktree baru. Kedua kontrak sudah terverifikasi.

- Kontrak hasil `deploy.ts`: https://sepolia.etherscan.io/address/0x0AAaa955aE9B3A5396e6F70f8bc8ab75E2b92969#code
- Kontrak hasil `run-scenarios.ts`: https://sepolia.etherscan.io/address/0x39a3255ce0C6bf255c85c1583e2e418c7387e46C#code

Hasil paper ada di `results/sepolia/scenarios.csv` dan `results/sepolia/gas-timing.csv`. Deploy menyimpan `deployments/sepolia.json` berisi `contract_address`, `deploy_tx`, `block`, `compiler_version`, `commit_hash`, `verified`, `verified_url`, dan `scenario_contract` yang memuat alamat serta tautan verifikasi kontrak skenario. `seed.ts` mengirim 20 kejadian pertama dari manifest. `run-scenarios.ts` selalu men-deploy kontrak baru agar S1-S4 mulai dari keadaan bersih.

`balances.ts` menampilkan saldo Sepolia dan Arbitrum Sepolia untuk kenyamanan dompet, tetapi Arbitrum Sepolia bukan bagian dari tabel paper.

## Skenario dan event nyata

Pemilihan event bersifat deterministik dari urutan manifest dan dicatat di `scenario-events.json`:

- S1 memakai event pertama, saat ini `E001`, lalu di-attest oleh verifier sehingga tidak ada flag.
- S2 memakai event `WaterDelivered` pertama setelah S1, saat ini `E002`, tanpa attest agar `NO_FIELD_EVIDENCE` muncul.
- S3 memakai event berbeda, saat ini `E004`, dengan `docHash` S1 agar transaksi nyata revert `DocumentAlreadyUsed`.
- S4 memakai event dengan `jumlah_penerima_tertulis` berangka nyata, saat ini `E009`. S4a mengubah angka `93` menjadi `94` pada salinan JSON, menghitung ulang hash kanonik, dan `verifyDocument` menjadi false. S4b meng-attest versi 1 lalu meng-amend, sehingga `AMENDED_AFTER_ATTESTATION` muncul dan versi 1 tetap terbaca.

Rejection S3 dan uji peran `SelfAttestation` serta tanpa `REPORTER_ROLE` dikirim sebagai transaksi dengan `gasLimit` manual. Alasan revert dibaca lewat `staticCall`, lalu transaksi yang revert dicatat dengan tx hash, `gasUsed`, dan tautan explorer di `scenarios.csv` dan `role-tests.csv`.

`evidenceHash` berasal dari SHA-256 arsip asli pada JSON. DATA_MASTER tidak memuat bukti lapangan, jadi tidak ada nilai bukti rekaan. `bmkgStatus` memakai `0` karena korpus tidak menyediakan status BMKG.

## Pengukuran gas dan waktu

`gas-timing.csv` memuat 10 ulangan per fungsi dengan 1 konfirmasi, median, minimum, dan maksimum. `grantReporter` dan `grantVerifier` diukur dengan alamat segar yang belum memiliki peran. `submitRecord`, `attest`, dan `amendRecord` memakai 10 event nyata lain dari manifest. Waktu diukur dari sebelum pengiriman sampai receipt 1 konfirmasi.

## Field on-chain dan off-chain

On chain: `eventId` (bytes32 dari event_group), `districtCode` (uint16 kode BPS), `hazardClass` (0 unknown, 1 Sedang, 2 Tinggi), `bmkgStatus` (0 unknown, 1 Waspada, 2 Siaga, 3 Awas), `activityStatus`, `docHash` (keccak256 JSON kanonik), `evidenceHash`, `reporter`, `verifier`, `waktu` (uint64), `versi` (uint32).

Off chain JSON berisi kecamatan, desa, jenis bantuan, angka persis dari korpus, sumber dana, URL persis, SHA-256 setiap arsip teks, kode BPS, kelas risiko, status BMKG, dan status kegiatan. `docHash` hanya ada di `manifest.csv` dan di kontrak.

Satu `event_group` menghasilkan satu JSON. `kab_kota` harus sama untuk semua baris dalam satu event. `activityStatus` kejadian diambil dari status paling maju di antara barisnya dengan urutan `Planned` (0), `FundsTransferred` (1), `FacilityInstalled` (2), `WaterDelivered` (3).

## Flag dan keputusan desain

- Versi hanya ditambah. `amendRecord` tidak menimpa versi lama.
- Attestasi boleh menargetkan versi lama maupun terbaru.
- Attestasi menghapus `NO_FIELD_EVIDENCE` hanya pada versi yang ditandatangani.
- `AMENDED_AFTER_ATTESTATION` ditempatkan pada versi baru bila versi sebelumnya sudah memiliki `evidenceHash` bukan nol.
- `verifyDocument` mengembalikan false untuk event yang tidak dikenal, bukan revert.

## Format CSV hasil

`results/<network>/scenarios.csv`: `scenario,type,event_id,expected,observed,pass,tx_hash,gas_used,confirm_seconds,etherscan_url,tx_hash_submit,gas_used_submit,tx_hash_attest,gas_used_attest,tx_hash_amend,gas_used_amend`

`results/<network>/gas-timing.csv`: `function,network,n,gas_median,gas_min,gas_max,seconds_median,seconds_min,seconds_max`

`results/<network>/role-tests.csv`: `test,event_id,expected,observed,pass,tx_hash,gas_used,confirm_seconds,etherscan_url,tx_hash_submit,gas_used_submit,tx_hash_revert,gas_used_revert`

Kolom `tx_hash` dan `gas_used` selalu berpasangan untuk satu transaksi. Kolom tambahan membawa pasangan hash dan gas untuk transaksi lain dalam skenario yang sama, termasuk submit, attest, dan amend pada S4 serta submit pada uji peran. Gas Sepolia pada CSV yang sudah ada diambil ulang dari receipt di chain memakai hash yang tercatat, tanpa mengirim ulang transaksi.

Tautan transaksi memakai `sepolia.etherscan.io` untuk Sepolia dan dikosongkan untuk Hardhat.

## Pertanyaan riset terbuka

Pertanyaan untuk penulis paper tercatat di [issue #1](https://github.com/tawf-labs/zakat-water-ledger/issues/1).

## Lisensi

MIT. Lihat `LICENSE` (MIT, Tawf Labs).
