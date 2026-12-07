"use client";

import type { SheetDef } from "@/config/sheets";
import type { RiwayatBaris } from "@/lib/google";

interface Props {
  def: SheetDef;
  items: RiwayatBaris[];
  memuat: boolean;
  error?: string;
  onMuatUlang: () => void;
}

/**
 * Tabel riwayat per sheet (8 baris terakhir).
 * Desktop memakai tabel; di ponsel tabel diganti daftar kartu ringkas agar
 * tidak perlu geser horizontal.
 */
export default function HistoryTable({ def, items, memuat, error, onMuatUlang }: Props) {
  return (
    <section className="kartu mt-4 overflow-hidden">
      <header className="riwayat-kepala">
        <h2 className="riwayat-judul">
          Riwayat
          <span className="font-semibold" style={{ color: "var(--pk)" }}>
            · {def.judul}
          </span>
        </h2>

        <div className="riwayat-alat">
          <span className="riwayat-jumlah">
            {memuat ? "Menyegarkan…" : `${items.length} baris`}
          </span>
          <button
            type="button"
            onClick={onMuatUlang}
            disabled={memuat}
            className="btn-halus"
          >
            <IkonMuatUlang />
            Muat ulang
          </button>
        </div>
      </header>

      {error ? (
        <div className="riwayat-kosong pt-2">
          <div className="peringatan" role="alert">
            <p className="peringatan-judul">Riwayat gagal dimuat</p>
            <p className="peringatan-teks">{error}</p>
            <button type="button" onClick={onMuatUlang} className="btn btn-kedua mt-3">
              Coba lagi
            </button>
          </div>
        </div>
      ) : memuat && items.length === 0 ? (
        <KerangkaTabel />
      ) : items.length === 0 ? (
        <div className="riwayat-kosong">
          <div className="riwayat-kosong-kotak">
            <span className="riwayat-kosong-ikon" aria-hidden>
              <IkonRiwayat />
            </span>
            <div>
              <p className="riwayat-kosong-judul">Belum ada laporan</p>
              <p className="riwayat-kosong-teks">
                Isi formulir di atas, lalu tekan <b>Simpan laporan</b>.
              </p>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Desktop: tabel. Ponsel: daftar kartu ringkas (lihat di bawah). */}
          <div className="riwayat-tabel table-scroll">
            <table className="tabel">
              <thead>
                <tr>
                  <th>Jam</th>
                  {def.ringkasan.map((k) => (
                    <th key={k}>{labelKolom(def, k)}</th>
                  ))}
                  <th>PIC</th>
                  <th>ID</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={`${it.id}-${i}`}>
                    <td className="mono" style={{ color: "var(--pk)" }}>
                      {it.waktu || "—"}
                    </td>
                    {def.ringkasan.map((k) => (
                      <td key={k} className={k === "jumlah" ? "mono font-semibold" : ""}>
                        {it.ringkasan[labelKolom(def, k)] || "—"}
                      </td>
                    ))}
                    <td style={{ color: "var(--mu)" }}>{it.pic || "—"}</td>
                    <td className="mono" style={{ color: "var(--cl)" }}>
                      {it.id || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="riwayat-daftar">
            {items.map((it, i) => (
              <li key={`m-${it.id}-${i}`} className="riwayat-item">
                <div className="riwayat-atas">
                  <span
                    className="mono text-[length:var(--fs-bantuan)]"
                    style={{ color: "var(--pk)" }}
                  >
                    {it.waktu || "—"}
                  </span>
                  <span
                    className="mono text-[length:var(--fs-mono)]"
                    style={{ color: "var(--cl)" }}
                  >
                    {it.id || "—"}
                  </span>
                </div>
                <div className="riwayat-isi">
                  {def.ringkasan.map((k) => {
                    const v = it.ringkasan[labelKolom(def, k)];
                    if (!v) return null;
                    return (
                      <span
                        key={k}
                        className="riwayat-pasangan"
                        data-panjang={v.length > 14 ? "true" : undefined}
                      >
                        <span className="riwayat-label">{labelKolom(def, k)}</span>
                        <span className={k === "jumlah" ? "mono font-semibold" : undefined}>
                          {v}
                        </span>
                      </span>
                    );
                  })}
                  {it.pic && (
                    <span className="riwayat-pasangan">
                      <span className="riwayat-label">PIC</span>
                      <span>{it.pic}</span>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function labelKolom(def: SheetDef, key: string): string {
  return def.fields.find((f) => f.key === key)?.label ?? key;
}

function KerangkaTabel() {
  return (
    <div className="riwayat-kosong space-y-2 pt-1" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="h-9 animate-pulse rounded-lg"
          style={{ background: "var(--seg)", opacity: 1 - i * 0.18 }}
        />
      ))}
    </div>
  );
}

function IkonRiwayat() {
  return (
    <svg
      width={22}
      height={22}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

function IkonMuatUlang() {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 12a9 9 0 1 1-2.6-6.4" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}
