/**
 * POST /api/auth — masuk dengan PIN bersama, atau keluar.
 * Body: { pin } untuk masuk. GET untuk cek status.
 */
import { NextResponse } from "next/server";
import { skemaPin } from "@/lib/validation";
import {
  authDiaktifkan,
  buatSesi,
  hapusSesi,
  pinBenar,
  sudahLogin,
} from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    aktif: authDiaktifkan(),
    login: await sudahLogin(),
  });
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, pesan: "Body request tidak valid." },
      { status: 400 }
    );
  }

  if ((body as { keluar?: boolean })?.keluar === true) {
    await hapusSesi();
    return NextResponse.json({ ok: true });
  }

  const parsed = skemaPin.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, pesan: "Sandi wajib diisi." },
      { status: 400 }
    );
  }

  if (!pinBenar(parsed.data.pin)) {
    return NextResponse.json(
      { ok: false, pesan: "Sandi salah. Coba lagi." },
      { status: 401 }
    );
  }

  await buatSesi();
  return NextResponse.json({ ok: true });
}
