import { NextRequest, NextResponse } from "next/server";

const allowed: Record<string, string[]> = {
  session: ["GET"], "session/logout": ["POST"],
  dashboard: ["GET"], help: ["GET"], "wa/status": ["GET"],
  "wa/restart": ["POST"], "wa/logout": ["POST"],
  "inventory/vendor-matrix": ["POST"], "inventory/opname": ["POST"],
  "inventory/reset-balances": ["POST"], products: ["POST"],
  vendors: ["POST", "DELETE"], "transactions/rollback": ["POST"],
  config: ["GET", "POST"], "config/test": ["POST"], "config/sheet": ["GET", "POST"], login: ["POST"],
};

export async function bridge(request: NextRequest, path: string) {
  const methods = (Object.hasOwn(allowed, path) ? allowed[path] : undefined) ?? (/^products\/[A-Za-z0-9_-]+$/.test(path) ? ["DELETE"] : []);
  if (!methods.includes(request.method)) return NextResponse.json({ success: false, message: "Tidak ditemukan." }, { status: 404 });
  if (request.method !== "GET" && request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json({ success: false, message: "Asal permintaan tidak valid." }, { status: 403 });
  }
  const rawUrl = process.env.VERCEL_BRIDGE_URL;
  const secret = process.env.VERCEL_BRIDGE_SECRET;
  let base: URL;
  try {
    base = new URL(rawUrl || "");
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || base.pathname !== "/" || !secret) throw new Error();
  } catch {
    return NextResponse.json({ success: false, message: "Bridge admin belum dikonfigurasi." }, { status: 503 });
  }
  const url = new URL(path === "login" ? "/login" : `/api/${path}`, base);
  if (path === "dashboard" && request.nextUrl.searchParams.get("fresh") === "1") url.searchParams.set("fresh", "1");
  const headers = new Headers({ "X-Kwas-Bridge-Secret": secret!, "Origin": base.origin });
  const session = request.cookies.get("dashboard_session")?.value;
  if (session && /^[A-Za-z0-9_-]+$/.test(session)) headers.set("Cookie", `dashboard_session=${session}`);
  for (const name of ["content-type", "x-csrf-token", "x-transaction-id", "x-target-generation"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const upstream = await fetch(url, { method: request.method, headers, body: request.method === "GET" ? undefined : await request.arrayBuffer(), redirect: "manual", cache: "no-store" });
    const resultHeaders = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const contentType = upstream.headers.get("content-type");
    if (contentType && path !== "login") resultHeaders.set("Content-Type", contentType);
    const cookie = upstream.headers.get("set-cookie");
    const match = cookie && /^dashboard_session=([A-Za-z0-9_-]*)(?:;|$)/i.exec(cookie);
    if (cookie) {
      if (match) {
        const maxAge = /(?:^|;)\s*max-age=(\d+)/i.exec(cookie)?.[1];
        resultHeaders.append("Set-Cookie", `dashboard_session=${match[1]}; Path=/; HttpOnly; Secure; SameSite=Strict${maxAge ? `; Max-Age=${maxAge}` : match[1] ? "" : "; Max-Age=0"}`);
      }
    }
    if (path === "login") {
      const success = upstream.status === 303 && !!match?.[1];
      resultHeaders.set("Location", success ? "/admin" : "/admin/login?error=1");
      return new NextResponse(null, { status: 303, headers: resultHeaders });
    }
    return new NextResponse(upstream.body, { status: upstream.status, headers: resultHeaders });
  } catch {
    return NextResponse.json({ success: false, message: "Bridge admin tidak dapat dihubungi." }, { status: 502 });
  }
}
