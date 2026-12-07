/**
 * GET /api/master → { produk, vendorPre, vendorFin }
 *
 * Daftar vendor dipisah per proses: vendor pre-finishing hanya untuk #PRE,
 * vendor finishing hanya untuk #FIN dan #REJECT.
 *
 * Daftar produk & vendor dibaca dari Google Sheets (DB_Master / VENDOR_MASTER),
 * tidak pernah ditulis di kode. Hasil di-cache singkat agar form tetap ringan
 * tapi perubahan di Sheets tetap cepat terlihat.
 */
import { NextResponse } from "next/server";
import { bacaMaster, SheetsAccessError, SheetsConfigError } from "@/lib/google";
import { sudahLogin } from "@/lib/auth";
import { gasAktif } from "@/lib/gas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Cache 30 detik di memori proses (serverless: per-instance).
let cache: { data: Awaited<ReturnType<typeof bacaMaster>>; waktu: number } | null =
  null;
const TTL_MS = 30_000;

export async function GET() {
  if (!(await sudahLogin())) {
    return NextResponse.json(
      { ok: false, pesan: "Sesi berakhir. Masukkan sandi kembali." },
      { status: 401 }
    );
  }

  try {
    const sekarang = Date.now();
    if (gasAktif() || !cache || sekarang - cache.waktu > TTL_MS) {
      cache = { data: await bacaMaster(), waktu: sekarang };
    }

    return NextResponse.json({
      ok: true,
      produk: cache.data.produk,
      vendorPre: cache.data.vendorPre,
      vendorFin: cache.data.vendorFin,
      targetGeneration: cache.data.targetGeneration ?? null,
    });
  } catch (err) {
    const pesan =
      err instanceof SheetsConfigError || err instanceof SheetsAccessError
        ? err.message
        : "Gagal membaca daftar produk & vendor dari Google Sheets.";
    const status = err instanceof SheetsConfigError ? 500 : 502;
    return NextResponse.json({ ok: false, pesan }, { status });
  }
}
