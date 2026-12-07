/**
 * Halaman utama — komponen server.
 *
 * Gerbang PIN diperiksa di server SEBELUM HTML dikirim, jadi:
 *  - bila PIN tidak diaktifkan atau sesi sudah valid → form langsung tampil
 *    tanpa pernah menampilkan layar "Memuat…";
 *  - bila belum login → yang dikirim hanya form PIN, bukan form laporan.
 *
 * Tidak ada fetch `/api/auth` dari browser, sehingga tidak ada waterfall
 * "ambil status login dulu, baru render".
 */
import { authDiaktifkan, sudahLogin } from "@/lib/auth";
import Aplikasi from "@/components/Aplikasi";
import PinGate from "@/components/PinGate";

export const dynamic = "force-dynamic";

export default async function Page() {
  if (authDiaktifkan() && !(await sudahLogin())) {
    return <PinGate />;
  }

  return <Aplikasi />;
}
