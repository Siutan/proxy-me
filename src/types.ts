export interface ActivityEvent {
  timestamp: number;
  type: "switch" | "lock" | "unlock" | "error" | "start";
  message: string;
  metadata?: Record<string, unknown>;
}

export interface ProxyState {
  targetPort: number | null;
  locked: boolean;
  startTime: number;
  requestCount: number;
  errorCount: number;
  lastRequestTime: number | null;
  activityLog: ActivityEvent[];
}

export interface StatusResponse {
  port: number | null;
  locked: boolean;
  uptime: number;
  requestCount: number;
  errorCount: number;
  lastRequestTime: number | null;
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

export interface Worktree {
  path: string;
  branch: string;
  port?: number;
}
