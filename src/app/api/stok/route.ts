/**
 * GET /api/stok?produk=...&warna=...
 *
 * Stok untuk satu produk + warna, dipakai client agar #JUAL bisa menampilkan
 * sisa stok dan menolak lebih awal — bukan baru setelah tombol Simpan ditekan.
 * Server tetap menegakkan aturan yang sama.
 *
 * Mode GAS membaca kolom Packing di DASHBOARD_STOK (angka yang dipakai
 * dashboard); mode lama menghitung dari LOG_Finishing − LOG_Penjualan.
 */
import { NextResponse } from "next/server";
import { SHEETS, opsiField } from "@/config/sheets";
import {
  bacaProduk,
  bacaProdukSesuaiMode,
  bacaStokPackingDashboard,
  hitungStokSiapPacking,
} from "@/lib/google";
import { gasAktif } from "@/lib/gas";
import { sudahLogin } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!sudahLogin()) {
    return NextResponse.json(
      { ok: false, pesan: "Sesi berakhir. Masukkan PIN kembali." },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  const produk = (url.searchParams.get("produk") ?? "").trim();
  const warna = (url.searchParams.get("warna") ?? "").trim();

  if (!produk || !warna) {
    return NextResponse.json(
      { ok: false, pesan: "Parameter produk dan warna wajib diisi." },
      { status: 400 }
    );
  }

  const fieldWarna = SHEETS.JUAL.fields.find((f) => f.key === "warna");
  if (!fieldWarna || !opsiField(fieldWarna, {}).includes(warna)) {
    return NextResponse.json(
      { ok: false, pesan: `Warna "${warna}" tidak dikenal.` },
      { status: 400 }
    );
  }

  try {
    if (gasAktif()) {
      const daftar = await bacaProdukSesuaiMode();
      const sku = daftar.find((p) => p.nama === produk)?.sku ?? "";
      if (!sku) {
        return NextResponse.json({
          ok: true,
          jumlah: 0,
          adaBarisTanpaWarna: false,
        });
      }
      const stok = await bacaStokPackingDashboard(sku, warna);
      return NextResponse.json({
        ok: true,
        jumlah: stok.jumlah,
        adaBarisTanpaWarna: false,
      });
    }

    const daftar = await bacaProduk();
    const sku = daftar.find((p) => p.nama === produk)?.sku ?? "";
    const stok = await hitungStokSiapPacking(produk, warna, sku);
    return NextResponse.json({ ok: true, ...stok });
  } catch {
    // Stok hanya bantuan UI; kegagalan di sini tidak boleh memblokir form.
    return NextResponse.json(
      { ok: false, pesan: "Stok tidak dapat dibaca saat ini." },
      { status: 502 }
    );
  }
}
