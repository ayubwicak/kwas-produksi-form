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
    <div className="app bg-[var(--bg)]">
      <div className="flex flex-1 items-center justify-center px-4 py-10">
        <form
          onSubmit={masuk}
          className="kartu kartu-form w-full max-w-sm p-6 sm:p-7"
          aria-labelledby="judul-pin"
        >
          <div className="logo-img logo-img-pingate mb-6" aria-hidden>
            <Image
              src="/logo-kwas.png"
              alt=""
              fill
              sizes="240px"
              priority
              style={{ objectFit: "contain", objectPosition: "left center" }}
            />
          </div>

          <h2 id="judul-pin" className="text-[18px] font-extrabold tracking-tight">
            Masuk ke <span className="text-[var(--cl)]">KWaS COMMAND</span>
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed" style={{ color: "var(--mu)" }}>
            Masukkan PIN bersama yang diberikan admin pabrik.
          </p>

          <label className="label mt-5" htmlFor="pin">
            PIN
          </label>
          <input
            id="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            className={`kontrol mono text-center text-lg tracking-widest ${salah ? "kontrol-salah" : ""}`}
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
