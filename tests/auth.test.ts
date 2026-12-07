import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

const state = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => state.value ? { value: state.value } : undefined,
    set: (cookie: { value: string }) => { state.value = cookie.value; },
    delete: () => { state.value = ""; },
  }),
}));

import { authDiaktifkan, buatSesi, pinBenar, sudahLogin } from "@/lib/auth";
import { POST } from "@/app/api/auth/route";

describe("masa berlaku sesi bersama", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    state.value = "";
  });

  it("menolak akses produksi tanpa sandi, termasuk cookie palsu", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_PIN", "");
    const dibuat = Math.floor(Date.now() / 1000);
    const tanda = createHmac("sha256", "").update(`kwas-input-session-v2:${dibuat}`).digest("hex");
    state.value = `${dibuat}.${tanda}`;
    expect(authDiaktifkan()).toBe(true);
    expect(pinBenar("apapun")).toBe(false);
    expect(await sudahLogin()).toBe(false);
  });

  it("mengizinkan pengembangan tanpa sandi", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_PIN", "");
    expect(authDiaktifkan()).toBe(false);
    expect(await sudahLogin()).toBe(true);
  });

  it("endpoint menolak login produksi tanpa sandi konfigurasi", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_PIN", "");
    const response = await POST(new Request("http://localhost/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "apapun" }),
    }));
    expect(response.status).toBe(401);
    expect(state.value).toBe("");
  });

  it("menolak sandi di produksi jika kunci sesi belum dikonfigurasi", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_PIN", "123456");
    vi.stubEnv("AUTH_SESSION_SECRET", "");
    expect(pinBenar("123456")).toBe(false);
    const response = await POST(new Request("http://localhost/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "123456" }),
    }));
    expect(response.status).toBe(401);
    expect(state.value).toBe("");
  });

  it("mengizinkan sandi bersama sederhana dengan kunci sesi server yang kuat", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_PIN", "123456");
    vi.stubEnv("AUTH_SESSION_SECRET", "kunci-uji-acak-untuk-server-sepanjang-32-karakter");
    expect(pinBenar("123456")).toBe(true);
    await buatSesi();
    expect(await sudahLogin()).toBe(true);
    vi.stubEnv("AUTH_SESSION_SECRET", "kunci-lain-untuk-server-sepanjang-32-karakter");
    expect(await sudahLogin()).toBe(false);
  });

  it("menolak token setelah 12 jam meskipun cookie masih dikirim", async () => {
    vi.stubEnv("AUTH_PIN", "sandi-uji-yang-panjang");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    await buatSesi();
    expect(await sudahLogin()).toBe(true);
    vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(await sudahLogin()).toBe(false);
  });

  it("menolak token yang diubah atau bersandi lama", async () => {
    vi.stubEnv("AUTH_PIN", "sandi-uji-yang-panjang");
    await buatSesi();
    const asli = state.value;
    state.value = `0${asli}`;
    expect(await sudahLogin()).toBe(false);
    state.value = asli;
    vi.stubEnv("AUTH_PIN", "sandi-uji-yang-berbeda");
    expect(await sudahLogin()).toBe(false);
  });
});
