/**
 * src/lib/validation.ts
 * ---------------------------------------------------------------------------
 * SATU skema Zod yang dipakai bersama oleh client (DynamicForm) dan server
 * (POST /api/laporan). Skema dibangun dari definisi di src/config/sheets.ts,
 * jadi menambah sheet baru otomatis menambah validasinya.
 *
 * File ini TIDAK boleh mengimpor apa pun dari sisi server (googleapis dsb.)
 * karena ikut di-bundle ke browser.
 */
import { z } from "zod";
import {
  STAGES,
  arahInt,
  indeksTahap,
  opsiDariInt,
  opsiField,
  opsiKeInt,
  tahapBerikutnya,
  terapkanNilaiOtomatis,
  wajibWarnaInt,
  type DaftarVendor,
  type FieldDef,
  type SheetDef,
} from "@/config/sheets";

/* ========================================================================== *
 * Tipe hasil validasi
 * ========================================================================== */

/** Peta kunci-field → pesan error. Ditampilkan tepat di bawah kolomnya. */
export type FieldErrors = Record<string, string>;

export type HasilValidasi =
  | { ok: true; data: Record<string, string | number> }
  | { ok: false; errors: FieldErrors };

export interface MasterUntukValidasi extends DaftarVendor {
  produk: string[];
}

export interface StokUntukValidasi {
  jumlah: number;
  adaBarisTanpaWarna: boolean;
}

export interface OpsiValidasi {
  master: MasterUntukValidasi;
  /**
   * Stok SiapPacking (hanya untuk #JUAL). Bila `undefined`, aturan stok
   * dilewati — ini terjadi di client, lalu server tetap menegakkannya.
   */
  stok?: StokUntukValidasi;
}

/* ========================================================================== *
 * Pesan error
 * ========================================================================== */

export const PESAN = {
  wajib: (label: string) => `${label} wajib diisi.`,
  produkTidakDikenal: "Produk harus dipilih dari daftar DB_Master.",
  pilihanTidakValid: (label: string) => `Pilihan ${label} tidak valid.`,
  vendorTidakAda: "Vendor tidak ada di daftar proses ini",
  angka: (label: string) => `${label} harus berupa angka bulat lebih dari 0.`,
  angkaTerlaluBesar: (label: string) => `${label} terlalu besar.`,
  tahapDariTidakValid: "Tahap Dari tidak valid.",
  tahapTerakhir: "Packing adalah tahap terakhir dan tidak punya tahap berikutnya.",
  keTidakValid: "Ke harus tahap sebelum Dari.",
  bahanVendorHanyaTerima: 'Bahan "Vendor" hanya boleh untuk aksi Terima.',
  stokKurang: (sisa: number, warna: string) =>
    `Stok warna ${warna} hanya ${sisa}. Jumlah tidak boleh melebihi stok.`,
  stokTidakDiketahui: (warna: string) =>
    `Stok warna ${warna} tidak dapat dipastikan karena ada baris lama tanpa kolom Warna. Periksa sheet terlebih dahulu.`,
  stokNegatif: (warna: string) =>
    `Stok warna ${warna} tercatat negatif. Periksa data LOG_Finishing/LOG_Penjualan.`,
} as const;

/** Batas atas qty untuk menangkap salah ketik (mis. 1.000.000). */
const QTY_MAKS = 1_000_000;

/* ========================================================================== *
 * Skema per field
 * ========================================================================== */

const kosong = (v: unknown) =>
  v === undefined || v === null || String(v).trim() === "";

function skemaField(
  field: FieldDef,
  master: MasterUntukValidasi
): z.ZodTypeAny {
  const wajib = field.wajib === true;

  /**
   * Ubah "" / null / undefined menjadi undefined lebih dulu, supaya:
   *  - field wajib  → memicu `required_error` ("... wajib diisi")
   *  - field opsional (termasuk yang `wajibBila`) → lolos skema dasar,
   *    lalu ditegakkan di superRefine dengan pesan yang spesifik.
   */
  const preprocessKosong = (schema: z.ZodTypeAny) =>
    z.preprocess((v) => (kosong(v) ? undefined : v), schema);

  switch (field.type) {
    case "produk": {
      const dasar = z
        .string({
          required_error: PESAN.wajib(field.label),
          invalid_type_error: PESAN.produkTidakDikenal,
        })
        .trim()
        .refine((v) => master.produk.includes(v), PESAN.produkTidakDikenal);
      return preprocessKosong(wajib ? dasar : dasar.optional());
    }

    case "pilihan": {
      // Keanggotaan opsi dinamis (vendor, tahap) diperiksa di superRefine.
      const dasar = z
        .string({
          required_error: PESAN.wajib(field.label),
          invalid_type_error: field.pesanTidakValid ?? PESAN.pilihanTidakValid(field.label),
        })
        .trim();

      return preprocessKosong(wajib ? dasar : dasar.optional());
    }

    case "angka": {
      return z.preprocess(
        (v) => {
          if (kosong(v)) return undefined;
          if (typeof v === "string") {
            const t = v.trim();
            // Hanya pola pemisah ribuan yang dirapikan ("1.000" / "1,000").
            // "1.5" tetap desimal agar tidak lolos sebagai 15.
            if (/^\d{1,3}([.,]\d{3})+$/.test(t)) {
              return Number(t.replace(/[.,]/g, ""));
            }
            return Number(t);
          }
          return v;
        },
        z
          .number({
            required_error: PESAN.wajib(field.label),
            invalid_type_error: PESAN.angka(field.label),
          })
          .int(PESAN.angka(field.label))
          .positive(PESAN.angka(field.label))
          .max(QTY_MAKS, PESAN.angkaTerlaluBesar(field.label))
      );
    }

    case "teks": {
      const s = z
        .string({
          required_error: PESAN.wajib(field.label),
          invalid_type_error: PESAN.wajib(field.label),
        })
        .trim();
      return preprocessKosong(wajib ? s.min(1, PESAN.wajib(field.label)) : s.optional());
    }

    case "catatan": {
      const s = z
        .string()
        .trim()
        .max(500, "Catatan maksimal 500 karakter.");
      return preprocessKosong(s.optional());
    }

    case "otomatis": {
      // Nilai turunan: diterima apa adanya, dihitung ulang oleh server.
      return z.string().optional().default("");
    }

    default: {
      return z.unknown();
    }
  }
}

/* ========================================================================== *
 * Skema lengkap per sheet
 * ========================================================================== */

/**
 * Bangun skema Zod untuk satu sheet.
 *
 * Field yang tidak tampil (mis. Bahan saat aksi Mampir) dikeluarkan dari
 * validasi dan dibuang dari hasil, sehingga tidak ada data "hantu" yang
 * ikut tersimpan.
 */
export function buatSkema(def: SheetDef, opsi: OpsiValidasi): z.ZodTypeAny {
  const { master } = opsi;

  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of def.fields) {
    if (field.type === "otomatis") continue;
    shape[field.key] = skemaField(field, master);
  }

  const dasar = z.object(shape).passthrough();

  return dasar.superRefine((data, ctx) => {
    const d = data as Record<string, unknown>;

    // --- 1. Field kondisional: wajib / sembunyikan ------------------------
    for (const field of def.fields) {
      if (field.type === "otomatis") continue;

      const tampil = !field.tampilBila || field.tampilBila(d);
      if (!tampil) {
        // Buang nilainya agar tidak tersimpan sebagai data hantu.
        delete d[field.key];
        continue;
      }

      const harus = field.wajib === true || (field.wajibBila?.(d) ?? false);
      if (harus && kosong(d[field.key])) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field.key],
          message: field.pesanWajib ?? PESAN.wajib(field.label),
        });
        continue;
      }

      // --- 2. Keanggotaan opsi (statis, dinamis, atau dari Sheets) --------
      if (kosong(d[field.key])) continue;
      if (field.type !== "pilihan") continue;

      const nilai = String(d[field.key]);
      const daftar = opsiField(field, d, master);
      if (daftar.includes(nilai)) continue;

      // #INT sudah punya pesan khusus di validasiInt().
      if (def.key === "INT" && field.validasiOpsiDiAturan) continue;

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field.key],
        message:
          field.pesanTidakValid ??
          (field.sumberOpsi ? PESAN.vendorTidakAda : PESAN.pilihanTidakValid(field.label)),
      });
    }

    // --- 3. Aturan khusus per sheet ---------------------------------------
    if (def.key === "INT") {
      validasiInt(d, ctx);
    }

    if (def.key === "PRE") {
      validasiPre(d, ctx);
    }

    if (def.key === "JUAL") {
      validasiJual(d, opsi.stok, ctx);
    }
  });
}

/**
 * #INT: Maju → Ke otomatis tahap berikutnya. Mundur → Ke dipilih dari tahap
 * sebelum Dari (boleh melompat sampai Sanding) dan Alasan wajib diisi.
 */
function validasiInt(d: Record<string, unknown>, ctx: z.RefinementCtx): void {
  const arah = arahInt(d);
  const dari = typeof d.dari === "string" ? d.dari : "";

  if (!dari || indeksTahap(dari) < 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["dari"],
      message: PESAN.tahapDariTidakValid,
    });
    return;
  }

  const dariSah = opsiDariInt(arah);
  if (!dariSah.includes(dari as (typeof STAGES)[number])) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["dari"],
      message:
        arah === "Maju" ? PESAN.tahapTerakhir : PESAN.tahapDariTidakValid,
    });
    return;
  }

  if (arah === "Mundur") {
    const ke = typeof d.ke === "string" ? d.ke : "";
    const boleh = opsiKeInt(arah, dari);
    if (!ke || !boleh.includes(ke as (typeof STAGES)[number])) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ke"],
        message: PESAN.keTidakValid,
      });
      return;
    }
    d.ke = ke;
  } else {
    const ke = tahapBerikutnya(dari);
    if (!ke) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dari"],
        message: PESAN.tahapTerakhir,
      });
      return;
    }
    // "Ke" TIDAK boleh datang dari input pengguna saat Maju: selalu
    // diturunkan, sehingga tidak mungkin melompat tahap.
    d.ke = ke;
  }

  if (wajibWarnaInt(d) && kosong(d.warna)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["warna"],
      message:
        "Warna wajib diisi untuk tahap Finishing, SiapPacking, atau Packing.",
    });
  }

  if (arah === "Mundur" && kosong(d.alasan)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["alasan"],
      message: "Alasan wajib diisi saat arah Mundur.",
    });
  }
}

/** #PRE: Bahan "Vendor" hanya boleh untuk Terima. */
function validasiPre(d: Record<string, unknown>, ctx: z.RefinementCtx): void {
  const aksi = typeof d.aksi === "string" ? d.aksi : "";
  const bahan = typeof d.bahan === "string" ? d.bahan : "";

  if (bahan === "Vendor" && aksi !== "Terima") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["bahan"],
      message: PESAN.bahanVendorHanyaTerima,
    });
  }
}

/** #JUAL: Jumlah tidak boleh melebihi stok SiapPacking warna tsb. */
function validasiJual(
  d: Record<string, unknown>,
  stok: StokUntukValidasi | undefined,
  ctx: z.RefinementCtx
): void {
  if (!stok) return; // client: server yang menegakkan

  const warna = typeof d.warna === "string" ? d.warna : "";
  const jumlah = Number(d.jumlah);

  if (!Number.isFinite(jumlah) || jumlah <= 0) return; // sudah ditangkap skema

  // Baris lama tanpa Warna membuat stok per-warna tidak dapat dipastikan.
  // Selalu tolak (bukan hanya saat stok <= 0): menjual berdasarkan angka yang
  // tidak lengkap berisiko over-sell, dan lebih baik operator membereskan
  // sheet dulu daripada stok fisik jadi tidak cocok.
  if (stok.adaBarisTanpaWarna) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["jumlah"],
      message: PESAN.stokTidakDiketahui(warna),
    });
    return;
  }

  if (stok.jumlah < 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["jumlah"],
      message: PESAN.stokNegatif(warna),
    });
    return;
  }

  if (jumlah > stok.jumlah) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["jumlah"],
      message: PESAN.stokKurang(stok.jumlah, warna),
    });
  }
}

/* ========================================================================== *
 * API publik
 * ========================================================================== */

/** Ubah ZodError menjadi peta error per field (error pertama yang menang). */
export function keFieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !(key in out)) {
      out[key] = issue.message;
    }
  }
  return out;
}

/**
 * Validasi data laporan. Dipakai di client sebelum submit dan di server
 * sebelum append — perilaku keduanya identik.
 */
export function validasiLaporan(
  def: SheetDef,
  input: Record<string, unknown>,
  opsi: OpsiValidasi
): HasilValidasi {
  // Terapkan nilai turunan dulu (mis. "Ke" dari "Dari") agar pratinjau &
  // validasi melihat nilai yang sama.
  const data = terapkanNilaiOtomatis(def, input);
  const hasil = buatSkema(def, opsi).safeParse(data);

  if (!hasil.success) {
    return { ok: false, errors: keFieldErrors(hasil.error) };
  }

  const bersih = hasil.data as Record<string, unknown>;
  const out: Record<string, string | number> = {};
  for (const field of def.fields) {
    const v = bersih[field.key];
    if (v === undefined || v === null) continue;
    out[field.key] = field.type === "angka" ? Number(v) : String(v);
  }
  if (def.key === "INT" && typeof bersih.ke === "string") {
    out.ke = bersih.ke;
  }

  return { ok: true, data: out };
}

/* ========================================================================== *
 * Skema body request
 * ========================================================================== */

/**
 * Body POST /api/laporan. `sheet` divalidasi terhadap registry config.
 *
 * PIC ikut di dalam `data` (field pertama setiap sheet) karena nilainya
 * diingat di perangkat dan ikut terkirim bersama isian lain. `pic` di akar
 * body tetap diterima agar klien lama tidak langsung rusak.
 */
export const skemaBodyLaporan = z
  .object({
    sheet: z.string().min(1, "Sheet wajib dipilih."),
    data: z.record(z.unknown()),
    pic: z
      .string()
      .trim()
      .max(60, "Nama PIC maksimal 60 karakter.")
      .optional(),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "Idempotency key tidak valid.")
      .max(100, "Idempotency key tidak valid."),
  })
  .superRefine((body, ctx) => {
    const dariData = typeof body.data.pic === "string" ? body.data.pic.trim() : "";
    const pic = dariData || (body.pic ?? "").trim();
    if (pic.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["data", "pic"],
        message: "PIC wajib diisi.",
      });
    }
  });

/** Query GET /api/laporan. */
export const skemaQueryRiwayat = z.object({
  sheet: z.string().min(1, "Parameter sheet wajib diisi."),
  limit: z.coerce.number().int().min(1).max(50).default(8),
});

/** Body POST /api/auth (gerbang PIN). */
export const skemaPin = z.object({
  pin: z.string().min(1, "PIN wajib diisi."),
});
