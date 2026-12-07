import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bridge } from "../src/app/api/admin/bridge";

const origin = "https://admin.example";
const req = (path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}) => new NextRequest(`${origin}/api/admin/${path}`, init);

describe("admin bridge", () => {
  beforeEach(() => {
    process.env.VERCEL_BRIDGE_URL = "https://bridge.example/";
    process.env.VERCEL_BRIDGE_SECRET = "secret-for-test";
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.VERCEL_BRIDGE_URL; delete process.env.VERCEL_BRIDGE_SECRET; });

  it("fails closed without configuration and rejects unlisted paths", async () => {
    delete process.env.VERCEL_BRIDGE_SECRET;
    expect((await bridge(req("session"), "session")).status).toBe(503);
    expect((await bridge(req("session"), "../session")).status).toBe(404);
    expect((await bridge(req("session"), "constructor")).status).toBe(404);
  });

  it("rejects cross-origin mutations before contacting bridge", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await bridge(req("login", { method: "POST", headers: { origin: "https://evil.example" } }), "login")).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("filters cookies and headers, forwards CSRF and generation, and protects returned cookie", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200, headers: { "content-type": "application/json", "set-cookie": "dashboard_session=newtoken; Path=/; Max-Age=60", "x-private": "secret-for-test" } }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await bridge(req("config/sheet", { method: "POST", headers: { origin, cookie: "operator_session=private; dashboard_session=oldtoken", "x-csrf-token": "csrf", "x-target-generation": "gen1", "x-transaction-id": "transaction-123456", "x-private": "forbidden" }, body: "{}" }), "config/sheet");
    const [url, options] = fetchMock.mock.calls[0];
    expect(url.href).toBe("https://bridge.example/api/config/sheet");
    expect(options.headers.get("x-kwas-bridge-secret")).toBe("secret-for-test");
    expect(options.headers.get("x-vercel-bridge-secret")).toBeNull();
    expect(options.headers.get("cookie")).toBe("dashboard_session=oldtoken");
    expect(options.headers.get("x-csrf-token")).toBe("csrf");
    expect(options.headers.get("x-target-generation")).toBe("gen1");
    expect(options.headers.get("x-private")).toBeNull();
    expect(response.headers.get("set-cookie")).toContain("HttpOnly; Secure; SameSite=Strict");
    expect(response.headers.get("x-private")).toBeNull();
    expect(await response.text()).not.toContain("secret-for-test");
  });

  it("maps successful and failed login without exposing upstream redirects", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: "https://bridge.example/", "set-cookie": "dashboard_session=token; Path=/" } })).mockResolvedValueOnce(new Response("invalid", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const login = () => req("login", { method: "POST", headers: { origin }, body: "pin=1234" });
    expect((await bridge(login(), "login")).headers.get("location")).toBe("/admin");
    expect((await bridge(login(), "login")).headers.get("location")).toBe("/admin/login?error=1");
  });
});
