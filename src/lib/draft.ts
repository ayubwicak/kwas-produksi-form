/**
 * src/lib/draft.ts — batas waktu draft form.
 *
 * Isian yang belum disimpan dianggap draft. Bila operator tidak menyentuh
 * form selama `DURASI_DRAFT_MS`, draft dikosongkan otomatis supaya laporan
 * lama tidak ikut tersimpan dengan data yang sudah tidak relevan.
 *
 * Modul ini murni (tanpa DOM) agar bisa diuji langsung dengan Vitest.
 */

/** Draft kedaluwarsa setelah 5 menit tanpa perubahan. */
export const DURASI_DRAFT_MS = 5 * 60 * 1000;

/** Sisa waktu draft dalam milidetik (tidak pernah negatif). */
export function sisaDraftMs(terakhirAktivitas: number, sekarang: number): number {
  const berlalu = Math.max(0, sekarang - terakhirAktivitas);
  return Math.max(0, DURASI_DRAFT_MS - berlalu);
}

/** Apakah draft sudah melewati batas waktu. */
export function draftKedaluwarsa(
  terakhirAktivitas: number,
  sekarang: number
): boolean {
  return sisaDraftMs(terakhirAktivitas, sekarang) === 0;
}

/**
 * Format sisa waktu menjadi `m:ss` untuk chip hitung mundur.
 * Dibulatkan ke atas agar "0:01" masih tampil sampai benar-benar habis.
 */
export function formatSisa(ms: number): string {
  const totalDetik = Math.ceil(Math.max(0, ms) / 1000);
  const menit = Math.floor(totalDetik / 60);
  const detik = totalDetik % 60;
  return `${menit}:${String(detik).padStart(2, "0")}`;
}
