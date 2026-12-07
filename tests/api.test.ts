/**
 * Test integrasi alur API: validasi → buildRow → append ke worksheet yang benar,
 * termasuk idempotency, auto-create LOG_Reject, dan penolakan #JUAL melebihi stok.
 *
 * Google Sheets diganti fake in-memory; tidak ada kredensial yang dibutuhkan.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { FakeSheets, spreadsheetContoh } from "./fake-sheets";

/* --- Ganti klien Google Sheets dengan fake in-memory ---------------------- */

// `vi.mock` di-hoist ke atas file, jadi variabel bersama harus dibuat lewat
// vi.hoisted agar bisa dirujuk di dalam factory.
const h = vi.hoisted(() => {
  return { fake: null as unknown as import("./fake-sheets").FakeSheets };
});

// Mock di level library `googleapis`, sehingga src/lib/google.ts asli
// (termasuk validasi env & pemetaan error) tetap ikut diuji.
vi.mock("googleapis", async () => {
  const { fakeClientGetter } = await import("./fake-sheets");
  return {
    google: {
      auth: { JWT: class { constructor() {} } },
      sheets: () => fakeClientGetter(() => h.fake),
    },
  };
});

// Kredensial palsu: cukup agar src/lib/google.ts lolos pemeriksaan env.
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.com";
process.env.GOOGLE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----";
process.env.SHEET_ID = "fake-sheet-id";
process.env.APP_TIMEZONE = "Asia/Jakarta";

vi.mock("@/lib/auth", () => ({
  sudahLogin: () => true,
  authDiaktifkan: () => false,
  pinBenar: () => true,
  buatSesi: () => {},
  hapusSesi: () => {},
}));

import { POST, GET } from "@/app/api/laporan/route";
import { GET as GET_MASTER } from "@/app/api/master/route";

function reqPost(body: unknown): Request {
  return new Request("http://localhost/api/laporan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function reqGet(qs: string): Request {
  return new Request(`http://localhost/api/laporan?${qs}`);
}

beforeEach(() => {
  h.fake = new FakeSheets(spreadsheetContoh());
});

/* ========================================================================== *
 * GET /api/master
 * ========================================================================== */

describe("GET /api/master", () => {
  it("mengembalikan produk dari DB_Master dan vendor terpisah per proses", async () => {
    const res = await GET_MASTER();
    const json = (await res.json()) as {
      produk: string[];
      vendorPre: string[];
      vendorFin: string[];
    };
    expect(res.status).toBe(200);
    expect(json.produk).toContain("Sendok Oval");
    expect(json.produk).toContain("Talenan Lubang Oval");
    // Table4 = vendor pre-finishing, Table5 = vendor finishing. Tidak digabung.
    expect(json.vendorPre).toEqual(["Londo", "Titik PWJ"]);
    expect(json.vendorFin).toEqual(["Aris"]);
  });

  it("vendor tiap proses tidak tercampur", async () => {
    const json = (await (await GET_MASTER()).json()) as {
      vendorPre: string[];
      vendorFin: string[];
    };
    for (const v of json.vendorPre) expect(json.vendorFin).not.toContain(v);
    for (const v of json.vendorFin) expect(json.vendorPre).not.toContain(v);
  });
});

/* ========================================================================== *
 * POST — lima sheet
 * ========================================================================== */

describe("POST /api/laporan — menyimpan ke worksheet yang benar", () => {
  const meta = {
    pic: "Budi",
    idempotencyKey: "key-0001-abcd",
  };

  it("#INT menulis ke LOG_Internal dengan Ke otomatis & Kode Raw Body", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: meta.pic,
        idempotencyKey: meta.idempotencyKey,
        data: { produk: "Sendok Oval", dari: "Sanding", jumlah: 500, catatan: "lolos" },
      })
    );
    expect(res.status).toBe(201);

    const [row] = h.fake.rowsOf("LOG_Internal");
    expect(row[0]).toMatch(/^TR-INT-\d{3}$/);
    expect(row[1]).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(row[2]).toBe("RB103002"); // Kode Raw Body, bukan 3106613
    expect(row[3]).toBe("Sendok Oval");
    expect(row[4]).toBe("Sanding");
    expect(row[5]).toBe("PreFinishing"); // otomatis
    expect(row[6]).toBe("Budi");
    expect(row[7]).toBe("500");
    expect(row[8]).toBe("lolos");
  });

  it("#PRE menulis Status Gerakan yang dikenali dashboard", async () => {
    await POST(
      reqPost({
        sheet: "PRE",
        pic: meta.pic,
        idempotencyKey: "key-pre-1",
        data: { produk: "Sendok Oval", aksi: "Kirim", vendor: "Londo", jumlah: 1000, bahan: "Kwas" },
      })
    );
    const [row] = h.fake.rowsOf("LOG_PreFinishing");
    expect(row[2]).toBe("RB103002");
    expect(row[4]).toBe("Londo");
    expect(row[5]).toBe("Kirim ke Vendor");
    expect(row[6]).toBe("1000");
    expect(row[8]).toBe("Kwas");
  });

  it("#PRE Mampir tidak mengubah WIP (status tidak dikenali SUMIFS)", async () => {
    await POST(
      reqPost({
        sheet: "PRE",
        pic: meta.pic,
        idempotencyKey: "key-pre-2",
        data: { produk: "Sendok Oval", aksi: "Mampir", vendor: "Londo", jumlah: 50 },
      })
    );
    const [row] = h.fake.rowsOf("LOG_PreFinishing");
    expect(row[5]).toBe("Mampir");
  });

  it("#FIN menulis Warna & Asal, status Terima dr Vendor", async () => {
    await POST(
      reqPost({
        sheet: "FIN",
        pic: meta.pic,
        idempotencyKey: "key-fin-1",
        data: { produk: "Talenan Lubang Oval", warna: "MR DIY", vendor: "Aris", aksi: "Kirim", asal: "Sanding", jumlah: 300 },
      })
    );
    const [row] = h.fake.rowsOf("LOG_Finishing");
    expect(row[2]).toBe("RB201001");
    expect(row[5]).toBe("Kirim ke Vendor");
    expect(row[6]).toBe("300");
    expect(row[8]).toBe("MR DIY");
    expect(row[9]).toBe("Sanding");
  });

  it("#REJECT membuat worksheet LOG_Reject otomatis beserta header", async () => {
    expect(h.fake.sheets.has("LOG_Reject")).toBe(false);

    const res = await POST(
      reqPost({
        sheet: "REJECT",
        pic: meta.pic,
        idempotencyKey: "key-rej-1",
        data: { produk: "Sendok Oval", vendor: "Aris", aksi: "Tarik", jumlah: 12, alasan: "Retak" },
      })
    );
    expect(res.status).toBe(201);
    expect(h.fake.sheets.has("LOG_Reject")).toBe(true);
    expect(h.fake.sheets.get("LOG_Reject")!.values[0]).toContain("Alasan");
    expect(h.fake.rowsOf("LOG_Reject")[0][0]).toMatch(/^TR-REJ-\d{3}$/);
  });

  it("#JUAL menolak jumlah melebihi stok SiapPacking", async () => {
    // Stok: FIN Terima 100 (MR DIY) − JUAL 0 = 100
    await POST(
      reqPost({
        sheet: "FIN",
        pic: meta.pic,
        idempotencyKey: "key-fin-stok",
        data: { produk: "Talenan Lubang Oval", warna: "MR DIY", vendor: "Aris", aksi: "Terima", jumlah: 100 },
      })
    );

    const res = await POST(
      reqPost({
        sheet: "JUAL",
        pic: meta.pic,
        idempotencyKey: "key-jual-1",
        data: { produk: "Talenan Lubang Oval", jumlah: 150, buyer: "MR DIY", warna: "MR DIY" },
      })
    );
    expect(res.status).toBe(422);
    const json = (await res.json()) as { errors: Record<string, string> };
    expect(json.errors.jumlah).toContain("hanya 100");
  });

  it("#JUAL berhasil bila jumlah <= stok dan memotong stok berikutnya", async () => {
    await POST(
      reqPost({
        sheet: "FIN",
        pic: meta.pic,
        idempotencyKey: "key-fin-stok2",
        data: { produk: "Talenan Lubang Oval", warna: "MR DIY", vendor: "Aris", aksi: "Terima", jumlah: 300 },
      })
    );

    const ok = await POST(
      reqPost({
        sheet: "JUAL",
        pic: meta.pic,
        idempotencyKey: "key-jual-2",
        data: { produk: "Talenan Lubang Oval", jumlah: 200, buyer: "MR DIY", warna: "MR DIY", invoice: "INV-9" },
      })
    );
    expect(ok.status).toBe(201);

    // Sisa 100 → permintaan 150 harus ditolak sekarang.
    const tolak = await POST(
      reqPost({
        sheet: "JUAL",
        pic: meta.pic,
        idempotencyKey: "key-jual-3",
        data: { produk: "Talenan Lubang Oval", jumlah: 150, buyer: "MR DIY", warna: "MR DIY" },
      })
    );
    expect(tolak.status).toBe(422);
  });
});

/* ========================================================================== *
 * Idempotency & validasi server
 * ========================================================================== */

describe("POST /api/laporan — idempotency", () => {
  it("menolak seluruh penulisan mode lama di produksi tanpa mengubah Sheets", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CHATOPS_RELAY_URL", "");
    vi.stubEnv("CHATOPS_BASE_URL", "");
    vi.stubEnv("GAS_WEBHOOK_URL", "");
    try {
      for (const sheet of ["INT", "PRE", "FIN", "REJECT", "JUAL"]) {
        const response = await POST(reqPost({ sheet, idempotencyKey: "key-produksi-123", data: {} }));
        expect(response.status, sheet).toBe(403);
        expect((await response.json()).kode).toBe("MODE_LAMA_DINONAKTIFKAN");
      }
      expect(h.fake.appends).toHaveLength(0);
      expect(h.fake.sheets.has("LOG_Reject")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("menolak penyimpanan bila header idempotency tidak tersedia", async () => {
    const header = h.fake.sheets.get("LOG_Internal")!.values[0];
    header.splice(header.indexOf("Idempotency Key"), 1);
    const response = await POST(reqPost({
      sheet: "INT",
      pic: "Budi",
      idempotencyKey: "key-header-hilang",
      data: { produk: "Sendok Oval", dari: "Sanding", jumlah: 10 },
    }));
    expect(response.status).toBe(500);
    expect((await response.json()).pesan).toContain("Header worksheet");
    expect(h.fake.rowsOf("LOG_Internal")).toHaveLength(0);
  });

  it("klik ganda dengan key sama hanya membuat satu baris", async () => {
    const body = {
      sheet: "INT",
      pic: "Budi",
      idempotencyKey: "key-dobel-sama",
      data: { produk: "Sendok Oval", dari: "Sanding", jumlah: 10 },
    };

    const [a, b] = await Promise.all([POST(reqPost(body)), POST(reqPost(body))]);
    expect([a.status, b.status].sort()).toEqual([201, 200].sort());

    const rows = h.fake.rowsOf("LOG_Internal");
    expect(rows).toHaveLength(1);
  });

  it("key berbeda membuat baris berbeda dengan ID berurutan", async () => {
    for (const k of ["key-a-1111", "key-b-2222"]) {
      await POST(
        reqPost({
          sheet: "INT",
          pic: "Budi",
          idempotencyKey: k,
          data: { produk: "Sendok Oval", dari: "Sanding", jumlah: 5 },
        })
      );
    }
    const ids = h.fake.rowsOf("LOG_Internal").map((r) => r[0]);
    expect(ids).toEqual(["TR-INT-001", "TR-INT-002"]);
  });
});

describe("POST /api/laporan — validasi server", () => {
  it("menolak produk di luar DB_Master", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-x-1234",
        data: { produk: "Produk Karangan", dari: "Sanding", jumlah: 5 },
      })
    );
    expect(res.status).toBe(422);
    const json = (await res.json()) as { errors: Record<string, string> };
    expect(json.errors.produk).toContain("DB_Master");
    expect(h.fake.rowsOf("LOG_Internal")).toHaveLength(0);
  });

  it("menolak Warna kosong saat tahap tujuan Finishing", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-y-1234",
        data: { produk: "Sendok Oval", dari: "PreFinishing", jumlah: 5 },
      })
    );
    expect(res.status).toBe(422);
    const json = (await res.json()) as { errors: Record<string, string> };
    expect(json.errors.warna).toContain("Warna wajib diisi");
  });

  it("menolak Bahan Vendor untuk aksi Kirim (#PRE)", async () => {
    const res = await POST(
      reqPost({
        sheet: "PRE",
        pic: "Budi",
        idempotencyKey: "key-z-1234",
        data: { produk: "Sendok Oval", aksi: "Kirim", vendor: "Londo", jumlah: 5, bahan: "Vendor" },
      })
    );
    expect(res.status).toBe(422);
    const json = (await res.json()) as { errors: Record<string, string> };
    expect(json.errors.bahan).toContain('Bahan "Vendor" hanya boleh');
  });

  it("menolak sheet yang tidak dikenal", async () => {
    const res = await POST(
      reqPost({ sheet: "AWAL", pic: "Budi", idempotencyKey: "key-q-1234", data: {} })
    );
    expect(res.status).toBe(400);
  });

  it("menolak PIC kosong", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "",
        idempotencyKey: "key-w-1234",
        data: { produk: "Sendok Oval", dari: "Sanding", jumlah: 5 },
      })
    );
    expect(res.status).toBe(400);
  });
});

/* ========================================================================== *
 * GET riwayat
 * ========================================================================== */

describe("GET /api/laporan", () => {
  it("mengembalikan 8 baris terbaru secara terbalik", async () => {
    for (let i = 1; i <= 10; i++) {
      await POST(
        reqPost({
          sheet: "INT",
          pic: "Budi",
          idempotencyKey: `key-riwayat-${i}`,
          data: { produk: "Sendok Oval", dari: "Sanding", jumlah: i },
        })
      );
    }

    const res = await GET(reqGet("sheet=INT&limit=8"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      items: { id: string }[];
      hariIni: number;
    };
    expect(json.items).toHaveLength(8);
    // Terbaru lebih dulu.
    expect(json.items[0].id).toBe("TR-INT-010");
    expect(json.items[7].id).toBe("TR-INT-003");
  });

  it("menolak sheet tidak dikenal", async () => {
    const res = await GET(reqGet("sheet=NGAWUR"));
    expect(res.status).toBe(400);
  });
});

/* ========================================================================== *
 * GET /api/stok — pratinjau stok untuk #JUAL
 * ========================================================================== */

describe("GET /api/stok", () => {
  it("mengembalikan stok per warna dari FIN Terima − JUAL", async () => {
    await POST(
      reqPost({
        sheet: "FIN",
        pic: "Budi",
        idempotencyKey: "key-stok-fin",
        data: { produk: "Talenan Lubang Oval", warna: "Pendopo", vendor: "Aris", aksi: "Terima", jumlah: 750 },
      })
    );

    const { GET: GET_STOK } = await import("@/app/api/stok/route");
    const res = await GET_STOK(
      new Request(
        "http://localhost/api/stok?produk=Talenan%20Lubang%20Oval&warna=Pendopo"
      )
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { jumlah: number; adaBarisTanpaWarna: boolean };
    expect(json.jumlah).toBe(750);
    expect(json.adaBarisTanpaWarna).toBe(false);
  });

  it("memisahkan stok antar warna", async () => {
    await POST(
      reqPost({
        sheet: "FIN",
        pic: "Budi",
        idempotencyKey: "key-stok-mrdiy",
        data: { produk: "Talenan Lubang Oval", warna: "MR DIY", vendor: "Aris", aksi: "Terima", jumlah: 40 },
      })
    );

    const { GET: GET_STOK } = await import("@/app/api/stok/route");
    const res = await GET_STOK(
      new Request("http://localhost/api/stok?produk=Talenan%20Lubang%20Oval&warna=Pendopo")
    );
    const json = (await res.json()) as { jumlah: number };
    expect(json.jumlah).toBe(0); // Pendopo tidak terisi
  });

  it("menolak parameter yang tidak lengkap atau warna tak dikenal", async () => {
    const { GET: GET_STOK } = await import("@/app/api/stok/route");
    expect((await GET_STOK(new Request("http://localhost/api/stok"))).status).toBe(400);
    expect(
      (
        await GET_STOK(
          new Request("http://localhost/api/stok?produk=Sendok%20Oval&warna=Biru")
        )
      ).status
    ).toBe(400);
  });
});
