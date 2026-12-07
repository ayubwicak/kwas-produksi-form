/**
 * src/lib/auth.ts — gerbang PIN bersama (server-only).
 *
 * PIN disimpan di env AUTH_PIN. Bila kosong, gerbang dinonaktifkan
 * (mode "tanpa auth untuk tahap awal"). Setelah PIN benar, sebuah cookie
 * httpOnly berisi token turunan HMAC dibuat, sehingga PIN tidak pernah
 * dikirim ulang dan tidak bisa dibaca JavaScript di browser.
 */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const COOKIE_AUTH = "kwas_auth";
const UMUR_DETIK = 60 * 60 * 12; // 12 jam

export function authDiaktifkan(): boolean {
  return (process.env.AUTH_PIN ?? "").trim().length > 0;
}

function tokenSah(): string {
  const pin = (process.env.AUTH_PIN ?? "").trim();
  // Token tidak bergantung pada PIN mentah, hanya pada turunannya.
  return createHmac("sha256", pin).update("kwas-input-session-v1").digest("hex");
}

export function pinBenar(pin: string): boolean {
  const asli = (process.env.AUTH_PIN ?? "").trim();
  if (!asli) return true;
  const a = Buffer.from(pin.trim());
  const b = Buffer.from(asli);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Apakah request saat ini sudah lolos gerbang PIN. */
export function sudahLogin(): boolean {
  if (!authDiaktifkan()) return true;
  const c = cookies().get(COOKIE_AUTH)?.value;
  if (!c) return false;
  const harap = tokenSah();
  if (c.length !== harap.length) return false;
  return timingSafeEqual(Buffer.from(c), Buffer.from(harap));
}

/** Simpan cookie sesi setelah PIN benar. */
export function buatSesi(): void {
  cookies().set({
    name: COOKIE_AUTH,
    value: tokenSah(),
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: UMUR_DETIK,
  });
}

export function hapusSesi(): void {
  cookies().delete(COOKIE_AUTH);
}
