/**
 * src/lib/google.ts
 * ---------------------------------------------------------------------------
 * Klien Google Sheets untuk sisi server SAJA.
 *
 * ⚠️ Modul ini mengimpor `server-only`, sehingga build akan GAGAL jika
 * tidak sengaja diimpor dari komponen client. Kunci service account tidak
 * pernah ikut ke bundle browser.
 */
import "server-only";
import { google, type sheets_v4 } from "googleapis";
import {
  SHEETS,
  getSheetDef,
  indeksKolom,
  type DaftarVendor,
  type SheetDef,
  type SheetKey,
} from "@/config/sheets";
import { chatopsBaseUrl, gasAktif, panggilGas, relayAktif } from "@/lib/gas";
import { AsyncLocalStorage } from "node:async_hooks";

const generasiBaca = new AsyncLocalStorage<{ value?: string }>();
const pesanGenerasi = "Target spreadsheet berubah atau tidak diketahui. Muat ulang halaman sebelum melanjutkan.";

function catatGenerasi(value: unknown): void {
  if (typeof value !== "string" || !value) throw new SheetsAccessError(pesanGenerasi);
  const konteks = generasiBaca.getStore();
  if (konteks) {
    if (konteks.value !== undefined && konteks.value !== value) throw new SheetsAccessError(pesanGenerasi);
    konteks.value = value;
  }
}

export async function denganGenerasi<T>(fn: () => Promise<T>): Promise<{ data: T; targetGeneration?: string }> {
  if (!gasAktif()) return { data: await fn() };
  const konteks: { value?: string } = {};
  const data = await generasiBaca.run(konteks, fn);
  if (konteks.value === undefined) throw new SheetsAccessError(pesanGenerasi);
  return { data, targetGeneration: konteks.value };
}

/* ========================================================================== *
 * Konfigurasi & klien
 * ========================================================================== */

export class SheetsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetsConfigError";
  }
}

export class SheetsAccessError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SheetsAccessError";
  }
}

interface SheetsEnv {
  email: string;
  privateKey: string;
  sheetId: string;
}

function bacaEnv(): SheetsEnv {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  // Private key di .env sering tersimpan dengan "\n" literal.
  const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  const sheetId = process.env.SHEET_ID?.trim();

  const kurang: string[] = [];
  if (!email) kurang.push("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  if (!privateKey) kurang.push("GOOGLE_PRIVATE_KEY");
  if (!sheetId) kurang.push("SHEET_ID");

  if (kurang.length > 0) {
    throw new SheetsConfigError(
      `Variabel lingkungan belum lengkap: ${kurang.join(", ")}. Salin .env.example ke .env lalu isi nilainya.`
    );
  }

  return { email: email!, privateKey: privateKey!, sheetId: sheetId! };
}

let cached: sheets_v4.Sheets | null = null;

export function getSheetsClient(): sheets_v4.Sheets {
  if (cached) return cached;
  const env = bacaEnv();
  const auth = new google.auth.JWT({
    email: env.email,
    key: env.privateKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  cached = google.sheets({ version: "v4", auth });
  return cached;
}

export function getSheetId(): string {
  return bacaEnv().sheetId;
}

/** Jumlah kolom A1 (mis. 0 → "A", 26 → "AA"). */
export function kolomA1(indeks: number): string {
  let n = indeks + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/* ========================================================================== *
 * Baca worksheet
 * ========================================================================== */

export interface SheetTable {
  header: string[];
  rows: string[][];
}
async function bacaSheetGas(worksheet: string, existsOnly: boolean): Promise<{ exists: boolean; values?: unknown[][] }> {
  const { detail } = await panggilGas("READ_FORM_SHEET", { worksheet, existsOnly });
  catatGenerasi((detail.detail as Record<string, unknown> | undefined)?.targetGeneration);
  if (typeof detail.exists !== "boolean" ||
      (detail.exists && !existsOnly && (!Array.isArray(detail.values) ||
        !detail.values.every((row) => Array.isArray(row) && row.every(
          (cell: unknown) => cell === null || ["string", "number", "boolean"].includes(typeof cell)
        ))))) {
    throw new SheetsAccessError("Respons worksheet GAS tidak valid.");
  }
  return detail as { exists: boolean; values?: unknown[][] };
}


/** Ambil seluruh isi worksheet sebagai teks mentah. */
export async function bacaTabel(worksheet: string): Promise<SheetTable> {
  if (gasAktif() && !relayAktif()) {
    const result = await bacaSheetGas(worksheet, false);
    if (!result.exists) throw new SheetsAccessError(`Worksheet ${worksheet} tidak ditemukan.`, 404);
    const values = result.values!;
    return {
      header: (values[0] ?? []).map((v) => String(v ?? "").trim()),
      rows: values.slice(1).map((row) => row.map((v) => String(v ?? "").trim())),
    };
  }
  const sheets = getSheetsClient();
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: getSheetId(),
      range: `'${worksheet}'!A:ZZ`,
      valueRenderOption: "UNFORMATTED_VALUE",
      dateTimeRenderOption: "FORMATTED_STRING",
    });
    const values = (res.data.values ?? []) as unknown[][];
    if (values.length === 0) return { header: [], rows: [] };

    const header = (values[0] ?? []).map((v) => String(v ?? "").trim());
    const rows = values.slice(1).map((r) => r.map((v) => String(v ?? "").trim()));
    return { header, rows };
  } catch (err) {
    throw new SheetsAccessError(pesanErrorSheets(err, worksheet), statusDari(err));
  }
}

/** Cek apakah worksheet ada (tanpa melempar error). */
export async function worksheetAda(worksheet: string): Promise<boolean> {
  if (gasAktif() && !relayAktif()) return (await bacaSheetGas(worksheet, true)).exists;
  const sheets = getSheetsClient();
  try {
    const meta = await sheets.spreadsheets.get({
      spreadsheetId: getSheetId(),
      fields: "sheets.properties.title",
    });
    return (meta.data.sheets ?? []).some(
      (s) => s.properties?.title === worksheet
    );
  } catch (err) {
    throw new SheetsAccessError(pesanErrorSheets(err, worksheet), statusDari(err));
  }
}

/* ========================================================================== *
 * Baca lewat relay smart-chatops (tanpa service account)
 * ========================================================================== */

/**
 * GET ke server smart-chatops dengan header token. Dipakai saat mode relay
 * aktif, sehingga kwas-input tidak perlu kredensial Google sendiri.
 */
async function chatopsGet<T>(
  path: string,
  params: Record<string, string> = {}
): Promise<T> {
  const base = chatopsBaseUrl();
  if (!base) {
    throw new SheetsConfigError(
      "CHATOPS_BASE_URL / CHATOPS_RELAY_URL belum diisi."
    );
  }
  const token = (process.env.CHATOPS_TOKEN ?? "").trim();
  if (!token) {
    throw new SheetsConfigError(
      "CHATOPS_TOKEN belum diisi. Isi dengan token yang sama dengan KWAS_API_TOKEN di smart-chatops-supplychain."
    );
  }

  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== "") url.searchParams.set(k, v);
  }

  const batasMs = Number(process.env.GAS_TIMEOUT_MS) || 30_000;
  const kontrol = new AbortController();
  const timer = setTimeout(() => kontrol.abort(), batasMs);

  try {
    const res = await fetch(url, {
      headers: { "X-Kwas-Token": token },
      cache: "no-store",
      signal: kontrol.signal,
    });
    const teks = await res.text();

    let json: { ok?: boolean; pesan?: string } & Record<string, unknown>;
    try {
      json = JSON.parse(teks);
    } catch {
      throw new SheetsAccessError(
        `Dashboard mengembalikan respons bukan JSON (HTTP ${res.status}).`,
        502
      );
    }

    if (!res.ok || json.ok === false) {
      const status = res.status === 401 || res.status === 503 ? 502 : res.status;
      throw new SheetsAccessError(
        String(json.pesan ?? `Dashboard menolak permintaan (HTTP ${res.status}).`),
        status >= 400 ? status : 502
      );
    }

    return json as T;
  } catch (err) {
    if (err instanceof SheetsAccessError || err instanceof SheetsConfigError) {
      throw err;
    }
    if ((err as Error)?.name === "AbortError") {
      throw new SheetsAccessError(
        `Dashboard tidak merespons dalam ${batasMs} ms. Coba lagi.`,
        502
      );
    }
    throw new SheetsAccessError(
      `Gagal menghubungi dashboard smart-chatops: ${(err as Error).message}`,
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

interface MasterChatops {
  ok: boolean;
  produk: string[];
  vendorPre: string[];
  vendorFin: string[];
  produkSku: Record<string, string>;
  targetGeneration?: string;
}

async function bacaMasterChatops(): Promise<MasterData> {
  const j = await chatopsGet<MasterChatops>("/api/kwas/master");
  catatGenerasi(j.targetGeneration);
  return {
    produk: j.produk ?? [],
    vendorPre: j.vendorPre ?? [],
    vendorFin: j.vendorFin ?? [],
    produkSku: j.produkSku ?? {},
  };
}

async function bacaStokChatops(
  sku: string,
  warna: string
): Promise<{ jumlah: number; ditemukan: boolean }> {
  if (!sku.trim()) return { jumlah: 0, ditemukan: false };
  const j = await chatopsGet<{ ok: boolean; jumlah: number; ditemukan: boolean; targetGeneration?: string }>(
    "/api/kwas/stok",
    { sku, warna }
  );
  catatGenerasi(j.targetGeneration);
  return { jumlah: Number(j.jumlah) || 0, ditemukan: Boolean(j.ditemukan) };
}

/** Buat worksheet bila belum ada, lalu tulis baris header. */
export async function pastikanWorksheet(def: SheetDef): Promise<void> {
  const sheets = getSheetsClient();
  const id = getSheetId();

  try {
    const meta = await sheets.spreadsheets.get({
      spreadsheetId: id,
      fields: "sheets.properties.title",
    });
    const ada = (meta.data.sheets ?? []).some(
      (s) => s.properties?.title === def.worksheet
    );
    if (ada) return;

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: id,
      requestBody: {
        requests: [
          { addSheet: { properties: { title: def.worksheet } } },
        ],
      },
    });

    await sheets.spreadsheets.values.update({
      spreadsheetId: id,
      range: `'${def.worksheet}'!A1`,
      valueInputOption: "RAW",
      requestBody: { values: [[...def.kolom]] },
    });
  } catch (err) {
    throw new SheetsAccessError(
      pesanErrorSheets(err, def.worksheet),
      statusDari(err)
    );
  }
}

/* ========================================================================== *
 * Tulis
 * ========================================================================== */

export interface AppendResult {
  /** Baris (1-based) tempat data ditulis. */
  baris: number;
}

/**
 * Append satu baris ke worksheet. Nilai angka tetap dikirim sebagai number
 * supaya SUMIFS di DASHBOARD_STOK menghitungnya.
 */
export async function appendBaris(
  def: SheetDef,
  row: (string | number)[]
): Promise<AppendResult> {
  const sheets = getSheetsClient();
  try {
    const res = await sheets.spreadsheets.values.append({
      spreadsheetId: getSheetId(),
      range: `'${def.worksheet}'!A1`,
      valueInputOption: "USER_ENTERED",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [row] },
    });
    const range = res.data.updates?.updatedRange ?? "";
    const m = range.match(/![A-Z]+(\d+)/);
    return { baris: m ? Number(m[1]) : 0 };
  } catch (err) {
    throw new SheetsAccessError(
      pesanErrorSheets(err, def.worksheet),
      statusDari(err)
    );
  }
}

/* ========================================================================== *
 * Idempotency
 * ========================================================================== */

/**
 * Cari baris dengan Idempotency Key tertentu.
 * Dipakai agar klik ganda / retry jaringan tidak membuat dua baris.
 */
export async function cariIdempotency(
  def: SheetDef,
  key: string
): Promise<{ baris: number; row: string[] } | null> {
  const idx = indeksKolom(def, "Idempotency Key");
  if (idx < 0 || !key) return null;

  const tabel = await bacaTabel(def.worksheet);
  if (def.kolom.some((kolom, index) => tabel.header[index] !== kolom)) {
    throw new SheetsConfigError(
      `Header worksheet ${def.worksheet} tidak sesuai. Periksa urutan kolom dan Idempotency Key sebelum menyimpan.`
    );
  }
  const iKey = tabel.header.indexOf("Idempotency Key");

  for (let i = 0; i < tabel.rows.length; i++) {
    if ((tabel.rows[i][iKey] ?? "") === key) {
      return { baris: i + 2, row: tabel.rows[i] };
    }
  }
  return null;
}

/* ========================================================================== *
 * ID unik
 * ========================================================================== */

/**
 * Nomor urut berikutnya untuk prefix ID (mis. TR-INT-007 → 8).
 * Dibaca dari kolom "ID Transaksi" di worksheet. Baris lama tanpa ID
 * diabaikan. Dikombinasikan dengan Idempotency Key agar klik ganda aman.
 */
export async function nomorIdBerikutnya(def: SheetDef): Promise<number> {
  const tabel = await bacaTabel(def.worksheet);
  const iId = tabel.header.indexOf("ID Transaksi");
  if (iId < 0) return 1;

  let maks = 0;
  const pola = new RegExp(`^${def.prefixId}-(\\d+)$`);
  for (const row of tabel.rows) {
    const m = (row[iId] ?? "").trim().match(pola);
    if (m) maks = Math.max(maks, Number(m[1]));
  }
  return maks + 1;
}

export function formatId(prefix: string, nomor: number): string {
  return `${prefix}-${String(nomor).padStart(3, "0")}`;
}

/* ========================================================================== *
 * Master data
 * ========================================================================== */

export interface ProdukMaster {
  nama: string;
  /** Kode Raw Body — nilai yang ditulis ke kolom "Kode SKU" log. */
  sku: string;
}

export interface MasterData {
  produk: string[];
  /** Vendor pre-finishing (#PRE saja). */
  vendorPre: string[];
  /** Vendor finishing (#FIN & #REJECT). */
  vendorFin: string[];
  /** Peta nama produk → Kode Raw Body, untuk lookup saat menyimpan. */
  produkSku: Record<string, string>;
  targetGeneration?: string;
  produkNama?: Record<string, string>;
}

/** Baca pasangan nama dan SKU dari DB_Master. */
export async function bacaProduk(): Promise<ProdukMaster[]> {
  const { produk: cfg } = await import("@/config/sheets").then((m) => m.MASTER);
  const tabel = await bacaTabel(cfg.worksheet);
  const iNama = tabel.header.indexOf(cfg.kolomNama);
  const iSku = tabel.header.indexOf(cfg.kolomSku);
  if (iNama < 0 || iSku < 0) {
    throw new SheetsAccessError(
      `Worksheet ${cfg.worksheet} harus punya kolom "${cfg.kolomNama}" dan "${cfg.kolomSku}".`
    );
  }

  const peta = new Map<string, ProdukMaster>();
  for (const row of tabel.rows) {
    const nama = (row[iNama] ?? "").trim();
    const sku = (row[iSku] ?? "").trim();
    if (nama && sku) peta.set(JSON.stringify([nama, sku]), { nama, sku });
  }
  return [...peta.values()].sort((a, b) => a.nama.localeCompare(b.nama, "id"));
}

/**
 * Baca daftar vendor untuk SATU proses (pre-finishing atau finishing).
 * Kandidat worksheet dicoba berurutan (VENDOR_PRE / VENDOR_FIN bila ada,
 * lalu kolom "Attribute" pada Table4 = vendor pre dan Table5 = vendor fin).
 * Vendor tiap proses TIDAK digabung, supaya #PRE tidak pernah menampilkan
 * vendor finishing dan sebaliknya.
 */
async function bacaVendorProses(
  kandidat: readonly { worksheet: string; kolom: string }[]
): Promise<string[]> {
  const unik = new Set<string>();

  for (const k of kandidat) {
    try {
      if (!(await worksheetAda(k.worksheet))) continue;
      const tabel = await bacaTabel(k.worksheet);
      const i = tabel.header.indexOf(k.kolom);
      if (i < 0) continue;

      for (const row of tabel.rows) {
        const v = (row[i] ?? "").trim();
        // Nilai kosong & angka (kolom Value) dilewati.
        if (!v || /^\d+([.,]\d+)?$/.test(v)) continue;
        unik.add(v);
      }

      // Kandidat pertama yang terisi dipakai; sisanya tidak perlu dibaca.
      if (unik.size > 0) break;
    } catch (err) {
      if (gasAktif() && !relayAktif()) throw err;
      // Kandidat gagal dibaca → lanjut ke kandidat berikutnya.
    }
  }

  return [...unik].sort((a, b) => a.localeCompare(b, "id"));
}

/** Vendor pre-finishing (hanya dipakai #PRE). */
export async function bacaVendorPre(): Promise<string[]> {
  const { MASTER } = await import("@/config/sheets");
  return bacaVendorProses(MASTER.vendor.pre);
}

/** Vendor finishing (dipakai #FIN dan #REJECT). */
export async function bacaVendorFin(): Promise<string[]> {
  const { MASTER } = await import("@/config/sheets");
  return bacaVendorProses(MASTER.vendor.fin);
}

/** Kedua daftar vendor, terpisah per proses. */
export async function bacaVendor(): Promise<DaftarVendor> {
  const [pre, fin] = await Promise.all([bacaVendorPre(), bacaVendorFin()]);
  return { pre, fin };
}

/**
 * Produk dari DASHBOARD_STOK — sumber yang sama dengan dashboard.
 * Kolom A = Kode Raw Body, kolom B = Nama Produk (posisi tetap, dibaca GAS
 * dengan indeks yang sama).
 */
export async function bacaProdukDashboard(): Promise<ProdukMaster[]> {
  const tabel = await bacaTabel("DASHBOARD_STOK");
  const peta = new Map<string, ProdukMaster>();
  for (const row of tabel.rows) {
    const sku = (row[0] ?? "").trim();
    const nama = (row[1] ?? "").trim();
    if (sku && nama) peta.set(JSON.stringify([nama, sku]), { nama, sku });
  }
  return [...peta.values()].sort((a, b) => a.nama.localeCompare(b.nama, "id"));
}

/**
 * Daftar produk sesuai transport aktif:
 *  - relay → lewat /api/kwas/master (tanpa service account)
 *  - GAS langsung → DASHBOARD_STOK
 *  - mode lama → DB_Master
 */
export async function bacaProdukSesuaiMode(): Promise<ProdukMaster[]> {
  if (relayAktif()) {
    const master = await bacaMasterChatops();
    return Object.entries(master.produkSku)
      .map(([nama, sku]) => ({ nama, sku }))
      .sort((a, b) => a.nama.localeCompare(b.nama, "id"));
  }
  return gasAktif() ? bacaProdukDashboard() : bacaProduk();
}

/**
 * Stok Packing per warna dari DASHBOARD_STOK — angka yang benar-benar
 * dipakai GAS saat #JUAL. Layout kolom mengikuti DASHBOARD_CONFIG:
 * K (indeks 10) = Packing MR DIY, L (indeks 11) = Packing Pendopo.
 */
export async function bacaStokPackingDashboard(
  sku: string,
  warna: string
): Promise<{ jumlah: number; ditemukan: boolean }> {
  if (relayAktif()) return bacaStokChatops(sku, warna);

  const kode = sku.trim();
  if (!kode) return { jumlah: 0, ditemukan: false };

  const tabel = await bacaTabel("DASHBOARD_STOK");
  const baris = tabel.rows.find(
    (r) => (r[0] ?? "").trim().toUpperCase() === kode.toUpperCase()
  );
  if (!baris) return { jumlah: 0, ditemukan: false };

  const kolom = warna.trim().toUpperCase().includes("PENDOPO") ? 11 : 10;
  return { jumlah: Number(baris[kolom] ?? 0) || 0, ditemukan: true };
}

/** Nama vendor dari header matriks (kolom C ke kanan, tanpa INHOUSE). */
async function bacaHeaderMatriks(worksheet: string): Promise<string[]> {
  try {
    if (!(await worksheetAda(worksheet))) return [];
    const tabel = await bacaTabel(worksheet);
    return tabel.header
      .slice(2)
      .map((h) => h.trim())
      .filter((h) => h && h.toUpperCase() !== "INHOUSE");
  } catch (err) {
    if (gasAktif() && !relayAktif()) throw err;
    return [];
  }
}

/**
 * Vendor dari VENDOR_MASTER (kode, nama, tipe). Bila sheet itu belum ada,
 * fallback ke header matriks STOK_PER_VENDOR_PRE/FIN, lalu ke cara lama.
 */
export async function bacaVendorDashboard(): Promise<DaftarVendor> {
  try {
    const tabel = await bacaTabel("VENDOR_MASTER");
    const iNama = tabel.header.findIndex((h) =>
      h.toLowerCase().includes("nama")
    );
    const iTipe = tabel.header.findIndex((h) =>
      h.toLowerCase().includes("tipe")
    );

    if (iNama >= 0) {
      const pre = new Set<string>();
      const fin = new Set<string>();
      for (const row of tabel.rows) {
        const nama = (row[iNama] ?? "").trim();
        const tipe = (iTipe >= 0 ? row[iTipe] ?? "" : "").toLowerCase();
        if (!nama) continue;
        if (tipe.includes("pre")) pre.add(nama);
        else if (tipe.includes("fin")) fin.add(nama);
      }
      if (pre.size > 0 || fin.size > 0) {
        return { pre: [...pre].sort(), fin: [...fin].sort() };
      }
    }
  } catch (err) {
    if (gasAktif() && !relayAktif() && (!(err instanceof SheetsAccessError) || err.status !== 404)) throw err;
    // VENDOR_MASTER belum ada → coba matriks.
  }

  const [pre, fin] = await Promise.all([
    bacaHeaderMatriks("STOK_PER_VENDOR_PRE"),
    bacaHeaderMatriks("STOK_PER_VENDOR_FIN"),
  ]);
  if (pre.length > 0 || fin.length > 0) {
    return { pre: [...pre].sort(), fin: [...fin].sort() };
  }

  return bacaVendor();
}

export async function bacaMaster(butuhkanVendor = true): Promise<MasterData> {
  const { data, targetGeneration } = await denganGenerasi(async () => {
    if (relayAktif()) return bacaMasterChatops();
    const [produkList, vendor] = await Promise.all([
      gasAktif() ? bacaProdukDashboard() : bacaProduk(),
      butuhkanVendor ? (gasAktif() ? bacaVendorDashboard() : bacaVendor()) : Promise.resolve({ pre: [], fin: [] }),
    ]);
    const jumlahNama = new Map<string, number>();
    for (const p of produkList) jumlahNama.set(p.nama, (jumlahNama.get(p.nama) ?? 0) + 1);
    const produkSku: Record<string, string> = Object.create(null);
    const produkNama: Record<string, string> = Object.create(null);
    const produk: string[] = [];
    const namaPerSku = new Map<string, string>();
    for (const p of produkList) {
      if (namaPerSku.has(p.sku) && namaPerSku.get(p.sku) !== p.nama) throw new SheetsAccessError("SKU memiliki beberapa nama produk. Periksa data produk.");
      namaPerSku.set(p.sku, p.nama);
      const label = jumlahNama.get(p.nama)! > 1 ? `${p.nama} (${p.sku})` : p.nama;
      if (Object.prototype.hasOwnProperty.call(produkSku, label)) throw new SheetsAccessError("Label produk tidak unik. Periksa data produk.");
      produk.push(label);
      produkSku[label] = p.sku;
      produkNama[label] = p.nama;
    }
    return {
      produk,
      vendorPre: [...vendor.pre],
      vendorFin: [...vendor.fin],
      produkSku,
      produkNama,
    };
  });
  return { ...data, targetGeneration };
}

/* ========================================================================== *
 * Riwayat & hitungan harian
 * ========================================================================== */

export interface RiwayatBaris {
  id: string;
  waktu: string;
  pic: string;
  ringkasan: Record<string, string>;
  row: string[];
}

/** Ubah array baris jadi objek sesuai header worksheet. */
export function barisKeObjek(header: string[], row: string[]): Record<string, string> {
  const o: Record<string, string> = {};
  header.forEach((h, i) => {
    if (h) o[h] = row[i] ?? "";
  });
  return o;
}

function tanggalHariIni(timezone: string): string {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  return fmt.format(new Date()); // DD/MM/YYYY
}

/**
 * Baca riwayat terbaru + jumlah laporan hari ini.
 * Menggunakan kolom "Tanggal" (DD/MM/YYYY) karena itu yang sudah ada
 * di data lama; baris baru juga mengisinya.
 */
export async function bacaRiwayat(
  def: SheetDef,
  limit: number
): Promise<{ items: RiwayatBaris[]; hariIni: number }> {
  const tabel = await bacaTabel(def.worksheet);
  if (tabel.rows.length === 0) return { items: [], hariIni: 0 };

  const iTanggal = tabel.header.indexOf("Tanggal");
  const iId = tabel.header.indexOf("ID Transaksi");
  const iPic = tabel.header.indexOf("PIC");
  const hariIni = tanggalHariIni(process.env.APP_TIMEZONE || "Asia/Jakarta");

  const jumlahHariIni = tabel.rows.filter(
    (r) => iTanggal >= 0 && (r[iTanggal] ?? "") === hariIni
  ).length;

  const items: RiwayatBaris[] = [];
  for (let i = tabel.rows.length - 1; i >= 0 && items.length < limit; i--) {
    const row = tabel.rows[i];
    if (row.every((c) => c === "")) continue;
    const obj = barisKeObjek(tabel.header, row);

    const ringkasan: Record<string, string> = {};
    for (const f of def.fields) {
      if (!f.kolom) continue; // field aturan saja (mis. Arah) tidak punya kolom
      if (f.key === "pic") continue; // PIC punya kolomnya sendiri
      const v = obj[f.kolom] ?? "";
      if (v !== "") ringkasan[f.label] = v;
    }

    items.push({
      id: iId >= 0 ? obj["ID Transaksi"] ?? "" : "",
      waktu: iTanggal >= 0 ? obj["Tanggal"] ?? "" : "",
      pic: iPic >= 0 ? obj["PIC"] ?? "" : "",
      ringkasan,
      row,
    });
  }

  return { items, hariIni: jumlahHariIni };
}

/* ========================================================================== *
 * Riwayat format GAS (mode berdampingan dengan bot WhatsApp)
 * ========================================================================== */

/**
 * GAS menulis LOG_* dengan urutan kolomnya sendiri (Tanggal, No Transaksi,
 * Kode SKU, Nama Produk, ...). Layout di bawah mengikuti `handleLogInternal`,
 * `handleLogPreFinishing`, `handleLogFinishing`, `handleLogReject`, dan
 * `handleLogPenjualan` di gas/Code_Modular.gs.
 */
interface LayoutRiwayatGas {
  worksheet: string;
  id: number;
  tanggal: number;
  pic: number;
  ringkasan: { label: string; kolom: number }[];
  keterangan?: number;
}

const LAYOUT_GAS: Record<string, LayoutRiwayatGas> = {
  INT: {
    worksheet: "LOG_Internal",
    id: 1,
    tanggal: 0,
    pic: 7,
    ringkasan: [
      { label: "Dari", kolom: 4 },
      { label: "Ke", kolom: 5 },
      { label: "Jumlah", kolom: 6 },
    ],
    keterangan: 8,
  },
  PRE: {
    worksheet: "LOG_PreFinishing",
    id: 1,
    tanggal: 0,
    pic: 8,
    ringkasan: [
      { label: "Aksi", kolom: 5 },
      { label: "Vendor", kolom: 4 },
      { label: "Jumlah", kolom: 6 },
      { label: "Bahan", kolom: 7 },
    ],
    keterangan: 9,
  },
  FIN: {
    worksheet: "LOG_Finishing",
    id: 1,
    tanggal: 0,
    pic: 8,
    ringkasan: [
      { label: "Aksi", kolom: 5 },
      { label: "Vendor", kolom: 4 },
      { label: "Jumlah", kolom: 6 },
    ],
    keterangan: 9,
  },
  REJECT: {
    worksheet: "LOG_REJECT",
    id: 1,
    tanggal: 0,
    pic: 7,
    ringkasan: [
      { label: "Aksi", kolom: 5 },
      { label: "Vendor", kolom: 4 },
      { label: "Jumlah", kolom: 6 },
      { label: "Alasan", kolom: 8 },
    ],
  },
  JUAL: {
    worksheet: "LOG_Penjualan",
    id: 1,
    tanggal: 0,
    pic: 6,
    ringkasan: [
      { label: "Buyer", kolom: 4 },
      { label: "Jumlah", kolom: 5 },
    ],
    keterangan: 7,
  },
};

/** Warna tidak punya kolom sendiri di log GAS: ditulis ke Keterangan. */
function warnaDariCatatan(teks: string): string {
  const m = teks.match(/\[(?:Warna|Finishing)\s+(MR\s*DIY|Pendopo)\]/i);
  return m ? m[1] : "";
}

/**
 * GAS menulis tahap/aksi dalam huruf besar (SANDING, TERIMA, LAPOR_DI_VENDOR).
 * Kembalikan ke bentuk yang enak dibaca di tabel riwayat.
 */
const TAMPIL_GAS: Record<string, string> = {
  SANDING: "Sanding",
  PREFINISHING: "PreFinishing",
  FINISHING: "Finishing",
  SIAPPACKING: "SiapPacking",
  PACKING: "Packing",
  TERIMA: "Terima",
  KIRIM: "Kirim",
  MAMPIR: "Mampir",
  LANJUT: "Lanjut",
  LAPOR: "Lapor",
  TARIK: "Tarik",
  LAPOR_DI_VENDOR: "Lapor",
  DIAMBIL_KE_PABRIK: "Tarik",
};

function rapikanTampilan(label: string, nilai: string): string {
  if (label !== "Dari" && label !== "Ke" && label !== "Aksi") return nilai;
  return TAMPIL_GAS[nilai.trim().toUpperCase()] ?? nilai;
}

interface RiwayatChatops {
  ok: boolean;
  rows: string[][];
  hariIni: number;
}

/** Riwayat lewat dashboard (GAS membaca LOG_* dengan LockService). */
async function bacaRiwayatChatops(
  def: SheetDef,
  limit: number
): Promise<{ items: RiwayatBaris[]; hariIni: number }> {
  const layout = LAYOUT_GAS[def.key];
  if (!layout) return { items: [], hariIni: 0 };

  const j = await chatopsGet<RiwayatChatops>("/api/kwas/riwayat", {
    sheet: def.key,
    limit: String(limit),
    timezone: process.env.APP_TIMEZONE || "Asia/Jakarta",
  });

  const rows = Array.isArray(j.rows) ? j.rows : [];
  const items: RiwayatBaris[] = [];
  for (let i = rows.length - 1; i >= 0 && items.length < limit; i--) {
    const row = rows[i];
    if (!row || row.every((c) => c === "")) continue;

    const ringkasan: Record<string, string> = {};
    for (const r of layout.ringkasan) {
      const v = (row[r.kolom] ?? "").trim();
      if (v !== "") ringkasan[r.label] = rapikanTampilan(r.label, v);
    }

    const catatan =
      layout.keterangan !== undefined ? row[layout.keterangan] ?? "" : "";
    const warna = warnaDariCatatan(catatan);
    if (warna) ringkasan.Warna = warna;

    items.push({
      id: (row[layout.id] ?? "").trim(),
      waktu: (row[layout.tanggal] ?? "").trim(),
      pic: (row[layout.pic] ?? "").trim(),
      ringkasan,
      row,
    });
  }

  return { items, hariIni: Number(j.hariIni) || 0 };
}

export async function bacaRiwayatDashboard(
  def: SheetDef,
  limit: number
): Promise<{ items: RiwayatBaris[]; hariIni: number }> {
  if (relayAktif()) return bacaRiwayatChatops(def, limit);

  const layout = LAYOUT_GAS[def.key];
  if (!layout) return { items: [], hariIni: 0 };

  if (!(await worksheetAda(layout.worksheet))) {
    return { items: [], hariIni: 0 };
  }

  const tabel = await bacaTabel(layout.worksheet);
  if (tabel.rows.length === 0) return { items: [], hariIni: 0 };

  const hariIni = tanggalHariIni(process.env.APP_TIMEZONE || "Asia/Jakarta");
  const jumlahHariIni = tabel.rows.filter(
    (r) => (r[layout.tanggal] ?? "") === hariIni
  ).length;

  const items: RiwayatBaris[] = [];
  for (let i = tabel.rows.length - 1; i >= 0 && items.length < limit; i--) {
    const row = tabel.rows[i];
    if (row.every((c) => c === "")) continue;

    const ringkasan: Record<string, string> = {};
    for (const r of layout.ringkasan) {
      const v = (row[r.kolom] ?? "").trim();
      if (v !== "") ringkasan[r.label] = rapikanTampilan(r.label, v);
    }

    const catatan =
      layout.keterangan !== undefined ? row[layout.keterangan] ?? "" : "";
    const warna = warnaDariCatatan(catatan);
    if (warna) ringkasan.Warna = warna;

    items.push({
      id: (row[layout.id] ?? "").trim(),
      waktu: (row[layout.tanggal] ?? "").trim(),
      pic: (row[layout.pic] ?? "").trim(),
      ringkasan,
      row,
    });
  }

  return { items, hariIni: jumlahHariIni };
}


/* ========================================================================== *
 * Stok SiapPacking per warna (untuk validasi #JUAL)
 * ========================================================================== */

export interface StokWarna {
  /** Stok terbaca untuk produk+warna tersebut. */
  jumlah: number;
  /** true bila ada baris relevan yang kolom Warna-nya kosong. */
  adaBarisTanpaWarna: boolean;
}

/**
 * Hitung stok SiapPacking = (FIN Terima dengan warna) − (JUAL dengan warna).
 *
 * Catatan: baris lama belum punya kolom Warna. Baris seperti itu TIDAK
 * dihitung dan dilaporkan lewat `adaBarisTanpaWarna`, sehingga pemanggil
 * bisa menolak transaksi dengan pesan yang jelas alih-alih over-sell.
 */
export async function hitungStokSiapPacking(
  namaProduk: string,
  warna: string,
  sku: string
): Promise<StokWarna> {
  const cocok = (row: Record<string, string>) => {
    const kode = row["Kode SKU"] ?? "";
    return !!kode && kode === sku;
  };

  const [fin, jual] = await Promise.all([
    bacaTabel(SHEETS.FIN.worksheet),
    bacaTabel(SHEETS.JUAL.worksheet),
  ]);

  let masuk = 0;
  let keluar = 0;
  let adaBarisTanpaWarna = false;

  for (const row of fin.rows) {
    const o = barisKeObjek(fin.header, row);
    if (!cocok(o)) continue;
    if ((o["Status Gerakan"] ?? "") !== "Terima dr Vendor") continue;
    const w = (o["Warna"] ?? "").trim();
    if (w === "") {
      adaBarisTanpaWarna = true;
      continue;
    }
    if (w !== warna) continue;
    masuk += Number(o["Qty"] ?? 0) || 0;
  }

  for (const row of jual.rows) {
    const o = barisKeObjek(jual.header, row);
    if (!cocok(o)) continue;
    const w = (o["Warna"] ?? "").trim();
    if (w === "") {
      adaBarisTanpaWarna = true;
      continue;
    }
    if (w !== warna) continue;
    keluar += Number(o["Qty Dikirim"] ?? 0) || 0;
  }

  return { jumlah: masuk - keluar, adaBarisTanpaWarna };
}

/* ========================================================================== *
 * Util
 * ========================================================================== */

function statusDari(err: unknown): number | undefined {
  const e = err as { code?: number; response?: { status?: number } };
  return e?.response?.status ?? (typeof e?.code === "number" ? e.code : undefined);
}

/** Terjemahkan error googleapis menjadi pesan Bahasa Indonesia yang bisa ditindaklanjuti. */
export function pesanErrorSheets(err: unknown, worksheet: string): string {
  const e = err as {
    message?: string;
    code?: number;
    response?: { status?: number; data?: { error?: { message?: string } } };
  };
  const status = statusDari(err);
  const detail = e?.response?.data?.error?.message ?? e?.message ?? String(err);

  if (status === 403) {
    return `Akses ke Google Sheets ditolak (403). Pastikan spreadsheet sudah dibagikan ke email service account sebagai Editor. Detail: ${detail}`;
  }
  if (status === 404) {
    return `Spreadsheet atau worksheet "${worksheet}" tidak ditemukan (404). Periksa SHEET_ID dan nama worksheet. Detail: ${detail}`;
  }
  if (status === 400) {
    return `Permintaan ke Google Sheets tidak valid (400): ${detail}`;
  }
  if (status === 429) {
    return `Kuota Google Sheets terlampaui (429). Tunggu sebentar lalu coba lagi. Detail: ${detail}`;
  }
  if (status && status >= 500) {
    return `Google Sheets sedang bermasalah (${status}). Coba lagi beberapa saat. Detail: ${detail}`;
  }
  return `Gagal mengakses Google Sheets: ${detail}`;
}

export type { SheetKey };
export { getSheetDef };
