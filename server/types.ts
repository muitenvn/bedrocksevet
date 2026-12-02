export type BedrockChannel = 'release' | 'preview';

export type ServerEngine = 'bedrock' | 'java' | 'java-bedrock';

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
  paperVersions: string[];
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
  ownerUid: string;
  ownerEmail: string;
  engine: ServerEngine;
  channel: BedrockChannel;
  version: string;
  /** Primary port: UDP 19132 for bedrock, TCP 25565 for java / java-bedrock */
  port: number;
  /** IPv6 UDP port for bedrock */
  portV6: number;
  /** Bedrock UDP port when engine is bedrock or java-bedrock */
  bedrockPort: number | null;
  /** Java TCP port when engine is java or java-bedrock */
  javaPort: number | null;
  /** Custom verified public IP or domain (e.g. from Playit.gg or VPS) */
  publicHost: string;
  publicPort: number | null;
  /** Optional separate public Bedrock host/port for java-bedrock mode */
  publicBedrockHost: string;
  publicBedrockPort: number | null;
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

export interface PlayitTunnelInfo {
  status: 'stopped' | 'downloading' | 'starting' | 'waiting_claim' | 'running' | 'error';
  claimUrl: string | null;
  detectedAddresses: string[];
  lastMessage: string;
  usingEnvSecret: boolean;
  logs: string[];
}

export interface ConnectionTestResult {
  host: string;
  port: number;
  dnsResolved: boolean;
  resolvedIp: string | null;
  isPrivateIp: boolean;
  isHttpOnlyPlatform: boolean;
  serverProcessRunning: boolean;
  verdict: 'ready' | 'warning' | 'error';
  message: string;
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
