import type { ProxyState, StatusResponse, SwitchResponse, LockResponse, ActivityEvent } from "./types";
import { listWorktreesWithPorts } from "./worktree";

const MAX_ACTIVITY_LOG_SIZE = 100;

function addActivity(state: ProxyState, type: ActivityEvent["type"], message: string, metadata?: Record<string, unknown>) {
  state.activityLog.push({
    timestamp: Date.now(),
    type,
    message,
    metadata,
  });
  if (state.activityLog.length > MAX_ACTIVITY_LOG_SIZE) {
    state.activityLog.shift();
  }
}

export function startProxy(port: number) {
  const state: ProxyState = {
    targetPort: null,
    locked: false,
    startTime: Date.now(),
    requestCount: 0,
    errorCount: 0,
    lastRequestTime: null,
    activityLog: [],
  };

  addActivity(state, "start", `Proxy started on port ${port}`);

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
    const body: StatusResponse = {
      port: state.targetPort,
      locked: state.locked,
      uptime: Date.now() - state.startTime,
      requestCount: state.requestCount,
      errorCount: state.errorCount,
      lastRequestTime: state.lastRequestTime,
    };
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
    const prev = state.targetPort;
    state.targetPort = port;
    const message = `switch: ${prev ?? "none"} → ${port}`;
    console.log(message);
    addActivity(state, "switch", message, { from: prev, to: port });
    const body: SwitchResponse = { ok: true, port };
    return json(body);
  }

  if (pathname === "/__proxy/lock" && req.method === "POST") {
    state.locked = true;
    const message = `locked on port ${state.targetPort}`;
    console.log(message);
    addActivity(state, "lock", message, { port: state.targetPort });
    const body: LockResponse = { ok: true, locked: true };
    return json(body);
  }

  if (pathname === "/__proxy/unlock" && req.method === "POST") {
    state.locked = false;
    const message = `unlocked`;
    console.log(message);
    addActivity(state, "unlock", message);
    const body: LockResponse = { ok: true, locked: false };
    return json(body);
  }

  if (pathname === "/__proxy/worktrees" && req.method === "GET") {
    const worktrees = await listWorktreesWithPorts();
    return json(worktrees);
  }

  if (pathname === "/__proxy/activity" && req.method === "GET") {
    const url = new URL(req.url);
    const limit = parseInt(url.searchParams.get("limit") || "20");
    const recent = state.activityLog.slice(-limit);
    return json(recent);
  }

  return new Response("Not found", { status: 404 });
}

async function handleProxy(req: Request, url: URL, state: ProxyState): Promise<Response> {
  state.requestCount++;
  state.lastRequestTime = Date.now();

  if (state.targetPort === null) {
    state.errorCount++;
    addActivity(state, "error", "Request rejected: no target configured");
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
    state.errorCount++;
    addActivity(state, "error", `Target port ${state.targetPort} not responding`, { port: state.targetPort });
    return new Response(`Target port ${state.targetPort} is not responding.`, { status: 502 });
  }
}
