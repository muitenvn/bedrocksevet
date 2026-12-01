import type {
  AllowlistEntry,
  BackupEntry,
  BedrockChannel,
  BedrockReleaseInfo,
  ConsoleLine,
  FileEntry,
  InstalledPack,
  OnlinePlayer,
  PermissionEntry,
  ScheduledTask,
  ServerSummary,
} from '../../server/types';

let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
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
      typeof data === 'object' && data && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Lỗi máy chủ (HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function getWebSocketUrl(serverId?: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams();
  if (memoryToken) params.set('token', memoryToken);
  if (serverId) params.set('serverId', serverId);
  return `${proto}//${window.location.host}/ws?${params.toString()}`;
}

export async function downloadWithAuth(url: string, fallbackFilename: string): Promise<void> {
  const headers = new Headers();
  if (memoryToken) headers.set('Authorization', `Bearer ${memoryToken}`);
  const res = await fetch(url, { headers });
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
  releases: BedrockReleaseInfo | null;
}

export const api = {
  authStatus: () => apiFetch<{ configured: boolean; viaEnv: boolean }>('/api/auth/status'),
  claimAdmin: (password: string) =>
    apiFetch<{ token: string }>('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  loginAdmin: (password: string) =>
    apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  systemInfo: () => apiFetch<SystemInfo>('/api/system'),
  getBedrockWorkflow: () =>
    apiFetch<{ path: string; content: string }>('/api/workflows/bedrock'),

  listServers: () => apiFetch<{ servers: ServerSummary[] }>('/api/servers'),
  getServer: (id: string) =>
    apiFetch<{ server: ServerSummary; logs: ConsoleLine[] }>(`/api/servers/${encodeURIComponent(id)}`),
  createServer: (payload: {
    id: string;
    name: string;
    channel: BedrockChannel;
    gamemode: 'survival' | 'creative' | 'adventure';
    difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
    maxPlayers: number;
    allowCheats: boolean;
    levelSeed: string;
    port?: number;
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
  updateConnection: (id: string, publicHost: string, publicPort: number | null) =>
    apiFetch<{ server: ServerSummary }>(`/api/servers/${encodeURIComponent(id)}/connection`, {
      method: 'PUT',
      body: JSON.stringify({ publicHost, publicPort }),
    }),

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
    apiFetch<{ extractedCount: number }>(`/api/servers/${encodeURIComponent(id)}/files/extract`, {
      method: 'POST',
      body: JSON.stringify({ path: relPath }),
    }),
  uploadFiles: (id: string, targetPath: string, files: FileList | File[]) => {
    const fd = new FormData();
    fd.append('path', targetPath);
    for (const f of Array.from(files)) {
      fd.append('files', f);
    }
    return apiFetch<{ uploaded: string[] }>(`/api/servers/${encodeURIComponent(id)}/files/upload`, {
      method: 'POST',
      body: fd,
    });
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
  restoreBackup: (id: string, filename: string) =>
    apiFetch<{ restored: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(filename)}/restore`,
      { method: 'POST' }
    ),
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
