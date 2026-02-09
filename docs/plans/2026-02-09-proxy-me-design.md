# proxy-me Design

A reverse proxy that sits on a stable port so you can run multiple dev servers across worktrees without breaking OAuth callbacks or port-dependent integrations.

## Problem

When running multiple worktrees in parallel, each starts a dev server on a different port (5173, 5174, 5175...). OAuth providers only have one port whitelisted. Switching between worktrees means restarting servers to reclaim the registered port.

## Solution

A transparent reverse proxy on the stable port (e.g., 5173) that forwards to whichever backend you choose via CLI command.

## Architecture

Two components in one binary:

- **Proxy server** — `Bun.serve()` on a stable port. Forwards HTTP and WebSocket traffic transparently to the active target port.
- **CLI** — thin commands that start the proxy or talk to it via HTTP control endpoints.

## CLI Commands

```
proxy-me start [--port 5173]   # start proxy on stable port
proxy-me status                # show current target and lock state
proxy-me switch <port>         # change which backend port receives traffic
proxy-me lock                  # pin current target, reject switches
proxy-me unlock                # allow switching again
```

## Control API

Reserved under `/__proxy/*`:

```
GET  /__proxy/status        → { port: 5174, locked: false }
POST /__proxy/switch {port} → { ok: true, port: 5175 }
                              or { error: "locked", port: 5174, message: "..." }
POST /__proxy/lock          → { ok: true, locked: true }
POST /__proxy/unlock        → { ok: true, locked: false }
```

## Lock Mechanism

`proxy-me lock` pins the proxy to its current target. While locked, switch attempts are rejected with the current target port in the error message: `"Locked. Currently proxying to port 5174. Run 'proxy-me unlock' to allow switching."`

This prevents agents from auto-switching the proxy while a user is actively working.

## Proxy Behavior

- **No target set** — returns 502: "No target configured. Run 'proxy-me switch <port>' to set a target."
- **Target unreachable** — returns 502: "Target port 5174 is not responding."
- **Target reachable** — transparent pass-through of request and response (method, headers, body, path, query). No rewriting.
- **WebSockets** — upgrades proxied bidirectionally. Closes cleanly if target drops.

## File Structure

```
proxy-me/
├── src/
│   ├── proxy.ts        # Bun.serve() proxy server + WebSocket handling
│   ├── cli.ts          # argument parsing, HTTP calls to control API
│   └── types.ts        # shared types
├── index.ts            # entry point, routes to cli.ts
├── package.json
└── tsconfig.json
```

## Decisions

- Bun runtime, no external dependencies
- IPC via HTTP (no config files, no file watching)
- WebSocket support (required for HMR)
- Transparent proxying (no header/host rewriting)
