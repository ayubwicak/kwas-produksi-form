"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  SHEETS,
  TAB_ORDER,
  bersihkanNilaiTidakValid,
  type DaftarVendor,
  type SheetDef,
  type SheetKey,
} from "@/config/sheets";
import { validasiLaporan, type FieldErrors } from "@/lib/validation";
import { DURASI_DRAFT_MS, formatSisa, sisaDraftMs } from "@/lib/draft";
import DynamicForm, { type NilaiForm } from "@/components/DynamicForm";
import HistoryTable from "@/components/HistoryTable";
import TabBar from "@/components/TabBar";
import Header from "@/components/Header";
import Toast, { type ToastData, type ToastJenis } from "@/components/Toast";

type StatusKoneksi = "memuat" | "terhubung" | "gagal";

/**
 * `useLayoutEffect` hanya ada di browser. Saat SSR dipakai `useEffect` agar
 * tidak memunculkan peringatan React; di klien tetap berjalan sebelum paint.
 */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface MasterState {
  produk: string[];
  vendor: DaftarVendor;
  status: StatusKoneksi;
  pesan?: string;
}

interface RiwayatState {
  items: RiwayatBaris[];
  memuat: boolean;
  error?: string;
}

interface RiwayatBaris {
  id: string;
  waktu: string;
  pic: string;
  ringkasan: Record<string, string>;
  row: string[];
}

interface StokState {
  memuat: boolean;
  jumlah?: number;
  adaBarisTanpaWarna?: boolean;
  error?: string;
}

const KUNCI_PIC = "kwas-input:pic";
/** Cache master di perangkat agar form terisi tanpa menunggu server. */
const KUNCI_MASTER = "kwas-input:master";

/**
 * Nilai awal form: kosong, kecuali yang didefinisikan di config.
 * PIC diisi lebih dulu dari `localStorage` supaya field pertama langsung
 * terisi pada render pertama (tanpa efek samping setelah mount).
 */
function nilaiAwalSheet(key: SheetKey, pic: string): NilaiForm {
  const def = SHEETS[key];
  const out: NilaiForm = {};
  for (const f of def.fields) {
    out[f.key] = f.nilaiAwal ?? "";
  }
  // PIC diisi otomatis dari sesi dan tidak ikut dikosongkan.
  out.pic = pic;
  return out;
}

function semuaNilaiAwal(pic: string): Record<SheetKey, NilaiForm> {
  return TAB_ORDER.reduce(
    (acc, key) => {
      acc[key] = nilaiAwalSheet(key, pic);
      return acc;
    },
    {} as Record<SheetKey, NilaiForm>
  );
}

/** Apakah form sheet ini punya isian yang berbeda dari nilai awalnya. */
function adaIsian(def: SheetDef, nilai: NilaiForm): boolean {
  return def.fields.some((f) => {
    if (f.key === "pic") return false;
    const v = String(nilai[f.key] ?? "").trim();
    // Nilai bawaan (mis. Arah = "Maju") bukan draft sampai diubah operator.
    return v !== "" && v !== String(f.nilaiAwal ?? "").trim();
  });
}

/* ---------------------------------------------------------- cache perangkat */

function bacaPicTersimpan(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(KUNCI_PIC) ?? "";
  } catch {
    return "";
  }
}

interface MasterCache {
  produk: string[];
  vendor: DaftarVendor;
}

/** Cache master agar combobox sudah berisi pilihan pada paint pertama. */
function bacaMasterCache(): MasterCache | null {
  if (typeof window === "undefined") return null;
  try {
    const mentah = window.localStorage.getItem(KUNCI_MASTER);
    if (!mentah) return null;
    const json = JSON.parse(mentah) as Partial<MasterCache>;
    if (!Array.isArray(json.produk) || !json.vendor) return null;
    if (!Array.isArray(json.vendor.pre) || !Array.isArray(json.vendor.fin)) {
      return null;
    }
    return { produk: json.produk, vendor: json.vendor };
  } catch {
    return null;
  }
}

function simpanMasterCache(data: MasterCache): void {
  try {
    window.localStorage.setItem(KUNCI_MASTER, JSON.stringify(data));
  } catch {
    /* kuota penuh / mode privat: cache hanya optimasi, aman diabaikan */
  }
}

function kunciBaru(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function Aplikasi() {
  const [sheetAktif, setSheetAktif] = useState<SheetKey>("INT");
  // Mulai dari nilai config (SSR-safe); PIC & cache master diisi di layout
  // effect di bawah sehingga sudah terlihat pada paint pertama.
  const [nilai, setNilai] = useState<Record<SheetKey, NilaiForm>>(() =>
    semuaNilaiAwal("")
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [sedangKirim, setSedangKirim] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);

  const [master, setMaster] = useState<MasterState>({
    produk: [],
    vendor: { pre: [], fin: [] },
    status: "memuat",
  });
  const [riwayat, setRiwayat] = useState<Record<SheetKey, RiwayatState>>(
    () =>
      TAB_ORDER.reduce(
        (acc, key) => {
          acc[key] = { items: [], memuat: false };
          return acc;
        },
        {} as Record<SheetKey, RiwayatState>
      )
  );
  const [hariIni, setHariIni] = useState<Partial<Record<SheetKey, number>>>({});
  const [stok, setStok] = useState<StokState>({ memuat: false });

  /** Penanda aktivitas terakhir draft (ms). Dipakai timer 5 menit. */
  const aktivitasRef = useRef<number>(Date.now());
  const [sisaDraft, setSisaDraft] = useState(DURASI_DRAFT_MS);

  /** Idempotency key stabil per draft; diperbarui setelah simpan berhasil. */
  const kunciRef = useRef<Record<SheetKey, string>>(
    TAB_ORDER.reduce(
      (acc, key) => {
        acc[key] = kunciBaru();
        return acc;
      },
      {} as Record<SheetKey, string>
    )
  );

  const def = SHEETS[sheetAktif];
  const nilaiAktif = nilai[sheetAktif];
  /** Draft dianggap aktif bila ada isian selain PIC. */
  const draftAktif = adaIsian(def, nilaiAktif);
  /** Timer berjalan selama ADA draft di tab mana pun, bukan hanya tab aktif. */
  const adaDraft = TAB_ORDER.some((k) => adaIsian(SHEETS[k], nilai[k]));

  const tampilToast = useCallback((jenis: ToastJenis, pesan: string) => {
    setToast({ id: Date.now(), jenis, pesan });
  }, []);

  /* ---------------------------------------------------------------- bootstrap */

  // Tidak ada fetch status login di sini: gerbang PIN sudah diperiksa server
  // (lihat src/app/page.tsx), jadi form tampil seketika.
  //
  // Layout effect berjalan sebelum browser melukis, jadi PIC dan cache master
  // sudah terpasang pada frame pertama — tidak ada kedipan "kosong" sekalipun.
  useIsomorphicLayoutEffect(() => {
    const pic = bacaPicTersimpan();
    setNilai((n) => {
      const out = { ...n };
      for (const key of TAB_ORDER) out[key] = { ...out[key], pic };
      return out;
    });

    const cache = bacaMasterCache();
    if (cache) setMaster({ ...cache, status: "terhubung" });
  }, []);

  const muatMaster = useCallback(async () => {
    setMaster((m) => ({ ...m, status: "memuat", pesan: undefined }));
    try {
      const res = await fetch("/api/master", { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        produk?: string[];
        vendorPre?: string[];
        vendorFin?: string[];
        pesan?: string;
      };
      if (!res.ok || !json.ok) {
        setMaster({
          produk: [],
          vendor: { pre: [], fin: [] },
          status: "gagal",
          pesan: json.pesan ?? "Gagal memuat daftar produk & vendor.",
        });
        return;
      }
      const data = {
        produk: json.produk ?? [],
        vendor: { pre: json.vendorPre ?? [], fin: json.vendorFin ?? [] },
      };
      setMaster({ ...data, status: "terhubung" });
      simpanMasterCache(data);
    } catch {
      setMaster({
        produk: [],
        vendor: { pre: [], fin: [] },
        status: "gagal",
        pesan: "Tidak bisa menghubungi server. Periksa koneksi internet.",
      });
    }
  }, []);

  useEffect(() => {
    void muatMaster();
  }, [muatMaster]);

  const muatRiwayat = useCallback(async (key: SheetKey) => {
    setRiwayat((r) => ({ ...r, [key]: { ...r[key], memuat: true, error: undefined } }));
    try {
      const res = await fetch(`/api/laporan?sheet=${key}&limit=8`, {
        cache: "no-store",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        items?: RiwayatBaris[];
        hariIni?: number;
        pesan?: string;
      };
      if (!res.ok || !json.ok) {
        setRiwayat((r) => ({
          ...r,
          [key]: {
            items: r[key].items,
            memuat: false,
            error: json.pesan ?? "Gagal memuat riwayat.",
          },
        }));
        return;
      }
      setRiwayat((r) => ({
        ...r,
        [key]: { items: json.items ?? [], memuat: false },
      }));
      setHariIni((h) => ({ ...h, [key]: json.hariIni ?? 0 }));
    } catch {
      setRiwayat((r) => ({
        ...r,
        [key]: {
          items: r[key].items,
          memuat: false,
          error: "Tidak bisa menghubungi server. Periksa koneksi internet.",
        },
      }));
    }
  }, []);

  // Muat riwayat sheet aktif + hitungan hari ini untuk semua tab (limit=1).
  useEffect(() => {
    void muatRiwayat(sheetAktif);

    let batal = false;
    (async () => {
      const hasil: Partial<Record<SheetKey, number>> = {};
      await Promise.all(
        TAB_ORDER.map(async (key) => {
          try {
            const res = await fetch(`/api/laporan?sheet=${key}&limit=1`, {
              cache: "no-store",
            });
            const json = (await res.json()) as { ok?: boolean; hariIni?: number };
            if (json.ok) hasil[key] = json.hariIni ?? 0;
          } catch {
            /* abaikan: hitungan bukan hal kritis */
          }
        })
      );
      if (!batal) setHariIni((h) => ({ ...h, ...hasil }));
    })();

    return () => {
      batal = true;
    };
    // sengaja hanya saat sheetAktif berubah
  }, [sheetAktif, muatRiwayat]);

  /* ------------------------------------------------------------------ handlers */

  /**
   * Untuk #JUAL: ambil stok SiapPacking per warna begitu produk+warna dipilih,
   * supaya operator melihat sisa stok dan validasi terjadi lebih awal.
   */
  useEffect(() => {
    if (def.key !== "JUAL") return;
    const produk = nilaiAktif.produk?.trim();
    const warna = nilaiAktif.warna?.trim();
    if (!produk || !warna) {
      setStok({ memuat: false });
      return;
    }

    let batal = false;
    setStok({ memuat: true });
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/stok?produk=${encodeURIComponent(produk)}&warna=${encodeURIComponent(warna)}`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as {
          ok?: boolean;
          jumlah?: number;
          adaBarisTanpaWarna?: boolean;
          pesan?: string;
        };
        if (batal) return;
        if (!json.ok) {
          setStok({ memuat: false, error: json.pesan ?? "Stok tidak dapat dibaca." });
          return;
        }
        setStok({
          memuat: false,
          jumlah: json.jumlah ?? 0,
          adaBarisTanpaWarna: json.adaBarisTanpaWarna ?? false,
        });
      } catch {
        if (!batal) setStok({ memuat: false, error: "Stok tidak dapat dibaca." });
      }
    }, 350);

    return () => {
      batal = true;
      window.clearTimeout(timer);
    };
  }, [def.key, nilaiAktif.produk, nilaiAktif.warna]);

  const ubahNilai = useCallback(
    (key: string, value: string) => {
      // Setiap perubahan menandai draft masih aktif (timer 5 menit di-reset).
      aktivitasRef.current = Date.now();
      setSisaDraft(DURASI_DRAFT_MS);
      setNilai((n) => {
        const baru: NilaiForm = { ...n[sheetAktif], [key]: value };

        // PIC selalu diingat: perubahan di satu tab ikut ke tab lain dan
        // tetap ada setelah form dikosongkan atau laporan disimpan.
        if (key === "pic") {
          window.localStorage.setItem(KUNCI_PIC, value.trim());
          const out: Record<SheetKey, NilaiForm> = { ...n, [sheetAktif]: baru };
          for (const k of TAB_ORDER) {
            if (k !== sheetAktif) out[k] = { ...n[k], pic: value };
          }
          return out;
        }

        // Bila Arah atau Dari berubah, buang pilihan yang jadi tidak valid
        // (mis. Warna hilang saat Mundur dari PreFinishing).
        const bersih =
          key === "arah" || key === "dari"
            ? (bersihkanNilaiTidakValid(SHEETS[sheetAktif], baru, master.vendor) as NilaiForm)
            : baru;

        return { ...n, [sheetAktif]: bersih };
      });
      // Pesan error hilang begitu pengguna mulai mengetik/memilih.
      setErrors((e) => {
        if (!e[key] && !e._form) return e;
        const next = { ...e };
        delete next[key];
        delete next._form;
        return next;
      });
    },
    [sheetAktif, master.vendor]
  );

  // Timer draft: hitung mundur 5 menit sejak perubahan terakhir. Bila habis,
  // isian di SEMUA tab (kecuali PIC) dikosongkan otomatis supaya data lama
  // tidak ikut tersimpan. Timer berhenti saat tidak ada draft atau saat kirim.
  useEffect(() => {
    if (sedangKirim || !adaDraft) {
      setSisaDraft(DURASI_DRAFT_MS);
      return;
    }

    const detak = window.setInterval(() => {
      const sisa = sisaDraftMs(aktivitasRef.current, Date.now());
      setSisaDraft(sisa);
      if (sisa > 0) return;

      // Kedaluwarsa: kosongkan draft semua tab, PIC tetap.
      window.clearInterval(detak);
      setNilai((n) => {
        const out: Record<SheetKey, NilaiForm> = { ...n };
        for (const key of TAB_ORDER) {
          out[key] = nilaiAwalSheet(key, n[key].pic ?? "");
        }
        return out;
      });
      setErrors({});
      for (const key of TAB_ORDER) kunciRef.current[key] = kunciBaru();
      aktivitasRef.current = Date.now();
      setSisaDraft(DURASI_DRAFT_MS);
      tampilToast("info", "Draft dikosongkan otomatis setelah 5 menit tanpa aktivitas.");
    }, 1000);

    return () => window.clearInterval(detak);
  }, [adaDraft, sedangKirim, tampilToast]);

  // Pintasan Ctrl/Cmd + Enter untuk menyimpan (sama seperti chip di header form).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.key !== "Enter") return;
      e.preventDefault();
      void simpan();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  /** Kosongkan isian sheet aktif, tetapi PIC tetap terisi. */
  function kosongkan() {
    const picSekarang = nilai[sheetAktif].pic ?? "";
    setNilai((n) => ({ ...n, [sheetAktif]: nilaiAwalSheet(sheetAktif, picSekarang) }));
    setErrors({});
    kunciRef.current[sheetAktif] = kunciBaru();
  }

  async function simpan() {
    if (sedangKirim) return;

    // --- Validasi client dengan skema yang sama seperti server ------------
    const hasil = validasiLaporan(def, nilaiAktif, {
      master: {
        produk: master.produk,
        pre: master.vendor.pre,
        fin: master.vendor.fin,
      },
      // Untuk #JUAL, sertakan stok agar ditolak lebih awal (server tetap cek).
      stok:
        def.cekStokSiapPacking &&
        stok.jumlah !== undefined &&
        stok.adaBarisTanpaWarna !== undefined
          ? { jumlah: stok.jumlah, adaBarisTanpaWarna: stok.adaBarisTanpaWarna }
          : undefined,
    });
    if (!hasil.ok) {
      setErrors(hasil.errors);
      const pertama = Object.keys(hasil.errors)[0];
      if (pertama) fokusField(pertama);
      tampilToast("gagal", "Lengkapi isian yang bertanda merah.");
      return;
    }
    setErrors({});

    // --- Kirim. Data form TIDAK dikosongkan bila gagal -------------------
    setSedangKirim(true);
    try {
      const res = await fetch("/api/laporan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sheet: sheetAktif,
          data: hasil.data,
          pic: String(hasil.data.pic ?? ""),
          idempotencyKey: kunciRef.current[sheetAktif],
        }),
      });

      const json = (await res.json()) as {
        ok?: boolean;
        id?: string;
        duplikat?: boolean;
        pesan?: string;
        errors?: FieldErrors;
      };

      if (!res.ok || !json.ok) {
        if (json.errors) {
          setErrors(json.errors);
          const pertama = Object.keys(json.errors)[0];
          if (pertama) fokusField(pertama);
        }
        tampilToast(
          "gagal",
          json.pesan ?? "Laporan gagal disimpan. Data Anda masih ada — silakan coba lagi."
        );
        return; // form tetap terisi
      }

      // --- Sukses: kosongkan form (PIC tetap), kunci baru, segarkan riwayat
      const picSekarang = String(hasil.data.pic ?? "");
      setNilai((n) => ({ ...n, [sheetAktif]: nilaiAwalSheet(sheetAktif, picSekarang) }));
      setErrors({});
      kunciRef.current[sheetAktif] = kunciBaru();
      tampilToast(
        "sukses",
        json.duplikat ? "Laporan ini sudah tersimpan sebelumnya." : "Laporan tersimpan"
      );
      void muatRiwayat(sheetAktif);
    } catch {
      tampilToast(
        "gagal",
        "Koneksi gagal saat menyimpan. Data Anda masih ada — tekan Simpan untuk mencoba lagi."
      );
    } finally {
      setSedangKirim(false);
    }
  }

  /* ------------------------------------------------------------------- render */

  const totalHariIni = TAB_ORDER.reduce((n, k) => n + (hariIni[k] ?? 0), 0);

  return (
    // data-sheet memasang pasangan warna --c / --cl milik tab aktif, sehingga
    // kartu form, tombol, dan tabel riwayat otomatis ikut berubah warna.
    <div className="app" data-sheet={sheetAktif}>
      <Header
        status={master.status}
        onMuatUlangMaster={() => void muatMaster()}
        totalHariIni={totalHariIni}
      />

      <main className="wrap">
        {/* Pesan bila master data gagal dimuat (mis. env belum lengkap) */}
        {master.status === "gagal" && master.pesan && (
          <PeringatanKonfigurasi
            pesan={master.pesan}
            onCobaLagi={() => void muatMaster()}
          />
        )}

        <section className="intro" aria-labelledby="judul-halaman">
          <div className="intro-teks">
            <span className="intro-eyebrow">Lantai produksi KWaS</span>
            <h1 id="judul-halaman">Input laporan produksi</h1>
            <p>
              Catat pergerakan barang antar tahap, vendor, dan penjualan dalam
              satu formulir cepat.
            </p>
          </div>

          <div className="intro-stat" aria-label={`${totalHariIni} laporan hari ini`}>
            <span className="intro-stat-label">Hari ini</span>
            <span className="intro-stat-angka mono">{totalHariIni}</span>
            <span className="intro-stat-satuan">laporan</span>
          </div>
        </section>

        <TabBar aktif={sheetAktif} onPilih={setSheetAktif} hariIni={hariIni} />

        <div id={`panel-${sheetAktif}`} role="tabpanel" aria-labelledby={`tab-${sheetAktif}`}>
          <section className="kartu kartu-form">
            <div className="kartu-kepala">
              <div className="kepala-baris">
                <div className="kepala">
                  <span className="tag">{def.tag}</span>
                  <h2>{def.judul}</h2>
                </div>

                {draftAktif && !sedangKirim && (
                  <span
                    className="draft-chip mono"
                    data-mendesak={sisaDraft <= 60_000 ? "true" : undefined}
                    role="timer"
                    aria-live="off"
                    title="Isian dikosongkan otomatis bila tidak disimpan dalam 5 menit"
                  >
                    <IkonJam />
                    {formatSisa(sisaDraft)}
                  </span>
                )}
              </div>
              <p className="hint">{def.deskripsi}</p>
              <span className="shortcut" aria-hidden>
                <span className="shortcut-tombol">Ctrl</span>
                <span className="shortcut-plus">+</span>
                <span className="shortcut-tombol">Enter</span>
              </span>
            </div>

            <div className="kartu-isi">
              <DynamicForm
                def={def}
                nilai={nilaiAktif}
                errors={errors}
                produk={master.produk}
                vendor={master.vendor}
                sedangKirim={sedangKirim}
                onUbah={ubahNilai}
                onSubmit={() => void simpan()}
                onKosongkan={kosongkan}
              />
            </div>
          </section>
        </div>

        <HistoryTable
          def={def}
          items={riwayat[sheetAktif].items}
          memuat={riwayat[sheetAktif].memuat}
          error={riwayat[sheetAktif].error}
          onMuatUlang={() => void muatRiwayat(sheetAktif)}
        />
      </main>

      <footer className="footer">
        <div className="footer-in">
          <div className="footer-kiri">
            <span className="footer-merek">KWaS COMMAND</span>
            <span className="footer-versi mono">v4.2</span>
            <span className="footer-titik-pisah" aria-hidden>
              •
            </span>
            <span>© 2026 KWaS Production</span>
          </div>

          <div className="footer-kanan">
            <div className="footer-item">
              <span>Total hari ini:</span>
              <strong>{totalHariIni} laporan</strong>
            </div>

            <div className="footer-item footer-item-kbd" aria-hidden>
              <span className="footer-kbd">Ctrl</span>
              <span>+</span>
              <span className="footer-kbd">Enter</span>
            </div>

            <div className="footer-item">
              <span className="footer-titik" aria-hidden />
              <span>Sistem aktif</span>
            </div>
          </div>
        </div>
      </footer>

      <Toast toast={toast} onTutup={() => setToast(null)} />
    </div>
  );
}

/**
 * Peringatan bila konfigurasi server belum lengkap (mis. env Google Sheets
 * kosong). Tidak pernah menampilkan nilai rahasia — hanya nama variabel yang
 * disebut di pesan server, dan itu pun disaring ke daftar putih.
 */
function PeringatanKonfigurasi({
  pesan,
  onCobaLagi,
}: {
  pesan: string;
  onCobaLagi: () => void;
}) {
  const ENV_DIKENAL = [
    "GOOGLE_SERVICE_ACCOUNT_EMAIL",
    "GOOGLE_PRIVATE_KEY",
    "SHEET_ID",
    "AUTH_PIN",
  ];
  const variabel = ENV_DIKENAL.filter((v) => pesan.includes(v));
  const soalKonfigurasi = variabel.length > 0;

  // Baris pertama pesan server sudah cukup sebagai penjelasan singkat;
  // sisanya (jika ada) dibiarkan di luar chip agar tidak berulang.
  const penjelasan = soalKonfigurasi
    ? "Server belum bisa terhubung ke Google Sheets karena variabel berikut belum diisi."
    : pesan;

  return (
    <div className="peringatan" role="alert">
      <p className="peringatan-judul">
        {soalKonfigurasi ? "Konfigurasi belum lengkap" : "Gagal memuat data"}
      </p>
      <p className="peringatan-teks">{penjelasan}</p>

      {soalKonfigurasi && (
        <ul className="peringatan-daftar">
          {variabel.map((v) => (
            <li key={v}>
              <code className="peringatan-chip mono">{v}</code>
            </li>
          ))}
        </ul>
      )}

      <p className="peringatan-petunjuk">
        Salin <code className="mono">.env.example</code> ke{" "}
        <code className="mono">.env</code> lalu isi nilainya.
      </p>

      <button type="button" onClick={onCobaLagi} className="btn btn-kedua mt-3">
        Coba lagi
      </button>
    </div>
  );
}

/** Fokuskan kolom pertama yang salah agar operator tidak perlu mencari. */
function fokusField(key: string) {
  window.requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`[data-field="${key}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    const fokus = el?.querySelector<HTMLElement>("input, textarea, button") ?? el;
    fokus?.focus({ preventScroll: true });
  });
}

/** Ikon jam kecil untuk chip hitung mundur draft. */
function IkonJam() {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}
