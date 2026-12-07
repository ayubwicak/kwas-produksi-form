import { describe, it, expect } from "vitest";
import { SHEETS, BAHAN } from "@/config/sheets";
import {
  validasiLaporan,
  parseJumlah,
  buatSkema,
  PESAN,
  type OpsiValidasi,
} from "@/lib/validation";

const master = {
  produk: ["Sendok Kayu Oval", "Telenan Lubang Oval"],
  pre: ["Londo", "Sinar Kayu"],
  fin: ["Aris", "Titik PWJ"],
};

const opsi: OpsiValidasi = { master };

function cek(
  def: Parameters<typeof validasiLaporan>[0],
  data: Record<string, unknown>,
  extra: Partial<OpsiValidasi> = {}
) {
  return validasiLaporan(def, data, { ...opsi, ...extra });
}

/** Ambil pesan error untuk satu field, atau undefined. */
function err(hasil: ReturnType<typeof validasiLaporan>, field: string) {
  return hasil.ok ? undefined : hasil.errors[field];
}

/* ========================================================================== *
 * #INT
 * ========================================================================== */

describe("#INT — internal pabrik", () => {
  const dasar = {
    pic: "Budi",
    produk: "Sendok Kayu Oval",
    arah: "Maju",
    dari: "Sanding",
    jumlah: "500",
  };

  it("menerima laporan valid dan menurunkan Ke = tahap berikutnya", () => {
    const h = cek(SHEETS.INT, dasar);
    expect(h.ok).toBe(true);
    if (h.ok) {
      expect(h.data.ke).toBe("PreFinishing");
      expect(h.data.jumlah).toBe(500);
    }
  });

  it("menolak produk di luar DB_Master", () => {
    const h = cek(SHEETS.INT, { ...dasar, produk: "Produk Karangan" });
    expect(err(h, "produk")).toBe(PESAN.produkTidakDikenal);
  });

  it("menolak bila produk kosong", () => {
    const h = cek(SHEETS.INT, { ...dasar, produk: "" });
    expect(err(h, "produk")).toContain("wajib diisi");
  });

  it("PIC wajib dan spasi saja dianggap kosong", () => {
    expect(err(cek(SHEETS.INT, { ...dasar, pic: "" }), "pic")).toContain("wajib diisi");
    expect(err(cek(SHEETS.INT, { ...dasar, pic: "   " }), "pic")).toContain("wajib diisi");
    expect(cek(SHEETS.INT, { ...dasar, pic: "Ani" }).ok).toBe(true);
  });

  /* ---- Maju ---- */

  it("Maju: Ke diabaikan dari klien dan dihitung dari Dari", () => {
    const h = cek(SHEETS.INT, { ...dasar, dari: "Sanding", ke: "Packing" });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data.ke).toBe("PreFinishing");
  });

  it("Maju: tidak bisa melompat tahap", () => {
    const h = cek(SHEETS.INT, { ...dasar, dari: "Finishing", ke: "Sanding", warna: "Pendopo" });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data.ke).toBe("SiapPacking");
  });

  it("Maju: menolak Dari = Packing (tahap terakhir)", () => {
    const h = cek(SHEETS.INT, { ...dasar, dari: "Packing" });
    expect(err(h, "dari")).toBe(PESAN.tahapTerakhir);
  });

  it("Maju: menolak Dari yang bukan tahap sah", () => {
    const h = cek(SHEETS.INT, { ...dasar, dari: "WW" });
    expect(err(h, "dari")).toBe(PESAN.tahapDariTidakValid);
  });

  /* ---- Mundur ---- */

  it("Mundur: menerima Ke = tahap sebelum Dari (boleh melompat)", () => {
    const h = cek(SHEETS.INT, {
      ...dasar,
      arah: "Mundur",
      dari: "Packing",
      ke: "Sanding",
      alasan: "retak",
      warna: "MR DIY",
    });
    expect(h.ok).toBe(true);
    if (h.ok) {
      expect(h.data.ke).toBe("Sanding");
      expect(h.data.alasan).toBe("retak");
    }
  });

  it("Mundur: Ke wajib diisi", () => {
    const h = cek(SHEETS.INT, {
      ...dasar,
      arah: "Mundur",
      dari: "Packing",
      ke: "",
      alasan: "retak",
    });
    expect(err(h, "ke")).toContain("Ke");
  });

  it("Mundur: Ke tidak boleh tahap sesudah/sama dengan Dari", () => {
    const h = cek(SHEETS.INT, {
      ...dasar,
      arah: "Mundur",
      dari: "Finishing",
      ke: "Packing",
      alasan: "retak",
      warna: "MR DIY",
    });
    expect(err(h, "ke")).toBe(PESAN.keTidakValid);
  });

  it("Mundur: Dari = Sanding tidak sah (tidak ada tahap sebelumnya)", () => {
    const h = cek(SHEETS.INT, { ...dasar, arah: "Mundur", dari: "Sanding", ke: "Sanding", alasan: "x" });
    expect(err(h, "dari")).toBe(PESAN.tahapDariTidakValid);
  });

  it("Mundur: Alasan wajib diisi", () => {
    const h = cek(SHEETS.INT, {
      ...dasar,
      arah: "Mundur",
      dari: "Packing",
      ke: "Sanding",
      alasan: "",
    });
    expect(err(h, "alasan")).toBe("Alasan wajib diisi saat arah Mundur.");
  });

  /* ---- Warna ---- */

  it("warna TIDAK wajib saat Maju dari Sanding", () => {
    expect(cek(SHEETS.INT, { ...dasar, dari: "Sanding" }).ok).toBe(true);
  });

  it("warna WAJIB saat Maju dari PreFinishing/Finishing/SiapPacking", () => {
    for (const dari of ["PreFinishing", "Finishing", "SiapPacking"]) {
      const h = cek(SHEETS.INT, { ...dasar, dari });
      expect(err(h, "warna"), dari).toContain("Warna wajib diisi");
    }
  });

  it("warna TIDAK wajib saat Mundur dari PreFinishing", () => {
    const h = cek(SHEETS.INT, {
      ...dasar,
      arah: "Mundur",
      dari: "PreFinishing",
      ke: "Sanding",
      alasan: "salah kirim",
    });
    expect(h.ok).toBe(true);
  });

  it("warna WAJIB saat Mundur dari Finishing/Packing", () => {
    for (const dari of ["Finishing", "Packing"]) {
      const h = cek(SHEETS.INT, {
        ...dasar,
        arah: "Mundur",
        dari,
        ke: "Sanding",
        alasan: "retak",
      });
      expect(err(h, "warna"), dari).toContain("Warna wajib diisi");
    }
  });

  it("menerima warna MR DIY / Pendopo dan menolak warna lain", () => {
    expect(cek(SHEETS.INT, { ...dasar, dari: "Finishing", warna: "MR DIY" }).ok).toBe(true);
    expect(cek(SHEETS.INT, { ...dasar, dari: "Finishing", warna: "Pendopo" }).ok).toBe(true);
    const salah = cek(SHEETS.INT, { ...dasar, dari: "Finishing", warna: "Biru" });
    expect(err(salah, "warna")).toBe(PESAN.pilihanTidakValid("Warna"));
  });

  it("menolak jumlah 0, negatif, desimal, dan bukan angka", () => {
    for (const jumlah of ["0", "-5", "1.5", "abc"]) {
      const h = cek(SHEETS.INT, { ...dasar, jumlah });
      expect(err(h, "jumlah"), `jumlah=${jumlah}`).toContain("Jumlah");
    }
  });

  it("menerima jumlah dengan pemisah ribuan", () => {
    const h = cek(SHEETS.INT, { ...dasar, jumlah: "1.000" });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data.jumlah).toBe(1000);
  });

  it("catatan opsional", () => {
    expect(cek(SHEETS.INT, { ...dasar }).ok).toBe(true);
    const h = cek(SHEETS.INT, { ...dasar, catatan: "lolos sortir" });
    expect(h.ok && h.data.catatan).toBe("lolos sortir");
  });

  it("membuang Alasan saat Maju (tidak ada data hantu)", () => {
    const h = cek(SHEETS.INT, { ...dasar, alasan: "tidak relevan" });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data.alasan).toBeUndefined();
  });
});

/* ========================================================================== *
 * #PRE
 * ========================================================================== */

describe("#PRE — vendor pre-finishing", () => {
  const dasar = {
    pic: "Budi",
    produk: "Sendok Kayu Oval",
    aksi: "Kirim",
    vendor: "Londo",
    jumlah: "1000",
    bahan: "Kwas",
  };

  it("menerima laporan valid", () => {
    expect(cek(SHEETS.PRE, dasar).ok).toBe(true);
  });

  it("vendor harus dari daftar vendor pre-finishing", () => {
    const h = cek(SHEETS.PRE, { ...dasar, vendor: "Vendor Fiktif" });
    expect(err(h, "vendor")).toBe(PESAN.vendorTidakAda);
  });

  it("menolak vendor finishing di #PRE", () => {
    const h = cek(SHEETS.PRE, { ...dasar, vendor: "Aris" });
    expect(err(h, "vendor")).toBe("Vendor tidak ada di daftar proses ini");
  });

  it("Bahan WAJIB untuk Terima dan Kirim", () => {
    for (const aksi of ["Terima", "Kirim"]) {
      const h = cek(SHEETS.PRE, { ...dasar, aksi, bahan: "" });
      expect(err(h, "bahan"), aksi).toBe("Bahan wajib diisi untuk aksi Terima atau Kirim.");
    }
  });

  it('Bahan "Vendor" hanya boleh untuk aksi Terima', () => {
    const kirim = cek(SHEETS.PRE, { ...dasar, aksi: "Kirim", bahan: "Vendor" });
    expect(err(kirim, "bahan")).toBe(PESAN.bahanVendorHanyaTerima);

    const terima = cek(SHEETS.PRE, { ...dasar, aksi: "Terima", bahan: "Vendor" });
    expect(terima.ok).toBe(true);
  });

  it('Bahan "Kwas" boleh untuk Kirim maupun Terima', () => {
    expect(cek(SHEETS.PRE, { ...dasar, aksi: "Kirim", bahan: "Kwas" }).ok).toBe(true);
    expect(cek(SHEETS.PRE, { ...dasar, aksi: "Terima", bahan: "Kwas" }).ok).toBe(true);
  });

  it("Bahan hanya berisi Vendor dan Kwas", () => {
    expect([...BAHAN]).toEqual(["Vendor", "Kwas"]);
  });

  it("Mampir & Lanjut tidak wajib Bahan dan tidak menyimpan Bahan", () => {
    for (const aksi of ["Mampir", "Lanjut"]) {
      const h = cek(SHEETS.PRE, { ...dasar, aksi, bahan: "" });
      expect(h.ok, aksi).toBe(true);
      if (h.ok) expect(h.data.bahan, aksi).toBeUndefined();
    }
  });

  it("menolak Aksi di luar Terima/Kirim/Mampir/Lanjut", () => {
    const h = cek(SHEETS.PRE, { ...dasar, aksi: "Hapus" });
    expect(err(h, "aksi")).toBe(PESAN.pilihanTidakValid("Aksi"));
  });
});

/* ========================================================================== *
 * #FIN
 * ========================================================================== */

describe("#FIN — vendor finishing", () => {
  const dasar = {
    pic: "Budi",
    produk: "Telenan Lubang Oval",
    warna: "MR DIY",
    vendor: "Aris",
    aksi: "Kirim",
    asal: "Sanding",
    jumlah: "300",
  };

  it("menerima laporan Kirim yang valid", () => {
    expect(cek(SHEETS.FIN, dasar).ok).toBe(true);
  });

  it("menolak vendor pre-finishing di #FIN", () => {
    const h = cek(SHEETS.FIN, { ...dasar, vendor: "Londo" });
    expect(err(h, "vendor")).toBe("Vendor tidak ada di daftar proses ini");
  });

  it("Warna wajib", () => {
    const h = cek(SHEETS.FIN, { ...dasar, warna: "" });
    expect(err(h, "warna")).toContain("wajib diisi");
  });

  it("Warna hanya MR DIY atau Pendopo", () => {
    const h = cek(SHEETS.FIN, { ...dasar, warna: "Hijau" });
    expect(err(h, "warna")).toBe(PESAN.pilihanTidakValid("Warna"));
  });

  it("Asal WAJIB saat Kirim", () => {
    const h = cek(SHEETS.FIN, { ...dasar, asal: "" });
    expect(err(h, "asal")).toBe("Asal wajib dipilih saat mengirim ke vendor finishing.");
  });

  it("Asal hanya Sanding atau PreFinishing", () => {
    const h = cek(SHEETS.FIN, { ...dasar, asal: "Finishing" });
    expect(err(h, "asal")).toBe(PESAN.pilihanTidakValid("Asal"));
  });

  it("Terima tidak butuh Asal dan membuang nilainya", () => {
    const h = cek(SHEETS.FIN, { ...dasar, aksi: "Terima", asal: "Sanding" });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data.asal).toBeUndefined();
  });

  it("menolak Aksi di luar Kirim/Terima", () => {
    const h = cek(SHEETS.FIN, { ...dasar, aksi: "Mampir" });
    expect(err(h, "aksi")).toBe(PESAN.pilihanTidakValid("Aksi"));
  });
});

/* ========================================================================== *
 * #REJECT
 * ========================================================================== */

describe("#REJECT — reject vendor", () => {
  const dasar = {
    pic: "Budi",
    produk: "Sendok Kayu Oval",
    vendor: "Aris",
    aksi: "Lapor",
    jumlah: "12",
    alasan: "Retak",
  };

  it("menerima Lapor dan Tarik", () => {
    expect(cek(SHEETS.REJECT, dasar).ok).toBe(true);
    expect(cek(SHEETS.REJECT, { ...dasar, aksi: "Tarik" }).ok).toBe(true);
  });

  it("memakai daftar vendor finishing", () => {
    const h = cek(SHEETS.REJECT, { ...dasar, vendor: "Londo" });
    expect(err(h, "vendor")).toBe("Vendor tidak ada di daftar proses ini");
  });

  it("Alasan wajib", () => {
    const h = cek(SHEETS.REJECT, { ...dasar, alasan: "" });
    expect(err(h, "alasan")).toContain("wajib diisi");
  });

  it("Aksi hanya Lapor atau Tarik", () => {
    const h = cek(SHEETS.REJECT, { ...dasar, aksi: "Buang" });
    expect(err(h, "aksi")).toBe(PESAN.pilihanTidakValid("Aksi"));
  });

  it("Jumlah harus bulat positif", () => {
    const h = cek(SHEETS.REJECT, { ...dasar, jumlah: "0" });
    expect(err(h, "jumlah")).toContain("Jumlah");
  });
});

/* ========================================================================== *
 * #JUAL
 * ========================================================================== */

describe("#JUAL — penjualan buyer", () => {
  const dasar = {
    pic: "Budi",
    produk: "Telenan Lubang Oval",
    jumlah: "200",
    buyer: "MR DIY",
    warna: "MR DIY",
  };

  it("menerima laporan valid tanpa cek stok (client)", () => {
    expect(cek(SHEETS.JUAL, dasar).ok).toBe(true);
  });

  it("Buyer wajib", () => {
    const h = cek(SHEETS.JUAL, { ...dasar, buyer: "" });
    expect(err(h, "buyer")).toContain("wajib diisi");
  });

  it("Invoice opsional", () => {
    expect(cek(SHEETS.JUAL, dasar).ok).toBe(true);
    const h = cek(SHEETS.JUAL, { ...dasar, invoice: "INV-001" });
    expect(h.ok && h.data.invoice).toBe("INV-001");
  });

  it("menolak jumlah melebihi stok SiapPacking warna tsb", () => {
    const h = cek(SHEETS.JUAL, dasar, { stok: { jumlah: 150, adaBarisTanpaWarna: false } });
    expect(err(h, "jumlah")).toBe(PESAN.stokKurang(150, "MR DIY"));
  });

  it("menerima jumlah tepat sama dengan stok", () => {
    const h = cek(SHEETS.JUAL, dasar, { stok: { jumlah: 200, adaBarisTanpaWarna: false } });
    expect(h.ok).toBe(true);
  });

  it("menolak bila stok tidak dapat dipastikan (ada baris lama tanpa Warna)", () => {
    const h = cek(SHEETS.JUAL, dasar, { stok: { jumlah: 0, adaBarisTanpaWarna: true } });
    expect(err(h, "jumlah")).toBe(PESAN.stokTidakDiketahui("MR DIY"));
  });

  it("menolak bila stok tercatat negatif", () => {
    const h = cek(SHEETS.JUAL, dasar, { stok: { jumlah: -5, adaBarisTanpaWarna: false } });
    expect(err(h, "jumlah")).toBe(PESAN.stokNegatif("MR DIY"));
  });
});

/* ========================================================================== *
 * Lintas-sheet
 * ========================================================================== */

describe("perilaku umum validasi", () => {
  it.each([
    ["1.000", 1000],
    ["1,000", 1000],
    ["1.5", 1.5],
    ["", 0],
  ])("membaca jumlah %s secara konsisten: %s", (input, expected) => {
    expect(parseJumlah(input)).toBe(expected);
    const hasil = cek(SHEETS.INT, {
      pic: "Budi",
      produk: "Sendok Kayu Oval",
      dari: "Sanding",
      jumlah: input,
    });
    if (Number.isInteger(expected) && expected > 0) {
      expect(hasil.ok && hasil.data.jumlah).toBe(expected);
    } else {
      expect(hasil.ok).toBe(false);
    }
  });

  it("hanya mengembalikan error pertama per field", () => {
    const h = cek(SHEETS.INT, { pic: "Budi", produk: "", dari: "", jumlah: "" });
    expect(h.ok).toBe(false);
    if (!h.ok) {
      expect(Object.keys(h.errors).length).toBeLessThanOrEqual(3);
      expect(h.errors.produk).toBeTruthy();
      expect(h.errors.dari).toBeTruthy();
    }
  });

  it("membuang field yang tidak dikenal (tidak ikut tersimpan)", () => {
    const h = cek(SHEETS.INT, {
      pic: "Budi",
      produk: "Sendok Kayu Oval",
      dari: "Sanding",
      jumlah: "5",
      iseng: "harus dibuang",
    });
    expect(h.ok).toBe(true);
    if (h.ok) expect(h.data).not.toHaveProperty("iseng");
  });

  it("setiap sheet menolak isian kosong", () => {
    for (const def of Object.values(SHEETS)) {
      const h = validasiLaporan(def, {}, opsi);
      expect(h.ok, def.key).toBe(false);
    }
  });

  it("setiap sheet menolak PIC yang hanya berisi spasi", () => {
    for (const def of Object.values(SHEETS)) {
      const h = validasiLaporan(def, { pic: "   " }, opsi);
      expect(h.ok, def.key).toBe(false);
      if (!h.ok) expect(h.errors.pic, def.key).toContain("PIC");
    }
  });

  it("skema bisa dipakai langsung (dipakai server)", () => {
    const skema = buatSkema(SHEETS.INT, opsi);
    const hasil = skema.safeParse({
      pic: "Budi",
      produk: "Sendok Kayu Oval",
      arah: "Maju",
      dari: "Sanding",
      jumlah: 100,
    });
    expect(hasil.success).toBe(true);
  });
});
