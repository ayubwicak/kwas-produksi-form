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
process.env.GAS_AUTH_KEY_ID = "form";
process.env.GAS_AUTH_TOKEN = "gas-secret-012345678901234567890123";
delete process.env.CHATOPS_RELAY_URL;
delete process.env.CHATOPS_BASE_URL;

vi.mock("@/lib/auth", () => ({
  sudahLogin: () => true,
  authDiaktifkan: () => false,
  pinBenar: () => true,
  buatSesi: () => {},
  hapusSesi: () => {},
}));

import { POST, GET } from "@/app/api/laporan/route";
import { GET as masterGet } from "@/app/api/master/route";
import { GET as stokGet } from "@/app/api/stok/route";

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
    body: JSON.stringify({ expectedTargetGeneration: "0", ...(body as object) }),
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let dikirim: { auth: { keyId: string; token: string }; action: string; data: Record<string, unknown> }[] = [];
let responsLaporan: Record<string, unknown>;
let generasi: (worksheet: string) => string | undefined;
let dibaca: { worksheet: string; existsOnly: boolean }[] = [];

beforeEach(() => {
  h.fake = new FakeSheets(spreadsheetDashboard());
  dikirim = [];
  dibaca = [];
  generasi = () => "0";
  responsLaporan = { status: "success", code: "OK", noTransaksi: "TR-INT-dari-gas", message: "ok" };
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}"));
    expect(payload.auth).toEqual({ keyId: "form", token: "gas-secret-012345678901234567890123" });
    if (payload.action === "READ_FORM_SHEET") {
      const { worksheet, existsOnly } = payload.data;
      expect(typeof worksheet).toBe("string");
      expect(typeof existsOnly).toBe("boolean");
      dibaca.push({ worksheet, existsOnly });
      const sheet = h.fake.sheets.get(worksheet);
      return new Response(JSON.stringify({
        status: "success",
        detail: { targetGeneration: generasi(worksheet) },
        exists: !!sheet,
        ...(sheet && !existsOnly ? { values: sheet.values } : {}),
      }), { status: 200 });
    }
    dikirim.push(payload);
    return new Response(
      JSON.stringify(responsLaporan),
      { status: 200 }
    );
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("POST /api/laporan — mode GAS", () => {
  it("memisahkan SKU bernama sama untuk master, stok, laporan dan retry; menolak draft lama", async () => {
    const rows = h.fake.sheets.get("DASHBOARD_STOK")!.values;
    rows.push(["A1", "Nama Sama", "", "", "", "", "", "", "", "", "4", "0"]);
    rows.push(["A2", "Nama Sama", "", "", "", "", "", "", "", "", "9", "0"]);
    const master = await (await masterGet()).json();
    expect(master.produk).toEqual(expect.arrayContaining(["Sendok Oval", "Nama Sama (A1)", "Nama Sama (A2)"]));
    for (const [sku, jumlah] of [["A1", 4], ["A2", 9]] as const) {
      const label = `Nama Sama (${sku})`;
      const stok = await stokGet(new Request(`http://localhost/api/stok?produk=${encodeURIComponent(label)}&warna=MR%20DIY`));
      expect(await stok.json()).toMatchObject({ ok: true, jumlah, targetGeneration: "0" });
      const body = { sheet: "JUAL", pic: "Budi", idempotencyKey: `key-product-${sku}`, data: { produk: label, buyer: "MR DIY", warna: "MR DIY", jumlah: 1 } };
      expect((await POST(reqPost(body))).status).toBe(201);
      expect((await POST(reqPost(body))).status).toBe(201);
      expect(dikirim.slice(-2).map((p) => p.data)).toEqual([
        expect.objectContaining({ kodeRawBody: sku, namaProduk: "Nama Sama", expectedTargetGeneration: "0" }),
        expect.objectContaining({ kodeRawBody: sku, namaProduk: "Nama Sama", expectedTargetGeneration: "0" }),
      ]);
      expect(dikirim.at(-1)!.data.noTransaksi).toBe(dikirim.at(-2)!.data.noTransaksi);
    }
    const count = dikirim.length;
    const invalid = { sheet: "JUAL", pic: "Budi", idempotencyKey: "key-stale-name", data: { produk: "Nama Sama", buyer: "MR DIY", warna: "MR DIY", jumlah: 1 } };
    expect((await POST(reqPost(invalid))).status).toBe(422);
    expect((await stokGet(new Request("http://localhost/api/stok?produk=Nama%20Sama&warna=MR%20DIY"))).status).not.toBe(200);
    expect(dikirim).toHaveLength(count);
  });
  it("menolak generasi kosong atau draft lama tanpa mutasi", async () => {
    const body = { sheet: "INT", pic: "Budi", idempotencyKey: "key-stale", data: { produk: "Sendok Oval", arah: "Maju", dari: "Sanding", jumlah: 1 } };
    expect((await POST(reqPost({ ...body, expectedTargetGeneration: undefined }))).status).toBe(409);
    expect((await POST(reqPost({ ...body, expectedTargetGeneration: "lama" }))).status).toBe(409);
    expect(dikirim).toHaveLength(0);
  });

  it("menolak hasil pembacaan master bercampur atau tanpa generasi", async () => {
    const body = { sheet: "PRE", pic: "Budi", idempotencyKey: "key-mixed", data: { produk: "Sendok Oval", vendor: "Londo", aksi: "Terima", bahan: "Vendor", jumlah: 1 } };
    generasi = (sheet) => sheet === "VENDOR_MASTER" ? "1" : "0";
    expect((await POST(reqPost(body))).status).toBe(502);
    generasi = () => undefined;
    expect((await POST(reqPost(body))).status).toBe(502);
    expect(dikirim).toHaveLength(0);
  });

  it("meneruskan penolakan pergantian dari GAS", async () => {
    responsLaporan = { status: "error", code: "TARGET_CHANGED", message: "Muat ulang" };
    const res = await POST(reqPost({ sheet: "INT", pic: "Budi", idempotencyKey: "key-switch", data: { produk: "Sendok Oval", arah: "Maju", dari: "Sanding", jumlah: 1 } }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ kode: "TARGET_CHANGED" });
    expect(dikirim[0].data.expectedTargetGeneration).toBe("0");
  });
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
    expect(dikirim).toHaveLength(1);
    expect(dibaca).toContainEqual({ worksheet: "DASHBOARD_STOK", existsOnly: false });
    expect(dibaca).not.toContainEqual({ worksheet: "VENDOR_MASTER", existsOnly: false });

    const payload = dikirim[0];
    expect(payload.auth).toEqual({ keyId: "form", token: "gas-secret-012345678901234567890123" });
    expect(payload.action).toBe("LOG_INTERNAL");
    expect(payload.data).toMatchObject({
      kodeRawBody: "RB103002",
      namaProduk: "Sendok Oval",
      dariStage: "SANDING",
      keStage: "PREFINISHING",
      qty: 10,
      pic: "Budi",
      noTransaksi: "TR-INT-key-int-1",
      expectedTargetGeneration: "0",
    });

    // Mode GAS tidak boleh menulis langsung ke worksheet.
    expect(h.fake.rowsOf("LOG_Internal")).toHaveLength(0);
  });

  it("idempotency diperiksa GAS dan balasan duplikat diteruskan", async () => {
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
    responsLaporan = { status: "success", code: "OK", duplicate: true, noTransaksi: "TR-INT-key-dup-01", message: "sudah tersimpan" };

    const res = await POST(
      reqPost({
        sheet: "INT",
        pic: "Budi",
        idempotencyKey: "key-dup-01",
        data: { produk: "Sendok Oval", arah: "Maju", dari: "Sanding", jumlah: 5 },
      })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplikat: true });
    expect(dikirim).toHaveLength(1);
    expect(dikirim[0].data.noTransaksi).toBe("TR-INT-key-dup-01");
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

  it("#JUAL melebihi stok ditolak oleh GAS sebagai sumber kebenaran", async () => {
    responsLaporan = { status: "error", code: "INSUFFICIENT_STOCK", message: "Stok tidak cukup" };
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
    expect(dikirim).toHaveLength(1);
    expect(dikirim[0].action).toBe("LOG_PENJUALAN");
  });

  it("retry penjualan diteruskan meskipun saldo sudah berkurang", async () => {
    h.fake.sheets.get("DASHBOARD_STOK")!.values[1][11] = "0";
    responsLaporan = { status: "success", code: "OK", duplicate: true, noTransaksi: "TR-JUAL-key-retry", message: "sudah tersimpan" };
    const res = await POST(reqPost({
      sheet: "JUAL", pic: "Budi", idempotencyKey: "key-retry",
      data: { produk: "Sendok Oval", buyer: "MR DIY", warna: "Pendopo", jumlah: 2 },
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplikat: true });
    expect(dikirim).toHaveLength(1);
    expect(dikirim[0].data.noTransaksi).toBe("TR-JUAL-key-retry");
  });

  it("tidak menganggap ID yang sama dengan data berbeda sebagai sukses", async () => {
    responsLaporan = { status: "error", code: "IDEMPOTENCY_CONFLICT", message: "ID sudah dipakai untuk data berbeda" };
    const res = await POST(reqPost({
      sheet: "INT", pic: "Budi", idempotencyKey: "key-conflict",
      data: { produk: "Sendok Oval", arah: "Maju", dari: "Sanding", jumlah: 9 },
    }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ kode: "IDEMPOTENCY_CONFLICT" });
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
    expect(dibaca).toContainEqual({ worksheet: "VENDOR_MASTER", existsOnly: false });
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
