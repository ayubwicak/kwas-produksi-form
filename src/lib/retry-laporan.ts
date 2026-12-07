import { TAB_ORDER, type SheetKey } from "@/config/sheets";

export interface TransaksiTertunda {
  sheet: SheetKey;
  nilai: Record<string, string>;
  body: string;
  terkirim?: boolean;
}

const KUNCI_TRANSAKSI = "kwas-input:transaksi-tertunda";

/** Semua perubahan transaksi diserialkan oleh Web Locks antar tab. */
export function bacaTransaksi(storage: Storage): TransaksiTertunda | null {
  const mentah = storage.getItem(KUNCI_TRANSAKSI);
  if (mentah === null) return null;
  const transaksi = JSON.parse(mentah) as TransaksiTertunda;
  const body = JSON.parse(transaksi.body) as Record<string, unknown>;
  if (
    !TAB_ORDER.includes(transaksi.sheet) ||
    !transaksi.nilai || typeof transaksi.nilai !== "object" || Array.isArray(transaksi.nilai) ||
    Object.values(transaksi.nilai).some((v) => typeof v !== "string") ||
    body.sheet !== transaksi.sheet || typeof body.idempotencyKey !== "string" ||
    !body.idempotencyKey || !body.data || typeof body.data !== "object"
  ) throw new Error("Transaksi tersimpan tidak dapat dibaca.");
  return transaksi;
}

async function denganKunci<T>(aksi: () => T | Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) {
    throw new Error("Koordinasi antar tab tidak tersedia. Gunakan browser yang mendukung Web Locks.");
  }
  return await navigator.locks.request(KUNCI_TRANSAKSI, aksi);
}

function samaTransaksi(a: TransaksiTertunda, b: TransaksiTertunda): boolean {
  return a.sheet === b.sheet && a.body === b.body && JSON.stringify(a.nilai) === JSON.stringify(b.nilai);
}

export function siapkanTransaksi(storage: Storage, transaksi: TransaksiTertunda): Promise<void> {
  return denganKunci(() => {
    if (bacaTransaksi(storage)) throw new Error("Masih ada transaksi tertunda. Muat ulang untuk memulihkannya.");
    const mentah = JSON.stringify(transaksi);
    storage.setItem(KUNCI_TRANSAKSI, mentah);
    if (storage.getItem(KUNCI_TRANSAKSI) !== mentah) throw new Error("Transaksi tidak tersimpan di perangkat.");
  });
}

export async function kirimTransaksi(
  storage: Storage,
  transaksi: TransaksiTertunda,
  pernahTidakPasti: boolean,
  kirim: typeof fetch = fetch
): Promise<{ status: "sukses" | "ditolak" | "tidak-pasti"; statusHttp: number; json: { ok?: boolean; duplikat?: boolean; pesan?: string; kode?: string; errors?: Record<string, string> } }> {
  return denganKunci(async () => {
    const tersimpan = bacaTransaksi(storage);
    if (!tersimpan || !samaTransaksi(tersimpan, transaksi)) {
      throw new Error("Transaksi di perangkat berubah atau tidak tersedia.");
    }
    const sudahTidakPasti = pernahTidakPasti || tersimpan.terkirim === true;
    const ditandai = JSON.stringify({ ...tersimpan, terkirim: true });
    storage.setItem(KUNCI_TRANSAKSI, ditandai);
    if (storage.getItem(KUNCI_TRANSAKSI) !== ditandai) throw new Error("Transaksi tidak tersimpan di perangkat.");
    const res = await kirim("/api/laporan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: transaksi.body,
    });
    const json = await res.json().catch(() => ({})) as { ok?: boolean; duplikat?: boolean; pesan?: string; kode?: string; errors?: Record<string, string> };
    if ((res.ok && json.ok) || (!sudahTidakPasti && res.status >= 400 && res.status < 500 && res.status !== 408)) {
      if (storage.getItem(KUNCI_TRANSAKSI) !== ditandai) throw new Error("Transaksi di perangkat berubah; tidak dihapus.");
      storage.removeItem(KUNCI_TRANSAKSI);
      if (storage.getItem(KUNCI_TRANSAKSI) !== null) throw new Error("Transaksi belum dapat dihapus dari perangkat.");
      return { status: res.ok && json.ok ? "sukses" : "ditolak", statusHttp: res.status, json };
    }
    return { status: "tidak-pasti", statusHttp: res.status, json };
  });
}
