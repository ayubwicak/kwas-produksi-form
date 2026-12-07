/**
 * Test mode relay untuk jalur BACA: master, stok, dan riwayat diambil dari
 * server smart-chatops, bukan langsung dari Google Sheets. Google Sheets
 * sengaja dibuat melempar error agar terbukti tidak tersentuh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("googleapis", () => ({
  google: {
    auth: { JWT: class {} },
    sheets: () => {
      throw new Error("Google Sheets tidak boleh dipakai di mode relay.");
    },
  },
}));

import { getSheetDef } from "@/config/sheets";
import {
  bacaMaster,
  bacaRiwayatDashboard,
  bacaStokPackingDashboard,
} from "@/lib/google";

const envAwal = {
  CHATOPS_RELAY_URL: process.env.CHATOPS_RELAY_URL,
  CHATOPS_TOKEN: process.env.CHATOPS_TOKEN,
  GAS_WEBHOOK_URL: process.env.GAS_WEBHOOK_URL,
  APP_TIMEZONE: process.env.APP_TIMEZONE,
};

function pulih(key: keyof typeof envAwal) {
  const nilai = envAwal[key];
  if (nilai === undefined) delete process.env[key];
  else process.env[key] = nilai;
}

type Panggilan = { url: string; headers: Record<string, string> };

let panggilan: Panggilan[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

function balasan(json: unknown, status = 200) {
  fetchMock.mockImplementationOnce(async (url: string, init: RequestInit) => {
    panggilan.push({
      url: String(url),
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return new Response(JSON.stringify(json), { status });
  });
}

beforeEach(() => {
  panggilan = [];
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  process.env.CHATOPS_RELAY_URL = "http://127.0.0.1:3000/api/kwas/relay";
  process.env.CHATOPS_TOKEN = "rahasia";
  process.env.APP_TIMEZONE = "Asia/Jakarta";
  delete process.env.GAS_WEBHOOK_URL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  pulih("CHATOPS_RELAY_URL");
  pulih("CHATOPS_TOKEN");
  pulih("GAS_WEBHOOK_URL");
  pulih("APP_TIMEZONE");
});

describe("baca master lewat relay", () => {
  it("memanggil /api/kwas/master dengan token, tanpa Google Sheets", async () => {
    balasan({
      ok: true,
      produk: ["Sendok Oval", "Garpu"],
      vendorPre: ["Londo"],
      vendorFin: ["Aris"],
      produkSku: { "Sendok Oval": "RB103002", Garpu: "RB2" },
      targetGeneration: "0",
    });

    const master = await bacaMaster();

    expect(master).toEqual({
      produk: ["Sendok Oval", "Garpu"],
      vendorPre: ["Londo"],
      vendorFin: ["Aris"],
      produkSku: { "Sendok Oval": "RB103002", Garpu: "RB2" },
      targetGeneration: "0",
    });
    expect(panggilan).toHaveLength(1);
    expect(panggilan[0].url).toBe("http://127.0.0.1:3000/api/kwas/master");
    expect(panggilan[0].headers["X-Kwas-Token"]).toBe("rahasia");
  });

  it("meneruskan pesan error dashboard sebagai SheetsAccessError", async () => {
    balasan({ ok: false, pesan: "Gagal memuat data dashboard." }, 502);

    await expect(bacaMaster()).rejects.toMatchObject({
      name: "SheetsAccessError",
      message: "Gagal memuat data dashboard.",
      status: 502,
    });
  });
});

describe("baca stok lewat relay", () => {
  it("mengirim sku & warna sebagai query", async () => {
    balasan({ ok: true, jumlah: 8, ditemukan: true, targetGeneration: "0" });

    const stok = await bacaStokPackingDashboard("RB103002", "Pendopo");

    expect(stok).toEqual({ jumlah: 8, ditemukan: true });
    const url = new URL(panggilan[0].url);
    expect(url.pathname).toBe("/api/kwas/stok");
    expect(url.searchParams.get("sku")).toBe("RB103002");
    expect(url.searchParams.get("warna")).toBe("Pendopo");
  });
});

describe("baca riwayat lewat relay", () => {
  it("memetakan baris GAS ke RiwayatBaris sesuai layout", async () => {
    const def = getSheetDef("INT");
    expect(def).toBeDefined();

    balasan({
      ok: true,
      hariIni: 3,
      rows: [
        [
          "07/12/2026",
          "TR-INT-1",
          "RB103002",
          "Sendok Oval",
          "SANDING",
          "PREFINISHING",
          "5",
          "Budi",
          "[Warna Pendopo]",
        ],
        ["", "", "", "", "", "", "", "", ""],
      ],
    });

    const hasil = await bacaRiwayatDashboard(def!, 8);

    expect(hasil.hariIni).toBe(3);
    expect(hasil.items).toHaveLength(1);
    expect(hasil.items[0]).toMatchObject({
      id: "TR-INT-1",
      waktu: "07/12/2026",
      pic: "Budi",
    });
    expect(hasil.items[0].ringkasan).toMatchObject({
      Dari: "Sanding",
      Ke: "PreFinishing",
      Jumlah: "5",
      Warna: "Pendopo",
    });

    const url = new URL(panggilan[0].url);
    expect(url.pathname).toBe("/api/kwas/riwayat");
    expect(url.searchParams.get("sheet")).toBe("INT");
    expect(url.searchParams.get("limit")).toBe("8");
    expect(url.searchParams.get("timezone")).toBe("Asia/Jakarta");
  });
});
