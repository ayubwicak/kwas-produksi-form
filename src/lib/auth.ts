/**
 * src/lib/auth.ts — gerbang PIN bersama (server-only).
 *
 * Sandi disimpan di env AUTH_PIN. Di produksi, sandi wajib dikonfigurasi;
 * tanpa sandi, akses ditolak. Cookie httpOnly berisi token HMAC bertimestamp,
 * sehingga sandi tidak dikirim ulang dan masa sesi diperiksa server.
 */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const COOKIE_AUTH = "kwas_auth";
const UMUR_DETIK = 60 * 60 * 12; // 12 jam

export function authDiaktifkan(): boolean {
  return process.env.NODE_ENV === "production" || (process.env.AUTH_PIN ?? "").trim().length > 0;
}

/** Kunci sesi terpisah dari sandi operator agar cookie tidak menjadi tebakan sandi offline. */
function kunciSesi(): string {
  const rahasia = (process.env.AUTH_SESSION_SECRET ?? "").trim();
  if (process.env.NODE_ENV === "production") return rahasia.length >= 32 ? rahasia : "";
  return rahasia || (process.env.AUTH_PIN ?? "").trim();
}

function tokenSah(dibuat: number): string {
  const sandi = (process.env.AUTH_PIN ?? "").trim();
  const tanda = createHmac("sha256", kunciSesi())
    .update(`kwas-input-session-v3:${dibuat}:${sandi}`)
    .digest("hex");
  return `${dibuat}.${tanda}`;
}

export function pinBenar(pin: string): boolean {
  const asli = (process.env.AUTH_PIN ?? "").trim();
  if (!asli || !kunciSesi()) return false;
  const a = Buffer.from(pin.trim());
  const b = Buffer.from(asli);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Apakah request saat ini sudah lolos gerbang PIN. */
export async function sudahLogin(): Promise<boolean> {
  if (!authDiaktifkan()) return true;
  if (!(process.env.AUTH_PIN ?? "").trim() || !kunciSesi()) return false;
  const c = (await cookies()).get(COOKIE_AUTH)?.value;
  if (!c) return false;
  const cocok = /^(\d{1,12})\.([a-f0-9]{64})$/.exec(c);
  if (!cocok) return false;
  const dibuat = Number(cocok[1]);
  const sekarang = Math.floor(Date.now() / 1000);
  if (dibuat > sekarang || sekarang - dibuat >= UMUR_DETIK) return false;
  const harap = tokenSah(dibuat);
  if (c.length !== harap.length) return false;
  return timingSafeEqual(Buffer.from(c), Buffer.from(harap));
}

/** Simpan cookie sesi setelah PIN benar. */
export async function buatSesi(): Promise<void> {
  (await cookies()).set({
    name: COOKIE_AUTH,
    value: tokenSah(Math.floor(Date.now() / 1000)),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: UMUR_DETIK,
  });
}

export async function hapusSesi(): Promise<void> {
  (await cookies()).delete(COOKIE_AUTH);
}
