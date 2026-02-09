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
