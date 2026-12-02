import type {
  AllowlistEntry,
  BackupEntry,
  BedrockChannel,
  BedrockReleaseInfo,
  ConnectionTestResult,
  ConsoleLine,
  FileEntry,
  InstalledPack,
  OnlinePlayer,
  PermissionEntry,
  PlayitTunnelInfo,
  ScheduledTask,
  ServerEngine,
  ServerSummary,
} from '../../server/types';
import { auth } from './firebase';

const BACKEND_URL_STORAGE_KEY = 'bedrockforge_backend_url';
export const DEFAULT_REMOTE_BACKEND_URL = 'https://bedrockhost-web.ai.studio';

export function isGitHubPagesHost(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.location.hostname.toLowerCase().endsWith('.github.io')
  );
}

export function normalizeBackendUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Địa chỉ máy chủ backend không hợp lệ (cần bắt đầu bằng https://).');
  }
  const isLocal =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Chỉ chấp nhận địa chỉ máy chủ backend dùng giao thức https://.');
  }
  return parsed.origin;
}

export function getApiBaseUrl(): string {
  if (!isGitHubPagesHost()) return '';
  try {
    const saved = window.localStorage.getItem(BACKEND_URL_STORAGE_KEY);
    if (saved) {
      const normalized = normalizeBackendUrl(saved);
      if (normalized.includes('ais-pre-3tmhdbrs26hnmkhdtfquaj')) {
        window.localStorage.setItem(BACKEND_URL_STORAGE_KEY, DEFAULT_REMOTE_BACKEND_URL);
        return DEFAULT_REMOTE_BACKEND_URL;
      }
      return normalized;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_REMOTE_BACKEND_URL;
}

export function setApiBaseUrl(raw: string): string {
  const clean = normalizeBackendUrl(raw);
  try {
    if (clean) {
      window.localStorage.setItem(BACKEND_URL_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return clean || DEFAULT_REMOTE_BACKEND_URL;
}

function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const base = getApiBaseUrl();
  return base ? `${base}${url}` : url;
}

export interface AuthUserInfo {
  uid: string;
  email: string;
  name: string;
  isBootstrapOwner?: boolean;
}

let memorySessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  memorySessionToken = token;
}

export function getSessionToken(): string | null {
  return memorySessionToken;
}

export async function getFreshIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (user) {
    return user.getIdToken(forceRefresh);
  }
  return memorySessionToken;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const targetUrl = resolveApiUrl(url);
  const doRequest = async (forceRefresh: boolean) => {
    const headers = new Headers(init?.headers);
    const token = await getFreshIdToken(forceRefresh);
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(targetUrl, { ...init, headers, credentials: 'include' });
  };

  let res = await doRequest(false);
  if (res.status === 401 && auth.currentUser) {
    res = await doRequest(true);
  }

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' &&
      data &&
      'error' in data &&
      typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Lỗi máy chủ (HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function getWebSocketUrl(token: string, serverId?: string): string {
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  if (serverId) params.set('serverId', serverId);

  const base = getApiBaseUrl();
  if (base) {
    const parsed = new URL(base);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}/ws?${params.toString()}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?${params.toString()}`;
}

export async function downloadWithAuth(url: string, fallbackFilename: string): Promise<void> {
  const token = await getFreshIdToken(false);
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(resolveApiUrl(url), { headers, credentials: 'include' });
  if (!res.ok) {
    let msg = `Tải xuống thất bại (HTTP ${res.status})`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) msg = json.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export interface SystemInfo {
  platform: string;
  nodeVersion: string;
  cpuCount: number;
  totalMemMb: number;
  usedMemMb: number;
  playitConfigured: boolean;
  playit: PlayitTunnelInfo;
  releases: BedrockReleaseInfo | null;
}

export const api = {
  getSession: () =>
    apiFetch<{
      authenticated: boolean;
      user: AuthUserInfo | null;
      token?: string;
      hasAnyUser?: boolean;
    }>('/api/auth/session'),
  registerEmail: (email: string, password: string, name?: string) =>
    apiFetch<{ user: AuthUserInfo; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  loginEmail: (email: string, password: string) =>
    apiFetch<{ user: AuthUserInfo; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getGitHubAuthUrl: () =>
    apiFetch<{ url: string; redirectUri: string }>('/api/auth/github/url'),
  getMe: () => apiFetch<{ user: AuthUserInfo }>('/api/me'),
  systemInfo: () => apiFetch<SystemInfo>('/api/system'),
  getBedrockWorkflow: () =>
    apiFetch<{ path: string; content: string }>('/api/workflows/bedrock'),

  getPlayit: () => apiFetch<{ playit: PlayitTunnelInfo }>('/api/playit'),
  startPlayit: () =>
    apiFetch<{ playit: PlayitTunnelInfo }>('/api/playit/start', { method: 'POST' }),
  stopPlayit: () =>
    apiFetch<{ playit: PlayitTunnelInfo }>('/api/playit/stop', { method: 'POST' }),
  resetPlayit: () =>
    apiFetch<{ playit: PlayitTunnelInfo }>('/api/playit/reset', { method: 'POST' }),

  listServers: () => apiFetch<{ servers: ServerSummary[] }>('/api/servers'),
  getServer: (id: string) =>
    apiFetch<{ server: ServerSummary; logs: ConsoleLine[] }>(
      `/api/servers/${encodeURIComponent(id)}`
    ),
  createServer: (payload: {
    id: string;
    name: string;
    engine: ServerEngine;
    channel: BedrockChannel;
    paperVersion?: string;
    gamemode: 'survival' | 'creative' | 'adventure';
    difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
    maxPlayers: number;
    allowCheats: boolean;
    levelSeed: string;
    port?: number;
    bedrockPort?: number;
  }) =>
    apiFetch<{ server: ServerSummary }>('/api/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteServer: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  startServer: (id: string) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/start`, {
      method: 'POST',
    }),
  stopServer: (id: string) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),
  killServer: (id: string) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/kill`, {
      method: 'POST',
    }),
  restartServer: (id: string) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/restart`, {
      method: 'POST',
    }),
  updateServer: (id: string) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/update`, {
      method: 'POST',
    }),
  sendCommand: (id: string, command: string) =>
    apiFetch<{ ok: boolean }>(`/api/servers/${encodeURIComponent(id)}/command`, {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),
  updateConnection: (
    id: string,
    payload: {
      publicHost: string;
      publicPort: number | null;
      publicBedrockHost?: string;
      publicBedrockPort?: number | null;
    }
  ) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/connection`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testConnection: (id: string, host: string, port: number) =>
    apiFetch<{ result: ConnectionTestResult }>(
      `/api/servers/${encodeURIComponent(id)}/connection/test`,
      {
        method: 'POST',
        body: JSON.stringify({ host, port }),
      }
    ),

  getProperties: (id: string) =>
    apiFetch<{ properties: Record<string, string> }>(
      `/api/servers/${encodeURIComponent(id)}/properties`
    ),
  saveProperties: (id: string, properties: Record<string, string>) =>
    apiFetch<{ properties: Record<string, string>; server: ServerSummary }>(
      `/api/servers/${encodeURIComponent(id)}/properties`,
      {
        method: 'PUT',
        body: JSON.stringify({ properties }),
      }
    ),

  getPlayers: (id: string) =>
    apiFetch<{
      onlinePlayers: OnlinePlayer[];
      allowlist: AllowlistEntry[];
      permissions: PermissionEntry[];
    }>(`/api/servers/${encodeURIComponent(id)}/players`),
  saveAllowlist: (id: string, entries: AllowlistEntry[]) =>
    apiFetch<{ allowlist: AllowlistEntry[] }>(
      `/api/servers/${encodeURIComponent(id)}/allowlist`,
      {
        method: 'PUT',
        body: JSON.stringify({ entries }),
      }
    ),
  savePermissions: (id: string, entries: PermissionEntry[]) =>
    apiFetch<{ permissions: PermissionEntry[] }>(
      `/api/servers/${encodeURIComponent(id)}/permissions`,
      {
        method: 'PUT',
        body: JSON.stringify({ entries }),
      }
    ),

  listFiles: (id: string, relPath = '') =>
    apiFetch<{ path: string; entries: FileEntry[] }>(
      `/api/servers/${encodeURIComponent(id)}/files?path=${encodeURIComponent(relPath)}`
    ),
  readFile: (id: string, relPath: string) =>
    apiFetch<{ path: string; content: string; size: number }>(
      `/api/servers/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(relPath)}`
    ),
  saveFile: (id: string, relPath: string, content: string) =>
    apiFetch<{ saved: boolean }>(`/api/servers/${encodeURIComponent(id)}/files/content`, {
      method: 'PUT',
      body: JSON.stringify({ path: relPath, content }),
    }),
  createFolder: (id: string, relPath: string) =>
    apiFetch<{ created: boolean }>(`/api/servers/${encodeURIComponent(id)}/files/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ path: relPath }),
    }),
  renameFile: (id: string, from: string, to: string) =>
    apiFetch<{ renamed: boolean }>(`/api/servers/${encodeURIComponent(id)}/files/rename`, {
      method: 'POST',
      body: JSON.stringify({ from, to }),
    }),
  deleteFile: (id: string, relPath: string) =>
    apiFetch<{ deleted: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/files?path=${encodeURIComponent(relPath)}`,
      { method: 'DELETE' }
    ),
  extractArchive: (id: string, relPath: string) =>
    apiFetch<{ extractedCount: number }>(
      `/api/servers/${encodeURIComponent(id)}/files/extract`,
      {
        method: 'POST',
        body: JSON.stringify({ path: relPath }),
      }
    ),
  uploadFiles: (id: string, targetPath: string, files: FileList | File[]) => {
    const fd = new FormData();
    fd.append('path', targetPath);
    for (const f of Array.from(files)) {
      fd.append('files', f);
    }
    return apiFetch<{ uploaded: string[] }>(
      `/api/servers/${encodeURIComponent(id)}/files/upload`,
      {
        method: 'POST',
        body: fd,
      }
    );
  },
  downloadFile: (id: string, relPath: string, name: string) =>
    downloadWithAuth(
      `/api/servers/${encodeURIComponent(id)}/files/download?path=${encodeURIComponent(relPath)}`,
      name
    ),

  listPacks: (id: string) =>
    apiFetch<{ packs: InstalledPack[] }>(`/api/servers/${encodeURIComponent(id)}/packs`),
  uploadPack: (id: string, file: File) => {
    const fd = new FormData();
    fd.append('pack', file);
    return apiFetch<{ installed: InstalledPack[]; packs: InstalledPack[] }>(
      `/api/servers/${encodeURIComponent(id)}/packs/upload`,
      {
        method: 'POST',
        body: fd,
      }
    );
  },
  togglePack: (
    id: string,
    payload: {
      uuid: string;
      type: 'behavior' | 'resource';
      version: [number, number, number];
      enabled: boolean;
    }
  ) =>
    apiFetch<{ packs: InstalledPack[] }>(`/api/servers/${encodeURIComponent(id)}/packs/toggle`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listBackups: (id: string) =>
    apiFetch<{ backups: BackupEntry[] }>(`/api/servers/${encodeURIComponent(id)}/backups`),
  createBackup: (id: string, label: string) =>
    apiFetch<{ backup: BackupEntry; backups: BackupEntry[] }>(
      `/api/servers/${encodeURIComponent(id)}/backups`,
      {
        method: 'POST',
        body: JSON.stringify({ label }),
      }
    ),
  downloadBackup: (id: string, filename: string) =>
    downloadWithAuth(
      `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(filename)}/download`,
      filename
    ),
  downloadBackupBlob: async (id: string, filename: string): Promise<Blob> => {
    const token = await getFreshIdToken(false);
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const targetUrl = resolveApiUrl(
      `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(filename)}/download`
    );
    const res = await fetch(targetUrl, { headers, credentials: 'include' });
    if (!res.ok) {
      throw new Error(`Không thể đọc tệp sao lưu (HTTP ${res.status}).`);
    }
    return res.blob();
  },
  restoreBackup: (id: string, filename: string) =>
    apiFetch<{ restored: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(filename)}/restore`,
      { method: 'POST' }
    ),
  restoreBackupFromBlob: (id: string, blob: Blob, sourceLabel: string) => {
    const fd = new FormData();
    fd.append('file', blob, sourceLabel.endsWith('.zip') ? sourceLabel : `${sourceLabel}.zip`);
    fd.append('sourceLabel', sourceLabel);
    return apiFetch<{ restored: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/backups/restore-upload`,
      {
        method: 'POST',
        body: fd,
      }
    );
  },
  importServerFromBackupBlob: (
    blob: Blob,
    filename: string,
    hints?: { serverId?: string; serverName?: string; engine?: ServerEngine }
  ) => {
    const fd = new FormData();
    fd.append('file', blob, filename.endsWith('.zip') ? filename : `${filename}.zip`);
    if (hints?.serverId) fd.append('serverId', hints.serverId);
    if (hints?.serverName) fd.append('serverName', hints.serverName);
    if (hints?.engine) fd.append('engine', hints.engine);
    return apiFetch<{ server: ServerSummary }>('/api/servers/import-backup', {
      method: 'POST',
      body: fd,
    });
  },
  deleteBackup: (id: string, filename: string) =>
    apiFetch<{ deleted: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(filename)}`,
      { method: 'DELETE' }
    ),

  saveTasks: (id: string, tasks: ScheduledTask[]) =>
    apiFetch<{ tasks: ScheduledTask[] }>(`/api/servers/${encodeURIComponent(id)}/tasks`, {
      method: 'PUT',
      body: JSON.stringify({ tasks }),
    }),
};
