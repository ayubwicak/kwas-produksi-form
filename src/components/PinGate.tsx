"use client";

import { useRouter } from "next/navigation";
import Image from "next/image";
import { useState } from "react";

/**
 * Gerbang PIN bersama (opsional). Bila AUTH_PIN di env kosong, komponen ini
 * tidak dirender sama sekali. PIN tidak disimpan di localStorage — hanya
 * cookie httpOnly dari server.
 *
 * Setelah PIN benar, halaman di-refresh dari server (`router.refresh()`) agar
 * komponen server menilai ulang sesi dan langsung mengirim form laporan.
 */
export default function PinGate({ onSukses }: { onSukses?: () => void }) {
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [salah, setSalah] = useState("");
  const [kirim, setKirim] = useState(false);

  async function masuk(e: React.FormEvent) {
    e.preventDefault();
    if (kirim) return;
    setSalah("");
    setKirim(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      const json = (await res.json()) as { ok?: boolean; pesan?: string };
      if (!res.ok || !json.ok) {
        setSalah(json.pesan ?? "PIN salah. Coba lagi.");
        return;
      }
      // Form laporan dikirim server; refresh membuat gerbang terbuka seketika.
      onSukses?.();
      router.refresh();
    } catch {
      setSalah("Tidak bisa menghubungi server. Periksa koneksi lalu coba lagi.");
    } finally {
      setKirim(false);
    }
  }

  return (
    <div className="app pin-layar">
      <span className="pin-aura pin-aura-satu" aria-hidden />
      <span className="pin-aura pin-aura-dua" aria-hidden />

      <div className="pin-in">
        <form
          onSubmit={masuk}
          className="kartu pin-kartu"
          aria-labelledby="judul-pin"
        >
          <div className="logo-img logo-img-pingate pin-logo" aria-hidden>
            <Image
              src="/logo-kwas.png"
              alt=""
              fill
              sizes="240px"
              priority
              style={{ objectFit: "contain", objectPosition: "left center" }}
            />
          </div>

          <span className="pin-ikon" aria-hidden>
            <IkonKunci />
          </span>

          <h1 id="judul-pin" className="pin-judul">
            Masuk ke <span>KWaS COMMAND</span>
          </h1>
          <p className="pin-teks">
            Masukkan PIN bersama yang diberikan admin pabrik untuk mulai
            mencatat laporan produksi.
          </p>

          <label className="label mt-5" htmlFor="pin">
            PIN
          </label>
          <input
            id="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            className={`kontrol mono text-center text-[length:var(--fs-input)] tracking-widest ${salah ? "kontrol-salah" : ""}`}
            value={pin}
            onChange={(e) => {
              setPin(e.target.value);
              setSalah("");
            }}
            aria-invalid={!!salah}
            aria-describedby={salah ? "pin-err" : undefined}
            autoFocus
            disabled={kirim}
          />

          {salah && (
            <p id="pin-err" className="pesan-salah" role="alert">
              {salah}
            </p>
          )}

          <button type="submit" className="btn btn-utama mt-5 w-full" disabled={kirim || !pin}>
            {kirim ? "Memeriksa…" : "Masuk"}
          </button>
        </form>
      </div>
    </div>
  );
}

function IkonKunci() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="4" y="10" width="16" height="11" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      <path d="M12 14.5v2.5" />
    </svg>
  );
}
