import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bridge } from "../src/app/api/admin/bridge";

// The VPS project is a sibling checkout; HTTPS termination is replaced by loopback HTTP in this test only.
const relayFile = resolve(process.env.KWAS_RELAY_PATH || "../smart-chatops-supplychain/src/vercel-bridge.js");
const secret = "test-bridge-secret-at-least-32-characters";
let relay: Server;
let dashboard: Server;
let bridgePort: number;
let lastHeaders: IncomingHttpHeaders;
let lastBody = "";

function listening(server: Server) {
  return new Promise<void>((resolve, reject) => {
    if (server.listening) return resolve();
    server.once("listening", resolve).once("error", reject);
  });
}
function port(server: Server) { return (server.address() as AddressInfo).port; }
function close(server: Server) { return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }

describe.skipIf(!existsSync(relayFile))("Vercel proxy through actual VPS relay", () => {
  beforeAll(async () => {
    dashboard = createServer((request, response) => {
      let body = "";
      request.on("data", chunk => { body += chunk; });
      request.on("end", () => {
        lastHeaders = request.headers;
        lastBody = body;
        if (request.url === "/login") {
          response.writeHead(303, { "set-cookie": "dashboard_session=localtoken; Path=/", location: "/" }).end();
        } else if (request.headers.cookie !== "dashboard_session=localtoken") {
          response.writeHead(401).end(JSON.stringify({ success: false }));
        } else if (request.method === "POST" && (request.headers["x-csrf-token"] !== "csrf" || !request.headers["x-transaction-id"])) {
          response.writeHead(403).end(JSON.stringify({ success: false }));
        } else {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, config: { allowedGroups: "existing@g.us" } }));
        }
      });
    });
    dashboard.listen(0, "127.0.0.1");
    await listening(dashboard);
    const module = await import(/* @vite-ignore */ pathToFileURL(relayFile).href);
    relay = module.startVercelBridge(secret, { port: 0, dashboardPort: port(dashboard) });
    await listening(relay);
    bridgePort = port(relay);
    process.env.VERCEL_BRIDGE_URL = `https://127.0.0.1:${bridgePort}`;
    process.env.VERCEL_BRIDGE_SECRET = secret;
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: URL, init: RequestInit) => realFetch(`http://127.0.0.1:${bridgePort}${url.pathname}${url.search}`, init));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.VERCEL_BRIDGE_URL;
    delete process.env.VERCEL_BRIDGE_SECRET;
    if (relay) await close(relay);
    if (dashboard) await close(dashboard);
  });
  it("authenticates relay, logs in, and reads and updates group settings with CSRF and transaction ID", async () => {
    const origin = "https://admin.example";
    const login = new NextRequest(`${origin}/api/admin/login`, { method: "POST", headers: { origin }, body: "pin=test" });
    const logged = await bridge(login, "login");
    expect(logged.status).toBe(303);
    expect(logged.headers.get("location")).toBe("/admin");
    expect(logged.headers.get("set-cookie")).toContain("dashboard_session=localtoken");
    const headers = { origin, cookie: "dashboard_session=localtoken; operator_session=private", "content-type": "application/json", "x-csrf-token": "csrf", "x-transaction-id": "1234567890abcdef" };
    const get = await bridge(new NextRequest(`${origin}/api/admin/config`, { headers }), "config");
    expect((await get.json()).config.allowedGroups).toBe("existing@g.us");
    const post = await bridge(new NextRequest(`${origin}/api/admin/config`, { method: "POST", headers, body: JSON.stringify({ allowedGroups: "new@g.us" }) }), "config");
    expect(post.status).toBe(200);
    expect(JSON.parse(lastBody).allowedGroups).toBe("new@g.us");
    expect(lastHeaders.cookie).toBe("dashboard_session=localtoken");
    expect(lastHeaders["x-csrf-token"]).toBe("csrf");
    expect(lastHeaders["x-transaction-id"]).toBe("1234567890abcdef");
    expect(lastHeaders["x-target-generation"]).toBeUndefined();
    const test = await bridge(new NextRequest(`${origin}/api/admin/config/test`, { method: "POST", headers, body: "{}" }), "config/test");
    expect(test.status).toBe(200);
    const denied = await bridge(new NextRequest(`${origin}/api/admin/config`, { method: "POST", headers: { ...headers, "x-csrf-token": "bad" }, body: "{}" }), "config");
    expect(denied.status).toBe(403);
  });
});
