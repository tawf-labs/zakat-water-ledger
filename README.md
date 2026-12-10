# Zakat Water Ledger

[![CI](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/tawf-labs/zakat-water-ledger/actions/workflows/ci.yml)

Prototipe untuk RQ3 paper *Does Green Zakat Reach the Driest Districts?*: bukti bahwa catatan dua lapis, on-chain dan off-chain, dapat mendeteksi pelanggaran integritas pada laporan publik BAZNAS. Tanpa UI, tanpa mainnet, tanpa data pribadi mustahik.

## Struktur

```
contracts/ZakatWaterLedger.sol   kontrak utama (MIT, Solidity ^0.8.24, OZ v5 AccessControl)
scripts/prepare-data.ts          korpus CSV + arsip teks menjadi data/records/*.json dan data/manifest.csv
scripts/deploy.ts                deploy dan tulis deployments/<network>.json
scripts/seed.ts                  20 kejadian pertama dari manifest ke kontrak yang sudah di-deploy
scripts/run-scenarios.ts         S1-S4, gas, waktu, dua CSV hasil per jaringan
scripts/gen-wallets.ts           tiga dompet testnet baru, kunci hanya ke .env dan cadangan lokal
scripts/fund.ts                  danai tiga dompet di Sepolia lalu jembatani ETH ke Arbitrum Sepolia
scripts/balances.ts              saldo tiga dompet di kedua jaringan testnet
scripts/networks.ts              pemetaan explorer dan direktori hasil per jaringan
test/ZakatWaterLedger.test.ts    uji unit F1-F7, peran, S1-S4 (fixture palsu, bukan data paper)
data/raw/                        salinan korpus DATA_MASTER diletakkan di sini oleh peneliti (lihat data/raw/README.md)
data/records/                    JSON kanonik hasil prepare-data
data/manifest.csv                eventId,kode_bps,hazardClass,activityStatus,docHash
results/<network>/scenarios.csv  hasil S1-S4, satu folder per jaringan
results/<network>/gas-timing.csv median dan rentang 10 ulangan per fungsi
results/hardhat/                 hasil dry run lokal
deployments/<network>.json       alamat, tx deploy, blok, compiler, commit
```

## Reproduksi

CI berjalan pada `pull_request` dan `push` ke `main` memakai runner `ubuntu-24.04`. Node diambil dari `.nvmrc`. Jalankan langkah yang sama sebelum membuka PR.

> **TESTNET SAJA. JANGAN PERNAH mengirim ETH sungguhan ke alamat di bawah atau memakai kunci mainnet.** Semua alamat, kunci, dana, dan kontrak di repo ini hanya untuk Ethereum Sepolia dan Arbitrum Sepolia. Dompet dibuat secara acak oleh `scripts/gen-wallets.ts`, kunci tidak pernah dicetak, dan salinan cadangan disimpan di `~/.config/tawf-secrets/` dengan izin `600`.

```bash
npm ci
npm run lint                                       # solhint pada contracts, Prettier pada scripts dan test
npx hardhat compile --force                        # gagal bila ada warning
npx hardhat test                                   # hardhat-gas-reporter aktif
npx tsc --noEmit                                   # cek tipe TypeScript

# Fase 1 (dry run lokal, tanpa kunci, tanpa jaringan testnet):
npx hardhat run scripts/run-scenarios.ts --network hardhat
# menghasilkan results/hardhat/scenarios.csv dan results/hardhat/gas-timing.csv

# Setelah data nyata tersedia:
# 1. salin 04_korpus_berita_terverifikasi.csv, arsip_teks/, 01_master_kabkota_jawa.csv,
#    02_irbi_kabkota.csv ke data/raw/
npm run prepare-data                               # 76 JSON + manifest.csv, gagal keras jika kab_kota tidak cocok
npm run test                                       # uji ulang memakai fixture; data paper dipakai di run-scenarios
```

### Dompet dan pendanaan testnet

```bash
cp .env.example .env
npx hardhat run --no-compile scripts/gen-wallets.ts  # mencetak tiga alamat saja, menolak menimpa kunci yang ada
npx hardhat run --no-compile scripts/balances.ts     # saldo di kedua jaringan
ZWL_FUND_DRY_RUN=true npx hardhat run --network sepolia scripts/fund.ts  # rencana saja
npx hardhat run --network sepolia scripts/fund.ts    # jalankan hanya setelah admin menerima ETH testnet
```

`fund.ts` mengirim `SEPOLIA_FUND_AMOUNT` ETH dari admin ke reporter dan verifier di Ethereum Sepolia, lalu tiap akun memanggil `depositEth` pada Inbox resmi Arbitrum dengan `ARBITRUM_BRIDGE_AMOUNT` ETH. Inbox Arbitrum Sepolia di Ethereum Sepolia adalah `0xaAe29B0366299461418F5324a79Afc425BE5ae21`, sesuai dokumentasi resmi <https://docs.arbitrum.io/arbitrum-essentials/reference/contract-addresses>.

### Ethereum Sepolia (chainId 11155111)

```bash
npx hardhat run scripts/deploy.ts --network sepolia
npx hardhat verify --network sepolia <alamat>
npx hardhat run scripts/seed.ts --network sepolia
npx hardhat run scripts/run-scenarios.ts --network sepolia
# hasil di results/sepolia/scenarios.csv dan results/sepolia/gas-timing.csv
```

### Arbitrum Sepolia (chainId 421614)

```bash
npx hardhat run scripts/deploy.ts --network arbitrumSepolia
npx hardhat verify --network arbitrumSepolia <alamat>
npx hardhat run scripts/seed.ts --network arbitrumSepolia
npx hardhat run scripts/run-scenarios.ts --network arbitrumSepolia
# hasil di results/arbitrumSepolia/scenarios.csv dan results/arbitrumSepolia/gas-timing.csv
```

Satu `ETHERSCAN_API_KEY` dipakai untuk kedua jaringan lewat Etherscan API v2. Verifikasi Arbitrum Sepolia memakai `https://api.etherscan.io/v2/api` dengan `chainid=421614`, dan tautan transaksi mengarah ke `https://sepolia.arbiscan.io`. `ARBITRUM_SEPOLIA_RPC_URL` opsional, default `https://sepolia-rollup.arbitrum.io/rpc`.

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

`results/<network>/scenarios.csv`: `scenario,type,event_id,expected,observed,pass,tx_hash,gas_used,confirm_seconds,etherscan_url`

`results/<network>/gas-timing.csv`: `function,network,n,gas_median,gas_min,gas_max,seconds_median,seconds_min,seconds_max`

Waktu konfirmasi diukur dari sebelum pengiriman transaksi sampai receipt dengan 1 konfirmasi. Median dan rentang dihitung dari 10 ulangan per fungsi. `etherscan_url` memakai `sepolia.etherscan.io` untuk `sepolia`, `sepolia.arbiscan.io` untuk `arbitrumSepolia`, dan dikosongkan untuk `hardhat`.

## Pertanyaan riset terbuka

Pertanyaan untuk penulis paper tercatat di [issue #1](https://github.com/tawf-labs/zakat-water-ledger/issues/1). Tambahkan komentar di sana bila ada keputusan baru. Gunakan template `research-question.md` untuk pertanyaan baru.

## Lisensi

MIT. Lihat `LICENSE` (MIT, Tawf Labs).
