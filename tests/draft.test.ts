/**
 * Test batas waktu draft form (5 menit). Murni fungsi waktu, tanpa DOM.
 */
import { describe, it, expect } from "vitest";
import {
  DURASI_DRAFT_MS,
  draftKedaluwarsa,
  formatSisa,
  sisaDraftMs,
} from "@/lib/draft";

describe("draft — batas 5 menit", () => {
  it("berdurasi 5 menit", () => {
    expect(DURASI_DRAFT_MS).toBe(300_000);
  });

  it("sisa penuh tepat setelah aktivitas", () => {
    expect(sisaDraftMs(1_000, 1_000)).toBe(DURASI_DRAFT_MS);
  });

  it("berkurang seiring waktu", () => {
    expect(sisaDraftMs(0, 60_000)).toBe(DURASI_DRAFT_MS - 60_000);
  });

  it("tidak pernah negatif walau jam mundur", () => {
    expect(sisaDraftMs(10_000, 5_000)).toBe(DURASI_DRAFT_MS);
  });

  it("kedaluwarsa tepat pada menit ke-5", () => {
    expect(draftKedaluwarsa(0, DURASI_DRAFT_MS)).toBe(true);
    expect(draftKedaluwarsa(0, DURASI_DRAFT_MS - 1)).toBe(false);
  });

  it("format hitung mundur m:ss", () => {
    expect(formatSisa(DURASI_DRAFT_MS)).toBe("5:00");
    expect(formatSisa(61_000)).toBe("1:01");
    expect(formatSisa(999)).toBe("0:01");
    expect(formatSisa(0)).toBe("0:00");
  });
});
