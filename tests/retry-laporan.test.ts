import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DynamicForm from "@/components/DynamicForm";
import { SHEETS } from "@/config/sheets";
import { bacaTransaksi, kirimTransaksi, siapkanTransaksi, type TransaksiTertunda } from "@/lib/retry-laporan";

class StoragePalsu implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const transaksi: TransaksiTertunda = {
  sheet: "INT",
  nilai: { pic: "Operator", produk: "Produk contoh", dari: "Sanding", jumlah: "12" },
  body: JSON.stringify({ sheet: "INT", data: { pic: "Operator", produk: "Produk contoh", dari: "Sanding", jumlah: 12 }, pic: "Operator", idempotencyKey: "kunci-contoh-123", expectedTargetGeneration: "generasi-lama" }),
};

beforeEach(() => {
  let antrean = Promise.resolve();
  vi.stubGlobal("navigator", { locks: { request: (_nama: string, aksi: () => unknown) => {
    const hasil = antrean.then(aksi);
    antrean = hasil.then(() => {}, () => {});
    return hasil;
  } } });
});

afterEach(() => vi.unstubAllGlobals());

describe("retry transaksi tertunda", () => {
  it("mempertahankan payload dan kunci setelah respons hilang, reload, dan 422 pada retry", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("respons hilang"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, duplikat: true }), { status: 200 }));

    await expect(kirimTransaksi(storage, transaksi, false, kirim)).rejects.toThrow();
    const sesudahReload = bacaTransaksi(storage)!;
    expect(sesudahReload.nilai).toEqual(transaksi.nilai);
    await expect(siapkanTransaksi(storage, { ...transaksi, body: "{}" })).rejects.toThrow();
    expect((await kirimTransaksi(storage, sesudahReload, true, kirim)).status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject(transaksi);
    expect((await kirimTransaksi(storage, bacaTransaksi(storage)!, true, kirim)).status).toBe("sukses");
    expect(bacaTransaksi(storage)).toBeNull();
    expect(kirim.mock.calls.map(([, init]) => init?.body)).toEqual([transaksi.body, transaksi.body, transaksi.body]);
  });

  it("mempertahankan generasi awal dan informasi target berubah saat retry setelah reload", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("respons hilang"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, kode: "TARGET_CHANGED" }), { status: 409 }));
    await expect(kirimTransaksi(storage, transaksi, false, kirim)).rejects.toThrow();
    const pulih = bacaTransaksi(storage)!;
    const hasil = await kirimTransaksi(storage, pulih, true, kirim);
    expect(hasil).toMatchObject({ status: "tidak-pasti", json: { kode: "TARGET_CHANGED" } });
    expect(bacaTransaksi(storage)).toMatchObject(transaksi);
    expect(kirim.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).expectedTargetGeneration)).toEqual(["generasi-lama", "generasi-lama"]);
  });

  it.each([502, 503])("menahan transaksi ketika GAS melaporkan hasil belum aman (%s)", async (status) => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ ok: false, kode: status === 503 ? "PENDING_UNKNOWN" : "IDEMPOTENCY_CONFLICT" }),
      { status },
    ));
    expect((await kirimTransaksi(storage, transaksi, false, kirim)).status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject(transaksi);
  });

  it("mengunci isian dan tombol hapus tetapi menyediakan tombol retry", () => {
    vi.stubGlobal("React", React);
    try {
      const html = renderToStaticMarkup(React.createElement(DynamicForm, {
        def: SHEETS.INT, nilai: transaksi.nilai, errors: {}, produk: ["Produk contoh"],
        vendor: { pre: [], fin: [] }, sedangKirim: false, terkunci: true,
        onUbah: vi.fn(), onSubmit: vi.fn(), onKosongkan: vi.fn(),
      }));
      const inputs = html.match(/<input\b[^>]*>/g) ?? [];
      expect(inputs.length).toBeGreaterThan(0);
      expect(inputs.every((input) => /\sdisabled(?:=|\s|>)/.test(input))).toBe(true);
      const tombol = html.match(/<button\b[^>]*>/g) ?? [];
      expect(tombol.filter((tag) => !tag.includes('type="submit"')).every((tag) => /\sdisabled(?:=|\s|>)/.test(tag))).toBe(true);
      expect(html).toMatch(/<button\b[^>]*disabled[^>]*>Kosongkan<\/button>/);
      expect(html).toMatch(/<button\b[^>]*type="submit"(?![^>]*disabled)[^>]*>[\s\S]*Coba simpan lagi/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("membolehkan perbaikan setelah 4xx pertama yang pasti", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false, errors: { jumlah: "Salah" } }), { status: 422 }));
    expect((await kirimTransaksi(storage, transaksi, false, kirim)).status).toBe("ditolak");
    expect(bacaTransaksi(storage)).toBeNull();
  });

  it("tidak mengirim ketika storage gagal atau transaksi tersimpan berubah", async () => {
    const storage = new StoragePalsu();
    const kirim = vi.fn<typeof fetch>();
    vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("storage gagal"); });
    await expect(siapkanTransaksi(storage, transaksi)).rejects.toThrow();
    await expect(kirimTransaksi(storage, transaksi, false, kirim)).rejects.toThrow();
    expect(kirim).not.toHaveBeenCalled();
  });

  it("tidak mengirim bila storage gagal dibaca setelah transaksi disiapkan", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>();
    vi.spyOn(storage, "getItem").mockImplementation(() => { throw new Error("storage gagal"); });
    await expect(kirimTransaksi(storage, transaksi, true, kirim)).rejects.toThrow();
    expect(kirim).not.toHaveBeenCalled();
  });

  it("mempertahankan transaksi saat permintaan pertama timeout", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 408 }));
    expect((await kirimTransaksi(storage, transaksi, false, kirim)).status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject(transaksi);
  });

  it("melepas kunci saat pengiriman pertama ditolak karena sesi berakhir", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 401 }));
    const hasil = await kirimTransaksi(storage, transaksi, false, kirim);
    expect(hasil.statusHttp).toBe(401);
    expect(hasil.status).toBe("ditolak");
    expect(bacaTransaksi(storage)).toBeNull();
  });

  it("meneruskan status sesi kedaluwarsa tanpa melepas transaksi yang belum pasti", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const kirim = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 401 }));
    const hasil = await kirimTransaksi(storage, transaksi, true, kirim);
    expect(hasil.statusHttp).toBe(401);
    expect(hasil.status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject(transaksi);
  });

  it("menolak dua tab yang bersaing tanpa menimpa transaksi pertama", async () => {
    const storage = new StoragePalsu();
    const lain = { ...transaksi, body: JSON.stringify({ sheet: "INT", data: {}, idempotencyKey: "kunci-lain" }) };
    const hasil = await Promise.allSettled([siapkanTransaksi(storage, transaksi), siapkanTransaksi(storage, lain)]);
    expect(hasil.map((h) => h.status)).toEqual(["fulfilled", "rejected"]);
    expect(bacaTransaksi(storage)).toEqual(transaksi);
  });

  it("gagal tertutup jika Web Locks tidak tersedia", async () => {
    vi.stubGlobal("navigator", {});
    const storage = new StoragePalsu();
    await expect(siapkanTransaksi(storage, transaksi)).rejects.toThrow("Koordinasi antar tab tidak tersedia");
    await expect(kirimTransaksi(storage, transaksi, false, vi.fn())).rejects.toThrow("Koordinasi antar tab tidak tersedia");
    expect(bacaTransaksi(storage)).toBeNull();
  });

  it("tidak menghapus transaksi lain yang berubah saat respons menunggu", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const lain = { ...transaksi, body: JSON.stringify({ sheet: "INT", data: {}, idempotencyKey: "kunci-lain" }) };
    const kirim = vi.fn<typeof fetch>().mockImplementation(async () => {
      storage.setItem("kwas-input:transaksi-tertunda", JSON.stringify(lain));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await expect(kirimTransaksi(storage, transaksi, false, kirim)).rejects.toThrow("tidak dihapus");
    expect(bacaTransaksi(storage)).toEqual(lain);
  });

  it("menunggu pengiriman tab lain dan menjaga retry setelah timeout", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    let gagal!: (error: Error) => void;
    let mulai!: () => void;
    const dimulai = new Promise<void>((resolve) => { mulai = resolve; });
    const pertama = vi.fn<typeof fetch>().mockImplementation(() => {
      mulai();
      return new Promise<Response>((_resolve, reject) => { gagal = reject; });
    });
    const kedua = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 422 }));
    const pengirimanPertama = kirimTransaksi(storage, transaksi, false, pertama);
    await dimulai;
    const pengirimanKedua = kirimTransaksi(storage, transaksi, false, kedua);
    expect(kedua).not.toHaveBeenCalled();
    gagal(new Error("timeout"));
    await expect(pengirimanPertama).rejects.toThrow("timeout");
    expect((await pengirimanKedua).status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject({ ...transaksi, terkirim: true });
  });

  it("menyimpan status tidak pasti lintas tab sebelum permintaan timeout", async () => {
    const storage = new StoragePalsu();
    await siapkanTransaksi(storage, transaksi);
    const timeout = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));
    await expect(kirimTransaksi(storage, transaksi, false, timeout)).rejects.toThrow("timeout");
    const ditolak = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 422 }));
    expect((await kirimTransaksi(storage, transaksi, false, ditolak)).status).toBe("tidak-pasti");
    expect(bacaTransaksi(storage)).toMatchObject({ ...transaksi, terkirim: true });
  });
});
