"use client";

import { SHEETS, TAB_ORDER, type SheetKey } from "@/config/sheets";

interface Props {
  aktif: SheetKey;
  onPilih: (key: SheetKey) => void;
  /** Jumlah laporan hari ini per sheet. */
  hariIni: Partial<Record<SheetKey, number>>;
}

/**
 * Tab kategori berupa kartu beraksen: chip `#TAG` + ikon, jumlah laporan hari
 * ini, dan nama sheet.
 *
 * Kelima kartu selalu tampil sebaris sebagai grid lima kolom — di ponsel
 * label memakai `judulPendek` dan badge hitungan hanya tampil di tab aktif,
 * sehingga tidak perlu geser horizontal. Di desktop kartu lebih lega dengan
 * tag dan ikon penuh.
 *
 * Warna kartu diambil dari pasangan --c (tint) / --cl (aksen) milik tiap
 * sheet; pasangan itu dipasang lewat atribut data-sheet di globals.css.
 */
export default function TabBar({ aktif, onPilih, hariIni }: Props) {
  return (
    <nav aria-label="Kategori laporan">
      <div role="tablist" className="tabbar no-scrollbar">
        {TAB_ORDER.map((key) => {
          const def = SHEETS[key];
          const dipilih = key === aktif;
          const jumlah = hariIni[key] ?? 0;

          return (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={dipilih}
              aria-controls={`panel-${key}`}
              id={`tab-${key}`}
              data-sheet={key}
              onClick={() => onPilih(key)}
              className={`tab-kartu${dipilih ? " tab-kartu-aktif" : ""}`}
              title={`${def.tag} ${def.judul}`}
              aria-label={`${def.tag} ${def.judul} · ${jumlah} laporan`}
            >
              <span className="tab-atas">
                <span className="tab-tag mono">
                  <IkonSheet kunci={key} />
                  {def.tag}
                </span>
                <span className="tab-jumlah" data-ada={jumlah > 0}>
                  {jumlah}
                </span>
              </span>

              <b>
                <span className="tab-nama-panjang">{def.judul}</span>
                <span className="tab-nama-pendek">{def.judulPendek ?? def.judul}</span>
              </b>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

const svg = {
  width: 14,
  height: 14,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function IkonSheet({ kunci }: { kunci: SheetKey }) {
  if (kunci === "INT") {
    return (
      <svg {...svg}>
        <path d="M8 7h12m0 0-4-4m4 4-4 4M16 17H4m0 0 4 4m-4-4 4-4" />
      </svg>
    );
  }
  if (kunci === "PRE") {
    return (
      <svg {...svg}>
        <path d="M19 11H5m14 0a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2m14 0V9a2 2 0 0 0-2-2M5 11V9a2 2 0 0 1 2-2m0 0V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2M7 7h10" />
      </svg>
    );
  }
  if (kunci === "FIN") {
    return (
      <svg {...svg}>
        <path d="M7 21a4 4 0 0 1-4-4V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v12a4 4 0 0 1-4 4Zm0 0h12a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 0 1 2.828 0l2.829 2.829a2 2 0 0 1 0 2.828l-8.486 8.485M7 17h.01" />
      </svg>
    );
  }
  if (kunci === "REJECT") {
    return (
      <svg {...svg}>
        <path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3Z" />
      </svg>
    );
  }
  return (
    <svg {...svg}>
      <path d="M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
    </svg>
  );
}
