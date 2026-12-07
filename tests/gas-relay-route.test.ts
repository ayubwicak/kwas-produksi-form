/**
 * Test integrasi mode relay: POST /api/laporan membaca master lewat
 * smart-chatops dan mengirim laporan ke relay, tanpa menyentuh Google Sheets.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  return {
    sheetsDipanggil: false,
  };
});

vi.mock("googleapis", () => ({
  google: {
    auth: { JWT: class {} },
    sheets: () => {
      h.sheetsDipanggil = true;
      throw new Error("Google Sheets tidak boleh dipakai di mode relay.");
    },
  },
}));

process.env.CHATOPS_RELAY_URL = "http://127.0.0.1:3000/api/kwas/relay";
process.env.CHATOPS_TOKEN = "rahasia";
delete process.env.GAS_WEBHOOK_URL;
process.env.APP_TIMEZONE = "Asia/Jakarta";

vi.mock("@/lib/auth", () => ({
  sudahLogin: () => true,
  authDiaktifkan: () => false,
  pinBenar: () => true,
  buatSesi: () => {},
  hapusSesi: () => {},
}));

import { POST } from "@/app/api/laporan/route";

const MASTER = {
  ok: true,
  produk: ["Sendok Oval"],
  vendorPre: ["Londo"],
  vendorFin: ["Aris"],
  produkSku: { "Sendok Oval": "RB103002" },
  targetGeneration: "0",
};

let dikirim: { action: string; data: Record<string, unknown> }[] = [];
let jawabGas: (payload: {
  action: string;
  data: Record<string, unknown>;
}) => unknown;

function reqPost(body: unknown): Request {
  return new Request("http://localhost/api/laporan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function bodyInternal(extra: Record<string, unknown> = {}) {
  return {
    sheet: "INT",
    pic: "Budi",
    idempotencyKey: "key-relay-1",
    expectedTargetGeneration: "0",
    data: {
      produk: "Sendok Oval",
      arah: "Maju",
      dari: "Sanding",
      jumlah: 10,
      ...extra,
    },
  };
}

beforeEach(() => {
  h.sheetsDipanggil = false;
  dikirim = [];
  jawabGas = (payload) => ({
    status: "success",
    code: "OK",
    noTransaksi: payload.data.noTransaksi,
    message: "ok",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/kwas/master")) {
        return new Response(JSON.stringify(MASTER), { status: 200 });
      }

      expect(init?.headers).toMatchObject({
        "X-Kwas-Token": "rahasia",
        "Content-Type": "application/json",
      });
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        action: string;
        data: Record<string, unknown>;
      };
      dikirim.push(payload);
      return new Response(JSON.stringify(jawabGas(payload)), { status: 200 });
    })
  );
});

describe("POST /api/laporan — mode relay", () => {
  it("tetap menerima laporan melalui relay di produksi", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const res = await POST(reqPost(bodyInternal()));
      expect(res.status).toBe(201);
      expect(dikirim).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("membaca master dari relay dan mengirim LOG_INTERNAL", async () => {
    const res = await POST(reqPost(bodyInternal()));

    expect(res.status).toBe(201);
    expect(dikirim).toHaveLength(1);
    expect(dikirim[0].action).toBe("LOG_INTERNAL");
    expect(dikirim[0].data).toMatchObject({
      kodeRawBody: "RB103002",
      namaProduk: "Sendok Oval",
      dariStage: "SANDING",
      keStage: "PREFINISHING",
      qty: 10,
      pic: "Budi",
      noTransaksi: "TR-INT-key-relay-1",
    });
    expect(h.sheetsDipanggil).toBe(false);
  });

  it("balasan DUPLICATE dari GAS diteruskan sebagai duplikat", async () => {
    jawabGas = (payload) => ({
      status: "success",
      code: "DUPLICATE",
      duplicate: true,
      noTransaksi: payload.data.noTransaksi,
      message: "Transaksi ini sudah tercatat sebelumnya.",
    });

    const res = await POST(reqPost(bodyInternal({ idempotencyKey: "key-dup" })));

    expect(res.status).toBe(200);
    const json = (await res.json()) as { duplikat?: boolean; pesan?: string };
    expect(json.duplikat).toBe(true);
    expect(json.pesan).toContain("sudah tercatat");
  });

  it("kode error bisnis relay tetap menjadi 422", async () => {
    jawabGas = () => ({
      status: "error",
      code: "INSUFFICIENT_STOCK",
      message: "Stok Packing tidak cukup.",
    });

    const res = await POST(reqPost(bodyInternal()));

    expect(res.status).toBe(422);
    const json = (await res.json()) as { kode?: string; pesan?: string };
    expect(json.kode).toBe("INSUFFICIENT_STOCK");
    expect(json.pesan).toContain("tidak cukup");
  });
});
