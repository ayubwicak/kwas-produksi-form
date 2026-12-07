import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { bridge } from "../api/admin/bridge";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = await bridge(request, "session");
  if (session.status === 401) return NextResponse.redirect(new URL("/admin/login", request.url));
  if (!session.ok) return new NextResponse("Dashboard tidak tersedia.", { status: session.status, headers: { "Cache-Control": "no-store" } });
  const html = await readFile(join(process.cwd(), "src/app/admin/dashboard.html"), "utf8");
  return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
