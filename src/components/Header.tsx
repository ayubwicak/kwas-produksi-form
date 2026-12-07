"use client";

import Image from "next/image";

/**
 * Topbar aplikasi: logo KWaS (gambar asli, versi putih), penghitung laporan
 * hari ini, dan chip status koneksi.
 *
 * Latar gelap (#0F172A) dengan teks putih; menempel di atas (sticky) supaya
 * status koneksi selalu terlihat saat halaman digulir. Tidak ada teks judul
 * aplikasi di topbar — hanya logo — supaya tidak pernah terpotong di layar
 * sempit maupun saat skala font sistem membesar. Di ponsel chip sesi memakai
 * label "Sesi:" dan chip status menyusut jadi teks pendek pada layar sempit.
 */
export default function Header({
  status,
  onMuatUlangMaster,
  totalHariIni,
}: {
  status: "memuat" | "terhubung" | "gagal";
  onMuatUlangMaster: () => void;
  /** Jumlah laporan hari ini (semua sheet) untuk chip sesi. */
  totalHariIni: number;
}) {
  const teks =
    status === "terhubung"
      ? "TERHUBUNG"
      : status === "memuat"
        ? "MENGHUBUNGKAN…"
        : "TIDAK TERHUBUNG";

  // Di ponsel chip memakai teks pendek agar muat di satu baris yang sempit.
  const teksPendek =
    status === "terhubung" ? "ONLINE" : status === "memuat" ? "SINKRON" : "TERPUTUS";

  return (
    <header className="topbar">
      <div className="topbar-in">
        <div className="brand">
          <div className="logo-img" aria-hidden>
            <Image
              src="/logo-kwas-putih.png"
              alt=""
              fill
              sizes="180px"
              priority
              style={{ objectFit: "contain", objectPosition: "left center" }}
            />
          </div>

          {/* Nama aplikasi tampil di desktop agar topbar tidak kosong;
              di ponsel disembunyikan supaya chip status tetap lega. */}
          <div className="brand-teks" aria-hidden>
            <span className="brand-nama">KWaS COMMAND</span>
            <span className="brand-sub">Input laporan produksi</span>
          </div>
        </div>

        <div className="topbar-kanan">
          <div className="sesi-chip" title={`${totalHariIni} laporan hari ini`}>
            <span className="sesi-label">Hari ini:</span>
            <span className="sesi-label-pendek">Sesi:</span>
            <span className="sesi-angka">{totalHariIni}</span>
            <span className="sesi-kata"> laporan</span>
            <span className="sesi-kata-pendek" aria-hidden>
              lap.
            </span>
          </div>

          <button
            type="button"
            onClick={onMuatUlangMaster}
            className="status-chip"
            data-status={status}
            aria-label={`Status koneksi: ${teks}. Klik untuk memuat ulang daftar produk & vendor dari Sheets`}
            title="Klik untuk memuat ulang daftar produk & vendor dari Sheets"
          >
            <span aria-hidden className="titik" />
            <span className="status-teks">{teks}</span>
            <span className="status-teks-pendek" aria-hidden>
              {teksPendek}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
