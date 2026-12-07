/**
 * scripts/check-sheets.ts
 * ---------------------------------------------------------------------------
 * Memeriksa kesiapan spreadsheet TANPA mengubah apa pun.
 *
 *   npm run check:sheets
 *
 * Melaporkan:
 *  - worksheet yang belum ada
 *  - header yang tidak cocok dengan src/config/sheets.ts
 *  - kolom dashboard yang posisinya bergeser (kontrak SUMIFS)
 *  - ketersediaan daftar produk & vendor
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

import { SHEETS, SHEET_KEYS, MASTER } from "../src/config/sheets";
import {
  bacaProduk,
  bacaProdukDashboard,
  bacaVendorDashboard,
  bacaVendorFin,
  bacaVendorPre,
  bacaTabel,
  worksheetAda,
} from "../src/lib/google";
import { gasAktif } from "../src/lib/gas";

const HIJAU = "\x1b[32m";
const MERAH = "\x1b[31m";
const KUNING = "\x1b[33m";
const TEBAL = "\x1b[1m";
const RESET = "\x1b[0m";

const ok = (s: string) => console.log(`  ${HIJAU}✓${RESET} ${s}`);
const gagal = (s: string) => console.log(`  ${MERAH}✗${RESET} ${s}`);
const info = (s: string) => console.log(`  ${KUNING}!${RESET} ${s}`);

let masalah = 0;

async function main() {
  console.log(`\n${TEBAL}Memeriksa spreadsheet KWaS${RESET}\n`);

  /* ---- Mode dashboard (GAS) ---- */
  if (gasAktif()) {
    console.log(`${TEBAL}Mode dashboard (GAS)${RESET}`);
    info(
      "GAS_WEBHOOK_URL terisi: laporan ditulis oleh GAS. Header LOG_* mengikuti GAS, bukan config lama."
    );

    try {
      const produk = await bacaProdukDashboard();
      if (produk.length === 0) {
        gagal("DASHBOARD_STOK tidak berisi produk (kolom A/B).");
        masalah++;
      } else {
        ok(`DASHBOARD_STOK: ${produk.length} produk.`);
      }
    } catch (err) {
      gagal(`Gagal membaca DASHBOARD_STOK: ${(err as Error).message}`);
      masalah++;
    }

    try {
      const vendor = await bacaVendorDashboard();
      if (vendor.pre.length === 0 && vendor.fin.length === 0) {
        info("VENDOR_MASTER / matriks vendor belum berisi vendor.");
      } else {
        ok(
          `Vendor: ${vendor.pre.length} pre-finishing, ${vendor.fin.length} finishing.`
        );
      }
    } catch (err) {
      gagal(`Gagal membaca vendor: ${(err as Error).message}`);
      masalah++;
    }

    for (const ws of ["LOG_Internal", "LOG_PreFinishing", "LOG_Finishing", "LOG_Penjualan", "LOG_REJECT"]) {
      if (await worksheetAda(ws).catch(() => false)) ok(`${ws}: ada.`);
      else info(`${ws}: belum ada (GAS akan membuatnya saat transaksi pertama).`);
    }

    return ringkasan();
  }

  /* ---- Master ---- */
  console.log(`${TEBAL}Master data${RESET}`);
  try {
    const produk = await bacaProduk();
    if (produk.length === 0) {
      gagal(`DB_Master tidak berisi produk.`);
      masalah++;
    } else {
      const tanpaSku = produk.filter((p) => !p.sku);
      ok(`DB_Master: ${produk.length} produk.`);
      if (tanpaSku.length > 0) {
        info(
          `${tanpaSku.length} produk tanpa Kode Raw Body: ${tanpaSku
            .slice(0, 5)
            .map((p) => p.nama)
            .join(", ")}${tanpaSku.length > 5 ? ", …" : ""}`
        );
        info("Produk tanpa Kode Raw Body tidak bisa dicatat (dashboard butuh kode RB).");
      }
    }
  } catch (err) {
    gagal(`Gagal membaca produk: ${(err as Error).message}`);
    masalah++;
  }

  try {
    const pre = await bacaVendorPre();
    if (pre.length === 0) {
      info(
        "Vendor pre-finishing kosong — buat worksheet VENDOR_PRE (kolom Nama Vendor) atau isi kolom Attribute di Table4."
      );
    } else {
      ok(`Vendor pre-finishing: ${pre.length} nama (${pre.slice(0, 4).join(", ")}${pre.length > 4 ? ", …" : ""}).`);
    }
  } catch (err) {
    gagal(`Gagal membaca vendor pre-finishing: ${(err as Error).message}`);
    masalah++;
  }

  try {
    const fin = await bacaVendorFin();
    if (fin.length === 0) {
      info(
        "Vendor finishing kosong — buat worksheet VENDOR_FIN (kolom Nama Vendor) atau isi kolom Attribute di Table5."
      );
    } else {
      ok(`Vendor finishing: ${fin.length} nama (${fin.slice(0, 4).join(", ")}${fin.length > 4 ? ", …" : ""}).`);
    }
  } catch (err) {
    gagal(`Gagal membaca vendor finishing: ${(err as Error).message}`);
    masalah++;
  }

  /* ---- Worksheet laporan ---- */
  console.log(`\n${TEBAL}Worksheet laporan${RESET}`);

  for (const key of SHEET_KEYS) {
    const def = SHEETS[key];
    const ada = await worksheetAda(def.worksheet).catch(() => false);

    if (!ada) {
      info(
        `${def.worksheet} belum ada. ` +
          (key === "REJECT"
            ? "Akan dibuat otomatis saat #REJECT pertama disimpan."
            : "Buat worksheet ini beserta header-nya.")
      );
      if (key !== "REJECT") masalah++;
      continue;
    }

    try {
      const tabel = await bacaTabel(def.worksheet);
      const header = tabel.header;

      if (header.length === 0) {
        gagal(`${def.worksheet}: baris header kosong.`);
        masalah++;
        continue;
      }

      // Header yang diharapkan vs yang ada (bandingkan posisi).
      const beda: string[] = [];
      for (let i = 0; i < def.kolom.length; i++) {
        const harap = def.kolom[i];
        const aktual = header[i] ?? "";
        if (aktual !== harap) {
          beda.push(`kolom ${i + 1}: diharapkan "${harap}", ada "${aktual || "(kosong)"}"`);
        }
      }

      if (beda.length === 0) {
        ok(`${def.worksheet}: header cocok (${def.kolom.length} kolom, ${tabel.rows.length} baris).`);
      } else {
        // Kolom audit baru di belakang boleh belum ada.
        const hanyaTambahan = beda.every((b) => /ada "\(kosong\)"/.test(b));
        if (hanyaTambahan) {
          info(
            `${def.worksheet}: ${beda.length} kolom audit baru belum ada ` +
              `(Warna/PIC/Timestamp/Idempotency Key). Aplikasi tetap bisa menulis, ` +
              `tapi data audit tidak tersimpan sampai header ditambahkan.`
          );
        } else {
          gagal(`${def.worksheet}: header tidak cocok — kontrak dashboard bisa rusak.`);
          for (const b of beda.slice(0, 6)) console.log(`      ${b}`);
          if (beda.length > 6) console.log(`      … dan ${beda.length - 6} lainnya`);
          masalah++;
        }
      }

      // Kolom lama tanpa "Idempotency Key" berarti klik ganda tidak terdeteksi.
      if (!header.includes("Idempotency Key")) {
        info(`${def.worksheet}: belum ada kolom "Idempotency Key" — proteksi klik ganda nonaktif.`);
      }
    } catch (err) {
      gagal(`${def.worksheet}: ${(err as Error).message}`);
      masalah++;
    }
  }

  /* ---- Ringkasan ---- */
  return ringkasan();
}

function ringkasan() {
  console.log("");
  if (masalah === 0) {
    console.log(`${HIJAU}${TEBAL}Siap dipakai.${RESET} Tidak ada masalah yang menghalangi.\n`);
  } else {
    console.log(
      `${MERAH}${TEBAL}${masalah} masalah ditemukan.${RESET} Perbaiki dulu sebelum mengisi laporan.\n`
    );
    process.exitCode = 1;
  }

  void MASTER;
}

main().catch((err) => {
  console.error(`\n${MERAH}Gagal memeriksa:${RESET} ${(err as Error).message}\n`);
  process.exitCode = 1;
});
