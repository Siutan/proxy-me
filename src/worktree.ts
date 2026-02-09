import type { Worktree } from "./types";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

export async function listWorktrees(): Promise<Worktree[]> {
  try {
    const proc = Bun.spawn(["git", "worktree", "list", "--porcelain"], {
      stdout: "pipe",
      stderr: "pipe",
    });

    const output = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;

    if (exitCode !== 0) {
      return [];
    }

    return parseWorktreeList(output);
  } catch {
    return [];
  }
}

function parseWorktreeList(output: string): Worktree[] {
  const worktrees: Worktree[] = [];
  const lines = output.trim().split("\n");

  let currentPath: string | null = null;
  let currentBranch: string | null = null;

  for (const line of lines) {
    if (line.startsWith("worktree ")) {
      currentPath = line.substring("worktree ".length);
    } else if (line.startsWith("branch ")) {
      currentBranch = line.substring("branch ".length).replace(/^refs\/heads\//, "");
    } else if (line === "") {
      // Empty line marks end of worktree block
      if (currentPath) {
        worktrees.push({
          path: currentPath,
          branch: currentBranch || "detached",
        });
      }
      currentPath = null;
      currentBranch = null;
    }
  }

  // Handle last worktree if no trailing newline
  if (currentPath) {
    worktrees.push({
      path: currentPath,
      branch: currentBranch || "detached",
    });
  }

  return worktrees;
}

export async function detectWorktreePort(path: string): Promise<number | undefined> {
  // Check for .proxy-me-port convention file
  const portFile = join(path, ".proxy-me-port");
  if (existsSync(portFile)) {
    const portStr = readFileSync(portFile, "utf-8").trim();
    const port = parseInt(portStr);
    if (!isNaN(port) && await isPortResponding(port)) {
      return port;
    }
  }

  // Probe common dev server ports
  for (let port = 5173; port <= 5180; port++) {
    if (await isPortResponding(port)) {
      return port;
    }
  }

  return undefined;
}

async function isPortResponding(port: number): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 100);

    await fetch(`http://localhost:${port}`, {
      signal: controller.signal,
    });

    clearTimeout(timeout);
    return true;
  } catch {
    return false;
  }
}

export async function listWorktreesWithPorts(): Promise<Worktree[]> {
  const worktrees = await listWorktrees();

  const results = await Promise.all(
    worktrees.map(async (wt) => ({
      ...wt,
      port: await detectWorktreePort(wt.path),
    }))
  );

  return results;
}
