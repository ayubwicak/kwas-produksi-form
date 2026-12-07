# kwas-input

Sistem **input laporan produksi** untuk lantai pabrik CV Karya Wahana Sentosa
(KWaS). Menggantikan pencatatan lewat pesan WhatsApp (`#INT`, `#PRE`, `#FIN`,
`#REJECT`, `#JUAL`) dengan form web.

Ada tiga cara pengiriman laporan:

- **Mode relay (disarankan)** — `CHATOPS_RELAY_URL` diisi. Semua **tulis**
  dikirim ke `POST /api/kwas/relay` dan semua **baca** (master, stok, riwayat)
  ke `GET /api/kwas/*` milik dashboard **smart-chatops-supplychain**. Dashboard
  langsung ter-update lewat SSE, hanya server smart-chatops yang memegang URL
  GAS, dan aplikasi ini **tidak perlu service account Google**.
- **Mode GAS langsung** — `GAS_WEBHOOK_URL` diisi (tanpa relay). Laporan
  dikirim langsung ke Google Apps Script milik dashboard; GAS yang memutasi
  `DASHBOARD_STOK` dan menulis `LOG_*`. Mode ini masih membaca master/riwayat
  langsung dari Sheets, jadi butuh service account.
- **Mode lama** — keduanya kosong. Penulisan langsung ke `LOG_*` hanya
  tersedia saat pengembangan. Di produksi, penulisan ditolak; konfigurasi
  relay atau GAS diperlukan. Pembacaan langsung dari Sheets tetap tersedia.

Salinan GAS lokal memakai `LockService`, ledger idempotensi, dan satu batch
Sheets API untuk transaksi. Implementasi ini baru diuji dengan mock: **jangan
gunakan untuk produksi** sebelum pengujian pada spreadsheet uji dan integrasi
seluruh pengirim selesai. Edit manual atau penulis dari proyek lain tidak ikut
terkunci oleh `LockService` ini.

Dashboard tetap menjadi satu-satunya pihak yang menghitung saldo dan WIP.

```
┌──────────────────┐  POST /api/kwas/relay   ┌──────────────────────────────┐
│   kwas-input     │  GET  /api/kwas/*       │  smart-chatops-supplychain   │
│  (aplikasi ini)  │ ◄─────────────────────► │  dashboard + bot WhatsApp    │
└────────┬─────────┘                         └───────────────┬──────────────┘
         │                                                   │
         │ (opsional) langsung ke GAS                        │
         └─────────────► GAS webhook ◄──────────────────────┘
                              │
                              ▼
              Google Sheets (DASHBOARD_STOK + LOG_*)
                 (sumber kebenaran, dikunci LockService)
```

---

## 1. Ringkasan fitur

- **Satu form dinamis** untuk lima sheet. Tidak ada lima form terpisah: semua
  dibangun dari `src/config/sheets.ts`.
- **Validasi Zod yang sama** di client dan server (satu skema, dua pemakai).
- **Produk & vendor dari Google Sheets** (`DB_Master`, `VENDOR_PRE`/`VENDOR_FIN`),
  bukan hard-code. Produk & vendor dipilih lewat combobox pencarian; nilai di
  luar daftar ditolak.
- **Vendor dipisah per proses**: vendor pre-finishing hanya muncul di `#PRE`,
  vendor finishing hanya di `#FIN` dan `#REJECT`.
- **Retry aman pada perangkat**: saat hasil simpan belum pasti, isian dan
  kunci transaksi disimpan di perangkat dan dikunci. Coba ulang memakai data
  yang sama, termasuk setelah halaman dimuat ulang. Jika status tetap tidak
  pasti, hubungi admin; jangan membuat ulang laporan di perangkat lain.
- Penyimpanan perangkat harus tersedia sebelum laporan dapat dikirim.
  Pencegahan duplikat lintas tab atau perangkat bergantung pada pemroses
  transaksi dan harus diverifikasi pada integrasi relay/GAS.
- **Mobile-first**: target sentuh minimal 44px (input 46px, tombol 48px).
  Di ponsel kelima tab tampil sebaris sebagai grid lima kolom (label memakai
  `judulPendek` agar tidak terpotong), combobox produk/vendor terbuka sebagai
  *bottom sheet* dengan kolom cari menempel di atas dan opsi 52px, tombol aksi
  menempel di dasar kartu, dan tabel riwayat berubah menjadi kartu ringkas.
  Form memakai dua kolom hanya untuk pasangan ringkas ("Ke" + "Jumlah");
  field teks/pilihan selalu selebar kartu. Font input 16px agar Safari iOS
  tidak memperbesar halaman saat fokus. Di desktop kelima tab juga tampil
  sebaris sebagai grid lima kolom dan combobox memakai dropdown biasa.
- **Satu scroll saja**: halaman hanya di-scroll oleh dokumen (`html`), tanpa
  kontainer ber-height tetap. `body` memakai `min-height: 100dvh` +
  `overflow-x: hidden`, sehingga tidak ada scroll bersarang / scrollbar ganda.
  Scrollbar disembunyikan di layar sentuh (`@media (hover: none), (max-width:
  900px)`) dan dibuat tipis tanpa tombol panah di desktop. Hanya area yang
  memang perlu geser horizontal (tabel riwayat) yang memakai `overflow-x: auto`
  dengan scrollbar tersembunyi.
- **Segmented responsif**: pilihan 4 opsi (mis. "Dari", "Aksi" #PRE) tampil
  grid 2x2 di ponsel, dan tetap 2x2 bila berada di kolom setengah lebar pada
  layar sedang — supaya label seperti `PreFinishing` tidak terpotong; pilihan
  2–3 opsi tetap satu baris.
- **Angka pakai stepper**: kolom jumlah punya tombol − / + serta chip
  `+10` / `+50` / `+100`, jadi operator tidak perlu mengetik untuk koreksi
  kecil.
- **Desain "clean slate"**: topbar gelap `#0F172A` dengan logo KWaS asli
  (versi putih, rasio 3,16:1), latar halaman `#F4F6F9`,
  kartu putih bergaris atas 3px, sudut 16px, font Inter + JetBrains Mono, dan
  toast muncul di tengah-atas (di bawah topbar). Setiap jenis laporan punya
  pasangan warna sendiri (`--c` tint / `--cl` aksen / `--cl-hover`) yang
  dipasang lewat atribut `data-sheet`, jadi satu komponen yang sama berubah
  warna saat tab berganti.
- **Hanya tema terang** (`color-scheme: light`, tanpa varian gelap), fokus
  keyboard selalu terlihat, dan `prefers-reduced-motion` dihormati.
- **Sandi bersama** (env `AUTH_PIN`, wajib di produksi); nama PIC adalah field pertama tiap
  form, wajib, diingat di `localStorage` dan dipakai ulang di semua tab serta
  laporan berikutnya.
  Sesi berlaku 12 jam dan diperiksa di server; penggantian sandi mengakhiri
  semua sesi. Setelah pembaruan ini, operator perlu masuk kembali sekali.
- **Buka instan tanpa layar "Memuat…"**: status sesi diperiksa di server
  sebelum HTML dikirim, jadi form langsung tampil pada paint pertama. Bila sandi
  diaktifkan dan sesi belum valid, yang dikirim hanya layar masuk. Daftar
  produk/vendor di-cache di perangkat supaya combobox sudah terisi tanpa
  menunggu server, lalu disegarkan di latar belakang.
- **Draft kedaluwarsa 5 menit**: bila tidak ada aktivitas selama 5 menit,
  isian di semua tab dikosongkan otomatis (PIC tetap). Draft dengan transaksi
  yang hasilnya belum pasti tidak dikosongkan oleh timer.

---

## 2. Kontrak kolom dengan dashboard (penting!)

Sheet `DASHBOARD_STOK` menghitung saldo memakai `SUMIFS` pada **posisi kolom
yang tetap**. Karena itu urutan kolom lama tidak boleh diubah; kolom baru
(`Warna`, `PIC`, `Timestamp`, `Idempotency Key`) hanya ditambahkan di belakang.

| Sheet | Kolom yang dibaca dashboard |
|---|---|
| `LOG_Internal` | C = Kode SKU, E = Pengirim, F = Penerima, H = Qty |
| `LOG_PreFinishing` | C = Kode SKU, F = Status Gerakan, G = Qty |
| `LOG_Finishing` | C = Kode SKU, F = Status Gerakan, G = Qty |
| `LOG_Penjualan` | D = Kode SKU, F = Qty Dikirim |

Dua konsekuensi yang sudah ditangani aplikasi:

1. **`Kode SKU` yang ditulis adalah kolom `Kode Raw Body` dari `DB_Master`**
   (mis. `RB103002`), bukan SKU buyer (mis. `3106613`). `DASHBOARD_STOK` kolom A
   berisi kode RB, jadi menulis SKU buyer akan membuat saldo terbaca 0.
2. **`Status Gerakan` diturunkan dari Aksi**, bukan diketik bebas. Dashboard
   hanya mengenal `"Kirim ke Vendor"` dan `"Terima dr Vendor"`. Aksi `Mampir`
   dan `Lanjut` ditulis apa adanya sehingga otomatis diabaikan `SUMIFS` — itulah
   cara keduanya "tidak mengubah WIP" tanpa mengubah rumus dashboard.

Kontrak ini dijaga oleh test di `tests/sheets.config.test.ts`.

### 2.1 Mode dashboard (GAS) — kolom mengikuti GAS

Saat `GAS_WEBHOOK_URL` diisi, aplikasi **tidak** memakai layout kolom di atas
untuk menulis. GAS menulis `LOG_*` dengan urutan kolomnya sendiri:

| Worksheet | Layout GAS |
|---|---|
| `LOG_Internal` | A Tanggal, B No Transaksi, C Kode SKU, D Nama Produk, E Dari Stage, F Ke Stage, G Qty, H PIC, I Keterangan |
| `LOG_PreFinishing` | A Tanggal, B No, C Kode, D Nama, E Vendor, F Aksi, G Qty, H Bahan, I PIC, J Keterangan |
| `LOG_Finishing` | A Tanggal, B No, C Kode, D Nama, E Vendor, F Aksi, G Qty, H Material, I PIC, J Keterangan |
| `LOG_REJECT` | A Tanggal, B No, C Kode, D Nama, E Vendor, F Aksi, G Qty, H PIC, I Alasan |
| `LOG_Penjualan` | A Tanggal, B No, C Kode, D Nama, E Buyer, F Qty, G PIC, H Keterangan |

Konsekuensinya:

1. **Saldo tidak dihitung dari `LOG_*`.** GAS memutasi sel `DASHBOARD_STOK`
   di bawah `LockService`; beberapa penulisan sel belum merupakan satu
   transaksi atomik. Laporan harus lewat GAS, bukan `append` langsung.
2. **Produk & vendor dibaca dari dashboard** (`DASHBOARD_STOK` kolom A–B dan
   `VENDOR_MASTER`), bukan `DB_Master`/`Table4`/`Table5`.
3. **Stok `#JUAL` dibaca dari kolom Packing** `DASHBOARD_STOK`
   (K = MR DIY, L = Pendopo) — angka yang sama yang dikurangi GAS.
4. **`#INT` arah Mundur belum didukung dashboard.** GAS hanya memproses alur
   maju (`SANDING → PREFINISHING → FINISHING → SIAPPACKING → PACKING`).
   Aplikasi menolak Mundur dengan status `422` dan pesan yang mengarahkan
   operator ke rollback dashboard/WhatsApp, alih-alih mengirim transaksi yang
   pasti ditolak GAS.
5. **Idempotency memakai No Transaksi deterministik** (`TR-INT-<uuid>` dari
   idempotency key). Sebelum mengirim, aplikasi memeriksa kolom B `LOG_*`;
   bila sudah ada, laporan dianggap duplikat dan GAS tidak dipanggil.


---

## 3. Struktur proyek

```
kwas-input/
├─ src/app/
│  ├─ page.tsx                  gerbang PIN di server → render form langsung
│  ├─ layout.tsx                font, metadata, tema
│  ├─ globals.css               token & komponen (hanya tema terang)
│  └─ api/
│     ├─ laporan/route.ts       POST simpan, GET riwayat
│     ├─ master/route.ts        GET daftar produk & vendor
│     ├─ stok/route.ts          GET stok SiapPacking (untuk #JUAL)
│     └─ auth/route.ts          POST PIN masuk/keluar, GET status
├─ src/config/sheets.ts         definisi kolom & aturan tiap sheet
├─ src/lib/
│  ├─ google.ts                 klien Google Sheets (server-only)
│  ├─ gas.ts                    klien relay smart-chatops / GAS (server-only)
│  ├─ validation.ts             skema Zod (client + server)
│  ├─ draft.ts                  batas waktu draft 5 menit (murni, teruji)
│  └─ auth.ts                   gerbang PIN (server-only)
├─ src/components/
│  ├─ Aplikasi.tsx              shell klien: tab, form, riwayat, timer draft
│  ├─ TabBar.tsx                grid kartu tab + jumlah hari ini
│  ├─ DynamicForm.tsx           form dinamis, stepper angka, combobox/bottom sheet
│  ├─ HistoryTable.tsx          tabel 8 baris terakhir (kartu di ponsel)
│  ├─ Header.tsx                topbar gelap: logo KWaS, chip sesi, chip koneksi
│  ├─ Toast.tsx                 notifikasi tengah-atas
│  └─ PinGate.tsx               gerbang PIN
├─ tests/                       Vitest (149 test)
├─ docs/screenshots/            tangkapan layar tiap tab (desktop & 375px)
└─ README.md
```

### Menambah sheet baru

Hanya perlu **satu entri** di `SHEETS` pada `src/config/sheets.ts`. Dari situ
otomatis diturunkan: field form, validasi, kolom riwayat, header worksheet, dan
penyusunan baris (`buildRow`).

```ts
const AWAL: SheetDef = {
  key: "AWAL",
  tag: "#AWAL",
  judul: "Stok awal Sanding",
  judulPendek: "Awal", // ≤ 10 karakter, dipakai di label tab ponsel
  deskripsi: "Mencatat stok awal di pos Sanding.",
  warna: "#7a5c1e",
  worksheet: "LOG_Awal",
  prefixId: "TR-AWAL",
  kolom: [
    "ID Transaksi", "Tanggal", "Kode SKU", "Nama Produk",
    "Qty", "PIC", "Timestamp", "Idempotency Key",
  ],
  fields: [
    // PIC wajib jadi field pertama setiap sheet (lebar penuh).
    { key: "pic", label: "PIC", type: "teks", wajib: true,
      kolom: "PIC", lebar: 2 },
    { key: "produk", label: "Produk", type: "produk", wajib: true,
      kolom: "Nama Produk", lebar: 2 },
    { key: "jumlah", label: "Jumlah", type: "angka", wajib: true,
      kolom: "Qty" },
  ],
  ringkasan: ["jumlah"],
};

export const SHEETS = { INT, PRE, FIN, REJECT, JUAL, AWAL };
// lalu tambahkan "AWAL" ke TAB_ORDER
```

### Token tampilan

Seluruh warna & komponen ada di `src/app/globals.css` (bukan kelas Tailwind
per elemen), sehingga satu komponen yang sama berubah warna saat tab berganti.
Tema **hanya terang** (`color-scheme: light`, tanpa blok
`prefers-color-scheme`).

| Peran | Nilai |
|---|---|
| Latar halaman | `#f4f6f9` |
| Kartu / permukaan | `#ffffff` |
| Latar input | `#ffffff` |
| Teks utama | `#0f172a` |
| Teks sekunder | `#475569` |
| Teks samar | `#64748b` |
| Garis kartu | `#e2e8f0` |
| Garis input | `#cbd5e1` |
| Latar segmented | `#f1f5f9` |
| Topbar | `#0f172a` (teks putih) |
| Error | `#dc2626` |
| Sukses | `#059669` |

| Sheet | `--c` (tint) | `--cl` (aksen) | `--cl-hover` |
|---|---|---|---|
| `#INT` | `#f1f5f9` | `#334155` | `#1e293b` |
| `#PRE` | `#eef2ff` | `#4f46e5` | `#4338ca` |
| `#FIN` | `#e0f2fe` | `#0284c7` | `#0369a1` |
| `#REJECT` | `#fef2f2` | `#dc2626` | `#b91c1c` |
| `#JUAL` | `#ecfdf5` | `#059669` | `#047857` |

Teks di atas aksen memakai `#ffffff`. Tipografi: Inter 15px/1.5 (angka
`font-feature-settings` tabular), JetBrains Mono untuk kode/angka/jam/tag,
label field 13px tebal. Kartu radius 16px dengan garis atas 3px warna aksen
sheet aktif, bayangan halus `0 1px 2px / 0 8px 24px -8px rgba(15,23,42,…)`,
kontrol minimal 44px, dan fokus keyboard memakai garis 2px warna aksen sheet
aktif.

Bila `.env` belum lengkap, halaman menampilkan blok peringatan (latar
`#fef2f2`, garis kiri 4px `#dc2626`, radius 10px) berisi nama variabel yang
kurang sebagai chip — satu chip per baris di ponsel — plus tombol `Coba lagi`.
Blok itu **tidak pernah** menampilkan nilai rahasia.

---

## 4. Aturan validasi per sheet

**Berlaku di semua sheet**

- `PIC` adalah field pertama (lebar penuh), wajib, berupa teks bebas. Nilai
  berisi spasi saja dianggap kosong. Nama diingat di `localStorage` dan
  dipakai ulang di semua tab serta laporan berikutnya; `Kosongkan` dan simpan
  berhasil tidak menghapusnya.
- `Produk` wajib dan harus ada di `DB_Master`.
- `Jumlah` wajib, bilangan bulat > 0.
- Pesan error tampil 12px tepat di bawah kolomnya dan hilang saat pengguna
  mulai mengetik; saat validasi gagal, fokus pindah ke kolom error pertama.
- Pilihan kecil (Arah, Dari, Ke, Aksi, Warna, Bahan, Asal) memakai tombol
  segmented sekali tap, bukan dropdown; grup 4 opsi tampil 2x2 agar label
  panjang tidak terpotong. Hanya Produk & Vendor yang memakai combobox
  pencarian (bottom sheet di ponsel).
- `Simpan laporan` berwarna aksen sheet aktif; `Kosongkan` putih bergaris.
  Setelah simpan berhasil, form dikosongkan (kecuali PIC), muncul toast
  "Laporan tersimpan", dan baris baru langsung tampil di riwayat.

### #INT — Internal pabrik
- Tahapan berurutan: `Sanding → PreFinishing → Finishing → SiapPacking → Packing`.
- `Arah` `Maju` (default): `Dari` = `Sanding`/`PreFinishing`/`Finishing`/
  `SiapPacking`; `Ke` **otomatis** tahap berikutnya (read-only) dan selalu
  dihitung ulang di server, sehingga tidak mungkin melompat tahap.
- `Arah` `Mundur`: `Dari` = `PreFinishing`/`Finishing`/`SiapPacking`/`Packing`;
  `Ke` dipilih operator dari tahap mana pun **sebelum** `Dari` (boleh melompat
  sampai `Sanding`); `Alasan` wajib.
- `Warna` wajib bila `Maju` dan `Dari` ≠ `Sanding`, atau `Mundur` dan `Dari`
  adalah `Finishing` atau sesudahnya.
- Pilihan yang menjadi tidak valid otomatis dibuang saat `Arah`/`Dari` berubah.

### #PRE — Vendor pre-finishing
- Aksi: `Terima`, `Kirim`, `Mampir`, `Lanjut`.
- `Vendor` hanya boleh dari daftar vendor **pre-finishing**; pesan bila salah:
  “Vendor tidak ada di daftar proses ini”.
- `Bahan` wajib untuk `Terima`/`Kirim`; disembunyikan untuk `Mampir`/`Lanjut`.
- Bahan `Vendor` **hanya** boleh untuk aksi `Terima`.
- `Mampir` (saldo vendor → INHOUSE) dan `Lanjut` (INHOUSE → vendor) tidak
  mengubah WIP.

### #FIN — Vendor finishing
- Aksi: `Kirim` (mengurangi stok `Asal`), `Terima` (masuk SiapPacking).
- `Vendor` hanya boleh dari daftar vendor **finishing**.
- `Asal` wajib dan hanya muncul saat `Kirim`; pilihan `Sanding`/`PreFinishing`.
- `Warna` wajib (`MR DIY` / `Pendopo`).

### #REJECT — Reject vendor
- Aksi: `Lapor` (barang tetap di vendor), `Tarik` (kembali ke pabrik, masuk
  PreFin).
- `Vendor` hanya boleh dari daftar vendor **finishing**.
- `Alasan` wajib.

### #JUAL — Penjualan buyer
- `Buyer` dan `Warna` wajib; `Invoice` opsional.
- Jumlah **tidak boleh melebihi** stok warna tersebut. Di mode dashboard,
  stok = kolom Packing `DASHBOARD_STOK` (K = MR DIY, L = Pendopo). Di mode
  lama, stok = `LOG_Finishing` (Terima) − `LOG_Penjualan`, difilter warna.
- Bila ada baris lama **tanpa kolom Warna** sehingga stok tidak dapat dipastikan,
  transaksi ditolak dengan pesan jelas (mencegah over-sell). Aturan ini tidak
  berlaku di mode dashboard karena stok per warna sudah eksplisit di kolom.

---

## 5. Persiapan Google Sheets

> **Mode relay tidak memerlukan langkah 5.1–5.2.** Semua baca/tulis lewat
> server smart-chatops. Langkah di bawah hanya untuk **mode GAS langsung** dan
> **mode lama** (keduanya membaca/menulis langsung ke Sheets).

### 5.1 Membuat service account

1. Buka [Google Cloud Console](https://console.cloud.google.com/).
2. Buat project baru (mis. `kwas-input`).
3. **APIs & Services → Library**, cari **Google Sheets API**, klik **Enable**.
4. **APIs & Services → Credentials → Create credentials → Service account**.
   - Nama: `kwas-input`
   - Role: tidak perlu project-level role.
5. Buka service account tersebut → tab **Keys** → **Add key → Create new key**
   → **JSON**. File JSON akan terunduh.
6. Dari file JSON itu ambil dua nilai:
   - `client_email` → untuk `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - `private_key` → untuk `GOOGLE_PRIVATE_KEY`

### 5.2 Membagikan spreadsheet ke service account

1. Buka spreadsheet KWaS di Google Sheets.
2. Klik **Share / Bagikan**.
3. Tempel `client_email` service account (mis.
   `kwas-input@nama-project.iam.gserviceaccount.com`).
4. Pilih **Editor** (bukan Viewer — aplikasi perlu menulis baris).
5. Klik **Send**. Abaikan peringatan "di luar domain".

> Service account tidak bisa menerima email undangan, tapi pembagian tetap
> berlaku. Verifikasi dengan membuka spreadsheet sebagai service account atau
> langsung menjalankan aplikasi.

### 5.3 Menyiapkan worksheet

Spreadsheet harus punya worksheet berikut (nama harus sama persis):

| Worksheet | Status |
|---|---|
| `DB_Master` | wajib — sumber daftar produk |
| `LOG_Internal` | wajib untuk `#INT` |
| `LOG_PreFinishing` | wajib untuk `#PRE` |
| `LOG_Finishing` | wajib untuk `#FIN` |
| `LOG_Penjualan` | wajib untuk `#JUAL` |
| `LOG_Reject` | **dibuat otomatis** saat `#REJECT` pertama disimpan |
| `VENDOR_PRE` | opsional — vendor pre-finishing; bila tidak ada, dibaca dari kolom `Attribute` di `Table4` |
| `VENDOR_FIN` | opsional — vendor finishing; bila tidak ada, dibaca dari kolom `Attribute` di `Table5` |

**Header baris 1** harus sesuai urutan di `src/config/sheets.ts`. Untuk
mempermudah, jalankan pemeriksaan:

```bash
npm run check:sheets
```

Skrip ini melaporkan worksheet mana yang belum ada dan header mana yang tidak
cocok, tanpa mengubah apa pun.

Salinan `gas/Code_Modular.gs` memerlukan Script Property `SHEET_ID` di proyek
Apps Script. Nilainya harus ID spreadsheet tujuan yang sama dengan konfigurasi
aplikasi; gunakan spreadsheet uji terpisah saat pengujian. Tanpa properti ini
GAS menolak membuka spreadsheet, bukan memakai ID cadangan.

Untuk pengujian pada salinan spreadsheet:

1. Siapkan `gas/Code_Modular.gs` dan `gas/GasAuth.gs` sebagai dua file di proyek
   Apps Script, lalu aktifkan **Google Sheets API v4** di bagian Layanan.
2. Atur Script Property `SHEET_ID` ke ID spreadsheet uji. Atur juga
   `GAS_AUTH_FORM_TOKEN`, serta `GAS_AUTH_BOT_TOKEN` dan
   `GAS_AUTH_ADMIN_TOKEN` bila diperlukan. Setiap token harus acak, berbeda,
   dan panjangnya 32–256 karakter. Jangan gunakan sandi operator sebagai token.
3. Jalankan `initializeInventoryLedger` sekali pada spreadsheet uji. Fungsi ini
   membuat sheet `INVENTORY_LEDGER` tanpa mereset sheet lain; jika sudah ada,
   fungsi tidak menggantinya. Jangan hapus ledger saat reset saldo.
4. Simpan token form yang sama di environment server aplikasi sebagai
   `GAS_AUTH_TOKEN` dengan `GAS_AUTH_KEY_ID=form`. Token tidak boleh disimpan
   di browser, Git, log, atau URL. Relay dan bot harus diperbarui terpisah
   sebelum menggunakan GAS yang dilindungi.

Jika respons `PENDING_UNKNOWN` muncul, hentikan semua penulis dan lakukan
rekonsiliasi. Jangan menghapus `INVENTORY_COMMIT_FENCE` hanya karena ledger
belum menampilkan transaksi: permintaan lama masih dapat selesai belakangan.
Batasi edit manual pada stok, jurnal, dan ledger selama layanan beroperasi.

---

## 6. Mengisi `.env`

```bash
cp .env.example .env
```

Isi `.env`:

```ini
# Hanya diperlukan mode GAS langsung / mode lama. Mode relay tidak butuh
# service account karena baca/tulis lewat server smart-chatops.
GOOGLE_SERVICE_ACCOUNT_EMAIL=kwas-input@nama-project.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEvQ...\n-----END PRIVATE KEY-----\n"
SHEET_ID=ID_SPREADSHEET

# Mode relay (disarankan): baca & tulis lewat server smart-chatops.
# CHATOPS_TOKEN harus sama dengan KWAS_API_TOKEN di .env/config.json
# smart-chatops. Kosongkan CHATOPS_RELAY_URL bila ingin langsung ke GAS.
CHATOPS_RELAY_URL=http://127.0.0.1:3000/api/kwas/relay
CHATOPS_TOKEN=token-acak-panjang

# Mode GAS langsung: URL Web App /exec dari smart-chatops-supplychain.
# Dipakai bila CHATOPS_RELAY_URL kosong. Kosongkan semuanya untuk mode lama.
GAS_WEBHOOK_URL=https://script.google.com/macros/s/AKfycb.../exec
GAS_AUTH_KEY_ID=form
GAS_AUTH_TOKEN=
GAS_TIMEOUT_MS=30000

# Sandi operator dan kunci sesi wajib di produksi.
AUTH_PIN=isi-sandi-operator
AUTH_SESSION_SECRET=
APP_TIMEZONE=Asia/Jakarta
NEXT_PUBLIC_SHEET_LABEL=Monitoring WW-Finishing KWaS
```

Catatan penting:

- **`GOOGLE_PRIVATE_KEY` harus dalam satu baris dengan `\n` literal.** Salin
  persis dari file JSON (di sana memang berisi `\n`). Aplikasi mengubahnya
  menjadi baris baru saat runtime.
- **Jangan beri prefix `NEXT_PUBLIC_`** pada variabel rahasia di atas
  (`GAS_WEBHOOK_URL`, `CHATOPS_TOKEN` termasuk). Hanya variabel ber-prefix
  `NEXT_PUBLIC_` yang ikut ke browser.
- `src/lib/google.ts` dan `src/lib/gas.ts` mengimpor `server-only`, sehingga
  build **gagal** bila modul itu sampai diimpor dari komponen client.
- Di produksi, isi `AUTH_PIN` dan `AUTH_SESSION_SECRET`; kunci sesi wajib acak
  dan minimal 32 karakter. Buat kunci pada server dengan `openssl rand -hex 32`
  dan simpan sebagai rahasia, jangan kirim ke chat atau Git. Jika konfigurasi
  tidak lengkap, login ditolak. Pengembangan tanpa sandi tetap diperbolehkan.
- **Service account hanya dibutuhkan mode GAS langsung / mode lama.** Di mode
  relay, master/stok/riwayat dibaca lewat `GET /api/kwas/*` sehingga
  `GOOGLE_*` boleh kosong.
- **Relay**: `CHATOPS_RELAY_URL` menunjuk ke server smart-chatops
  (default `http://127.0.0.1:3000/api/kwas/relay`). Token `CHATOPS_TOKEN`
  wajib sama dengan `KWAS_API_TOKEN` di smart-chatops; tanpa itu semua
  endpoint relay membalas `401`.
- URL `/exec` GAS bersifat "rahasia tak tertebak" — `doPost` tidak memakai
  token tambahan. Jangan membagikannya ke publik. Bila memakai relay, URL ini
  cukup disimpan di server smart-chatops dan tidak perlu ada di sini.

---

## 7. Menjalankan

```bash
npm install
npm run dev
```

Buka <http://localhost:3000>.

Perintah lain:

```bash
npm run typecheck     # tsc --noEmit
npm run test          # vitest run (149 test)
npm run build         # build produksi
npm run start         # jalankan hasil build
```

### Docker Compose di VPS

Siapkan Docker Engine dan Docker Compose, lalu isi `.env` sesuai bagian 6,
termasuk `AUTH_PIN` dan `AUTH_SESSION_SECRET`. Untuk mode relay, gunakan alamat
dashboard yang dapat dijangkau **dari container**; `127.0.0.1` di container
merujuk ke container itu sendiri.

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 form
```

Compose hanya menjalankan aplikasi form ini, bukan dashboard atau bot. Port
`APP_PORT` (default `3000`) terikat ke `127.0.0.1` VPS; akses publik memerlukan
reverse proxy HTTPS dan pembatasan percobaan login yang dikonfigurasi terpisah.
Jangan memperbanyak instance mode lama: penguncian prosesnya tidak menjamin
transaksi aman antar-instance. Jangan salin `.env` ke Git atau image Docker.

---

## 8. API

### `POST /api/laporan`

```jsonc
{
  "sheet": "INT",
  "data": {
    "pic": "Budi",
    "produk": "Sendok Oval",
    "arah": "Maju",
    "dari": "Sanding",
    "jumlah": 500
  },
  "idempotencyKey": "9f1c...-uuid"
}
```

`pic` adalah field pertama tiap sheet sehingga ikut di dalam `data`. Untuk
kompatibilitas, `pic` di akar body masih diterima bila `data.pic` kosong.

- `200` — laporan dengan `idempotencyKey` yang sama sudah ada (`duplikat: true`)
- `201` — laporan tersimpan (`id`, `ringkasan`; di mode GAS `id` = No Transaksi)
- `400` — body/parameter tidak valid
- `401` — sesi PIN berakhir
- `422` — validasi gagal (`errors` per field) atau ditolak GAS
  (`INSUFFICIENT_STOCK`, `VENDOR_NOT_FOUND`, `UNSUPPORTED_BACKWARD`, …)
- `502` — gangguan Google Sheets/GAS (`TIMEOUT`, `LOCK_TIMEOUT`, respons
  bukan JSON, …)

Di mode relay, `POST` mengirim `{action, data}` ke `CHATOPS_RELAY_URL`
(`Content-Type: application/json` + header `X-Kwas-Token`), lalu smart-chatops
meneruskannya ke GAS dan membuang cache dashboard. Di mode GAS langsung,
body memuat `auth` server-to-server dan dikirim ke `GAS_WEBHOOK_URL` dengan
`Content-Type: text/plain;charset=utf-8`. Keduanya meneruskan `message` balasan
GAS sebagai `pesan`. Kode error GAS yang bersifat bisnis dipetakan ke `422`
agar operator bisa memperbaiki isian; gangguan sistem menjadi `502`.

Di mode relay, **semua baca** juga lewat dashboard:
`GET /api/kwas/master`, `GET /api/kwas/stok`, dan `GET /api/kwas/riwayat`
(header `X-Kwas-Token`). Relay harus meneruskan ID transaksi yang sama dan
menambahkan autentikasi GAS; kompatibilitas relay dan bot belum diverifikasi.

### `GET /api/laporan?sheet=INT&limit=8`

```jsonc
{ "ok": true, "items": [ /* terbaru lebih dulu */ ], "hariIni": 3 }
```

### `GET /api/master`

```jsonc
{
  "ok": true,
  "produk": ["Sendok Oval", "..."],
  "vendorPre": ["Londo", "Titik PWJ"],   // hanya untuk #PRE
  "vendorFin": ["Aris"]                  // hanya untuk #FIN & #REJECT
}
```

### `GET /api/stok?produk=...&warna=...`

Bantuan UI untuk `#JUAL`: mengembalikan sisa stok produk + warna tersebut
(`{ ok, jumlah, adaBarisTanpaWarna }`). Di mode GAS angkanya berasal dari kolom
Packing `DASHBOARD_STOK`; di mode lama dihitung dari `LOG_Finishing` −
`LOG_Penjualan`. Server tetap menegakkan aturan stok yang sama saat menyimpan.

---

## 9. Pengujian

```bash
npm run test
```

| Berkas | Cakupan |
|---|---|
| `tests/sheets.config.test.ts` | struktur config, kontrak kolom dengan dashboard, `buildRow`, aturan turunan `#INT`, filter vendor per proses, pembersihan pilihan tidak valid |
| `tests/validation.test.ts` | setiap aturan validasi tiap sheet |
| `tests/api.test.ts` | alur simpan lima sheet, idempotency, auto-create `LOG_Reject`, penolakan stok `#JUAL` — memakai fake Google Sheets in-memory |
| `tests/gas.test.ts` | pemetaan tiap sheet → action GAS, `noTransaksi` deterministik, penolakan Mundur, dan perilaku klien webhook/relay (sukses/error/non-JSON/tanpa token) |
| `tests/gas-route.test.ts` | mode GAS end-to-end: POST mengirim ke webhook (bukan append), master dari `DASHBOARD_STOK`, idempotency lewat No Transaksi, stok Packing, dan riwayat layout GAS |
| `tests/google-relay.test.ts` | mode relay untuk baca: master/stok/riwayat lewat `/api/kwas/*`, token dikirim, Google Sheets tidak tersentuh |
| `tests/gas-relay-route.test.ts` | mode relay end-to-end: master dari relay, POST ke relay, `DUPLICATE` → `duplikat: true`, error bisnis → `422` |

Test API mengganti `googleapis` dengan fake in-memory lewat `vi.mock`, jadi
tidak membutuhkan kredensial asli dan tidak menyentuh spreadsheet sungguhan.

Tangkapan layar tiap tab (desktop 1280px & ponsel 375px) ada di
`docs/screenshots/`. Dibuat dengan Playwright terhadap `next start`, memakai
respons API tiruan sehingga tidak perlu kredensial Google.

| Berkas | Isi |
|---|---|
| `desktop-INT.png` / `mobile-INT.png` | tab `#INT`, Arah `Maju` dengan `Ke` otomatis |
| `desktop-INT-mundur.png` | `#INT` Arah `Mundur` (Dari `Packing`, Ke `Sanding`, Alasan terisi) |
| `desktop-INT-validasi.png` | `#INT` setelah simpan gagal: pesan error + fokus kolom pertama |
| `mobile-INT-warna-wajib.png` | `#INT` Maju dari `Finishing` tanpa warna → error Warna |
| `desktop-PRE.png` / `mobile-PRE.png` | tab `#PRE` |
| `desktop-FIN.png` / `mobile-FIN.png` | tab `#FIN` |
| `desktop-REJECT.png` / `mobile-REJECT.png` | tab `#REJECT` |
| `desktop-JUAL.png` / `mobile-JUAL.png` | tab `#JUAL` |

Tangkapan desktop memakai riwayat kosong agar seluruh form terlihat; tangkapan
ponsel menyertakan tiga baris riwayat contoh supaya tampilan kartu riwayat
(2 kolom label–nilai) ikut terdokumentasi.

---

## 10. Di luar cakupan tahap ini

- Tidak mengubah saldo Master Inventori secara langsung. Aplikasi hanya
  mencatat laporan; dashboard yang menghitung saldo.
- Tidak ada integrasi WhatsApp: laporan langsung masuk ke Google Sheets.
- `#AWAL` (stok awal Sanding) belum termasuk — lihat bagian "Menambah sheet
  baru" untuk polanya.
