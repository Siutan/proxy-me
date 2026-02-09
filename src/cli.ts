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
