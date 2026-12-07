/**
 * /api/laporan
 *   POST  → validasi dengan Zod lalu simpan satu laporan.
 *   GET   → riwayat terbaru (?sheet=INT&limit=8)
 *
 * Dua mode penyimpanan:
 *  - GAS_WEBHOOK_URL terisi  → laporan dikirim ke Google Apps Script milik
 *    dashboard smart-chatops-supplychain. GAS yang memutasi DASHBOARD_STOK
 *    dan menulis LOG_*, sehingga aman berjalan berdampingan dengan bot
 *    WhatsApp (LockService + mutasi atomik).
 *  - GAS_WEBHOOK_URL kosong  → mode lama: aplikasi menulis langsung ke LOG_*.
 *
 * Semua akses Google Sheets & webhook terjadi di server. Kunci service
 * account tidak pernah dikirim ke browser.
 */
import { NextResponse } from "next/server";
import {
  getSheetDef,
  buildRow,
  type SheetDef,
} from "@/config/sheets";
import {
  appendBaris,
  bacaMaster,
  bacaRiwayat,
  bacaRiwayatDashboard,
  cariIdempotency,
  formatId,
  hitungStokSiapPacking,
  nomorIdBerikutnya,
  pastikanWorksheet,
  pesanErrorSheets,
  SheetsAccessError,
  SheetsConfigError,
} from "@/lib/google";
import {
  alasanTidakDidukungGas,
  gasAktif,
  GasConfigError,
  GasError,
  kirimLaporanGas,
  noTransaksiGas,
  worksheetGas,
} from "@/lib/gas";
import { sudahLogin } from "@/lib/auth";
import {
  keFieldErrors,
  skemaBodyLaporan,
  skemaQueryRiwayat,
  validasiLaporan,
  type FieldErrors,
} from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Error terstruktur agar UI bisa menampilkan tombol "Coba lagi". */
function gagal(
  pesan: string,
  status: number,
  ekstra: Record<string, unknown> = {}
) {
  return NextResponse.json({ ok: false, pesan, ...ekstra }, { status });
}

/* ========================================================================== *
 * GET — riwayat
 * ========================================================================== */

export async function GET(req: Request) {
  if (!(await sudahLogin())) return gagal("Sesi berakhir. Masukkan sandi kembali.", 401);

  const url = new URL(req.url);
  const parsed = skemaQueryRiwayat.safeParse({
    sheet: url.searchParams.get("sheet") ?? "",
    limit: url.searchParams.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    return gagal(
      "Parameter tidak valid. Gunakan ?sheet=INT&limit=8.",
      400,
      { errors: keFieldErrors(parsed.error) }
    );
  }

  const def = getSheetDef(parsed.data.sheet);
  if (!def) return gagal(`Sheet "${parsed.data.sheet}" tidak dikenal.`, 400);

  try {
    const { items, hariIni } = gasAktif()
      ? await bacaRiwayatDashboard(def, parsed.data.limit)
      : await bacaRiwayat(def, parsed.data.limit);
    return NextResponse.json({ ok: true, items, hariIni });
  } catch (err) {
    return tanganiError(err, def);
  }
}

/* ========================================================================== *
 * POST — simpan laporan
 * ========================================================================== */

export async function POST(req: Request) {
  if (!(await sudahLogin())) return gagal("Sesi berakhir. Masukkan sandi kembali.", 401);

  const modeGas = gasAktif();
  if (process.env.NODE_ENV === "production" && !modeGas) {
    return gagal(
      "Penulisan langsung ke Sheets dinonaktifkan di produksi. Konfigurasikan relay atau GAS.",
      403,
      { jenis: "konfigurasi", kode: "MODE_LAMA_DINONAKTIFKAN" }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return gagal("Body request bukan JSON yang valid.", 400);
  }

  const bodyParsed = skemaBodyLaporan.safeParse(body);
  if (!bodyParsed.success) {
    return gagal("Data laporan tidak lengkap.", 400, {
      errors: keFieldErrors(bodyParsed.error),
    });
  }

  const { sheet, data, idempotencyKey } = bodyParsed.data;
  const expectedTargetGeneration = bodyParsed.data.expectedTargetGeneration;
  if (modeGas && !expectedTargetGeneration) {
    return gagal("Generasi spreadsheet tidak diketahui. Muat ulang halaman.", 409, { kode: "TARGET_CHANGED" });
  }
  const def = getSheetDef(sheet);
  if (!def) return gagal(`Sheet "${sheet}" tidak dikenal.`, 400);

  // PIC sekarang bagian dari isian form (field pertama tiap sheet), jadi
  // diambil dari `data`; `pic` di akar body hanya fallback klien lama.
  const pic =
    (typeof data.pic === "string" ? data.pic.trim() : "") ||
    (bodyParsed.data.pic ?? "").trim();

  // Serialisasi per sheet: dua request yang masuk hampir bersamaan tidak
  // boleh sama-sama lolos pemeriksaan idempotency lalu menulis dua baris.
  return denganKunci(def.key, () =>
    modeGas
      ? prosesSimpanGas(def, data, pic, idempotencyKey, expectedTargetGeneration!)
      : prosesSimpan(def, data, pic, idempotencyKey)
  );
}

/** Rantai promise per sheet sebagai mutex sederhana di dalam satu proses. */
const antrean = new Map<string, Promise<unknown>>();

function denganKunci<T>(kunci: string, fn: () => Promise<T>): Promise<T> {
  const sebelumnya = antrean.get(kunci) ?? Promise.resolve();
  // `.catch` agar satu request gagal tidak memutus rantai berikutnya.
  const hasil = sebelumnya.then(fn, fn);
  antrean.set(
    kunci,
    hasil.catch(() => undefined)
  );
  return hasil;
}

/** Validasi isian dan master; GAS memeriksa stok secara atomik. */
async function validasi(
  def: SheetDef,
  data: Record<string, unknown>,
  pic: string
) {
  const master = await bacaMaster(def.fields.some((field) => Boolean(field.sumberOpsi)));
  const dataDenganPic: Record<string, unknown> = { ...data, pic };

  const hasil = validasiLaporan(def, dataDenganPic, {
    master: {
      produk: master.produk,
      pre: master.vendorPre,
      fin: master.vendorFin,
    },
  });

  return { master, hasil };
}

/* ========================================================================== *
 * Mode GAS — berdampingan dengan dashboard & bot WhatsApp
 * ========================================================================== */

async function prosesSimpanGas(
  def: SheetDef,
  data: Record<string, unknown>,
  pic: string,
  idempotencyKey: string,
  expectedTargetGeneration: string
) {
  try {
    // Tolak lebih awal fitur yang tidak punya padanan di dashboard.
    const alasan = alasanTidakDidukungGas(def, data);
    if (alasan) {
      return gagal(alasan, 422, {
        jenis: "gas",
        kode: "UNSUPPORTED_BACKWARD",
      });
    }

    // GAS memeriksa ID dan isi transaksi dalam lock; pengecekan log di luar
    // GAS tidak dapat membedakan retry yang identik dari payload yang berubah.
    const noTransaksi = noTransaksiGas(def, idempotencyKey);

    const { master, hasil } = await validasi(def, data, pic);
    if (master.targetGeneration !== expectedTargetGeneration) {
      return gagal("Target spreadsheet berubah. Muat ulang halaman sebelum melanjutkan.", 409, { kode: "TARGET_CHANGED" });
    }
    if (!hasil.ok) {
      return gagal("Ada isian yang belum benar.", 422, {
        errors: hasil.errors,
      });
    }

    const pilihanProduk = String(hasil.data.produk ?? "");
    const namaProduk = master.produkNama?.[pilihanProduk] ?? pilihanProduk;
    const sku = Object.prototype.hasOwnProperty.call(master.produkSku, pilihanProduk) ? master.produkSku[pilihanProduk] : "";
    if (!sku) {
      return gagal(
        `Produk "${namaProduk}" tidak punya Kode Raw Body di dashboard, sehingga tidak bisa dicatat. Periksa sheet DASHBOARD_STOK.`,
        422,
        {
          errors: {
            produk: "Kode produk tidak ditemukan di dashboard.",
          } as FieldErrors,
        }
      );
    }

    const waktu = new Date();
    const gas = await kirimLaporanGas(def, hasil.data, {
      noTransaksi,
      sku,
      namaProduk,
      pic,
      expectedTargetGeneration,
    });

    const ringkasan: Record<string, string> = {};
    for (const f of def.fields) {
      const v = hasil.data[f.key];
      if (v !== undefined && v !== "") ringkasan[f.label] = String(v);
    }

    const duplikat = gas.detail.duplicate === true;
    return NextResponse.json(
      {
        ok: true,
        ...(duplikat ? { duplikat: true } : {}),
        id: gas.noTransaksi || noTransaksi,
        baris: [],
        sheet: def.key,
        worksheet: worksheetGas(def),
        waktu: waktu.toISOString(),
        ringkasan,
        pesan: gas.pesan,
      },
      { status: duplikat ? 200 : 201 }
    );
  } catch (err) {
    return tanganiError(err, def);
  }
}

/* ========================================================================== *
 * Mode lama — tulis langsung ke LOG_*
 * ========================================================================== */

async function prosesSimpan(
  def: SheetDef,
  data: Record<string, unknown>,
  pic: string,
  idempotencyKey: string
) {
  try {
    // Worksheet dibuat lebih dulu (mis. LOG_Reject belum ada), supaya
    // pemeriksaan idempotency tidak membaca worksheet yang belum eksis.
    await pastikanWorksheet(def);

    // --- Idempotency: klik ganda / retry tidak boleh membuat dua baris -----
    const duplikat = await cariIdempotency(def, idempotencyKey);
    if (duplikat) {
      const id = duplikat.row[def.kolom.indexOf("ID Transaksi")] ?? "";
      return NextResponse.json({
        ok: true,
        duplikat: true,
        id,
        pesan: "Laporan ini sudah tersimpan sebelumnya.",
      });
    }

    // PIC adalah field pertama setiap sheet, tetapi tetap diisi dari body
    // agar klien lama (PIC di akar body) dan baru (PIC di dalam data) sama.
    const dataDenganPic: Record<string, unknown> = { ...data, pic };

    // --- Master data (produk & vendor) dari Sheets ------------------------
    const master = await bacaMaster();

    // --- Stok SiapPacking untuk #JUAL (server tetap menegakkan) -----------
    let stok;
    if (def.cekStokSiapPacking) {
      const pilihanProduk = String(dataDenganPic.produk ?? "");
      const warna = String(dataDenganPic.warna ?? "");
      const sku = Object.prototype.hasOwnProperty.call(master.produkSku, pilihanProduk) ? master.produkSku[pilihanProduk] : "";
      if (sku && master.produk.includes(pilihanProduk) && warna) {
        stok = await hitungStokSiapPacking(master.produkNama?.[pilihanProduk] ?? pilihanProduk, warna, sku);
      }
    }

    // --- Validasi dengan skema Zod yang sama seperti di client ------------
    const hasil = validasiLaporan(def, dataDenganPic, {
      master: {
        produk: master.produk,
        pre: master.vendorPre,
        fin: master.vendorFin,
      },
      stok,
    });
    if (!hasil.ok) {
      return gagal("Ada isian yang belum benar.", 422, {
        errors: hasil.errors,
      });
    }

    // --- Susun & simpan baris --------------------------------------------
    const pilihanProduk = String(hasil.data.produk ?? "");
    const namaProduk = master.produkNama?.[pilihanProduk] ?? pilihanProduk;
    const sku = Object.prototype.hasOwnProperty.call(master.produkSku, pilihanProduk) ? master.produkSku[pilihanProduk] : "";
    if (!sku) {
      return gagal(
        `Produk "${namaProduk}" tidak punya Kode Raw Body di DB_Master, sehingga tidak bisa dicatat. Periksa sheet DB_Master.`,
        422,
        { errors: { produk: "Kode produk tidak ditemukan di DB_Master." } as FieldErrors }
      );
    }

    const nomor = await nomorIdBerikutnya(def);
    const id = formatId(def.prefixId, nomor);
    const waktu = new Date();

    const row = buildRow(def, hasil.data, {
      id,
      sku,
      namaProduk,
      pic,
      idempotencyKey,
      waktu,
    });

    const { baris } = await appendBaris(def, row);

    // Balas dengan ringkasan yang siap ditampilkan di tabel riwayat.
    const ringkasan: Record<string, string> = {};
    for (const f of def.fields) {
      const v = hasil.data[f.key];
      if (v !== undefined && v !== "") ringkasan[f.label] = String(v);
    }

    return NextResponse.json(
      {
        ok: true,
        id,
        baris,
        sheet: def.key,
        worksheet: def.worksheet,
        waktu: waktu.toISOString(),
        ringkasan,
      },
      { status: 201 }
    );
  } catch (err) {
    return tanganiError(err, def);
  }
}

/* ========================================================================== *
 * Penanganan error
 * ========================================================================== */

function tanganiError(err: unknown, def: SheetDef) {
  if (err instanceof GasConfigError) {
    return gagal(err.message, 500, { jenis: "konfigurasi" });
  }
  if (err instanceof GasError) {
    return gagal(err.message, err.status, {
      jenis: "gas",
      kode: err.code,
    });
  }
  if (err instanceof SheetsConfigError) {
    return gagal(err.message, 500, { jenis: "konfigurasi" });
  }
  if (err instanceof SheetsAccessError) {
    return gagal(err.message, 502, { jenis: "sheets" });
  }
  const pesan = pesanErrorSheets(err, def.worksheet);
  return gagal(pesan, 502, { jenis: "sheets" });
}
