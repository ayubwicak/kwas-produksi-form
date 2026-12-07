/**
 * src/config/sheets.ts
 * ---------------------------------------------------------------------------
 * SATU-SATUNYA sumber definisi untuk seluruh laporan.
 *
 * Menambah sheet baru = menambah satu entri di `SHEETS` di bawah ini.
 * Form, riwayat, API, dan validasi semuanya dibangun dari definisi ini
 * (tidak ada form/route terpisah per sheet).
 *
 * ⚠️ KONTRAK KOLOM DENGAN DASHBOARD "KWaS COMMAND"
 * ---------------------------------------------------------------------------
 * Spreadsheet ini dibaca oleh sheet `DASHBOARD_STOK` memakai SUMIFS pada
 * kolom yang POSISINYA TETAP. Jadi urutan kolom lama TIDAK BOLEH diubah.
 * Kolom baru (Warna, PIC, Timestamp, Idempotency Key) hanya boleh
 * DITAMBAHKAN di belakang.
 *
 *   DASHBOARD_STOK!C = SUMIFS(LOG_PreFinishing!G:G, ... C:C, A2, ... F:F, "Kirim ke Vendor")
 *                    - SUMIFS(... F:F, "Terima dr Vendor")
 *   DASHBOARD_STOK!F = SUMIFS(LOG_Finishing!G:G, ... F:F, "Terima dr Vendor")
 *                    - SUMIFS(LOG_Penjualan!F:F, ... D:D, A2)
 *   DASHBOARD_STOK!H..K = SUMIFS(LOG_Internal!H:H, ... C:C, A2, ... F:F, "Sanding") dst.
 *
 * Artinya:
 *  - LOG_Internal : C = Kode SKU, E = Pengirim, F = Penerima, H = Qty
 *  - LOG_PreFinishing : C = Kode SKU, F = Status Gerakan, G = Qty
 *  - LOG_Finishing    : C = Kode SKU, F = Status Gerakan, G = Qty
 *  - LOG_Penjualan    : D = Kode SKU, F = Qty
 *  - `Kode SKU` yang ditulis = kolom "Kode Raw Body" dari DB_Master (mis. RB103002),
 *    karena DASHBOARD_STOK kolom A berisi kode RB — bukan SKU buyer (3106613).
 */

/* ========================================================================== *
 * Tipe dasar
 * ========================================================================== */

/** Tahapan produksi internal, berurutan. */
export const STAGES = [
  "Sanding",
  "PreFinishing",
  "Finishing",
  "SiapPacking",
  "Packing",
] as const;
export type Stage = (typeof STAGES)[number];

/** Arah perpindahan barang di #INT. */
export const ARAH = ["Maju", "Mundur"] as const;
export type Arah = (typeof ARAH)[number];

/** Tahap asal yang sah saat Arah = Maju (Packing adalah tahap terakhir). */
export const STAGES_MAJU: readonly Stage[] = STAGES.slice(0, -1);

/** Tahap asal yang sah saat Arah = Mundur (tidak ada yang sebelum Sanding). */
export const STAGES_MUNDUR: readonly Stage[] = STAGES.slice(1);

/** Warna / jalur produksi. */
export const WARNA = ["MR DIY", "Pendopo"] as const;
export type Warna = (typeof WARNA)[number];

/**
 * Sumber bahan untuk #PRE.
 * "Kwas" = bahan milik KWaS/pabrik (istilah yang sudah dipakai di sheet lama:
 * "Bahan Dari Kwas"), "Vendor" = bahan disediakan vendor.
 * Aturan: Bahan "Vendor" hanya boleh untuk aksi Terima.
 */
export const BAHAN = ["Vendor", "Kwas"] as const;
export type Bahan = (typeof BAHAN)[number];

/** Tahap asal yang sah untuk pengiriman finishing (#FIN). */
export const ASAL_FINISHING = ["Sanding", "PreFinishing"] as const;

/**
 * Jenis field. Menentukan komponen yang dirender oleh DynamicForm:
 *  - "produk"  : combobox pencarian, nilai WAJIB ada di DB_Master
 *  - "pilihan" : tombol segmented sekali tap (Arah, Dari, Aksi, Warna, ...)
 *  - "angka"   : input numerik (integer > 0)
 *  - "teks"    : input teks satu baris
 *  - "catatan" : textarea
 *  - "otomatis": read-only, nilainya dihitung dari field lain (mis. "Ke")
 */
export type FieldType =
  | "produk"
  | "pilihan"
  | "angka"
  | "teks"
  | "catatan"
  | "otomatis";

/**
 * Sumber opsi untuk field "pilihan" yang daftarnya berasal dari Google Sheets.
 * Vendor DIPISAH per proses: vendor pre-finishing hanya untuk #PRE, vendor
 * finishing hanya untuk #FIN dan #REJECT.
 */
export type OptionSource = "vendorPre" | "vendorFin";

/** Daftar vendor yang sudah dibaca dari spreadsheet. */
export interface DaftarVendor {
  pre: readonly string[];
  fin: readonly string[];
}

export interface FieldDef {
  /** Kunci di objek `data` (dipakai juga di body API). */
  key: string;
  /** Label yang tampil di form dan di tabel riwayat. */
  label: string;
  type: FieldType;
  /** Wajib diisi? Aturan kondisional ditambahkan lewat `wajibBila`. */
  wajib?: boolean;
  /** Opsi statis atau fungsi yang menghitung opsi dari isian lain. */
  opsi?: readonly string[] | ((data: Record<string, unknown>) => readonly string[]);
  /** type "pilihan" yang daftarnya berasal dari Google Sheets. */
  sumberOpsi?: OptionSource;
  /** Field hanya dirender & divalidasi bila kondisi ini true. */
  tampilBila?: (data: Record<string, unknown>) => boolean;
  /** Field wajib hanya bila kondisi ini true. */
  wajibBila?: (data: Record<string, unknown>) => boolean;
  /** Pesan khusus saat `wajibBila`/`wajib` gagal. */
  pesanWajib?: string;
  /** Pesan khusus saat nilai tidak ada di daftar opsi. */
  pesanTidakValid?: string;
  /** Placeholder input. */
  placeholder?: string;
  /** Teks bantuan kecil di bawah input. */
  bantuan?: string;
  /**
   * Nama kolom di worksheet (harus ada di `SheetDef.kolom`).
   * Kosongkan untuk field yang hanya mengatur tampilan/aturan dan tidak
   * punya kolom sendiri (mis. "Arah" pada #INT — arah tersirat dari
   * urutan Pengirim → Penerima).
   */
  kolom?: string;
  /**
   * Keanggotaan opsi divalidasi di aturan khusus sheet (superRefine) agar
   * bisa memakai pesan error yang lebih spesifik dan opsi dinamis.
   */
  validasiOpsiDiAturan?: boolean;
  /** Nilai awal saat form dikosongkan. */
  nilaiAwal?: string;
  /** Lebar layout di grid form (1 = setengah, 2 = lebar penuh). */
  lebar?: 1 | 2;
}

/** Definisi satu worksheet laporan. */
export interface SheetDef {
  /** Kunci internal & nilai `sheet` pada body API. */
  key: string;
  /** Tag WhatsApp, dipakai sebagai chip pada tab. */
  tag: `#${string}`;
  /** Judul tab. */
  judul: string;
  /** Judul versi pendek untuk kartu tab di layar ponsel. */
  judulPendek?: string;
  /** Satu kalimat petunjuk di atas form. */
  deskripsi: string;
  /** Warna aksen sheet (dipakai sebagai fallback; UI memakai CSS variable). */
  warna: string;
  /** Nama worksheet di Google Sheets. */
  worksheet: string;
  /** Prefix ID unik baris, mis. TR-INT-001. */
  prefixId: string;
  /**
   * Urutan header kolom persis seperti di worksheet.
   * Kolom sistem (ID/Tanggal/SKU/Nama Produk/PIC) mengikuti urutan lama agar
   * formula DASHBOARD_STOK tetap valid; kolom audit baru ada di belakang.
   */
  kolom: readonly string[];
  /** Definisi field form, berurutan. */
  fields: readonly FieldDef[];
  /**
   * Pemetaan aksi → "Status Gerakan" untuk sheet yang dibaca dashboard
   * dengan SUMIFS (PRE & FIN). Dashboard hanya mengenal dua nilai:
   * "Kirim ke Vendor" dan "Terima dr Vendor".
   */
  statusGerakan?: Record<string, string>;
  /**
   * Aksi yang TIDAK mengubah saldo WIP di dashboard (mis. Mampir/Lanjut).
   * Ditulis apa adanya ke kolom Status Gerakan sehingga SUMIFS mengabaikannya.
   */
  aksiTanpaEfekStok?: readonly string[];
  /** Butuh cek stok SiapPacking sebelum simpan (khusus #JUAL). */
  cekStokSiapPacking?: boolean;
  /** Field yang dipakai sebagai ringkasan di tabel riwayat. */
  ringkasan: readonly string[];
}

/* ========================================================================== *
 * Master data (dibaca dari Google Sheets, bukan hard-code)
 * ========================================================================== */

export const MASTER = {
  /** Worksheet sumber daftar produk. */
  produk: {
    worksheet: "DB_Master",
    /** Kolom nama produk yang ditampilkan ke pengguna. */
    kolomNama: "Nama Produk",
    /** Kolom kode yang ditulis ke LOG sebagai "Kode SKU" (dibaca dashboard). */
    kolomSku: "Kode Raw Body",
  },
  /**
   * Sumber daftar vendor, dipisah per proses. Dicoba berurutan sampai ada
   * yang terisi. Di spreadsheet berjalan belum ada VENDOR_MASTER, sehingga
   * fallback memakai kolom "Attribute" pada Table4 (vendor pre) dan
   * Table5 (vendor fin).
   */
  vendor: {
    pre: [
      { worksheet: "VENDOR_PRE", kolom: "Nama Vendor" },
      { worksheet: "Table4", kolom: "Attribute" },
    ],
    fin: [
      { worksheet: "VENDOR_FIN", kolom: "Nama Vendor" },
      { worksheet: "Table5", kolom: "Attribute" },
    ],
  },
  /** Baris header ada di baris ke-1. */
  barisHeader: 1,
} as const;

/* ========================================================================== *
 * Helper
 * ========================================================================== */

export function tahapBerikutnya(dari: string): Stage | undefined {
  const i = STAGES.indexOf(dari as Stage);
  if (i < 0 || i === STAGES.length - 1) return undefined;
  return STAGES[i + 1];
}

export function indeksTahap(tahap: unknown): number {
  return typeof tahap === "string" ? STAGES.indexOf(tahap as Stage) : -1;
}

/** Arah #INT; default "Maju" bila belum dipilih. */
export function arahInt(data: Record<string, unknown>): Arah {
  return data.arah === "Mundur" ? "Mundur" : "Maju";
}

/** Pilihan "Dari" yang sah untuk arah tertentu. */
export function opsiDariInt(arah: unknown): readonly Stage[] {
  return arah === "Mundur" ? STAGES_MUNDUR : STAGES_MAJU;
}

/**
 * Pilihan "Ke" saat Mundur: SEMUA tahap sebelum "Dari", sehingga operator
 * boleh melompat langsung ke Sanding.
 */
export function opsiKeInt(arah: unknown, dari: unknown): readonly Stage[] {
  if (arah !== "Mundur") return [];
  const i = indeksTahap(dari);
  return i > 0 ? STAGES.slice(0, i) : [];
}

/**
 * Warna wajib bila:
 *  - Maju dan Dari bukan Sanding (barang sudah melewati PreFinishing), atau
 *  - Mundur dan Dari adalah Finishing atau sesudahnya.
 */
export function wajibWarnaInt(data: Record<string, unknown>): boolean {
  const dari = data.dari;
  if (typeof dari !== "string" || indeksTahap(dari) < 0) return false;
  if (arahInt(data) === "Mundur") return indeksTahap(dari) >= indeksTahap("Finishing");
  return dari !== "Sanding";
}

/** Daftar opsi efektif sebuah field, termasuk opsi dinamis & vendor. */
export function opsiField(
  field: FieldDef,
  data: Record<string, unknown>,
  vendor?: DaftarVendor
): readonly string[] {
  if (field.sumberOpsi === "vendorPre") return vendor?.pre ?? [];
  if (field.sumberOpsi === "vendorFin") return vendor?.fin ?? [];
  const o = field.opsi;
  if (!o) return [];
  return typeof o === "function" ? o(data) : o;
}

/* ========================================================================== *
 * Field bersama
 * ========================================================================== */

/**
 * PIC diisi bebas (tanpa daftar), wajib, dan muncul di semua sheet.
 * Nilainya diingat selama sesi sehingga laporan berikutnya tidak perlu
 * mengetik ulang.
 */
const PIC: FieldDef = {
  key: "pic",
  label: "PIC",
  type: "teks",
  wajib: true,
  kolom: "PIC",
  placeholder: "Ketik nama PIC",
  pesanWajib: "PIC wajib diisi.",
  lebar: 2,
};

const PRODUK: FieldDef = {
  key: "produk",
  label: "Produk",
  type: "produk",
  wajib: true,
  kolom: "Nama Produk",
  placeholder: "Pilih atau ketik produk",
  lebar: 2,
};

const JUMLAH: FieldDef = {
  key: "jumlah",
  label: "Jumlah",
  type: "angka",
  wajib: true,
  kolom: "Qty",
  placeholder: "0",
};

const CATATAN: FieldDef = {
  key: "catatan",
  label: "Catatan",
  type: "teks",
  kolom: "Keterangan",
  placeholder: "Opsional",
  lebar: 2,
};

const VENDOR_PRE: FieldDef = {
  key: "vendor",
  label: "Vendor",
  type: "pilihan",
  wajib: true,
  sumberOpsi: "vendorPre",
  kolom: "Nama Vendor",
  placeholder: "Pilih atau ketik vendor pre-finishing",
  pesanTidakValid: "Vendor tidak ada di daftar proses ini",
  // Setengah lebar: berpasangan dengan Jumlah, seperti desain referensi.
  lebar: 1,
};

const VENDOR_FIN: FieldDef = {
  key: "vendor",
  label: "Vendor",
  type: "pilihan",
  wajib: true,
  sumberOpsi: "vendorFin",
  kolom: "Nama Vendor",
  placeholder: "Pilih atau ketik vendor finishing",
  pesanTidakValid: "Vendor tidak ada di daftar proses ini",
  // Setengah lebar: berpasangan dengan field sebelumnya/berikutnya.
  lebar: 1,
};

/* ========================================================================== *
 * Definisi lima sheet
 * ========================================================================== */

const INT: SheetDef = {
  key: "INT",
  tag: "#INT",
  judul: "Internal pabrik",
  judulPendek: "Internal",
  deskripsi:
    "Maju: pindah ke tahap berikutnya. Mundur: kembalikan barang bermasalah ke tahap sebelumnya, boleh melompat sampai Sanding.",
  warna: "#5c5448",
  worksheet: "LOG_Internal",
  prefixId: "TR-INT",
  kolom: [
    "ID Transaksi", // A
    "Tanggal", // B
    "Kode SKU", // C  ← dashboard
    "Nama Produk", // D
    "Pengirim", // E  ← dashboard (tahap dari)
    "Penerima", // F  ← dashboard (tahap tujuan)
    "PIC", // G
    "Qty", // H  ← dashboard
    "KET", // I  (Alasan mundur & catatan digabung di sini)
    "Warna", // J
    "Timestamp", // K
    "Idempotency Key", // L
  ],
  fields: [
    PIC,
    PRODUK,
    {
      key: "arah",
      label: "Arah",
      type: "pilihan",
      wajib: true,
      opsi: ARAH,
      nilaiAwal: "Maju",
      // Arah tidak punya kolom sendiri: tersirat dari Pengirim → Penerima.
      lebar: 2,
    },
    {
      key: "dari",
      label: "Dari",
      type: "pilihan",
      wajib: true,
      opsi: (d) => opsiDariInt(arahInt(d)),
      validasiOpsiDiAturan: true,
      kolom: "Pengirim",
      lebar: 2,
    },
    {
      key: "ke",
      label: "Ke",
      type: "otomatis",
      kolom: "Penerima",
      tampilBila: (d) => arahInt(d) === "Maju",
      bantuan: "Otomatis: tahap berikutnya, tidak boleh melompat.",
      lebar: 1,
    },
    {
      key: "ke",
      label: "Ke",
      type: "pilihan",
      opsi: (d) => opsiKeInt(arahInt(d), d.dari),
      validasiOpsiDiAturan: true,
      wajibBila: (d) => arahInt(d) === "Mundur",
      pesanWajib: "Ke wajib dipilih saat arah Mundur.",
      tampilBila: (d) => arahInt(d) === "Mundur" && Boolean(d.dari),
      kolom: "Penerima",
      lebar: 1,
    },
    JUMLAH,
    {
      key: "warna",
      label: "Warna",
      type: "pilihan",
      opsi: WARNA,
      wajibBila: wajibWarnaInt,
      pesanWajib: "Warna wajib diisi untuk tahap Finishing, SiapPacking, atau Packing.",
      tampilBila: wajibWarnaInt,
      kolom: "Warna",
      lebar: 2,
    },
    {
      key: "alasan",
      label: "Alasan",
      type: "teks",
      wajibBila: (d) => arahInt(d) === "Mundur",
      pesanWajib: "Alasan wajib diisi saat arah Mundur.",
      tampilBila: (d) => arahInt(d) === "Mundur",
      // Tidak ada kolom sendiri: disimpan ke KET bersama Catatan.
      kolom: "KET",
      placeholder: "mis. retak / salah warna",
      lebar: 2,
    },
    {
      ...CATATAN,
      kolom: "KET",
      placeholder: "Opsional",
    },
  ],
  ringkasan: ["dari", "ke", "jumlah"],
};

const PRE: SheetDef = {
  key: "PRE",
  tag: "#PRE",
  judul: "Vendor pre-finishing",
  judulPendek: "Pre-fin",
  deskripsi:
    "Kirim atau terima bahan dari vendor. Bahan Vendor hanya untuk Terima.",
  warna: "#4b3fae",
  worksheet: "LOG_PreFinishing",
  prefixId: "TR-PRE",
  kolom: [
    "ID Transaksi", // A
    "Tanggal", // B
    "Kode SKU", // C  ← dashboard
    "Nama Produk", // D
    "Nama Vendor", // E
    "Status Gerakan", // F  ← dashboard
    "Qty", // G  ← dashboard
    "Keterangan", // H
    "Bahan", // I
    "PIC", // J
    "Timestamp", // K
    "Idempotency Key", // L
  ],
  fields: [
    PIC,
    PRODUK,
    {
      key: "aksi",
      label: "Aksi",
      type: "pilihan",
      wajib: true,
      opsi: ["Terima", "Kirim", "Mampir", "Lanjut"],
      kolom: "Status Gerakan",
      bantuan:
        "Mampir = saldo vendor → INHOUSE. Lanjut = INHOUSE → vendor. Keduanya tidak mengubah WIP.",
      lebar: 2,
    },
    VENDOR_PRE,
    JUMLAH,
    {
      key: "bahan",
      label: "Bahan",
      type: "pilihan",
      opsi: BAHAN,
      // Wajib untuk Terima/Kirim; tidak relevan untuk Mampir/Lanjut.
      tampilBila: (d) => d.aksi === "Terima" || d.aksi === "Kirim",
      wajibBila: (d) => d.aksi === "Terima" || d.aksi === "Kirim",
      pesanWajib: "Bahan wajib diisi untuk aksi Terima atau Kirim.",
      kolom: "Bahan",
      lebar: 2,
    },
    { ...CATATAN, kolom: "Keterangan" },
  ],
  // Dashboard hanya mengenal dua status. Mampir/Lanjut ditulis apa adanya
  // sehingga SUMIFS mengabaikannya (tidak mengubah WIP).
  statusGerakan: {
    Terima: "Terima dr Vendor",
    Kirim: "Kirim ke Vendor",
  },
  aksiTanpaEfekStok: ["Mampir", "Lanjut"],
  ringkasan: ["aksi", "vendor", "jumlah"],
};

const FIN: SheetDef = {
  key: "FIN",
  tag: "#FIN",
  judul: "Vendor finishing",
  judulPendek: "Finishing",
  deskripsi:
    "Kirim ke vendor finishing (mengurangi stok Asal) atau terima hasilnya (masuk SiapPacking).",
  warna: "#0e6a85",
  worksheet: "LOG_Finishing",
  prefixId: "TR-FIN",
  kolom: [
    "ID Transaksi", // A
    "Tanggal", // B
    "Kode SKU", // C  ← dashboard
    "Nama Produk", // D
    "Nama Vendor Finishing", // E
    "Status Gerakan", // F  ← dashboard
    "Qty", // G  ← dashboard
    "Keterangan", // H
    "Warna", // I
    "Asal", // J
    "PIC", // K
    "Timestamp", // L
    "Idempotency Key", // M
  ],
  fields: [
    PIC,
    PRODUK,
    {
      key: "warna",
      label: "Warna",
      type: "pilihan",
      wajib: true,
      opsi: WARNA,
      kolom: "Warna",
      lebar: 1,
    },
    { ...VENDOR_FIN, kolom: "Nama Vendor Finishing" },
    {
      key: "aksi",
      label: "Aksi",
      type: "pilihan",
      wajib: true,
      opsi: ["Kirim", "Terima"],
      kolom: "Status Gerakan",
      lebar: 2,
    },
    JUMLAH,
    {
      key: "asal",
      label: "Asal",
      type: "pilihan",
      opsi: ASAL_FINISHING,
      // Hanya relevan saat Kirim: dari Sanding atau PreFinishing.
      tampilBila: (d) => d.aksi === "Kirim",
      wajibBila: (d) => d.aksi === "Kirim",
      pesanWajib: "Asal wajib dipilih saat mengirim ke vendor finishing.",
      kolom: "Asal",
      lebar: 2,
    },
    { ...CATATAN, kolom: "Keterangan" },
  ],
  statusGerakan: {
    Kirim: "Kirim ke Vendor",
    Terima: "Terima dr Vendor",
  },
  ringkasan: ["aksi", "vendor", "warna", "jumlah"],
};

const REJECT: SheetDef = {
  key: "REJECT",
  tag: "#REJECT",
  judul: "Reject vendor",
  judulPendek: "Reject",
  deskripsi:
    "Lapor = barang reject tetap di vendor. Tarik = barang dikirim kembali ke pabrik (masuk PreFin).",
  warna: "#b0233f",
  worksheet: "LOG_Reject",
  prefixId: "TR-REJ",
  kolom: [
    "ID Transaksi",
    "Tanggal",
    "Kode SKU",
    "Nama Produk",
    "Nama Vendor",
    "Aksi",
    "Qty",
    "Alasan",
    "PIC",
    "Timestamp",
    "Idempotency Key",
  ],
  fields: [
    PIC,
    PRODUK,
    { ...VENDOR_FIN, kolom: "Nama Vendor", lebar: 2 },
    {
      key: "aksi",
      label: "Aksi",
      type: "pilihan",
      wajib: true,
      opsi: ["Lapor", "Tarik"],
      kolom: "Aksi",
      bantuan: "Tarik menambah stok PreFinishing di pabrik.",
      lebar: 2,
    },
    JUMLAH,
    {
      key: "alasan",
      label: "Alasan",
      type: "teks",
      wajib: true,
      kolom: "Alasan",
      placeholder: "mis. retak / jamur / warna belang",
      lebar: 2,
    },
  ],
  ringkasan: ["aksi", "vendor", "jumlah", "alasan"],
};

const JUAL: SheetDef = {
  key: "JUAL",
  tag: "#JUAL",
  judul: "Penjualan buyer",
  judulPendek: "Jual",
  deskripsi:
    "Mengurangi stok barang jadi sesuai warna. Jumlah tidak boleh melebihi stok.",
  warna: "#2d6e45",
  worksheet: "LOG_Penjualan",
  prefixId: "TR-JUAL",
  kolom: [
    "ID Transaksi", // A
    "Tanggal", // B
    "Nama Buyer / No. PO", // C
    "Kode SKU", // D  ← dashboard
    "Nama Produk", // E
    "Qty Dikirim", // F  ← dashboard
    "Keterangan", // G
    "Warna", // H
    "Invoice", // I
    "PIC", // J
    "Timestamp", // K
    "Idempotency Key", // L
  ],
  fields: [
    PIC,
    PRODUK,
    { ...JUMLAH, kolom: "Qty Dikirim" },
    {
      key: "buyer",
      label: "Buyer",
      type: "teks",
      wajib: true,
      kolom: "Nama Buyer / No. PO",
      placeholder: "mis. MR DIY / PO-1234",
      lebar: 2,
    },
    {
      key: "invoice",
      label: "Invoice",
      type: "teks",
      kolom: "Invoice",
      placeholder: "Opsional",
    },
    {
      key: "warna",
      label: "Warna",
      type: "pilihan",
      wajib: true,
      opsi: WARNA,
      kolom: "Warna",
      lebar: 2,
    },
    { ...CATATAN, kolom: "Keterangan" },
  ],
  cekStokSiapPacking: true,
  ringkasan: ["buyer", "warna", "jumlah"],
};

/* ========================================================================== *
 * Registry
 * ========================================================================== */

export const SHEETS = {
  INT,
  PRE,
  FIN,
  REJECT,
  JUAL,
} as const satisfies Record<string, SheetDef>;

export type SheetKey = keyof typeof SHEETS;
export const SHEET_KEYS = Object.keys(SHEETS) as SheetKey[];

/** Urutan tab di UI. */
export const TAB_ORDER: readonly SheetKey[] = [
  "INT",
  "PRE",
  "FIN",
  "REJECT",
  "JUAL",
];

export function getSheetDef(key: string): SheetDef | undefined {
  return (SHEETS as Record<string, SheetDef>)[key];
}

export function isSheetKey(key: string): key is SheetKey {
  return key in SHEETS;
}

/** Field yang benar-benar tampil untuk isian saat ini. */
export function fieldTampil(
  def: SheetDef,
  data: Record<string, unknown>
): FieldDef[] {
  return def.fields.filter((f) => !f.tampilBila || f.tampilBila(data));
}

/** Nilai "Ke" untuk #INT: otomatis saat Maju, pilihan operator saat Mundur. */
export function hitungKe(data: Record<string, unknown>): string {
  if (arahInt(data) === "Mundur") {
    return typeof data.ke === "string" ? data.ke : "";
  }
  if (typeof data.dari !== "string") return "";
  return tahapBerikutnya(data.dari) ?? "";
}

/** Nilai turunan (read-only) yang perlu disuntikkan sebelum render/simpan. */
export function terapkanNilaiOtomatis(
  def: SheetDef,
  data: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...data };
  if (def.key === "INT") {
    out.arah = arahInt(out);
    // Mundur: "Ke" berasal dari operator (divalidasi terpisah), jangan ditimpa.
    if (out.arah === "Maju") out.ke = hitungKe(out);
  }
  return out;
}

/**
 * Buang nilai field yang menjadi tidak valid setelah isian lain berubah.
 * Dipakai saat Arah/Dari berganti: pilihan "Dari"/"Ke"/"Warna" yang sudah
 * tidak ada di daftar (atau sudah tidak tampil) dihapus otomatis, sehingga
 * operator tidak bisa mengirim kombinasi mustahil ke server.
 *
 * Mengembalikan objek BARU; objek masukan tidak diubah.
 */
export function bersihkanNilaiTidakValid(
  def: SheetDef,
  data: Record<string, unknown>,
  vendor?: DaftarVendor
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };

  // Satu kunci bisa punya lebih dari satu definisi field (mis. "Ke" pada
  // #INT: read-only saat Maju, pilihan saat Mundur). Nilai dibuang hanya bila
  // TIDAK ADA definisi yang tampil dan menerima nilai tersebut.
  const kunci = new Set(def.fields.map((f) => f.key));

  for (const k of kunci) {
    if (k === "pic") continue;
    const nilai = out[k];
    if (nilai === undefined || nilai === "") continue;

    const definisi = def.fields.filter((f) => f.key === k);
    const tampil = definisi.filter((f) => !f.tampilBila || f.tampilBila(out));

    // Tidak ada definisi yang tampil → nilai basi, buang.
    if (tampil.length === 0) {
      delete out[k];
      continue;
    }

    // Field teks/angka bebas: tidak ada daftar untuk diperiksa.
    const pilihan = definisi.filter((f) => f.type === "pilihan");
    if (pilihan.length === 0) continue;

    // Nilai hanya sah bila salah satu definisi pilihan yang TAMPIL
    // menerimanya. Pilihan milik mode lain (mis. "Ke" saat Mundur yang
    // disembunyikan ketika kembali ke Maju) membuat nilai lama dibuang.
    const diterima = tampil
      .filter((f) => f.type === "pilihan")
      .some((f) => {
        const daftar = opsiField(f, out, vendor);
        // Daftar kosong = vendor belum termuat; jangan hapus isian operator.
        return daftar.length === 0 || daftar.includes(String(nilai));
      });

    if (!diterima) delete out[k];
  }

  return out;
}

/**
 * Susun satu baris siap-append sesuai urutan `def.kolom`.
 * Kolom sistem diisi di sini agar UI & API tidak perlu tahu layout sheet.
 */
export function buildRow(
  def: SheetDef,
  data: Record<string, unknown>,
  meta: {
    id: string;
    sku: string;
    namaProduk: string;
    pic: string;
    idempotencyKey: string;
    waktu: Date;
  }
): (string | number)[] {
  const nilai = terapkanNilaiOtomatis(def, data);

  const sistem: Record<string, string | number> = {
    "ID Transaksi": meta.id,
    Tanggal: formatTanggal(meta.waktu),
    "Kode SKU": meta.sku,
    "Nama Produk": meta.namaProduk,
    PIC: meta.pic,
    Timestamp: meta.waktu.toISOString(),
    "Idempotency Key": meta.idempotencyKey,
  };

  return def.kolom.map((kolom) => {
    if (kolom in sistem) return sistem[kolom];

    // Kolom "Status Gerakan" diturunkan dari Aksi lewat peta statusGerakan.
    if (kolom === "Status Gerakan" && def.statusGerakan) {
      const aksi = String(nilai.aksi ?? "");
      return def.statusGerakan[aksi] ?? aksi;
    }

    // #INT tidak punya kolom Alasan: gabungkan ke KET agar tidak hilang.
    if (def.key === "INT" && kolom === "KET") {
      const alasan = String(nilai.alasan ?? "").trim();
      const catatan = String(nilai.catatan ?? "").trim();
      return [
        alasan ? `Mundur: ${alasan}` : "",
        catatan,
      ]
        .filter(Boolean)
        .join(" · ");
    }

    const field = def.fields.find((f) => f.kolom === kolom);
    if (!field) return "";

    const v = nilai[field.key];
    if (v === undefined || v === null) return "";
    if (field.type === "angka") {
      const n = Number(v);
      return Number.isFinite(n) ? n : "";
    }
    return String(v);
  });
}

/** Format tanggal kolom "Tanggal" agar konsisten dengan data lama (DD/MM/YYYY). */
export function formatTanggal(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}

/** Indeks kolom (0-based) sebuah header di worksheet. */
export function indeksKolom(def: SheetDef, kolom: string): number {
  return def.kolom.indexOf(kolom);
}
