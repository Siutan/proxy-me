import { test, expect, describe, beforeAll, afterAll, afterEach } from "bun:test";
import { startProxy } from "./proxy";
import { existsSync, unlinkSync } from "fs";
import { join } from "path";
import { homedir } from "os";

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

describe("daemon", () => {
  const DAEMON_PORT = 18920;
  const PID_FILE = join(homedir(), ".proxy-me", "pid");

  afterEach(async () => {
    // Clean up: stop daemon if running
    try {
      await runCli(["stop", "--port", String(DAEMON_PORT)]);
    } catch {}
  });

  test("start launches background daemon and stop kills it", async () => {
    const { stdout, exitCode } = await runCli(["start", "--port", String(DAEMON_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`localhost:${DAEMON_PORT}`);
    expect(stdout).toContain("pid:");

    // Verify proxy is running
    const res = await fetch(`http://localhost:${DAEMON_PORT}/__proxy/status`);
    const data = await res.json();
    expect(data.port).toBe(null);
    expect(data.locked).toBe(false);

    // Stop it
    const { stdout: stopOut, exitCode: stopCode } = await runCli(["stop", "--port", String(DAEMON_PORT)]);
    expect(stopCode).toBe(0);
    expect(stopOut).toContain("stopped");

    // Verify proxy is gone
    try {
      await fetch(`http://localhost:${DAEMON_PORT}/__proxy/status`);
      expect(true).toBe(false); // should not reach
    } catch {
      // expected — connection refused
    }
  });

  test("start detects already running proxy", async () => {
    // Start once
    const { exitCode: firstCode } = await runCli(["start", "--port", String(DAEMON_PORT)]);
    expect(firstCode).toBe(0);

    // Start again — should detect it
    const { stdout, exitCode } = await runCli(["start", "--port", String(DAEMON_PORT)]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("already running");
  });
});
