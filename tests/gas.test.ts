/**
 * Test kontrak payload ke Google Apps Script (dashboard
 * smart-chatops-supplychain) + perilaku klien webhook.
 *
 * Yang diuji di sini adalah bentuk JSON yang diterima GAS, bukan Sheets.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SHEETS } from "@/config/sheets";
import {
  alasanTidakDidukungGas,
  GasConfigError,
  GasError,
  gasAktif,
  kirimLaporanGas,
  noTransaksiGas,
  panggilGas,
  payloadGas,
  relayAktif,
  tahapGas,
  worksheetGas,
} from "@/lib/gas";

const meta = {
  noTransaksi: "TR-INT-key-1",
  sku: "RB103002",
  namaProduk: "Sendok Oval",
  pic: "Budi",
};

describe("pemetaan laporan → payload GAS", () => {
  it("#INT Maju mengirim tahap SANDING → PREFINISHING", () => {
    const { action, data } = payloadGas(
      SHEETS.INT,
      {
        produk: "Sendok Oval",
        arah: "Maju",
        dari: "Sanding",
        ke: "PreFinishing",
        jumlah: 500,
        catatan: "lolos",
      },
      meta
    );

    expect(action).toBe("LOG_INTERNAL");
    expect(data).toMatchObject({
      noTransaksi: "TR-INT-key-1",
      kodeRawBody: "RB103002",
      namaProduk: "Sendok Oval",
      dariStage: "SANDING",
      keStage: "PREFINISHING",
      qty: 500,
      pic: "Budi",
      finishingCategory: "",
      keterangan: "lolos",
    });
  });

  it("#INT menyertakan warna dan alasan Mundur di keterangan", () => {
    const { data } = payloadGas(
      SHEETS.INT,
      {
        arah: "Mundur",
        dari: "Finishing",
        ke: "PreFinishing",
        warna: "MR DIY",
        jumlah: 10,
        alasan: "retak",
        catatan: "sortir",
      },
      meta
    );

    expect(data).toMatchObject({
      dariStage: "FINISHING",
      keStage: "PREFINISHING",
      finishingCategory: "MR DIY",
      keterangan: "Mundur: retak · sortir",
    });
  });

  it("#PRE Terima bahan Vendor", () => {
    const { action, data } = payloadGas(
      SHEETS.PRE,
      {
        vendor: "Londo",
        aksi: "Terima",
        bahan: "Vendor",
        jumlah: 25,
      },
      meta
    );

    expect(action).toBe("LOG_PRE_FINISHING");
    expect(data).toMatchObject({
      vendor: "Londo",
      aksi: "TERIMA",
      sumberBahan: "VENDOR",
      qty: 25,
    });
  });

  it("#PRE Mampir tidak mengirim sumberBahan (transit vendor → INHOUSE)", () => {
    const { data } = payloadGas(
      SHEETS.PRE,
      { vendor: "Londo", aksi: "Mampir", jumlah: 5 },
      meta
    );

    expect(data).toMatchObject({ aksi: "MAMPIR", sumberBahan: "", qty: 5 });
  });

  it("#FIN Kirim memakai Asal sebagai sourceStage", () => {
    const { action, data } = payloadGas(
      SHEETS.FIN,
      {
        vendor: "Aris",
        aksi: "Kirim",
        asal: "PreFinishing",
        warna: "Pendopo",
        jumlah: 40,
      },
      meta
    );

    expect(action).toBe("LOG_FINISHING");
    expect(data).toMatchObject({
      aksi: "KIRIM",
      sourceStage: "PREFINISHING",
      sumberBahan: "PREFINISHING",
      material: "PREFINISHING",
      finishingCategory: "Pendopo",
    });
  });

  it("#FIN Terima tidak mengirim asal (material '-')", () => {
    const { data } = payloadGas(
      SHEETS.FIN,
      { vendor: "Aris", aksi: "Terima", warna: "MR DIY", jumlah: 40 },
      meta
    );

    expect(data).toMatchObject({
      aksi: "TERIMA",
      sourceStage: "",
      material: "-",
      finishingCategory: "MR DIY",
    });
  });

  it("#REJECT Tarik memakai aksi TARIK + alasan", () => {
    const { action, data } = payloadGas(
      SHEETS.REJECT,
      { vendor: "Aris", aksi: "Tarik", jumlah: 3, alasan: "retak" },
      meta
    );

    expect(action).toBe("LOG_REJECT");
    expect(data).toMatchObject({
      aksi: "TARIK",
      qty: 3,
      alasan: "retak",
      keterangan: "retak",
    });
  });

  it("#JUAL mengirim buyer, warna, dan invoice di keterangan", () => {
    const { action, data } = payloadGas(
      SHEETS.JUAL,
      {
        buyer: "MR DIY",
        warna: "Pendopo",
        jumlah: 12,
        invoice: "INV-9",
        catatan: "kirim pagi",
      },
      meta
    );

    expect(action).toBe("LOG_PENJUALAN");
    expect(data).toMatchObject({
      buyer: "MR DIY",
      finishingCategory: "Pendopo",
      qty: 12,
      keterangan: "[Warna Pendopo] · Invoice: INV-9 · kirim pagi",
    });
  });
});

describe("helper GAS", () => {
  it("tahapGas menormalkan nama tahap", () => {
    expect(tahapGas("PreFinishing")).toBe("PREFINISHING");
    expect(tahapGas("SiapPacking")).toBe("SIAPPACKING");
    expect(tahapGas("sanding")).toBe("SANDING");
  });

  it("noTransaksi deterministik per idempotency key", () => {
    expect(noTransaksiGas(SHEETS.INT, "abc")).toBe("TR-INT-abc");
    expect(noTransaksiGas(SHEETS.REJECT, "abc")).toBe("TR-REJ-abc");
  });

  it("reject memakai worksheet LOG_REJECT (huruf besar)", () => {
    expect(worksheetGas(SHEETS.REJECT)).toBe("LOG_REJECT");
    expect(worksheetGas(SHEETS.INT)).toBe("LOG_Internal");
  });

  it("Mundur ditolak karena dashboard hanya mendukung alur maju", () => {
    expect(
      alasanTidakDidukungGas(SHEETS.INT, { arah: "Mundur", dari: "Packing" })
    ).toContain("Mundur");
    expect(alasanTidakDidukungGas(SHEETS.INT, { arah: "Maju" })).toBeNull();
    expect(alasanTidakDidukungGas(SHEETS.PRE, {})).toBeNull();
  });
});

describe("panggilGas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function mockFetch(body: unknown, status = 200) {
    const fn = vi.fn(
      async (_url: string, _init?: RequestInit): Promise<Response> => {
        return new Response(
          typeof body === "string" ? body : JSON.stringify(body),
          { status }
        );
      }
    );
    vi.stubGlobal("fetch", fn);
    vi.stubEnv("CHATOPS_RELAY_URL", "");
    vi.stubEnv("CHATOPS_BASE_URL", "");
    vi.stubEnv("GAS_AUTH_KEY_ID", "form");
    vi.stubEnv("GAS_AUTH_TOKEN", "gas-secret-012345678901234567890123");
    vi.stubEnv("GAS_WEBHOOK_URL", "https://script.google.com/macros/s/x/exec");
    return fn;
  }

  it("mengirim {auth,action,data} sebagai text/plain dan mengembalikan hasil", async () => {
    const fn = mockFetch({
      status: "success",
      code: "OK",
      noTransaksi: "TR-INT-1",
      message: "ok",
    });

    const hasil = await panggilGas("LOG_INTERNAL", { qty: 5 });

    expect(hasil).toMatchObject({
      noTransaksi: "TR-INT-1",
      pesan: "ok",
    });
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "text/plain;charset=utf-8",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      auth: { keyId: "form", token: "gas-secret-012345678901234567890123" },
      action: "LOG_INTERNAL",
      data: { qty: 5 },
    });
  });

  it("melempar GasError 422 saat GAS menolak karena stok kurang", async () => {
    mockFetch({
      status: "error",
      code: "INSUFFICIENT_STOCK",
      message: "Stok kurang",
    });

    await expect(panggilGas("LOG_INTERNAL", {})).rejects.toMatchObject({
      name: "GasError",
      code: "INSUFFICIENT_STOCK",
      status: 422,
      message: "Stok kurang",
    });
  });

  it("melempar GasError 502 saat respons bukan JSON", async () => {
    mockFetch("<html>login</html>");

    await expect(panggilGas("LOG_INTERNAL", {})).rejects.toMatchObject({
      name: "GasError",
      code: "INVALID_RESPONSE",
      status: 502,
    });
  });

  it.each(["GAS_AUTH_KEY_ID", "GAS_AUTH_TOKEN"])(
    "menolak %s yang kosong sebelum menyentuh jaringan",
    async (key) => {
      const fn = mockFetch({ status: "success" });
      vi.stubEnv(key, " ");
      await expect(panggilGas("LOG_INTERNAL", {})).rejects.toBeInstanceOf(GasConfigError);
      expect(fn).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["GAS_AUTH_KEY_ID", "wrong"],
    ["GAS_AUTH_TOKEN", "short"],
  ])("menolak %s tidak valid sebelum menyentuh jaringan", async (key, value) => {
    const fn = mockFetch({ status: "success" });
    vi.stubEnv(key, value);
    await expect(panggilGas("LOG_INTERNAL", {})).rejects.toBeInstanceOf(GasConfigError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("tidak membocorkan respons bukan JSON atau error jaringan", async () => {
    const fn = mockFetch("gas-secret-012345678901234567890123 https://example.test/private");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const invalid = await panggilGas("LOG_INTERNAL", {}).catch((err) => err);
      expect(invalid.message).not.toContain("gas-secret");
      expect(invalid.message).not.toContain("https://example.test/private");
      fn.mockRejectedValueOnce(new Error("gas-secret-012345678901234567890123 https://example.test/private"));
      const network = await panggilGas("LOG_INTERNAL", {}).catch((err) => err);
      expect(network.message).not.toContain("gas-secret");
      expect(network.message).not.toContain("https://example.test/private");
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("tidak membocorkan token atau URL dalam pesan error JSON", async () => {
    mockFetch({ status: "error", code: "GAS_ERROR", message: "gas-secret-012345678901234567890123 https://example.test/private" });
    const error = await panggilGas("LOG_INTERNAL", {}).catch((err) => err);
    expect(error.message).not.toContain("gas-secret");
    expect(error.message).not.toContain("https://example.test/private");
  });

  it("kirimLaporanGas menolak Mundur tanpa memanggil jaringan", async () => {
    const fn = mockFetch({ status: "success" });
    await expect(
      kirimLaporanGas(
        SHEETS.INT,
        { arah: "Mundur", dari: "Packing", ke: "Sanding", jumlah: 1 },
        meta
      )
    ).rejects.toBeInstanceOf(GasError);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("panggilGas lewat relay smart-chatops", () => {
  const asliRelay = process.env.CHATOPS_RELAY_URL;
  const asliToken = process.env.CHATOPS_TOKEN;
  const asliGas = process.env.GAS_WEBHOOK_URL;

  function pulih(key: string, nilai: string | undefined) {
    if (nilai === undefined) delete process.env[key];
    else process.env[key] = nilai;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    pulih("CHATOPS_RELAY_URL", asliRelay);
    pulih("CHATOPS_TOKEN", asliToken);
    pulih("GAS_WEBHOOK_URL", asliGas);
  });

  function mockFetch(body: unknown, status = 200) {
    const fn = vi.fn(
      async (): Promise<Response> =>
        new Response(
          typeof body === "string" ? body : JSON.stringify(body),
          { status }
        )
    );
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("relayAktif/gasAktif mengikuti CHATOPS_RELAY_URL", () => {
    delete process.env.CHATOPS_RELAY_URL;
    delete process.env.GAS_WEBHOOK_URL;
    expect(relayAktif()).toBe(false);
    expect(gasAktif()).toBe(false);

    process.env.CHATOPS_RELAY_URL = "http://127.0.0.1:3000/api/kwas/relay";
    expect(relayAktif()).toBe(true);
    expect(gasAktif()).toBe(true);
  });

  it("mengirim JSON + X-Kwas-Token ke relay, bukan ke GAS", async () => {
    const fn = mockFetch({
      status: "success",
      code: "OK",
      noTransaksi: "TR-INT-1",
      message: "ok",
    });
    process.env.CHATOPS_RELAY_URL = "http://127.0.0.1:3000/api/kwas/relay";
    process.env.CHATOPS_TOKEN = "rahasia";
    vi.stubEnv("GAS_AUTH_KEY_ID", "form-key");
    vi.stubEnv("GAS_AUTH_TOKEN", "gas-secret");
    process.env.GAS_WEBHOOK_URL = "https://script.google.com/macros/s/x/exec";

    const hasil = await panggilGas("LOG_INTERNAL", { qty: 5 });

    expect(hasil).toMatchObject({ noTransaksi: "TR-INT-1", pesan: "ok" });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:3000/api/kwas/relay");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      "X-Kwas-Token": "rahasia",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      action: "LOG_INTERNAL",
      data: { qty: 5 },
    });
  });

  it("menolak tanpa CHATOPS_TOKEN sebelum menyentuh jaringan", async () => {
    const fn = mockFetch({ status: "success" });
    process.env.CHATOPS_RELAY_URL = "http://127.0.0.1:3000/api/kwas/relay";
    delete process.env.CHATOPS_TOKEN;

    await expect(panggilGas("LOG_INTERNAL", {})).rejects.toBeInstanceOf(
      GasConfigError
    );
    expect(fn).not.toHaveBeenCalled();
  });
});
