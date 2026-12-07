/**
 * Test integrasi mode GAS: POST /api/laporan mengirim payload ke webhook
 * Google Apps Script (bukan append langsung ke LOG_*), memakai master dari
 * DASHBOARD_STOK, dan menolak laporan yang tidak didukung dashboard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSheets } from "./fake-sheets";

const h = vi.hoisted(() => {
  return { fake: null as unknown as import("./fake-sheets").FakeSheets };
});

vi.mock("googleapis", async () => {
  const { fakeClientGetter } = await import("./fake-sheets");
  return {
    google: {
      auth: { JWT: class { constructor() {} } },
      sheets: () => fakeClientGetter(() => h.fake),
    },
  };
});

process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.com";
process.env.GOOGLE_PRIVATE_KEY =
  "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----";
process.env.SHEET_ID = "fake-sheet-id";
process.env.APP_TIMEZONE = "Asia/Jakarta";
process.env.GAS_WEBHOOK_URL = "https://script.google.com/macros/s/x/exec";

vi.mock("@/lib/auth", () => ({
  sudahLogin: () => true,
  authDiaktifkan: () => false,
  pinBenar: () => true,
  buatSesi: () => {},
  hapusSesi: () => {},
}));

import { POST, GET } from "@/app/api/laporan/route";

/* -------------------------------------------------------------------------- *
 * Spreadsheet contoh dengan layout dashboard
 * -------------------------------------------------------------------------- */

function spreadsheetDashboard() {
  const dashboardHeader = [
    "Kode Raw Body",
    "Nama Produk",
    "Vendor Pre",
    "Vendor Fin",
    "Sanding",
    "PreFinishing",
    "Finishing MR DIY",
    "Finishing Pendopo",
    "SiapPacking MR DIY",
    "SiapPacking Pendopo",
    "Packing MR DIY",
    "Packing Pendopo",
    "Total Reject",
    "Total Aset",
  ];

  return [
    {
      title: "DASHBOARD_STOK",
      values: [
        dashboardHeader,
        ["RB103002", "Sendok Oval", "0", "0", "100", "50", "20", "10", "15", "5", "8", "3", "0", "0"],
      ],
    },
    {
      title: "VENDOR_MASTER",
      values: [
        ["Kode Vendor", "Nama Vendor", "Tipe Vendor", "Kontak", "HP", "Alamat"],
        ["V1", "Londo", "Pre-Finishing", "", "", ""],
        ["V2", "Aris", "Finishing", "", "", ""],
      ],
    },
    {
      title: "LOG_Internal",
      values: [
        ["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Dari Stage", "Ke Stage", "Qty", "PIC", "Keterangan"],
      ],
    },
    {
      title: "LOG_PreFinishing",
      values: [
        ["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Vendor", "Aksi", "Qty", "Bahan", "PIC", "Keterangan"],
      ],
    },
    {
      title: "LOG_Finishing",
      values: [
        ["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Vendor", "Aksi", "Qty", "Material", "PIC", "Keterangan"],
      ],
    },
    {
      title: "LOG_Penjualan",
      values: [
        ["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Buyer", "Qty", "PIC", "Keterangan"],
      ],
    },
    {
      title: "LOG_REJECT",
      values: [
        ["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Vendor", "Aksi", "Qty", "PIC", "Alasan"],
      ],
    },
  ];
}

function reqPost(body: unknown): Request {
  return new Request("http://localhost/api/laporan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let dikirim: { action: string; data: Record<string, unknown> }[] = [];

beforeEach(() => {
  h.fake = new FakeSheets(spreadsheetDashboard());
  dikirim = [];
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    dikirim.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(
      JSON.stringify({
        status: "success",
        code: "OK",
        noTransaksi: "TR-INT-dari-gas",
        message: "ok",
      }),
      { status: 200 }
    );
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("POST /api/laporan — mode GAS", () => {
  it("#INT mengirim LOG_INTERNAL, bukan append ke LOG_Internal", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-int-1",
        data: {
          produk: "Sendok Oval",
          arah: "Maju",
          dari: "Sanding",
          jumlah: 10,
        },
      })
    );

    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const payload = dikirim[0];
    expect(payload.action).toBe("LOG_INTERNAL");
    expect(payload.data).toMatchObject({
      kodeRawBody: "RB103002",
      namaProduk: "Sendok Oval",
      dariStage: "SANDING",
      keStage: "PREFINISHING",
      qty: 10,
      pic: "Budi",
      noTransaksi: "TR-INT-key-int-1",
    });

    // Mode GAS tidak boleh menulis langsung ke worksheet.
    expect(h.fake.rowsOf("LOG_Internal")).toHaveLength(0);
  });

  it("idempotency: No Transaksi yang sudah ada tidak dikirim ulang", async () => {
    h.fake.sheets.get("LOG_Internal")!.values.push([
      "05/12/2026",
      "TR-INT-key-dup-01",
      "RB103002",
      "Sendok Oval",
      "Sanding",
      "PreFinishing",
      "5",
      "Budi",
      "",
    ]);

    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-dup-01",
        data: { produk: "Sendok Oval", arah: "Maju", dari: "Sanding", jumlah: 5 },
      })
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { duplikat?: boolean }).duplikat).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("menolak arah Mundur dengan pesan yang jelas", async () => {
    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-mundur",
        data: {
          produk: "Sendok Oval",
          arah: "Mundur",
          dari: "Packing",
          ke: "Sanding",
          warna: "MR DIY",
          jumlah: 1,
          alasan: "salah input",
        },
      })
    );

    expect(res.status).toBe(422);
    const json = (await res.json()) as { kode?: string; pesan?: string };
    expect(json.kode).toBe("UNSUPPORTED_BACKWARD");
    expect(json.pesan).toContain("Mundur");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("#JUAL memakai stok Packing dashboard dan mengirim LOG_PENJUALAN", async () => {
    const res = await POST(
      reqPost({
        sheet: "JUAL",
        pic: "Budi",
        idempotencyKey: "key-jual-1",
        data: {
          produk: "Sendok Oval",
          buyer: "MR DIY",
          warna: "Pendopo",
          jumlah: 2,
        },
      })
    );

    expect(res.status).toBe(201);
    const payload = dikirim[0];
    expect(payload.action).toBe("LOG_PENJUALAN");
    expect(payload.data).toMatchObject({
      buyer: "MR DIY",
      finishingCategory: "Pendopo",
      qty: 2,
    });
  });

  it("#JUAL melebihi stok Packing ditolak sebelum menghubungi GAS", async () => {
    const res = await POST(
      reqPost({
        sheet: "JUAL",
        pic: "Budi",
        idempotencyKey: "key-jual-2",
        data: {
          produk: "Sendok Oval",
          buyer: "MR DIY",
          warna: "Pendopo",
          jumlah: 100,
        },
      })
    );

    expect(res.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("#PRE mengirim vendor dan aksi yang dikenal GAS", async () => {
    const res = await POST(
      reqPost({
        sheet: "PRE",
        pic: "Budi",
        idempotencyKey: "key-pre-1",
        data: { produk: "Sendok Oval", vendor: "Londo", aksi: "Terima", bahan: "Vendor", jumlah: 7 },
      })
    );

    expect(res.status).toBe(201);
    const payload = dikirim[0];
    expect(payload.action).toBe("LOG_PRE_FINISHING");
    expect(payload.data).toMatchObject({
      vendor: "Londo",
      aksi: "TERIMA",
      sumberBahan: "VENDOR",
      qty: 7,
    });
  });
});

describe("GET /api/laporan — riwayat layout GAS", () => {
  it("membaca kolom LOG_Internal milik GAS", async () => {
    h.fake.sheets.get("LOG_Internal")!.values.push([
      "05/12/2026",
      "TR-INT-x",
      "RB103002",
      "Sendok Oval",
      "Sanding",
      "PreFinishing",
      "12",
      "Budi",
      "[Warna MR DIY] lolos",
    ]);

    const res = await GET(new Request("http://localhost/api/laporan?sheet=INT&limit=8"));
    const json = (await res.json()) as {
      ok?: boolean;
      items?: { id: string; pic: string; ringkasan: Record<string, string> }[];
      hariIni?: number;
    };

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.items?.[0]).toMatchObject({
      id: "TR-INT-x",
      pic: "Budi",
      ringkasan: {
        Dari: "Sanding",
        Ke: "PreFinishing",
        Jumlah: "12",
        Warna: "MR DIY",
      },
    });
  });

  it("merapikan aksi LOG_REJECT milik GAS (LAPOR_DI_VENDOR → Lapor)", async () => {
    h.fake.sheets.get("LOG_REJECT")!.values.push([
      "05/12/2026",
      "TR-REJ-x",
      "RB103002",
      "Sendok Oval",
      "Aris",
      "LAPOR_DI_VENDOR",
      "3",
      "Budi",
      "retak",
    ]);

    const res = await GET(
      new Request("http://localhost/api/laporan?sheet=REJECT&limit=8")
    );
    const json = (await res.json()) as {
      items?: { ringkasan: Record<string, string> }[];
    };

    expect(json.items?.[0]?.ringkasan).toMatchObject({
      Aksi: "Lapor",
      Vendor: "Aris",
      Jumlah: "3",
      Alasan: "retak",
    });
  });
});
