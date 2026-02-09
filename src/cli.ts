import { parseArgs } from "util";
import { join } from "path";
import { homedir } from "os";
import { mkdirSync, existsSync, readFileSync, writeFileSync, unlinkSync, appendFileSync } from "fs";

const STATE_DIR = join(homedir(), ".proxy-me");
const PID_FILE = join(STATE_DIR, "pid");
const LOG_FILE = join(STATE_DIR, "proxy.log");

const HELP = `Usage: proxy-me <command> [options]

Commands:
  start [--port 5173]      Start the proxy server (background daemon)
  stop                     Stop the running proxy
  tui                      Launch interactive dashboard
  switch <target-port>     Switch proxy target to a different port
  status                   Show current proxy target and lock state
  lock                     Lock the current target (reject switches)
  unlock                   Unlock (allow switches again)
  logs                     Tail the proxy log file
  worktrees                List git worktrees and their detected ports
  register-port <port>     Register current directory's dev server port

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

async function isProxyRunning(proxyPort: number): Promise<boolean> {
  try {
    await fetch(`http://localhost:${proxyPort}/__proxy/status`);
    return true;
  } catch {
    return false;
  }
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

function ensureStateDir() {
  if (!existsSync(STATE_DIR)) {
    mkdirSync(STATE_DIR, { recursive: true });
  }
}

async function main() {
  const { command, positionals, proxyPort } = getArgs();

  switch (command) {
    case "start": {
      if (await isProxyRunning(proxyPort)) {
        console.log(`proxy-me is already running on port ${proxyPort}.`);
        process.exit(0);
      }

      ensureStateDir();

      // Use a shell redirect to pipe stdout/stderr to log file
      const child = Bun.spawn({
        cmd: ["sh", "-c", `exec bun run "${join(import.meta.dir, "cli.ts")}" _serve --port ${proxyPort} >> "${LOG_FILE}" 2>&1`],
        stdio: ["ignore", "ignore", "ignore"],
        detached: true,
      });

      child.unref();

      writeFileSync(PID_FILE, String(child.pid));

      // Poll for the proxy to come up
      let ready = false;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (await isProxyRunning(proxyPort)) {
          ready = true;
          break;
        }
      }

      if (ready) {
        console.log(`proxy-me started on http://localhost:${proxyPort} (pid: ${child.pid})`);
        console.log(`Logs: ${LOG_FILE}`);
      } else {
        console.log("proxy-me failed to start. Check logs:");
        console.log(`  proxy-me logs`);
        process.exit(1);
      }
      break;
    }

    case "_serve": {
      const { startProxy } = await import("./proxy");
      const server = startProxy(proxyPort);
      console.log(`proxy-me listening on http://localhost:${server.port}`);
      break;
    }

    case "stop": {
      if (!existsSync(PID_FILE)) {
        console.log("proxy-me is not running (no PID file found).");
        process.exit(1);
      }

      const pid = parseInt(readFileSync(PID_FILE, "utf-8").trim());
      try {
        process.kill(pid);
        unlinkSync(PID_FILE);
        appendFileSync(LOG_FILE, `stopped (pid: ${pid})\n`);
        console.log(`proxy-me stopped (pid: ${pid}).`);
      } catch {
        unlinkSync(PID_FILE);
        console.log(`proxy-me process ${pid} not found. Cleaned up PID file.`);
      }
      break;
    }

    case "logs": {
      if (!existsSync(LOG_FILE)) {
        console.log("No log file found. Start proxy-me first.");
        process.exit(1);
      }
      const proc = Bun.spawn(["tail", "-f", LOG_FILE], {
        stdout: "inherit",
        stderr: "inherit",
      });
      await proc.exited;
      break;
    }

    case "tui": {
      const { startTUI } = await import("./tui");
      await startTUI(proxyPort);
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

      if (data.locked) console.log("Locked: yes");

      const uptimeSec = Math.floor(data.uptime / 1000);
      const hours = Math.floor(uptimeSec / 3600);
      const mins = Math.floor((uptimeSec % 3600) / 60);
      const secs = uptimeSec % 60;
      const uptimeStr = hours > 0 ? `${hours}h ${mins}m ${secs}s` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

      console.log(`Uptime: ${uptimeStr}`);
      console.log(`Requests: ${data.requestCount} (${data.errorCount} errors)`);

      if (data.lastRequestTime) {
        const lastReqSec = Math.floor((Date.now() - data.lastRequestTime) / 1000);
        console.log(`Last request: ${lastReqSec}s ago`);
      } else {
        console.log(`Last request: never`);
      }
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

    case "worktrees": {
      const res = await controlRequest(proxyPort, "/__proxy/worktrees");
      if (!res) return;
      const worktrees = await res.json();

      if (worktrees.length === 0) {
        console.log("No git worktrees found.");
      } else {
        console.log("Git worktrees:");
        for (const wt of worktrees) {
          const portInfo = wt.port ? ` (port: ${wt.port})` : "";
          console.log(`  ${wt.branch.padEnd(20)} ${wt.path}${portInfo}`);
        }
      }
      break;
    }

    case "register-port": {
      const port = parseInt(positionals[1]);
      if (isNaN(port)) {
        console.log("Usage: proxy-me register-port <port>");
        process.exit(1);
      }
      const portFile = join(process.cwd(), ".proxy-me-port");
      writeFileSync(portFile, String(port));
      console.log(`Registered port ${port} in ${process.cwd()}`);
      console.log(`Worktree discovery will now find this port.`);
      break;
    }

    default:
      console.log(HELP);
      break;
  }
}

main();
