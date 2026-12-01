export type BedrockChannel = 'release' | 'preview';

export type ServerStatus =
  | 'stopped'
  | 'installing'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error';

export interface BedrockReleaseInfo {
  release: {
    version: string;
    url: string;
  } | null;
  preview: {
    version: string;
    url: string;
  } | null;
  fetchedAt: string;
}

export interface OnlinePlayer {
  name: string;
  xuid: string;
  connectedAt: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  type: 'command' | 'backup' | 'restart';
  command?: string;
  intervalMinutes: number;
  enabled: boolean;
  lastRunAt: string | null;
}

export interface ServerSummary {
  id: string;
  name: string;
  channel: BedrockChannel;
  version: string;
  port: number;
  portV6: number;
  publicHost: string;
  publicPort: number | null;
  localIp: string;
  status: ServerStatus;
  installProgress: number;
  installMessage: string;
  createdAt: string;
  startedAt: string | null;
  pid: number | null;
  memoryMb: number;
  cpuPercent: number;
  diskMb: number;
  onlinePlayers: OnlinePlayer[];
  maxPlayers: number;
  gamemode: string;
  difficulty: string;
  levelName: string;
  tasks: ScheduledTask[];
}

export interface ConsoleLine {
  id: number;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'system' | 'command';
  text: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  editable: boolean;
}

export interface AllowlistEntry {
  name: string;
  xuid?: string;
  ignoresPlayerLimit: boolean;
}

export interface PermissionEntry {
  xuid: string;
  permission: 'visitor' | 'member' | 'operator';
}

export interface InstalledPack {
  folderName: string;
  uuid: string;
  version: [number, number, number];
  name: string;
  description: string;
  type: 'behavior' | 'resource';
  enabled: boolean;
}

export interface BackupEntry {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export interface PropertyField {
  key: string;
  value: string;
}
