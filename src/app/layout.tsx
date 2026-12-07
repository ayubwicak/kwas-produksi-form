import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "KWaS COMMAND — Input Laporan Produksi",
  description:
    "Input laporan produksi lantai pabrik KWaS (#INT, #PRE, #FIN, #REJECT, #JUAL) langsung ke Google Sheets.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Jangan kunci zoom: operator perlu memperbesar angka.
  maximumScale: 5,
  // Hanya tema terang: tidak ada varian gelap.
  themeColor: "#0f172a",
  // Agar padding aman (safe-area inset) aktif di iPhone berponi.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id" className={`${sans.variable} ${mono.variable}`}>
      <head>
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="apple-touch-icon" href="/pwa/icon-180.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="KWaS Input" />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
