import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("googleapis", () => ({ google: { auth: { JWT: vi.fn() }, sheets: () => { throw new Error("service account used"); } } }));
import { bacaMaster, bacaRiwayatDashboard, bacaStokPackingDashboard, bacaTabel, worksheetAda } from "@/lib/google";
import { getSheetDef } from "@/config/sheets";

const token = "test-" + "x".repeat(40);
const env = { ...process.env };

function server() {
  const tables: Record<string, unknown[][]> = {
    DASHBOARD_STOK: [["SKU", "Nama"], [" X ", " Produk ", "", "", "", "", "", "", "", "", 7]],
    VENDOR_MASTER: [["Nama", "Tipe"], ["Vendor A", "pre"]],
    LOG_Internal: [["Tanggal", "ID"], ["01/01/2020", "TX-1", "X", "Produk", "SANDING", "FINISHING", 2, "PIC"]],
  };
  let reads = 0;
  const spreadsheet = {
    getId: () => "sheet-id",
    getSheetByName: (name: string) => tables[name] && ({ getLastRow: () => tables[name].length, getLastColumn: () => tables[name].reduce((max, r) => Math.max(max, r.length), 0) }),
  };
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => key === "GAS_AUTH_FORM_TOKEN" ? token : key === "SHEET_ID" ? "sheet-id" : null }) },
    SpreadsheetApp: { openById: () => spreadsheet },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" }, computeDigest: (_: string, value: string) => [...createHash("sha256").update(value).digest()] },
    Sheets: { Spreadsheets: { Values: { get: (_id: string, range: string, options: unknown) => {
      reads++;
      expect(options).toEqual({ valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING" });
      return { values: tables[range.split("'")[1]] };
    } } } },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
  };
  const doPost = runInNewContext(`${readFileSync("gas/GasAuth.gs", "utf8")}\n${readFileSync("gas/Code_Modular.gs", "utf8")}\n;doPost`, context);
  return { tables, request: (payload: unknown) => JSON.parse(doPost({ postData: { contents: JSON.stringify(payload) } })), get reads() { return reads; } };
}

beforeEach(() => {
  delete process.env.CHATOPS_RELAY_URL;
  delete process.env.CHATOPS_BASE_URL;
  process.env.GAS_WEBHOOK_URL = "https://example.test/exec";
  process.env.GAS_AUTH_KEY_ID = "form";
  process.env.GAS_AUTH_TOKEN = token;
});
afterEach(() => { process.env = { ...env }; vi.unstubAllGlobals(); });

describe("authenticated GAS sheet reads", () => {
  it("loads actual master, stock and history through the authenticated server path", async () => {
    const gas = server();
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => new Response(JSON.stringify(gas.request(JSON.parse(init.body))))));
    expect(await bacaMaster()).toMatchObject({ produk: ["Produk"], vendorPre: ["Vendor A"] });
    expect(await bacaStokPackingDashboard("X", "MR DIY")).toEqual({ jumlah: 7, ditemukan: true });
    expect((await bacaRiwayatDashboard(getSheetDef("INT")!, 10)).items[0].id).toBe("TX-1");
    expect(await worksheetAda("Table4")).toBe(false);
    expect(await bacaTabel("DASHBOARD_STOK")).toMatchObject({ rows: [["X", "Produk", "", "", "", "", "", "", "", "", "7"]] });
  });

  it("rejects missing credentials and disallowed sheets before reading", () => {
    const gas = server();
    expect(gas.request({ action: "READ_FORM_SHEET", data: { worksheet: "DASHBOARD_STOK", existsOnly: false } }).code).toBe("UNAUTHORIZED");
    const result = gas.request({ auth: { keyId: "form", token }, action: "READ_FORM_SHEET", data: { worksheet: "INVENTORY_LEDGER", existsOnly: false } });
    expect(result.code).toBe("INVALID_PAYLOAD");
    expect(JSON.stringify(result)).not.toContain(token);
    expect(gas.reads).toBe(0);
  });

  it("distinguishes empty and missing sheets and rejects oversized sheets", async () => {
    const gas = server();
    gas.tables.DASHBOARD_STOK = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => new Response(JSON.stringify(gas.request(JSON.parse(init.body))))));
    expect(await bacaTabel("DASHBOARD_STOK")).toEqual({ header: [], rows: [] });
    await expect(bacaTabel("Table4")).rejects.toThrow("tidak ditemukan");
    gas.tables.DASHBOARD_STOK = Array.from({ length: 100001 }, () => ["x"]);
    await expect(bacaTabel("DASHBOARD_STOK")).rejects.toThrow("terlalu besar");
  });

  it("propagates upstream errors instead of returning empty master data", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "error", message: "upstream gagal" }))));
    await expect(bacaMaster()).rejects.toThrow("upstream gagal");
  });
});
