# data/raw

Folder ini sengaja dikosongkan di repositori dan **tidak** dimasukkan ke `.gitignore`. Letakkan salinan korpus DATA_MASTER di sini sebelum menjalankan `npm run prepare-data`:

- `04_korpus_berita_terverifikasi.csv`
  kolom: `event_group,kab_kota,kecamatan,desa,jenis_bantuan,volume_air_tertulis,jumlah_penerima_tertulis,nilai_dana_tertulis,sumber_dana_tertulis,url,id`
- `arsip_teks/<id>.txt` satu berkas per berita
- `01_master_kabkota_jawa.csv` kolom `kode_bps,nama_resmi` (119 kode)
- `02_irbi_kabkota.csv` kolom `kode_bps,kelas_risiko` (`Sedang`/`Tinggi`)

`prepare-data.ts` tidak menebak kode BPS. `kab_kota` harus sama persis dengan `nama_resmi` di master. Jika tidak cocok, skrip berhenti dengan pesan yang menyebut event dan nilainya.

Data mentah belum tersedia pada fase 1, jadi belum ada JSON di `data/records/` dan belum ada `data/manifest.csv`. Keduanya dibuat oleh `prepare-data.ts`.
