"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  fieldTampil,
  hitungKe,
  opsiField,
  terapkanNilaiOtomatis,
  type DaftarVendor,
  type FieldDef,
  type SheetDef,
} from "@/config/sheets";
import { parseJumlah, type FieldErrors } from "@/lib/validation";

export type NilaiForm = Record<string, string>;

interface Props {
  def: SheetDef;
  nilai: NilaiForm;
  errors: FieldErrors;
  produk: string[];
  vendor: DaftarVendor;
  sedangKirim: boolean;
  terkunci?: boolean;
  simpanTerkunci?: boolean;
  onUbah: (key: string, value: string) => void;
  onSubmit: () => void;
  onKosongkan: () => void;
}

/**
 * Form tunggal yang dibangun dari src/config/sheets.ts.
 * Tidak ada lima form terpisah: setiap sheet hanya menyumbang definisi field.
 */
export default function DynamicForm({
  def,
  nilai: nilaiMentah,
  errors,
  produk,
  vendor,
  sedangKirim,
  terkunci = false,
  simpanTerkunci = false,
  onUbah,
  onSubmit,
  onKosongkan,
}: Props) {
  /**
   * Terapkan nilai turunan (mis. "Ke" pada #INT arah Maju) sebelum merender,
   * supaya `wajibBila` dan `tampilBila` melihat nilai yang sama dengan
   * validator. Tanpa ini, tanda wajib pada kolom Warna tidak muncul saat
   * tujuan Finishing.
   */
  const nilai = useMemo(
    () => terapkanNilaiOtomatis(def, nilaiMentah) as NilaiForm,
    [def, nilaiMentah]
  );

  const tampil = fieldTampil(def, nilai);

  /**
   * Di ponsel grid form dua kolom. Hanya field ringkas (stepper angka dan
   * kolom otomatis seperti "Ke") yang boleh berdampingan — field teks/pilihan
   * butuh lebar penuh agar placeholder dan nama vendor tidak terpotong.
   * Pasangan dihitung dari daftar field yang benar-benar tampil, jadi ikut
   * berubah saat field kondisional (mis. Warna/Alasan) muncul atau hilang.
   */
  const lebarPonsel = useMemo(() => {
    const ringkas = (f: FieldDef) => f.type === "angka" || f.type === "otomatis";
    const hasil: (1 | 2)[] = tampil.map((f) => (ringkas(f) ? 1 : 2));
    for (let i = 0; i < hasil.length; i++) {
      if (hasil[i] === 2) continue;
      const sebelumnyaSetengah = i > 0 && hasil[i - 1] === 1;
      const berikutnyaSetengah = i + 1 < hasil.length && hasil[i + 1] === 1;
      // Sudah berpasangan dengan field sebelumnya → biarkan setengah.
      if (sebelumnyaSetengah) continue;
      // Tidak punya pasangan berikutnya → lebarkan penuh.
      if (!berikutnyaSetengah) hasil[i] = 2;
    }
    return hasil;
  }, [tampil]);

  return (
    <form
      id={`form-${def.key}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      aria-describedby={errors._form ? `err-${def.key}-form` : undefined}
    >
      {errors._form && (
        <p
          id={`err-${def.key}-form`}
          role="alert"
          className="mb-4 rounded-xl px-3 py-2 text-[length:var(--fs-bantuan)] font-medium"
          style={{ background: "var(--bad-bg)", color: "var(--bad)" }}
        >
          {errors._form}
        </p>
      )}

      {/* Banner alur khusus #INT: memperlihatkan arah & jalur Dari → Ke. */}
      {def.key === "INT" && <AlurInt nilai={nilai} />}

      <div className="fl">
        {tampil.map((field, i) => (
          <div
            key={field.key}
            data-field={field.key}
            data-kolom={field.lebar === 2 ? 2 : 1}
            data-kolom-ponsel={lebarPonsel[i]}
            className={field.lebar === 2 ? "fd-w" : undefined}
          >
            <IsianField
              def={def}
              field={field}
              nilai={nilai}
              error={errors[field.key]}
              produk={produk}
              vendor={vendor}
              disabled={sedangKirim || terkunci}
              onUbah={onUbah}
            />
          </div>
        ))}
      </div>

      <div className="act">
        <button
          type="button"
          className="btn btn-kedua"
          onClick={onKosongkan}
          disabled={sedangKirim || terkunci}
        >
          Kosongkan
        </button>

        <button type="submit" className="btn btn-utama btn-lebar" disabled={sedangKirim || simpanTerkunci}>
          {sedangKirim ? (
            <>
              <Pemutar />
              Menyimpan…
            </>
          ) : (
            <>
              <IkonCentangBesar />
              {terkunci ? "Coba simpan lagi" : "Simpan laporan"}
            </>
          )}
        </button>
      </div>
    </form>
  );
}

/* ========================================================================== *
 * Banner alur #INT
 * --------------------------------------------------------------------------
 * Menampilkan arah (Maju / Retur-Mundur) dan jalur "Dari → Ke" supaya
 * operator langsung paham barang bergerak ke mana. Hanya tampil di #INT.
 * ========================================================================== */

function AlurInt({ nilai }: { nilai: NilaiForm }) {
  const arah = nilai.arah === "Mundur" ? "Mundur" : "Maju";
  const dari = nilai.dari ?? "";
  const ke = hitungKe(nilai);

  return (
    <div
      className="alur"
      data-arah={arah}
      data-terisi={dari ? "true" : "false"}
      aria-live="polite"
    >
      <div className="alur-kiri">
        <span className="alur-label">Alur</span>
        <span className="alur-arah">
          {arah === "Maju" ? "Maju" : "Retur / Mundur"}
        </span>
      </div>

      {/* Di ponsel, saat "Dari" belum dipilih, chip jalur diganti kalimat
          penjelas supaya banner tidak berisi dua kotak kosong. */}
      <span className="alur-hint">
        {arah === "Maju"
          ? "Lanjut ke tahap berikutnya"
          : "Kembali ke tahap sebelumnya"}
      </span>

      <div className="alur-jalur">
        <span className="alur-tahap" data-kosong={!dari || undefined}>
          {dari || "—"}
        </span>
        <span className="alur-panah" aria-hidden>
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </span>
        <span className="alur-tahap" data-tujuan="true" data-kosong={!ke || undefined}>
          {ke || "—"}
        </span>
      </div>
    </div>
  );
}

/* ========================================================================== *
 * Satu field
 * ========================================================================== */

function IsianField({
  def,
  field,
  nilai,
  error,
  produk,
  vendor,
  disabled,
  onUbah,
}: {
  def: SheetDef;
  field: FieldDef;
  nilai: NilaiForm;
  error?: string;
  produk: string[];
  vendor: DaftarVendor;
  disabled: boolean;
  onUbah: (key: string, value: string) => void;
}) {
  const id = useId();
  const idErr = `${id}-err`;
  const wajib = field.wajib === true || (field.wajibBila?.(nilai) ?? false);

  const tandaWajib = wajib && (
    <>
      <span className="wajib" aria-hidden>
        *
      </span>
      <span className="sr-only"> (wajib)</span>
    </>
  );

  const label = (
    <label className="label" htmlFor={id}>
      {field.label}
      {tandaWajib}
    </label>
  );

  const pesanError = error && (
    <p id={idErr} className="pesan-salah" role="alert">
      <IkonPeringatan />
      <span>{error}</span>
    </p>
  );

  const bantuan = field.bantuan && !error && (
    <p
      className="bantuan mt-1.5 text-[length:var(--fs-bantuan)] leading-relaxed"
      style={{ color: "var(--pk)" }}
    >
      {field.bantuan}
    </p>
  );

  /* ---- Field otomatis (mis. "Ke" saat arah Maju) ---- */
  if (field.type === "otomatis") {
    const ke = def.key === "INT" ? hitungKe(nilai) : nilai[field.key] ?? "";
    return (
      <div>
        <span className="label">{field.label}</span>
        <div id={id} aria-live="polite" className="ro" data-siap={ke ? "true" : "false"}>
          <span className="ro-isi">
            {ke ? (
              <>
                <IkonPanah />
                <span className="truncate">{ke}</span>
              </>
            ) : (
              <span className="text-[length:var(--fs-opsi)]">
                Pilih “Dari” dulu
              </span>
            )}
          </span>
          <span className="ro-label" aria-hidden>
            Auto
          </span>
        </div>
        {bantuan}
      </div>
    );
  }

  /* ---- Produk: combobox dengan pencarian ---- */
  if (field.type === "produk") {
    return (
      <div>
        {label}
        <Combobox
          id={id}
          judul={field.label}
          nilai={nilai[field.key] ?? ""}
          daftar={produk}
          placeholder={field.placeholder}
          disabled={disabled}
          salah={!!error}
          onUbah={(v) => onUbah(field.key, v)}
        />
        {pesanError}
        {bantuan}
      </div>
    );
  }

  /* ---- Pilihan kecil: tombol segmented sekali tap ---- */
  if (field.type === "pilihan") {
    const opsi = opsiField(field, nilai, vendor);

    // Vendor tidak punya tombol: daftarnya bisa panjang, jadi pakai
    // combobox pencarian seperti pada desain referensi.
    if (field.sumberOpsi) {
      return (
        <div>
          {label}
          <Combobox
            id={id}
            judul={field.label}
            nilai={nilai[field.key] ?? ""}
            daftar={[...opsi]}
            placeholder={field.placeholder}
            disabled={disabled}
            salah={!!error}
            onUbah={(v) => onUbah(field.key, v)}
          />
          {pesanError}
          {bantuan}
        </div>
      );
    }

    return (
      <fieldset className="min-w-0">
        <legend className="label">
          {field.label}
          {tandaWajib}
        </legend>
        <div
          className={`segmen${error ? " segmen-salah" : ""}`}
          role="group"
          aria-describedby={error ? idErr : undefined}
          data-opsi={opsi.length}
        >
          {opsi.length === 0 && (
            <span
              className="px-2 py-2 text-[length:var(--fs-opsi)]"
              style={{ color: "var(--mu)" }}
            >
              Menyiapkan pilihan…
            </span>
          )}
          {opsi.map((o) => (
            <button
              key={o}
              type="button"
              className="segmen-item"
              aria-pressed={nilai[field.key] === o}
              disabled={disabled}
              onClick={() => onUbah(field.key, o)}
            >
              {o}
            </button>
          ))}
        </div>
        {pesanError}
        {bantuan}
      </fieldset>
    );
  }

  /* ---- Angka: stepper + chip cepat ---- */
  if (field.type === "angka") {
    const angka = parseJumlah(nilai[field.key] ?? "") || 0;
    const ubah = (n: number) => {
      const next = Math.max(0, n);
      onUbah(field.key, next > 0 ? String(next) : "");
    };

    return (
      <div>
        {label}
        <div className="num">
          <div
            className="num-wrap"
            data-salah={error ? "true" : undefined}
            data-num-wrap={field.key}
          >
            <button
              type="button"
              className="num-step"
              aria-label={`Kurangi ${field.label}`}
              disabled={disabled}
              onClick={() => ubah(angka - 1)}
            >
              −
            </button>

            <input
              id={id}
              className="num-input"
              inputMode="numeric"
              type="text"
              autoComplete="off"
              value={nilai[field.key] ?? ""}
              placeholder={field.placeholder ?? "0"}
              disabled={disabled}
              aria-invalid={!!error}
              aria-describedby={error ? idErr : undefined}
              onChange={(e) => {
                // Hanya digit & pemisah ribuan: operator memakai keyboard HP.
                const bersih = e.target.value.replace(/[^\d.,]/g, "");
                onUbah(field.key, bersih);
              }}
            />

            <button
              type="button"
              className="num-step"
              aria-label={`Tambah ${field.label}`}
              disabled={disabled}
              onClick={() => ubah(angka + 1)}
            >
              +
            </button>
          </div>

          <div className="num-cepat">
            {[10, 50, 100].map((n) => (
              <button
                key={n}
                type="button"
                className="num-chip"
                disabled={disabled}
                onClick={() => ubah(angka + n)}
              >
                +{n}
              </button>
            ))}
          </div>
        </div>
        {pesanError}
        {bantuan}
      </div>
    );
  }

  /* ---- Teks (PIC, Buyer, Alasan, Catatan, Invoice) ---- */
  return (
    <div>
      {label}
      <input
        id={id}
        className={`kontrol ${error ? "kontrol-salah" : ""}`}
        type="text"
        autoComplete="off"
        value={nilai[field.key] ?? ""}
        placeholder={field.placeholder}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? idErr : undefined}
        onChange={(e) => onUbah(field.key, e.target.value)}
      />
      {pesanError}
      {bantuan}
    </div>
  );
}

/* ========================================================================== *
 * Combobox pencarian (produk & vendor)
 * Desktop: dropdown di bawah input. Ponsel: bottom sheet pencarian penuh.
 * ========================================================================== */

function Combobox({
  id,
  judul,
  nilai,
  daftar,
  placeholder,
  disabled,
  salah,
  onUbah,
}: {
  id: string;
  judul: string;
  nilai: string;
  daftar: string[];
  placeholder?: string;
  disabled: boolean;
  salah: boolean;
  onUbah: (v: string) => void;
}) {
  const [buka, setBuka] = useState(false);
  const [aktif, setAktif] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [cari, setCari] = useState("");
  const kotakRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const cariRef = useRef<HTMLInputElement>(null);

  // Bottom sheet hanya di ponsel; di desktop tetap dropdown.
  const [ponsel, setPonsel] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const ubah = () => setPonsel(mq.matches);
    ubah();
    mq.addEventListener("change", ubah);
    return () => mq.removeEventListener("change", ubah);
  }, []);

  const saring = (q: string) => {
    const kueri = q.trim().toLowerCase();
    if (!kueri) return daftar.slice(0, 40);
    // Cocokkan dari awal kata dulu, lalu di mana pun.
    const awal = daftar.filter((p) => p.toLowerCase().startsWith(kueri));
    const tengah = daftar.filter(
      (p) => !p.toLowerCase().startsWith(kueri) && p.toLowerCase().includes(kueri)
    );
    return [...awal, ...tengah].slice(0, 40);
  };

  const cocok = useMemo(() => saring(nilai), [nilai, daftar]);
  const cocokSheet = useMemo(() => saring(cari), [cari, daftar]);

  // Tutup saat klik di luar.
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!kotakRef.current?.contains(e.target as Node)) setBuka(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  useEffect(() => setAktif(0), [nilai]);

  // Pastikan item aktif terlihat saat navigasi keyboard.
  useEffect(() => {
    if (!buka) return;
    const el = listRef.current?.children[aktif] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [aktif, buka]);

  // Fokus kolom pencarian & kunci scroll halaman saat sheet terbuka.
  useEffect(() => {
    if (!sheet) return;
    const t = window.setTimeout(() => cariRef.current?.focus(), 60);
    const semula = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSheet(false);
    };
    document.addEventListener("keydown", onEsc);
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = semula;
      document.removeEventListener("keydown", onEsc);
    };
  }, [sheet]);

  const pilih = (v: string) => {
    onUbah(v);
    setBuka(false);
    setSheet(false);
    setCari("");
  };

  const tepat = daftar.includes(nilai);
  const idList = `${id}-list`;

  return (
    <div ref={kotakRef} className="combo">
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={ponsel ? sheet : buka}
          aria-controls={idList}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-activedescendant={
            !ponsel && buka && cocok[aktif] ? `${id}-opt-${aktif}` : undefined
          }
          aria-invalid={salah}
          autoComplete="off"
          className={`kontrol pr-10 ${salah ? "kontrol-salah" : ""}`}
          placeholder={placeholder ?? "Pilih atau ketik"}
          value={nilai}
          disabled={disabled}
          readOnly={ponsel}
          onChange={(e) => {
            onUbah(e.target.value);
            setBuka(true);
          }}
          // Daftar dibuka saat diklik/diketik, bukan saat fokus otomatis
          // (mis. setelah validasi gagal) agar tidak menutupi kolom lain.
          onClick={() => {
            if (disabled) return;
            if (ponsel) {
              setCari("");
              setSheet(true);
            } else {
              setBuka(true);
            }
          }}
          onKeyDown={(e) => {
            if (ponsel) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setBuka(true);
              setAktif((i) => Math.min(i + 1, cocok.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setAktif((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              if (buka && cocok[aktif]) {
                e.preventDefault();
                pilih(cocok[aktif]);
              }
            } else if (e.key === "Escape") {
              setBuka(false);
            }
          }}
        />

        <span
          aria-hidden
          className="combo-ikon"
          style={{ color: tepat ? "var(--ok)" : "var(--pk)" }}
        >
          {tepat ? <IkonCentang /> : <IkonCari />}
        </span>
      </div>

      {!ponsel && buka && cocok.length > 0 && (
        <ul id={idList} ref={listRef} role="listbox" className="combo-daftar">
          {cocok.map((p, i) => (
            <li key={p}>
              <button
                type="button"
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={nilai === p}
                data-aktif={i === aktif}
                onMouseEnter={() => setAktif(i)}
                onMouseDown={(e) => {
                  e.preventDefault(); // jangan blur input
                  pilih(p);
                }}
                className="opsi"
              >
                <span className="truncate">{p}</span>
                {nilai === p && <IkonCentang />}
              </button>
            </li>
          ))}
        </ul>
      )}

      {!ponsel && buka && cocok.length === 0 && (
        <p className="combo-daftar opsi-kosong">
          Tidak ada yang cocok dengan “{nilai}”.
        </p>
      )}

      {ponsel && sheet && (
        <>
          <div
            className="sheet-latar"
            onClick={() => setSheet(false)}
            aria-hidden
          />
          <div
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={`Cari & pilih ${judul}`}
          >
            <div className="sheet-gagang" aria-hidden>
              <span />
            </div>

            <div className="sheet-kepala">
              <h3 className="sheet-judul">Cari &amp; Pilih {judul}</h3>
              <button
                type="button"
                className="sheet-tutup"
                onClick={() => setSheet(false)}
              >
                Tutup
              </button>
            </div>

            <div className="sheet-cari">
              <div className="sheet-cari-in">
                <span className="sheet-cari-ikon" aria-hidden>
                  <IkonCari />
                </span>
                <input
                  ref={cariRef}
                  type="text"
                  autoComplete="off"
                  placeholder={placeholder ?? "Ketik untuk mencari…"}
                  value={cari}
                  onChange={(e) => setCari(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (cocokSheet.length > 0) pilih(cocokSheet[0]);
                  }}
                />
              </div>
            </div>

            <div id={idList} role="listbox" className="sheet-daftar no-scrollbar">
              {cocokSheet.length === 0 ? (
                <p className="sheet-kosong">
                  Tidak ada pilihan yang cocok untuk “{cari}”.
                </p>
              ) : (
                cocokSheet.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="option"
                    aria-selected={nilai === p}
                    className="sheet-opsi"
                    onClick={() => pilih(p)}
                  >
                    <span className="truncate">{p}</span>
                    {nilai === p && <IkonCentang />}
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ========================================================================== *
 * Ikon kecil
 * ========================================================================== */

const s = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function IkonCari() {
  return (
    <svg {...s} aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function IkonCentang() {
  return (
    <svg {...s} aria-hidden>
      <path d="m20 6-11 11-5-5" />
    </svg>
  );
}

function IkonCentangBesar() {
  return (
    <svg {...s} width={16} height={16} strokeWidth={2.2} aria-hidden>
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

function IkonPeringatan() {
  return (
    <svg {...s} width={14} height={14} aria-hidden style={{ flexShrink: 0, marginTop: 1 }}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5v.01" />
    </svg>
  );
}

function IkonPanah() {
  return (
    <svg {...s} width={14} height={14} aria-hidden style={{ flexShrink: 0 }}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function Pemutar() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" aria-hidden className="animate-spin">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" fill="none" opacity=".25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" fill="none" strokeLinecap="round" />
    </svg>
  );
}
