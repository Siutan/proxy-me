import { test, expect, afterAll, beforeAll, describe } from "bun:test";
import { startProxy } from "./proxy";

const PROXY_PORT = 18900;
const BACKEND_PORT = 18901;
let proxyServer: ReturnType<typeof Bun.serve>;
let backendServer: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  // Start a simple backend
  backendServer = Bun.serve({
    port: BACKEND_PORT,
    fetch(req) {
      const url = new URL(req.url);
      return new Response(JSON.stringify({
        method: req.method,
        path: url.pathname,
        query: url.search,
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  proxyServer = startProxy(PROXY_PORT);
});

afterAll(() => {
  proxyServer.stop();
  backendServer.stop();
});

describe("control API", () => {
  test("status returns no target initially", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/status`);
    const data = await res.json();
    expect(data.port).toBe(null);
    expect(data.locked).toBe(false);
    expect(data.requestCount).toBe(0);
    expect(data.errorCount).toBe(0);
    expect(data.lastRequestTime).toBe(null);
    expect(data.uptime).toBeGreaterThan(0);
  });

  test("switch sets target port", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: BACKEND_PORT }),
    });
    const data = await res.json();
    expect(data).toEqual({ ok: true, port: BACKEND_PORT });
  });

  test("status reflects new target", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/status`);
    const data = await res.json();
    expect(data.port).toBe(BACKEND_PORT);
    expect(data.locked).toBe(false);
  });
});

describe("lock mechanism", () => {
  test("lock pins the target", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/lock`, { method: "POST" });
    const data = await res.json();
    expect(data).toEqual({ ok: true, locked: true });
  });

  test("switch rejected while locked", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: 9999 }),
    });
    expect(res.status).toBe(423);
    const data = await res.json();
    expect(data.error).toBe("locked");
    expect(data.port).toBe(BACKEND_PORT);
    expect(data.message).toContain("proxy-me unlock");
  });

  test("unlock allows switching", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/__proxy/unlock`, { method: "POST" });
    const data = await res.json();
    expect(data).toEqual({ ok: true, locked: false });
  });
});

describe("HTTP proxying", () => {
  test("returns 502 when no target set", async () => {
    const freshProxy = startProxy(18902);
    const res = await fetch(`http://localhost:18902/some/path`);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain("No target configured");
    freshProxy.stop();
  });

  test("proxies GET requests", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/hello/world?foo=bar`);
    const data = await res.json();
    expect(data.method).toBe("GET");
    expect(data.path).toBe("/hello/world");
    expect(data.query).toBe("?foo=bar");
  });

  test("proxies POST requests", async () => {
    const res = await fetch(`http://localhost:${PROXY_PORT}/api/data`, {
      method: "POST",
      body: "test body",
    });
    const data = await res.json();
    expect(data.method).toBe("POST");
    expect(data.path).toBe("/api/data");
  });

  test("returns 502 when target is unreachable", async () => {
    await fetch(`http://localhost:${PROXY_PORT}/__proxy/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: 19999 }),
    });
    const res = await fetch(`http://localhost:${PROXY_PORT}/some/path`);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain("not responding");

    // Restore target for subsequent tests
    await fetch(`http://localhost:${PROXY_PORT}/__proxy/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: BACKEND_PORT }),
    });
  });

  test("tracks request metrics", async () => {
    const statusBefore = await fetch(`http://localhost:${PROXY_PORT}/__proxy/status`);
    const dataBefore = await statusBefore.json();

    // Make a request
    await fetch(`http://localhost:${PROXY_PORT}/test`);

    const statusAfter = await fetch(`http://localhost:${PROXY_PORT}/__proxy/status`);
    const dataAfter = await statusAfter.json();

    expect(dataAfter.requestCount).toBe(dataBefore.requestCount + 1);
    expect(dataAfter.lastRequestTime).toBeGreaterThan(0);
  });
});

describe("WebSocket proxying", () => {
  let wsBackend: ReturnType<typeof Bun.serve>;
  const WS_BACKEND_PORT = 18903;

  beforeAll(async () => {
    wsBackend = Bun.serve({
      port: WS_BACKEND_PORT,
      fetch(req, server) {
        if (server.upgrade(req)) return undefined;
        return new Response("Not a WS request", { status: 400 });
      },
      websocket: {
        message(ws, message) {
          ws.send(`echo: ${message}`);
        },
      },
    });

    // Point proxy at WS backend
    await fetch(`http://localhost:${PROXY_PORT}/__proxy/switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: WS_BACKEND_PORT }),
    });
  });

  afterAll(() => {
    wsBackend.stop();
  });

  test("proxies WebSocket messages bidirectionally", async () => {
    const ws = new WebSocket(`ws://localhost:${PROXY_PORT}/ws`);

    const received = new Promise<string>((resolve) => {
      ws.addEventListener("message", (event) => {
        resolve(String(event.data));
      });
    });

    ws.addEventListener("open", () => {
      // Small delay to allow the proxy's upstream WebSocket to connect
      setTimeout(() => ws.send("hello"), 100);
    });

    const message = await received;
    expect(message).toBe("echo: hello");
    ws.close();
  });

  test("returns 502 for WebSocket when no target", async () => {
    const freshProxy = startProxy(18904);
    const ws = new WebSocket(`ws://localhost:18904/ws`);

    const closed = new Promise<number>((resolve) => {
      ws.addEventListener("close", (event) => resolve(event.code));
      ws.addEventListener("error", () => resolve(-1));
    });

    const code = await closed;
    expect(code).not.toBe(1000);
    freshProxy.stop();
  });
});
