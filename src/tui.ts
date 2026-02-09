import type { StatusResponse, ActivityEvent, Worktree } from "./types";

const CLEAR = "\x1b[2J";
const HOME = "\x1b[H";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";

interface DashboardData {
  status: StatusResponse | null;
  activity: ActivityEvent[];
  worktrees: Worktree[];
  error?: string;
}

function formatUptime(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  return hours > 0 ? `${hours}h ${mins}m ${secs}s` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleTimeString();
}

function render(data: DashboardData) {
  let output = CLEAR + HOME;

  // Header
  output += `${BOLD}${CYAN}┌─ proxy-me ────────────────────────────────────────────────┐${RESET}\n`;

  if (data.error) {
    output += `${RED}│ Error: ${data.error.padEnd(54)}│${RESET}\n`;
    output += `${CYAN}└────────────────────────────────────────────────────────────┘${RESET}\n`;
    output += `\n${DIM}Press 'q' to quit, 'r' to retry${RESET}\n`;
    process.stdout.write(output);
    return;
  }

  if (!data.status) {
    output += `${YELLOW}│ Loading...${" ".repeat(48)}│${RESET}\n`;
    output += `${CYAN}└────────────────────────────────────────────────────────────┘${RESET}\n`;
    process.stdout.write(output);
    return;
  }

  const s = data.status;
  const targetStr = s.port ? `localhost:${s.port}` : "none";
  const lockStr = s.locked ? `${RED}[LOCKED]${RESET}` : "";
  output += `${CYAN}│${RESET} Target: ${BOLD}${targetStr.padEnd(20)}${RESET}  ${lockStr}${" ".repeat(Math.max(0, 20 - lockStr.length))}${CYAN}│${RESET}\n`;

  const uptimeStr = formatUptime(s.uptime);
  output += `${CYAN}│${RESET} Uptime: ${uptimeStr.padEnd(48)}${CYAN}│${RESET}\n`;

  const errorRate = s.requestCount > 0 ? Math.round((s.errorCount / s.requestCount) * 100) : 0;
  const reqColor = s.errorCount > 0 ? YELLOW : GREEN;
  output += `${CYAN}│${RESET} Requests: ${reqColor}${s.requestCount}${RESET} (${s.errorCount} errors, ${errorRate}%)${" ".repeat(Math.max(0, 23 - String(s.requestCount).length - String(s.errorCount).length - String(errorRate).length))}${CYAN}│${RESET}\n`;

  const lastReq = s.lastRequestTime ? `${Math.floor((Date.now() - s.lastRequestTime) / 1000)}s ago` : "never";
  output += `${CYAN}│${RESET} Last request: ${lastReq.padEnd(43)}${CYAN}│${RESET}\n`;

  output += `${CYAN}└────────────────────────────────────────────────────────────┘${RESET}\n`;

  // Worktrees
  output += `\n${BOLD}Worktrees:${RESET}\n`;
  if (data.worktrees.length === 0) {
    output += `${DIM}  No worktrees found${RESET}\n`;
  } else {
    for (const wt of data.worktrees.slice(0, 5)) {
      const branch = wt.branch.padEnd(20);
      const portStr = wt.port ? `${GREEN}:${wt.port}${RESET}` : `${DIM}(no port)${RESET}`;
      output += `  ${branch} ${portStr}\n`;
    }
  }

  // Activity
  output += `\n${BOLD}Recent Activity:${RESET}\n`;
  const recentActivity = data.activity.slice(-10).reverse();
  if (recentActivity.length === 0) {
    output += `${DIM}  No activity yet${RESET}\n`;
  } else {
    for (const event of recentActivity) {
      const time = formatTimestamp(event.timestamp);
      const typeColor = event.type === "error" ? RED : event.type === "switch" ? GREEN : YELLOW;
      output += `  ${DIM}${time}${RESET} ${typeColor}${event.type.padEnd(8)}${RESET} ${event.message}\n`;
    }
  }

  output += `\n${DIM}Press 'q' to quit, 'r' to refresh${RESET}\n`;

  process.stdout.write(output);
}

async function fetchData(proxyPort: number): Promise<DashboardData> {
  try {
    const [statusRes, activityRes, worktreesRes] = await Promise.all([
      fetch(`http://localhost:${proxyPort}/__proxy/status`),
      fetch(`http://localhost:${proxyPort}/__proxy/activity?limit=10`),
      fetch(`http://localhost:${proxyPort}/__proxy/worktrees`),
    ]);

    if (!statusRes.ok) throw new Error("Proxy not responding");

    const [status, activity, worktrees] = await Promise.all([
      statusRes.json(),
      activityRes.json(),
      worktreesRes.json(),
    ]);

    return { status, activity, worktrees };
  } catch (err) {
    return {
      status: null,
      activity: [],
      worktrees: [],
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

export async function startTUI(proxyPort: number) {
  let running = true;
  let data: DashboardData = { status: null, activity: [], worktrees: [] };

  // Setup raw mode for keyboard input
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.setEncoding("utf8");

  process.stdin.on("data", (key: string) => {
    if (key === "q" || key === "\u0003") {
      // q or Ctrl+C
      running = false;
      cleanup();
      process.exit(0);
    } else if (key === "r") {
      // Refresh immediately
      fetchData(proxyPort).then((newData) => {
        data = newData;
        render(data);
      });
    }
  });

  function cleanup() {
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false);
    }
    process.stdin.pause();
    process.stdout.write(CLEAR + HOME);
  }

  // Initial render
  render(data);

  // Fetch and render in loop
  const refresh = async () => {
    if (!running) return;
    data = await fetchData(proxyPort);
    render(data);
  };

  await refresh();
  const interval = setInterval(refresh, 1000);

  // Cleanup on exit
  process.on("SIGINT", () => {
    running = false;
    clearInterval(interval);
    cleanup();
    process.exit(0);
  });
}
