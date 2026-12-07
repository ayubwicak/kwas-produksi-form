"use client";

import { useEffect } from "react";

export type ToastJenis = "sukses" | "gagal" | "info";

export interface ToastData {
  id: number;
  jenis: ToastJenis;
  pesan: string;
}

/**
 * Toast ringkas di atas-tengah (mengikuti desain). `aria-live="polite"` agar
 * pembaca layar mengumumkan "Laporan tersimpan" tanpa merebut fokus.
 *
 * Komponen selalu dirender (tidak di-unmount) supaya transisi opacity bisa
 * berjalan; saat tidak ada pesan, elemen disembunyikan dari pembaca layar.
 */
export default function Toast({
  toast,
  onTutup,
}: {
  toast: ToastData | null;
  onTutup: () => void;
}) {
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(onTutup, toast.jenis === "gagal" ? 6000 : 3200);
    return () => window.clearTimeout(t);
  }, [toast, onTutup]);

  const tampil = toast !== null;

  return (
    <div
      className="toast"
      data-tampil={tampil}
      data-jenis={toast?.jenis ?? "info"}
      role={toast?.jenis === "gagal" ? "alert" : "status"}
      aria-live={toast?.jenis === "gagal" ? "assertive" : "polite"}
      aria-atomic="true"
      aria-hidden={!tampil}
    >
      {tampil && (
        <>
          <span className="toast-ikon" aria-hidden>
            {toast.jenis === "sukses" ? <IkonCentang /> : <IkonInfo />}
          </span>
          <p className="min-w-0 flex-1 font-semibold">{toast.pesan}</p>
          <button
            type="button"
            onClick={onTutup}
            className="ml-1 shrink-0 rounded p-1 opacity-70 hover:opacity-100"
            aria-label="Tutup notifikasi"
          >
            <IkonSilang />
          </button>
        </>
      )}
    </div>
  );
}

const s = {
  width: 13,
  height: 13,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function IkonCentang() {
  return (
    <svg {...s} aria-hidden>
      <path d="m20 6-11 11-5-5" />
    </svg>
  );
}

function IkonInfo() {
  return (
    <svg {...s} aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.01" />
    </svg>
  );
}

function IkonSilang() {
  return (
    <svg {...s} width={12} height={12} aria-hidden>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
