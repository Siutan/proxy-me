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
