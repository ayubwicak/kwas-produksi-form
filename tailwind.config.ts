import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      /**
       * Warna aksen per jenis laporan. Komponen memakai pasangan CSS variable
       * (--c tint / --cl aksen) lewat [data-sheet], tetapi token ini berguna
       * bila suatu saat perlu kelas Tailwind langsung (mis. bg-sheet-int).
       */
      colors: {
        sheet: {
          int: "#334155",
          pre: "#4f46e5",
          fin: "#0284c7",
          reject: "#dc2626",
          jual: "#059669",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
