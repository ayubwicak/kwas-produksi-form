/**
 * src/lib/gas.ts
 * ---------------------------------------------------------------------------
 * Klien Google Apps Script (GAS) milik dashboard smart-chatops-supplychain.
 *
 * Dashboard itu TIDAK menghitung saldo dari LOG_*. Saldo WIP dimutasi
 * langsung ke sel DASHBOARD_STOK oleh GAS. Karena itu, bila aplikasi ini
 * berjalan berdampingan dengan bot WhatsApp, laporan HARUS dikirim lewat GAS
 * — bukan ditulis langsung ke LOG_*.
 *
 * Ada dua transport:
 *  - CHATOPS_RELAY_URL terisi → kirim ke relay REST smart-chatops
 *    (POST /api/kwas/relay). Disarankan: satu-satunya gateway ke GAS,
 *    dashboard langsung ter-update lewat SSE.
 *  - GAS_WEBHOOK_URL terisi  → kirim langsung ke Google Apps Script.
 *
 * Modul ini server-only: URL webhook tidak boleh ikut ke bundle browser.
 */
import "server-only";
import { arahInt, type SheetDef } from "@/config/sheets";

/* ========================================================================== *
 * Error
 * ========================================================================== */

export class GasConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GasConfigError";
  }
}

export class GasError extends Error {
  constructor(
    message: string,
    readonly code: string = "GAS_ERROR",
    readonly status: number = 502
  ) {
    super(message);
    this.name = "GasError";
  }
}

/* ========================================================================== *
 * Konfigurasi
 * ========================================================================== */

/**
 * Basis URL server smart-chatops. Bisa diisi langsung lewat CHATOPS_BASE_URL,
 * atau diturunkan dari CHATOPS_RELAY_URL (harus berakhir /api/kwas/relay).
 */
export function chatopsBaseUrl(): string {
  const base = (process.env.CHATOPS_BASE_URL ?? "").trim();
  if (base) return base.replace(/\/+$/, "");
  const relay = (process.env.CHATOPS_RELAY_URL ?? "").trim();
  if (!relay) return "";
  return relay.replace(/\/api\/kwas\/relay\/?$/i, "").replace(/\/+$/, "");
}

/** URL relay tulis. CHATOPS_RELAY_URL eksplisit diprioritaskan. */
export function relayUrl(): string {
  const eksplisit = (process.env.CHATOPS_RELAY_URL ?? "").trim();
  if (eksplisit) return eksplisit;
  const base = chatopsBaseUrl();
  return base ? `${base}/api/kwas/relay` : "";
}

/** Apakah laporan dikirim lewat relay REST smart-chatops (bukan langsung ke GAS). */
export function relayAktif(): boolean {
  return relayUrl().length > 0;
}

/**
 * Apakah mode dashboard aktif. Benar bila relay REST atau GAS langsung
 * dikonfigurasi. Di mode ini laporan WAJIB lewat dashboard/GAS — bukan
 * append langsung ke LOG_*.
 */
export function gasAktif(): boolean {
  return relayAktif() || (process.env.GAS_WEBHOOK_URL ?? "").trim().length > 0;
}

function gasUrl(): string {
  const url = (process.env.GAS_WEBHOOK_URL ?? "").trim();
  if (!url) {
    throw new GasConfigError(
      "GAS_WEBHOOK_URL belum diisi. Isi dengan URL Web App /exec dari dashboard smart-chatops-supplychain, " +
        "atau pakai relay lewat CHATOPS_RELAY_URL."
    );
  }
  return url;
}

/**
 * Kode error GAS → status HTTP aplikasi ini.
 * Kesalahan bisnis (stok kurang, produk tidak ada) = 422 supaya operator
 * bisa memperbaiki isian; gangguan sistem = 502.
 */
const STATUS_GAGAL: Record<string, number> = {
  INVALID_PAYLOAD: 422,
  INVALID_ACTION: 422,
  INVALID_STAGE: 422,
  PRODUCT_NOT_FOUND: 422,
  VENDOR_NOT_FOUND: 422,
  INSUFFICIENT_STOCK: 422,
  EXCESSIVE_RETURN: 422,
  NEGATIVE_QUANTITY: 422,
  UNSUPPORTED_BACKWARD: 422,
  IDEMPOTENCY_CONFLICT: 502,
  TARGET_CHANGED: 409,
  PENDING_UNKNOWN: 503,
  UNAUTHORIZED: 502,
  FORBIDDEN: 502,
  LEDGER_NOT_FOUND: 502,
  LOCK_TIMEOUT: 502,
  SYSTEM_ERROR: 502,
  SHEET_NOT_FOUND: 502,
  COLUMN_NOT_FOUND: 502,
  INVALID_RESPONSE: 502,
  TIMEOUT: 502,
  NETWORK: 502,
};

/* ========================================================================== *
 * Panggilan webhook
 * ========================================================================== */

export interface HasilGas {
  /** Nomor transaksi yang dipakai GAS (juga ditulis ke kolom No Transaksi). */
  noTransaksi: string;
  pesan: string;
  /** Payload balasan GAS apa adanya (mis. sourceRemaining, targetCurrent). */
  detail: Record<string, unknown>;
}

/**
 * Kirim satu action ke dashboard.
 *
 * Transport dipilih dari env:
 *  - CHATOPS_RELAY_URL → relay REST smart-chatops (JSON + X-Kwas-Token).
 *  - GAS_WEBHOOK_URL   → langsung ke GAS. Content-Type sengaja `text/plain`
 *    mengikuti pemanggil yang sudah ada (bot WhatsApp + web-server
 *    smart-chatops) — Apps Script membaca `e.postData.contents`.
 */
export async function panggilGas(
  action: string,
  data: Record<string, unknown>
): Promise<HasilGas> {
  const relay = relayUrl();
  const url = relay || gasUrl();
  const label = relay ? "relay smart-chatops-supplychain" : "Google Apps Script";

  // Relay memakai JSON (Express mem-parse application/json); GAS membaca
  // e.postData.contents sehingga text/plain dipakai seperti pemanggil lama.
  const headers: Record<string, string> = {
    "Content-Type": relay ? "application/json" : "text/plain;charset=utf-8",
  };
  let auth: { keyId: string; token: string } | undefined;
  if (relay) {
    const token = (process.env.CHATOPS_TOKEN ?? "").trim();
    if (!token) {
      throw new GasConfigError(
        "CHATOPS_TOKEN belum diisi. Isi dengan token yang sama dengan KWAS_API_TOKEN di smart-chatops-supplychain."
      );
    }
    headers["X-Kwas-Token"] = token;
  } else {
    const keyId = (process.env.GAS_AUTH_KEY_ID ?? "").trim();
    const token = (process.env.GAS_AUTH_TOKEN ?? "").trim();
    if (keyId !== "form" || token.length < 32) {
      throw new GasConfigError("GAS_AUTH_KEY_ID harus form dan GAS_AUTH_TOKEN minimal 32 karakter untuk GAS langsung.");
    }
    auth = { keyId, token };
  }

  const batasMs = Number(process.env.GAS_TIMEOUT_MS) || 30_000;
  const kontrol = new AbortController();
  const timer = setTimeout(() => kontrol.abort(), batasMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(relay ? { action, data } : { auth, action, data }),
      redirect: "follow",
      cache: "no-store",
      signal: kontrol.signal,
    });

    const teks = await res.text();
    let json: {
      status?: string;
      code?: string;
      message?: string;
      noTransaksi?: string;
    } & Record<string, unknown>;

    try {
      json = JSON.parse(teks);
    } catch {
      throw new GasError(
        `${label} mengembalikan respons bukan JSON (HTTP ${res.status}).`,
        "INVALID_RESPONSE",
        502
      );
    }

    if (json.status !== "success") {
      const upstreamCode = String(json.code ?? "GAS_ERROR");
      const kode = Object.prototype.hasOwnProperty.call(STATUS_GAGAL, upstreamCode)
        ? upstreamCode
        : "GAS_ERROR";
      let pesan = String(json.message ?? `${label} menolak permintaan.`);
      for (const secret of [auth?.token, process.env.GAS_AUTH_TOKEN, process.env.CHATOPS_TOKEN]) {
        if (secret) pesan = pesan.split(secret).join("[REDACTED]");
      }
      pesan = pesan.replace(/https?:\/\/\S+/gi, "[REDACTED]");
      throw new GasError(
        pesan,
        kode,
        STATUS_GAGAL[kode] ?? 502
      );
    }

    return {
      noTransaksi: String(json.noTransaksi ?? data.noTransaksi ?? ""),
      pesan: String(json.message ?? ""),
      detail: json,
    };
  } catch (err) {
    if (err instanceof GasError) throw err;
    if ((err as Error)?.name === "AbortError") {
      throw new GasError(
        `${label} tidak merespons dalam ${batasMs} ms. Coba lagi.`,
        "TIMEOUT",
        502
      );
    }
    throw new GasError(
      `Gagal menghubungi ${label}.`,
      "NETWORK",
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

/* ========================================================================== *
 * Pemetaan laporan → action GAS
 * ========================================================================== */

/** Nama tahap aplikasi → kunci tahap yang dikenal GAS. */
const TAHAP_GAS: Record<string, string> = {
  Sanding: "SANDING",
  PreFinishing: "PREFINISHING",
  Finishing: "FINISHING",
  SiapPacking: "SIAPPACKING",
  Packing: "PACKING",
};

export function tahapGas(tahap: unknown): string {
  const s = String(tahap ?? "").trim();
  return TAHAP_GAS[s] ?? s.toUpperCase();
}

/**
 * Nomor transaksi deterministik dari idempotency key.
 * Dipakai juga untuk mendeteksi klik ganda: sebelum mengirim, aplikasi
 * memeriksa apakah No Transaksi ini sudah ada di LOG_*.
 */
export function noTransaksiGas(def: SheetDef, idempotencyKey: string): string {
  return `${def.prefixId}-${idempotencyKey}`;
}

/**
 * Worksheet log yang dipakai GAS. GAS menulis reject ke `LOG_REJECT`
 * (huruf besar), sedangkan config lama memakai `LOG_Reject`.
 */
export function worksheetGas(def: SheetDef): string {
  return def.key === "REJECT" ? "LOG_REJECT" : def.worksheet;
}

/**
 * Apakah laporan ini bisa dikirim ke GAS.
 *
 * Dashboard hanya mengenal alur MAJU (Sanding → PreFinishing → Finishing →
 * SiapPacking → Packing). Arah "Mundur" tidak punya padanan di GAS; menerima
 * lalu mengirimnya sebagai LOG_INTERNAL akan ditolak dengan INVALID_STAGE.
 * Lebih baik ditolak di sini dengan pesan yang bisa ditindaklanjuti.
 */
export function alasanTidakDidukungGas(
  def: SheetDef,
  data: Record<string, unknown>
): string | null {
  if (def.key === "INT" && arahInt(data) === "Mundur") {
    return (
      "Arah Mundur belum didukung dashboard smart-chatops-supplychain. " +
      "Dashboard hanya memproses alur maju; untuk mengoreksi transaksi yang salah, " +
      "gunakan tombol rollback di dashboard / bot WhatsApp."
    );
  }
  return null;
}

export interface MetaGas {
  noTransaksi: string;
  sku: string;
  namaProduk: string;
  pic: string;
  expectedTargetGeneration?: string;
}

export interface PermintaanGas {
  action: string;
  data: Record<string, unknown>;
}

/** Susun payload GAS untuk satu laporan yang sudah tervalidasi. */
export function payloadGas(
  def: SheetDef,
  data: Record<string, unknown>,
  meta: MetaGas
): PermintaanGas {
  const dasar = {
    noTransaksi: meta.noTransaksi,
    kodeRawBody: meta.sku,
    namaProduk: meta.namaProduk,
    pic: meta.pic,
    ...(meta.expectedTargetGeneration === undefined ? {} : { expectedTargetGeneration: meta.expectedTargetGeneration }),
  };

  switch (def.key) {
    case "INT": {
      const alasan = String(data.alasan ?? "").trim();
      const catatan = String(data.catatan ?? "").trim();
      return {
        action: "LOG_INTERNAL",
        data: {
          ...dasar,
          dariStage: tahapGas(data.dari),
          keStage: tahapGas(data.ke),
          qty: Number(data.jumlah),
          finishingCategory: String(data.warna ?? ""),
          keterangan: [alasan ? `Mundur: ${alasan}` : "", catatan]
            .filter(Boolean)
            .join(" · "),
        },
      };
    }

    case "PRE":
      return {
        action: "LOG_PRE_FINISHING",
        data: {
          ...dasar,
          vendor: String(data.vendor ?? ""),
          aksi: String(data.aksi ?? "").toUpperCase(),
          qty: Number(data.jumlah),
          // Kosong untuk Mampir/Lanjut: GAS hanya mewajibkannya untuk
          // Terima/Kirim.
          sumberBahan: String(data.bahan ?? "").toUpperCase(),
          keterangan: String(data.catatan ?? ""),
        },
      };

    case "FIN": {
      const aksi = String(data.aksi ?? "").toUpperCase();
      const asal = aksi === "KIRIM" ? tahapGas(data.asal) : "";
      return {
        action: "LOG_FINISHING",
        data: {
          ...dasar,
          vendor: String(data.vendor ?? ""),
          aksi,
          qty: Number(data.jumlah),
          // GAS memakai sourceStage/sumberBahan/material untuk menentukan
          // kolom asal saat Kirim. Saat Terima asal tidak relevan.
          sourceStage: asal,
          sumberBahan: asal,
          material: asal || "-",
          finishingCategory: String(data.warna ?? ""),
          keterangan: String(data.catatan ?? ""),
        },
      };
    }

    case "REJECT":
      return {
        action: "LOG_REJECT",
        data: {
          ...dasar,
          vendor: String(data.vendor ?? ""),
          aksi: String(data.aksi ?? "").toUpperCase(),
          qty: Number(data.jumlah),
          alasan: String(data.alasan ?? ""),
          keterangan: String(data.alasan ?? ""),
        },
      };

    case "JUAL": {
      const invoice = String(data.invoice ?? "").trim();
      const catatan = String(data.catatan ?? "").trim();
      const warna = String(data.warna ?? "").trim();
      return {
        action: "LOG_PENJUALAN",
        data: {
          ...dasar,
          buyer: String(data.buyer ?? ""),
          finishingCategory: warna,
          qty: Number(data.jumlah),
          // Warna tidak punya kolom sendiri di LOG_Penjualan; simpan sebagai
          // tag agar riwayat bisa menampilkannya (format sama dengan GAS).
          keterangan: [
            warna ? `[Warna ${warna}]` : "",
            invoice ? `Invoice: ${invoice}` : "",
            catatan,
          ]
            .filter(Boolean)
            .join(" · "),
        },
      };
    }
  }

  // Semua SheetKey valid sudah ditangani di atas; ini hanya jaring pengaman
  // bila suatu saat ada sheet baru yang belum dipetakan ke payload GAS.
  throw new GasError(
    `Jenis laporan "${def.key}" belum dipetakan ke Google Apps Script.`,
    "INVALID_ACTION",
    422
  );
}

/** Kirim satu laporan tervalidasi ke GAS. */
export async function kirimLaporanGas(
  def: SheetDef,
  data: Record<string, unknown>,
  meta: MetaGas
): Promise<HasilGas> {
  const alasan = alasanTidakDidukungGas(def, data);
  if (alasan) throw new GasError(alasan, "UNSUPPORTED_BACKWARD", 422);

  const { action, data: isi } = payloadGas(def, data, meta);
  return panggilGas(action, isi);
}
