import { describe, it, expect } from "vitest";
import {
  SHEETS,
  SHEET_KEYS,
  TAB_ORDER,
  buildRow,
  formatTanggal,
  tahapBerikutnya,
  terapkanNilaiOtomatis,
  wajibWarnaInt,
  fieldTampil,
  opsiDariInt,
  opsiKeInt,
  opsiField,
  bersihkanNilaiTidakValid,
  type SheetDef,
} from "@/config/sheets";

const all: SheetDef[] = SHEET_KEYS.map((k) => SHEETS[k]);

describe("struktur definisi sheet", () => {
  it("mendaftarkan tepat lima sheet dengan tag unik", () => {
    expect(SHEET_KEYS).toEqual(["INT", "PRE", "FIN", "REJECT", "JUAL"]);
    expect(new Set(all.map((s) => s.tag)).size).toBe(5);
    expect(TAB_ORDER).toHaveLength(5);
  });

  it("setiap sheet punya worksheet & prefix ID unik", () => {
    expect(new Set(all.map((s) => s.worksheet)).size).toBe(5);
    expect(new Set(all.map((s) => s.prefixId)).size).toBe(5);
  });

  it("judul pendek tab muat di kartu ponsel (≤ 10 karakter)", () => {
    for (const def of all) {
      expect(def.judulPendek, def.key).toBeTruthy();
      expect(def.judulPendek!.length, def.key).toBeLessThanOrEqual(10);
    }
    expect(new Set(all.map((s) => s.judulPendek)).size).toBe(5);
  });

  it("header kolom tidak duplikat di setiap sheet", () => {
    for (const def of all) {
      expect(new Set(def.kolom).size, def.key).toBe(def.kolom.length);
    }
  });

  it("setiap field berkolom memetakan ke kolom yang benar-benar ada", () => {
    for (const def of all) {
      for (const f of def.fields) {
        if (!f.kolom) continue; // field aturan saja (mis. Arah)
        expect(def.kolom, `${def.key}.${f.key}`).toContain(f.kolom);
      }
    }
  });

  it("setiap kolom non-sistem punya field atau diturunkan otomatis", () => {
    const sistem = new Set([
      "ID Transaksi",
      "Tanggal",
      "Kode SKU",
      "PIC",
      "Timestamp",
      "Idempotency Key",
      "Status Gerakan",
      // #INT: KET digabung dari Alasan + Catatan oleh buildRow.
      "KET",
    ]);
    for (const def of all) {
      for (const kolom of def.kolom) {
        if (sistem.has(kolom)) continue;
        const ada = def.fields.some((f) => f.kolom === kolom);
        expect(ada, `${def.key}: kolom "${kolom}" tanpa field`).toBe(true);
      }
    }
  });

  it("semua kolom sistem wajib ada di setiap sheet", () => {
    for (const def of all) {
      for (const k of ["ID Transaksi", "Tanggal", "Kode SKU", "PIC", "Timestamp", "Idempotency Key"]) {
        expect(def.kolom, `${def.key} kurang ${k}`).toContain(k);
      }
    }
  });

  it("setiap sheet diawali field PIC yang wajib", () => {
    for (const def of all) {
      const pertama = def.fields[0];
      expect(pertama.key, def.key).toBe("pic");
      expect(pertama.type, def.key).toBe("teks");
      expect(pertama.wajib, def.key).toBe(true);
      expect(pertama.lebar, def.key).toBe(2);
    }
  });
});

/**
 * Kontrak dengan dashboard KWaS COMMAND. Kalau tes ini gagal, formula
 * SUMIFS di DASHBOARD_STOK akan rusak diam-diam.
 */
describe("kontrak kolom dengan DASHBOARD_STOK", () => {
  it("LOG_Internal: C=SKU, E=Pengirim, F=Penerima, H=Qty", () => {
    const k = SHEETS.INT.kolom;
    expect(k[2]).toBe("Kode SKU");
    expect(k[4]).toBe("Pengirim");
    expect(k[5]).toBe("Penerima");
    expect(k[7]).toBe("Qty");
  });

  it("LOG_PreFinishing: C=SKU, F=Status Gerakan, G=Qty", () => {
    const k = SHEETS.PRE.kolom;
    expect(k[2]).toBe("Kode SKU");
    expect(k[5]).toBe("Status Gerakan");
    expect(k[6]).toBe("Qty");
  });

  it("LOG_Finishing: C=SKU, F=Status Gerakan, G=Qty", () => {
    const k = SHEETS.FIN.kolom;
    expect(k[2]).toBe("Kode SKU");
    expect(k[5]).toBe("Status Gerakan");
    expect(k[6]).toBe("Qty");
  });

  it("LOG_Penjualan: D=SKU, F=Qty", () => {
    const k = SHEETS.JUAL.kolom;
    expect(k[3]).toBe("Kode SKU");
    expect(k[5]).toBe("Qty Dikirim");
  });

  it("status gerakan PRE & FIN hanya memakai string yang dikenal dashboard", () => {
    const dikenal = new Set(["Kirim ke Vendor", "Terima dr Vendor"]);
    for (const def of [SHEETS.PRE, SHEETS.FIN]) {
      for (const v of Object.values(def.statusGerakan ?? {})) {
        expect(dikenal, def.key).toContain(v);
      }
    }
  });
});

describe("buildRow", () => {
  const meta = {
    id: "TR-INT-001",
    sku: "RB103002",
    namaProduk: "Sendok Oval",
    pic: "Budi",
    idempotencyKey: "abc-123",
    waktu: new Date(2026, 0, 5, 10, 30),
  };

  it("menyusun baris sepanjang header dengan urutan benar (#INT maju)", () => {
    const row = buildRow(
      SHEETS.INT,
      { produk: "Sendok Oval", dari: "Sanding", jumlah: "500", catatan: "lolos" },
      meta
    );
    expect(row).toHaveLength(SHEETS.INT.kolom.length);
    expect(row[0]).toBe("TR-INT-001");
    expect(row[1]).toBe("05/01/2026");
    expect(row[2]).toBe("RB103002");
    expect(row[3]).toBe("Sendok Oval");
    expect(row[4]).toBe("Sanding");
    expect(row[5]).toBe("PreFinishing"); // Ke otomatis
    expect(row[6]).toBe("Budi");
    expect(row[7]).toBe(500); // angka, bukan string
    expect(row[8]).toBe("lolos");
    expect(row[9]).toBe(""); // warna kosong
  });

  it("#INT mundur menulis Ke pilihan operator dan Alasan ke KET", () => {
    const row = buildRow(
      SHEETS.INT,
      {
        arah: "Mundur",
        produk: "Sendok Oval",
        dari: "Packing",
        ke: "Sanding",
        jumlah: "20",
        alasan: "retak",
        catatan: "sortir ulang",
      },
      meta
    );
    expect(row[SHEETS.INT.kolom.indexOf("Pengirim")]).toBe("Packing");
    expect(row[SHEETS.INT.kolom.indexOf("Penerima")]).toBe("Sanding");
    expect(row[SHEETS.INT.kolom.indexOf("KET")]).toBe("Mundur: retak · sortir ulang");
  });

  it("menurunkan Status Gerakan dari Aksi (#PRE)", () => {
    const row = buildRow(SHEETS.PRE, { produk: "Sendok Oval", aksi: "Kirim", vendor: "Londo", jumlah: "100", bahan: "Kwas" }, meta);
    const i = SHEETS.PRE.kolom.indexOf("Status Gerakan");
    expect(row[i]).toBe("Kirim ke Vendor");
  });

  it("menulis Mampir/Lanjut apa adanya agar SUMIFS mengabaikannya", () => {
    const row = buildRow(SHEETS.PRE, { produk: "X", aksi: "Mampir", vendor: "Londo", jumlah: "5" }, meta);
    const i = SHEETS.PRE.kolom.indexOf("Status Gerakan");
    expect(row[i]).toBe("Mampir");
  });

  it("mengosongkan field yang tidak tampil (#FIN Terima tanpa Asal)", () => {
    const row = buildRow(SHEETS.FIN, { produk: "X", warna: "Pendopo", vendor: "Aris", aksi: "Terima", jumlah: "10" }, meta);
    expect(row[SHEETS.FIN.kolom.indexOf("Asal")]).toBe("");
    expect(row[SHEETS.FIN.kolom.indexOf("Warna")]).toBe("Pendopo");
  });
});

describe("aturan turunan #INT", () => {
  it("Ke = tahap berikutnya saat Maju", () => {
    expect(tahapBerikutnya("Sanding")).toBe("PreFinishing");
    expect(tahapBerikutnya("PreFinishing")).toBe("Finishing");
    expect(tahapBerikutnya("Finishing")).toBe("SiapPacking");
    expect(tahapBerikutnya("SiapPacking")).toBe("Packing");
  });

  it("Packing tidak punya tahap berikutnya", () => {
    expect(tahapBerikutnya("Packing")).toBeUndefined();
    expect(tahapBerikutnya("Entah")).toBeUndefined();
  });

  it("Ke selalu diturunkan ulang saat Maju, bukan dari input pengguna", () => {
    const out = terapkanNilaiOtomatis(SHEETS.INT, { arah: "Maju", dari: "Finishing", ke: "Packing" });
    expect(out.ke).toBe("SiapPacking");
  });

  it("Ke dari operator dipertahankan saat Mundur", () => {
    const out = terapkanNilaiOtomatis(SHEETS.INT, { arah: "Mundur", dari: "Packing", ke: "Sanding" });
    expect(out.ke).toBe("Sanding");
  });

  it("opsi Dari mengikuti arah", () => {
    expect(opsiDariInt("Maju")).toEqual([
      "Sanding",
      "PreFinishing",
      "Finishing",
      "SiapPacking",
    ]);
    expect(opsiDariInt("Mundur")).toEqual([
      "PreFinishing",
      "Finishing",
      "SiapPacking",
      "Packing",
    ]);
  });

  it("opsi Ke saat Mundur = semua tahap sebelum Dari", () => {
    expect(opsiKeInt("Mundur", "Packing")).toEqual([
      "Sanding",
      "PreFinishing",
      "Finishing",
      "SiapPacking",
    ]);
    expect(opsiKeInt("Mundur", "Finishing")).toEqual(["Sanding", "PreFinishing"]);
    expect(opsiKeInt("Mundur", "PreFinishing")).toEqual(["Sanding"]);
    expect(opsiKeInt("Maju", "Packing")).toEqual([]);
  });

  it("warna wajib: Maju selain dari Sanding", () => {
    expect(wajibWarnaInt({ arah: "Maju", dari: "Sanding" })).toBe(false);
    expect(wajibWarnaInt({ arah: "Maju", dari: "PreFinishing" })).toBe(true);
    expect(wajibWarnaInt({ arah: "Maju", dari: "SiapPacking" })).toBe(true);
  });

  it("warna wajib: Mundur dari Finishing atau sesudahnya", () => {
    expect(wajibWarnaInt({ arah: "Mundur", dari: "PreFinishing" })).toBe(false);
    expect(wajibWarnaInt({ arah: "Mundur", dari: "Finishing" })).toBe(true);
    expect(wajibWarnaInt({ arah: "Mundur", dari: "Packing" })).toBe(true);
  });

  it("field Warna memakai aturan wajibWarnaInt", () => {
    const warna = SHEETS.INT.fields.find((f) => f.key === "warna")!;
    expect(warna.wajibBila!({ arah: "Maju", dari: "Finishing" })).toBe(true);
    expect(warna.wajibBila!({ arah: "Maju", dari: "Sanding" })).toBe(false);
  });

  it("field Alasan hanya tampil saat Mundur", () => {
    expect(fieldTampil(SHEETS.INT, { arah: "Mundur" }).some((f) => f.key === "alasan")).toBe(true);
    expect(fieldTampil(SHEETS.INT, { arah: "Maju" }).some((f) => f.key === "alasan")).toBe(false);
  });
});

describe("pembersihan pilihan yang tidak valid", () => {
  it("Maju → Mundur membuang Ke & Alasan lama yang tidak sah", () => {
    const hasil = bersihkanNilaiTidakValid(SHEETS.INT, {
      arah: "Mundur",
      dari: "PreFinishing",
      ke: "Packing", // bukan tahap sebelum PreFinishing
      warna: "MR DIY",
    });
    expect(hasil.ke).toBeUndefined();
    // Warna tidak wajib saat Mundur dari PreFinishing → ikut dibuang.
    expect(hasil.warna).toBeUndefined();
    expect(hasil.alasan).toBeUndefined();
  });

  it("Dari berubah membuat Ke yang sudah tidak sah hilang", () => {
    const hasil = bersihkanNilaiTidakValid(SHEETS.INT, {
      arah: "Mundur",
      dari: "Finishing",
      ke: "SiapPacking", // harus tahap sebelum Finishing
    });
    expect(hasil.ke).toBeUndefined();

    const sah = bersihkanNilaiTidakValid(SHEETS.INT, {
      arah: "Mundur",
      dari: "Finishing",
      ke: "PreFinishing",
    });
    expect(sah.ke).toBe("PreFinishing");
  });

  it("Mundur → Maju membuang Ke pilihan & Alasan", () => {
    const hasil = bersihkanNilaiTidakValid(SHEETS.INT, {
      arah: "Maju",
      dari: "Finishing",
      ke: "Sanding",
      alasan: "retak",
    });
    expect(hasil.ke).toBeUndefined();
    expect(hasil.alasan).toBeUndefined();
  });

  it("pilihan yang sah dibiarkan apa adanya", () => {
    const data = { arah: "Maju", dari: "Finishing", warna: "Pendopo", jumlah: "5" };
    const hasil = bersihkanNilaiTidakValid(SHEETS.INT, data);
    expect(hasil).toEqual(data);
  });

  it("tidak menghapus vendor saat daftar belum termuat", () => {
    const hasil = bersihkanNilaiTidakValid(
      SHEETS.PRE,
      { aksi: "Kirim", vendor: "Londo" },
      { pre: [], fin: [] }
    );
    expect(hasil.vendor).toBe("Londo");
  });

  it("menghapus vendor yang bukan bagian proses ini", () => {
    const hasil = bersihkanNilaiTidakValid(
      SHEETS.PRE,
      { aksi: "Kirim", vendor: "Aris" },
      { pre: ["Londo"], fin: ["Aris"] }
    );
    expect(hasil.vendor).toBeUndefined();
  });
});

describe("vendor dipisah per proses", () => {
  const vendor = { pre: ["Londo", "Sinar Kayu"], fin: ["Aris", "Cahaya Warna"] };

  const vendorField = (key: "PRE" | "FIN" | "REJECT") =>
    SHEETS[key].fields.find((f) => f.key === "vendor")!;

  it("#PRE memakai daftar vendor pre-finishing", () => {
    expect(opsiField(vendorField("PRE"), {}, vendor)).toEqual(vendor.pre);
  });

  it("#FIN dan #REJECT memakai daftar vendor finishing", () => {
    expect(opsiField(vendorField("FIN"), {}, vendor)).toEqual(vendor.fin);
    expect(opsiField(vendorField("REJECT"), {}, vendor)).toEqual(vendor.fin);
  });

  it("vendor pre tidak muncul di daftar finishing dan sebaliknya", () => {
    const fin = opsiField(vendorField("FIN"), {}, vendor);
    const pre = opsiField(vendorField("PRE"), {}, vendor);
    for (const v of vendor.pre) expect(fin, v).not.toContain(v);
    for (const v of vendor.fin) expect(pre, v).not.toContain(v);
  });

  it("#JUAL tidak punya field vendor", () => {
    expect(SHEETS.JUAL.fields.some((f) => f.key === "vendor")).toBe(false);
  });
});

describe("visibilitas field kondisional", () => {
  it("#PRE menyembunyikan Bahan untuk Mampir/Lanjut", () => {
    expect(fieldTampil(SHEETS.PRE, { aksi: "Kirim" }).some((f) => f.key === "bahan")).toBe(true);
    expect(fieldTampil(SHEETS.PRE, { aksi: "Mampir" }).some((f) => f.key === "bahan")).toBe(false);
  });

  it("#FIN menampilkan Asal hanya saat Kirim", () => {
    expect(fieldTampil(SHEETS.FIN, { aksi: "Kirim" }).some((f) => f.key === "asal")).toBe(true);
    expect(fieldTampil(SHEETS.FIN, { aksi: "Terima" }).some((f) => f.key === "asal")).toBe(false);
  });

  it("#INT Maju menampilkan Ke read-only, Mundur menampilkan Ke pilihan", () => {
    const maju = fieldTampil(SHEETS.INT, { arah: "Maju", dari: "Sanding" });
    const mundur = fieldTampil(SHEETS.INT, { arah: "Mundur", dari: "Packing" });
    expect(maju.find((f) => f.key === "ke")?.type).toBe("otomatis");
    expect(mundur.find((f) => f.key === "ke")?.type).toBe("pilihan");
  });
});

describe("formatTanggal", () => {
  it("memakai DD/MM/YYYY seperti data lama", () => {
    expect(formatTanggal(new Date(2026, 0, 5))).toBe("05/01/2026");
    expect(formatTanggal(new Date(2026, 11, 31))).toBe("31/12/2026");
  });
});
