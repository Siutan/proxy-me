# proxy-me Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a reverse proxy CLI tool that sits on a stable port and forwards traffic to a switchable backend port, solving the multi-worktree OAuth callback problem.

**Architecture:** Single Bun binary with CLI argument parsing that either starts a `Bun.serve()` proxy server or sends HTTP commands to a running proxy's control API. WebSocket connections are proxied bidirectionally via the built-in `WebSocket` client.

**Tech Stack:** Bun (runtime, server, test runner), TypeScript, no external dependencies.

---

### Task 1: Shared Types

**Files:**
- Create: `src/types.ts`

**Step 1: Write the types file**

```ts
export interface ProxyState {
  targetPort: number | null;
  locked: boolean;
}

export interface StatusResponse {
  port: number | null;
  locked: boolean;
}

export interface SwitchResponse {
  ok?: boolean;
  error?: string;
  port: number | null;
  message?: string;
}

export interface LockResponse {
  ok: boolean;
  locked: boolean;
}
```

**Step 2: Commit**

```bash
git add src/types.ts
git commit -m "feat: add shared types for proxy state and API responses"
```

---

### Task 2: Proxy Server — HTTP Forwarding + Control API

**Files:**
- Create: `src/proxy.ts`
- Test: `src/proxy.test.ts`

**Step 1: Write the failing test**

```ts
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
    expect(data).toEqual({ port: null, locked: false });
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
    expect(data).toEqual({ port: BACKEND_PORT, locked: false });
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
    // Reset: switch to null by starting fresh proxy or switch to 0
    // For this test, we already have a target set, so let's test with a fresh proxy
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
});
```

**Step 2: Run test to verify it fails**

Run: `bun test src/proxy.test.ts`
Expected: FAIL — `startProxy` does not exist.

**Step 3: Write the proxy server**

```ts
import type { ProxyState, StatusResponse, SwitchResponse, LockResponse } from "./types";

export function startProxy(port: number) {
  const state: ProxyState = {
    targetPort: null,
    locked: false,
  };

  const server = Bun.serve({
    port,
    fetch(req, server) {
      const url = new URL(req.url);

      // WebSocket upgrade
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        if (state.targetPort === null) {
          return new Response("No target configured. Run 'proxy-me switch <port>' to set a target.", { status: 502 });
        }
        const upgraded = server.upgrade(req, { data: { targetPort: state.targetPort, path: url.pathname + url.search } });
        if (upgraded) return undefined;
        return new Response("WebSocket upgrade failed", { status: 500 });
      }

      // Control API
      if (url.pathname.startsWith("/__proxy/")) {
        return handleControlAPI(url.pathname, req, state);
      }

      // Proxy
      return handleProxy(req, url, state);
    },
    websocket: {
      data: {} as { targetPort: number; path: string; upstream?: WebSocket },
      open(ws) {
        const upstream = new WebSocket(`ws://localhost:${ws.data.targetPort}${ws.data.path}`);
        ws.data.upstream = upstream;
        upstream.addEventListener("message", (event) => {
          if (ws.readyState === 1) ws.send(event.data);
        });
        upstream.addEventListener("close", () => {
          ws.close();
        });
        upstream.addEventListener("error", () => {
          ws.close();
        });
      },
      message(ws, message) {
        if (ws.data.upstream?.readyState === WebSocket.OPEN) {
          ws.data.upstream.send(message);
        }
      },
      close(ws) {
        if (ws.data.upstream) ws.data.upstream.close();
      },
    },
  });

  return server;
}

async function handleControlAPI(pathname: string, req: Request, state: ProxyState): Promise<Response> {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  if (pathname === "/__proxy/status" && req.method === "GET") {
    const body: StatusResponse = { port: state.targetPort, locked: state.locked };
    return json(body);
  }

  if (pathname === "/__proxy/switch" && req.method === "POST") {
    if (state.locked) {
      const body: SwitchResponse = {
        error: "locked",
        port: state.targetPort,
        message: `Locked. Currently proxying to port ${state.targetPort}. Run 'proxy-me unlock' to allow switching.`,
      };
      return json(body, 423);
    }
    const { port } = await req.json();
    state.targetPort = port;
    const body: SwitchResponse = { ok: true, port };
    return json(body);
  }

  if (pathname === "/__proxy/lock" && req.method === "POST") {
    state.locked = true;
    const body: LockResponse = { ok: true, locked: true };
    return json(body);
  }

  if (pathname === "/__proxy/unlock" && req.method === "POST") {
    state.locked = false;
    const body: LockResponse = { ok: true, locked: false };
    return json(body);
  }

  return new Response("Not found", { status: 404 });
}

async function handleProxy(req: Request, url: URL, state: ProxyState): Promise<Response> {
  if (state.targetPort === null) {
    return new Response("No target configured. Run 'proxy-me switch <port>' to set a target.", { status: 502 });
  }

  const targetUrl = `http://localhost:${state.targetPort}${url.pathname}${url.search}`;

  try {
    return await fetch(targetUrl, {
      method: req.method,
      headers: req.headers,
      body: req.body,
    });
  } catch {
    return new Response(`Target port ${state.targetPort} is not responding.`, { status: 502 });
  }
}
```

**Step 4: Run tests to verify they pass**

Run: `bun test src/proxy.test.ts`
Expected: All tests PASS.

**Step 5: Commit**

```bash
git add src/proxy.ts src/proxy.test.ts
git commit -m "feat: proxy server with HTTP forwarding, control API, and lock mechanism"
```

---

### Task 3: WebSocket Proxying Tests

**Files:**
- Modify: `src/proxy.test.ts`

**Step 1: Write the failing WebSocket test**

Add to `src/proxy.test.ts`:

```ts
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
      ws.send("hello");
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

    // WebSocket should fail to connect — proxy returns 502 before upgrade
    const code = await closed;
    expect(code).not.toBe(1000); // not a normal close
    freshProxy.stop();
  });
});
```

**Step 2: Run tests**

Run: `bun test src/proxy.test.ts`
Expected: All tests PASS (WebSocket handling was already implemented in Task 2).

**Step 3: Commit**

```bash
git add src/proxy.test.ts
git commit -m "test: add WebSocket proxy tests"
```

---

### Task 4: CLI

**Files:**
- Create: `src/cli.ts`
- Test: `src/cli.test.ts`

**Step 1: Write the failing test**

```ts
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { startProxy } from "./proxy";

const PROXY_PORT = 18910;
let proxyServer: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  proxyServer = startProxy(PROXY_PORT);
});

afterAll(() => {
  proxyServer.stop();
});

async function runCli(args: string[]): Promise<{ stdout: string; exitCode: number }> {
  const proc = Bun.spawn(["bun", "run", "src/cli.ts", ...args], {
    cwd: import.meta.dir + "/..",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return { stdout: stdout.trim(), exitCode };
}

describe("CLI", () => {
  test("status shows no target", async () => {
    const { stdout, exitCode } = await runCli(["status", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("No target");
  });

  test("switch sets target", async () => {
    const { stdout, exitCode } = await runCli(["switch", "3000", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("3000");
  });

  test("status shows target after switch", async () => {
    const { stdout, exitCode } = await runCli(["status", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("3000");
  });

  test("lock works", async () => {
    const { stdout, exitCode } = await runCli(["lock", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("Locked");
  });

  test("switch rejected while locked", async () => {
    const { stdout, exitCode } = await runCli(["switch", "4000", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("Locked");
  });

  test("unlock works", async () => {
    const { stdout, exitCode } = await runCli(["unlock", "--port", String(PROXY_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("Unlocked");
  });

  test("no arguments shows help", async () => {
    const { stdout } = await runCli([]);
    expect(stdout).toContain("Usage:");
  });

  test("unknown command shows help", async () => {
    const { stdout } = await runCli(["foobar"]);
    expect(stdout).toContain("Usage:");
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `bun test src/cli.test.ts`
Expected: FAIL — `src/cli.ts` doesn't exist or has no logic.

**Step 3: Write the CLI**

```ts
import { parseArgs } from "util";

const HELP = `Usage: proxy-me <command> [options]

Commands:
  start [--port 5173]   Start the proxy server
  switch <target-port>  Switch proxy target to a different port
  status                Show current proxy target and lock state
  lock                  Lock the current target (reject switches)
  unlock                Unlock (allow switches again)

Options:
  --port, -p  Proxy port (default: 5173)`;

function getArgs() {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      port: { type: "string", short: "p", default: "5173" },
    },
    allowPositionals: true,
    strict: false,
  });
  const command = positionals[0];
  const proxyPort = parseInt(values.port as string);
  return { command, positionals, proxyPort };
}

async function controlRequest(proxyPort: number, path: string, method = "GET", body?: unknown): Promise<Response | null> {
  try {
    return await fetch(`http://localhost:${proxyPort}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    console.log(`proxy-me is not running on port ${proxyPort}. Start it with 'proxy-me start'.`);
    process.exit(1);
  }
}

async function main() {
  const { command, positionals, proxyPort } = getArgs();

  switch (command) {
    case "start": {
      const { startProxy } = await import("./proxy");
      const server = startProxy(proxyPort);
      console.log(`proxy-me listening on http://localhost:${server.port}`);
      console.log(`No target set. Run 'proxy-me switch <port>' to start proxying.`);
      break;
    }

    case "switch": {
      const targetPort = parseInt(positionals[1]);
      if (isNaN(targetPort)) {
        console.log("Usage: proxy-me switch <target-port>");
        process.exit(1);
      }
      const res = await controlRequest(proxyPort, "/__proxy/switch", "POST", { port: targetPort });
      if (!res) return;
      const data = await res.json();
      if (data.error) {
        console.log(`${data.message}`);
        process.exit(1);
      }
      console.log(`Proxying localhost:${proxyPort} → localhost:${data.port}`);
      break;
    }

    case "status": {
      const res = await controlRequest(proxyPort, "/__proxy/status");
      if (!res) return;
      const data = await res.json();
      if (data.port === null) {
        console.log(`No target set. Run 'proxy-me switch <port>' to start proxying.`);
      } else {
        console.log(`Proxying localhost:${proxyPort} → localhost:${data.port}`);
      }
      if (data.locked) console.log("Target is locked.");
      break;
    }

    case "lock": {
      const res = await controlRequest(proxyPort, "/__proxy/lock", "POST");
      if (!res) return;
      console.log("Locked. Target will not change until 'proxy-me unlock'.");
      break;
    }

    case "unlock": {
      const res = await controlRequest(proxyPort, "/__proxy/unlock", "POST");
      if (!res) return;
      console.log("Unlocked. Target can be changed with 'proxy-me switch'.");
      break;
    }

    default:
      console.log(HELP);
      break;
  }
}

main();
```

**Step 4: Run tests to verify they pass**

Run: `bun test src/cli.test.ts`
Expected: All PASS.

**Step 5: Commit**

```bash
git add src/cli.ts src/cli.test.ts
git commit -m "feat: CLI with start, switch, status, lock, unlock commands"
```

---

### Task 5: Entry Point + Package Config

**Files:**
- Modify: `index.ts`
- Modify: `package.json`

**Step 1: Wire up entry point**

Replace `index.ts`:

```ts
import "./src/cli";
```

**Step 2: Update package.json**

```json
{
  "name": "proxy-me",
  "version": "0.1.0",
  "module": "index.ts",
  "type": "module",
  "bin": {
    "proxy-me": "index.ts"
  },
  "scripts": {
    "start": "bun run index.ts start",
    "test": "bun test"
  },
  "private": true,
  "devDependencies": {
    "@types/bun": "latest"
  },
  "peerDependencies": {
    "typescript": "^5"
  }
}
```

**Step 3: Verify it works end-to-end**

Run: `bun run index.ts`
Expected: prints help text.

Run: `bun run index.ts start --port 15000 &` then `bun run index.ts status --port 15000`
Expected: shows "No target set".

Kill the background process.

**Step 4: Run all tests**

Run: `bun test`
Expected: All tests PASS.

**Step 5: Make it installable via `bun link`**

Run: `bun link`
Expected: `proxy-me` command available globally.

Verify: `proxy-me` shows help text.

**Step 6: Commit**

```bash
git add index.ts package.json
git commit -m "feat: wire up entry point and package.json bin for global install"
```

---

### Task 6: Init Git Repo + Final Commit

**Step 1: Initialize git**

```bash
git init
```

**Step 2: Verify all tests pass**

Run: `bun test`
Expected: All PASS.

**Step 3: Create initial commit with all files**

```bash
git add -A
git commit -m "feat: proxy-me — reverse proxy for stable-port dev server switching"
```
