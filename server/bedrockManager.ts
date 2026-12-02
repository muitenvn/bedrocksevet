import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type {
  BackupEntry,
  BedrockChannel,
  BedrockReleaseInfo,
  ConnectionTestResult,
  ConsoleLine,
  OnlinePlayer,
  ScheduledTask,
  ServerEngine,
  ServerStatus,
  ServerSummary,
} from './types.ts';
import {
  BACKUPS_ROOT,
  CACHE_ROOT,
  JRE_ROOT,
  SERVERS_ROOT,
  type AuthenticatedUser,
  ensureDataDirectories,
  isPrivateOrReservedIpv4,
  isValidServerId,
  resolveSafePath,
  resolveServerDir,
  safeExtractZip,
  validatePublicHost,
  validateTrustedDownloadUrl,
} from './security.ts';
import {
  ensureDefaultConfigFiles,
  readServerProperties,
  writeServerProperties,
} from './configManager.ts';
import { getDirectorySizeBytes } from './fileManager.ts';

const MOJANG_LINKS_API = 'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links';
const PAPER_PROJECT_API = 'https://fill.papermc.io/v3/projects/paper';
const GEYSER_SPIGOT_URL =
  'https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot';
const FLOODGATE_SPIGOT_URL =
  'https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot';
const TEMURIN_21_JRE_URL =
  'https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse';
const DEFAULT_PAPER_VERSIONS = ['1.21.11', '1.21.8', '1.21.4', '1.20.6'];

const META_FILENAME = '.bedrockforge-meta.json';
const MAX_CONSOLE_LINES = 600;

interface ServerMetaFile {
  id: string;
  name: string;
  ownerUid?: string;
  ownerEmail?: string;
  engine?: ServerEngine;
  channel: BedrockChannel;
  version: string;
  port: number;
  portV6: number;
  bedrockPort?: number | null;
  javaPort?: number | null;
  publicHost?: string;
  publicPort?: number | null;
  publicBedrockHost?: string;
  publicBedrockPort?: number | null;
  createdAt: string;
  tasks: ScheduledTask[];
}

function detectHostLocalIp(): string {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

interface RuntimeServerState {
  meta: ServerMetaFile;
  status: ServerStatus;
  installProgress: number;
  installMessage: string;
  startedAt: string | null;
  process: ChildProcessWithoutNullStreams | null;
  logs: ConsoleLine[];
  nextLogId: number;
  onlinePlayers: OnlinePlayer[];
  memoryMb: number;
  cpuPercent: number;
  diskMb: number;
  lastCpuSample: { procTicks: number; timeMs: number } | null;
  taskTimers: Map<string, NodeJS.Timeout>;
}

export interface CreateServerInput {
  id: string;
  name: string;
  engine: ServerEngine;
  channel: BedrockChannel;
  paperVersion?: string;
  gamemode: 'survival' | 'creative' | 'adventure';
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  maxPlayers: number;
  allowCheats: boolean;
  levelSeed?: string;
  port?: number;
  bedrockPort?: number;
  ownerUid: string;
  ownerEmail: string;
}

async function downloadFileWithProgress(
  urlString: string,
  destPath: string,
  onProgress?: (downloaded: number, total: number) => void
): Promise<void> {
  const validated = validateTrustedDownloadUrl(urlString);
  const res = await fetch(validated.toString(), {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) BedrockForge/1.0' },
    redirect: 'follow',
  });
  if (!res.ok || !res.body) {
    throw new Error(`Tải tệp thất bại (HTTP ${res.status}).`);
  }

  // Verify final redirected URL is also on an allowed host
  if (res.url) {
    validateTrustedDownloadUrl(res.url);
  }

  const totalBytes = Number(res.headers.get('content-length') || 0);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  const fileStream = fs.createWriteStream(tmpPath);
  const reader = res.body.getReader();
  let downloaded = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        fileStream.write(value);
        downloaded += value.byteLength;
        onProgress?.(downloaded, totalBytes);
      }
    }
    await new Promise<void>((resolve, reject) => {
      fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

class BedrockServerManager extends EventEmitter {
  private servers = new Map<string, RuntimeServerState>();
  private releaseCache: BedrockReleaseInfo | null = null;
  private releaseCacheAt = 0;
  private metricsTimer: NodeJS.Timeout | null = null;
  private jreInstallPromise: Promise<string> | null = null;

  constructor() {
    super();
    ensureDataDirectories();
    this.loadExistingServers();
    this.startMetricsLoop();
  }

  private getEngine(meta: ServerMetaFile): ServerEngine {
    return meta.engine === 'java' || meta.engine === 'java-bedrock' ? meta.engine : 'bedrock';
  }

  private hasInstalledCore(dir: string, engine: ServerEngine): boolean {
    if (engine === 'bedrock') {
      return fs.existsSync(path.join(dir, 'bedrock_server'));
    }
    return fs.existsSync(path.join(dir, 'paper.jar'));
  }

  private loadExistingServers(): void {
    if (!fs.existsSync(SERVERS_ROOT)) return;
    for (const dirent of fs.readdirSync(SERVERS_ROOT, { withFileTypes: true })) {
      if (!dirent.isDirectory() || !isValidServerId(dirent.name)) continue;
      const dir = path.join(SERVERS_ROOT, dirent.name);
      const metaPath = path.join(dir, META_FILENAME);
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ServerMetaFile;
        const engine = this.getEngine(meta);
        const ready = this.hasInstalledCore(dir, engine);
        const state: RuntimeServerState = {
          meta: {
            ...meta,
            engine,
            tasks: Array.isArray(meta.tasks) ? meta.tasks : [],
          },
          status: 'stopped',
          installProgress: ready ? 100 : 0,
          installMessage: ready ? 'Sẵn sàng khởi động' : 'Chưa cài đặt lõi máy chủ',
          startedAt: null,
          process: null,
          logs: [],
          nextLogId: 1,
          onlinePlayers: [],
          memoryMb: 0,
          cpuPercent: 0,
          diskMb: Math.round((getDirectorySizeBytes(dir) / (1024 * 1024)) * 10) / 10,
          lastCpuSample: null,
          taskTimers: new Map(),
        };
        this.servers.set(meta.id, state);
        this.rebuildTaskTimers(state);
      } catch {
        // skip corrupted meta
      }
    }
  }

  private saveMeta(state: RuntimeServerState): void {
    const dir = resolveServerDir(state.meta.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, META_FILENAME), JSON.stringify(state.meta, null, 2), 'utf8');
  }

  public canUserAccess(id: string, user: AuthenticatedUser): boolean {
    const state = this.servers.get(id);
    if (!state) return false;
    if (user.isBootstrapOwner) return true;
    if (state.meta.ownerUid && state.meta.ownerUid === user.uid) return true;
    // Allow cryptographically verified Google Sign-In to access servers created with the same Gmail
    if (
      !user.uid.startsWith('email_') &&
      state.meta.ownerEmail &&
      user.email &&
      state.meta.ownerEmail.trim().toLowerCase() === user.email.trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  }

  public assertUserAccess(id: string, user: AuthenticatedUser): RuntimeServerState {
    const state = this.requireState(id);
    if (!this.canUserAccess(id, user)) {
      throw new Error('Bạn không có quyền quản lý máy chủ này.');
    }
    return state;
  }

  private appendLog(
    state: RuntimeServerState,
    text: string,
    level: ConsoleLine['level'] = 'info'
  ): void {
    const clean = text.replace(/\r/g, '').trimEnd();
    if (!clean) return;

    let inferredLevel = level;
    if (level === 'info') {
      if (/\[?ERROR\]?|STDERR|Exception/i.test(clean) || /failed to bind/i.test(clean)) {
        inferredLevel = 'error';
      } else if (/\[?WARN/i.test(clean)) {
        inferredLevel = 'warn';
      }
    }

    const line: ConsoleLine = {
      id: state.nextLogId++,
      timestamp: new Date().toISOString(),
      level: inferredLevel,
      text: clean,
    };

    state.logs.push(line);
    if (state.logs.length > MAX_CONSOLE_LINES) {
      state.logs.splice(0, state.logs.length - MAX_CONSOLE_LINES);
    }

    this.emit('console', { serverId: state.meta.id, line });
  }

  private emitState(state: RuntimeServerState): void {
    this.emit('state', this.toSummary(state));
  }

  public toSummary(state: RuntimeServerState): ServerSummary {
    const dir = resolveServerDir(state.meta.id);
    const props = fs.existsSync(path.join(dir, 'server.properties'))
      ? readServerProperties(dir)
      : {};
    const engine = this.getEngine(state.meta);
    const primaryPort = Number(props['server-port']) || state.meta.port;
    const bedrockPort =
      engine === 'bedrock'
        ? primaryPort
        : engine === 'java-bedrock'
        ? state.meta.bedrockPort ?? 19132
        : null;
    const javaPort = engine === 'java' || engine === 'java-bedrock' ? primaryPort : null;

    return {
      id: state.meta.id,
      name:
        (engine === 'bedrock' ? props['server-name'] : props['motd']) || state.meta.name,
      ownerUid: state.meta.ownerUid || '',
      ownerEmail: state.meta.ownerEmail || '',
      engine,
      channel: state.meta.channel,
      version: state.meta.version,
      port: primaryPort,
      portV6: Number(props['server-portv6']) || state.meta.portV6,
      bedrockPort,
      javaPort,
      publicHost: state.meta.publicHost || '',
      publicPort: typeof state.meta.publicPort === 'number' ? state.meta.publicPort : null,
      publicBedrockHost: state.meta.publicBedrockHost || '',
      publicBedrockPort:
        typeof state.meta.publicBedrockPort === 'number' ? state.meta.publicBedrockPort : null,
      localIp: detectHostLocalIp(),
      status: state.status,
      installProgress: state.installProgress,
      installMessage: state.installMessage,
      createdAt: state.meta.createdAt,
      startedAt: state.startedAt,
      pid: state.process?.pid ?? null,
      memoryMb: state.memoryMb,
      cpuPercent: state.cpuPercent,
      diskMb: state.diskMb,
      onlinePlayers: [...state.onlinePlayers],
      maxPlayers: Number(props['max-players']) || 10,
      gamemode: props['gamemode'] || 'survival',
      difficulty: props['difficulty'] || 'normal',
      levelName: props['level-name'] || (engine === 'bedrock' ? 'Bedrock level' : 'world'),
      tasks: [...state.meta.tasks],
    };
  }

  public listServersForUser(user: AuthenticatedUser): ServerSummary[] {
    return Array.from(this.servers.values())
      .filter((s) => this.canUserAccess(s.meta.id, user))
      .map((s) => this.toSummary(s))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getServerSummary(id: string): ServerSummary {
    return this.toSummary(this.requireState(id));
  }

  public getConsoleLogs(id: string): ConsoleLine[] {
    return [...this.requireState(id).logs];
  }

  private requireState(id: string): RuntimeServerState {
    if (!isValidServerId(id)) {
      throw new Error('Mã máy chủ không hợp lệ.');
    }
    const state = this.servers.get(id);
    if (!state) {
      throw new Error(`Không tìm thấy máy chủ "${id}".`);
    }
    return state;
  }

  // --- Connection Address Validation & Real DNS Reachability Test ---

  public updateConnectionAddress(
    id: string,
    input: {
      publicHost: string;
      publicPort: number | null;
      publicBedrockHost?: string;
      publicBedrockPort?: number | null;
    }
  ): ServerSummary {
    const state = this.requireState(id);
    const cleanedHost = validatePublicHost(input.publicHost || '');
    const cleanedBedrockHost = validatePublicHost(input.publicBedrockHost || '');

    const parsePort = (raw: number | null | undefined): number | null => {
      if (raw === null || raw === undefined || Number.isNaN(raw)) return null;
      const p = Math.floor(Number(raw));
      if (p < 1 || p > 65535) {
        throw new Error('Số cổng (Port) phải nằm trong khoảng 1–65535.');
      }
      return p;
    };

    state.meta.publicHost = cleanedHost;
    state.meta.publicPort = parsePort(input.publicPort);
    if (input.publicBedrockHost !== undefined) {
      state.meta.publicBedrockHost = cleanedBedrockHost;
    }
    if (input.publicBedrockPort !== undefined) {
      state.meta.publicBedrockPort = parsePort(input.publicBedrockPort);
    }

    this.saveMeta(state);
    this.emitState(state);
    return this.toSummary(state);
  }

  public async testConnectionAddress(
    id: string,
    rawHost: string,
    rawPort: number
  ): Promise<ConnectionTestResult> {
    const state = this.requireState(id);
    const serverProcessRunning = state.status === 'running' || state.status === 'starting';
    const port = Math.max(1, Math.min(65535, Math.floor(Number(rawPort) || state.meta.port)));
    const trimmed = rawHost.trim().toLowerCase();

    if (!trimmed) {
      return {
        host: '',
        port,
        dnsResolved: false,
        resolvedIp: null,
        isPrivateIp: false,
        isHttpOnlyPlatform: false,
        serverProcessRunning,
        verdict: 'error',
        message:
          'Bạn chưa có IP/tên miền công khai. Hãy bấm "Bật Playit.gg lấy IP thật" hoặc nhập IP VPS để Minecraft có thể vào được.',
      };
    }

    if (trimmed.endsWith('.run.app')) {
      return {
        host: trimmed,
        port,
        dnsResolved: true,
        resolvedIp: null,
        isPrivateIp: false,
        isHttpOnlyPlatform: true,
        serverProcessRunning,
        verdict: 'error',
        message:
          'Địa chỉ .run.app chỉ mở cổng web (HTTPS), không cho kết nối Minecraft TCP/UDP. Hãy bấm "Bật Playit.gg lấy IP thật" ngay bên dưới!',
      };
    }

    let validatedHost: string;
    try {
      validatedHost = validatePublicHost(trimmed);
    } catch (err) {
      return {
        host: trimmed,
        port,
        dnsResolved: false,
        resolvedIp: null,
        isPrivateIp: false,
        isHttpOnlyPlatform: false,
        serverProcessRunning,
        verdict: 'error',
        message: err instanceof Error ? err.message : 'Địa chỉ máy chủ không hợp lệ.',
      };
    }

    let resolvedIp: string | null = null;
    let dnsResolved = false;

    if (net.isIPv4(validatedHost)) {
      resolvedIp = validatedHost;
      dnsResolved = true;
    } else {
      try {
        const lookup = await dns.lookup(validatedHost, { family: 4 });
        resolvedIp = lookup.address;
        dnsResolved = true;
      } catch {
        return {
          host: validatedHost,
          port,
          dnsResolved: false,
          resolvedIp: null,
          isPrivateIp: false,
          isHttpOnlyPlatform: false,
          serverProcessRunning,
          verdict: 'error',
          message: `Tên miền "${validatedHost}" không trỏ tới bất kỳ IP nào trên Internet (DNS không tìm thấy). Minecraft chắc chắn sẽ không vào được địa chỉ này.`,
        };
      }
    }

    const isPrivateIp = resolvedIp ? isPrivateOrReservedIpv4(resolvedIp) : false;
    if (isPrivateIp) {
      return {
        host: validatedHost,
        port,
        dnsResolved: true,
        resolvedIp,
        isPrivateIp: true,
        isHttpOnlyPlatform: false,
        serverProcessRunning,
        verdict: 'warning',
        message: `Tên miền trỏ về IP nội bộ (${resolvedIp}). Chỉ máy trong cùng mạng LAN mới vào được.`,
      };
    }

    if (!serverProcessRunning) {
      return {
        host: validatedHost,
        port,
        dnsResolved: true,
        resolvedIp,
        isPrivateIp: false,
        isHttpOnlyPlatform: false,
        serverProcessRunning: false,
        verdict: 'warning',
        message: `Địa chỉ hợp lệ (trỏ về ${resolvedIp}:${port}), nhưng máy chủ Minecraft đang TẮT. Hãy nhấn "Khởi động" ở góc trên để mở phòng.`,
      };
    }

    return {
      host: validatedHost,
      port,
      dnsResolved: true,
      resolvedIp,
      isPrivateIp: false,
      isHttpOnlyPlatform: false,
      serverProcessRunning: true,
      verdict: 'ready',
      message: `Địa chỉ DNS hợp lệ (${resolvedIp}:${port}) và tiến trình máy chủ đang chạy. Đảm bảo đường hầm Playit.gg đang bật để người chơi vào được.`,
    };
  }

  // --- Mojang BDS + PaperMC Releases ---

  public async fetchLatestReleases(forceRefresh = false): Promise<BedrockReleaseInfo> {
    const now = Date.now();
    if (!forceRefresh && this.releaseCache && now - this.releaseCacheAt < 15 * 60 * 1000) {
      return this.releaseCache;
    }

    let release: BedrockReleaseInfo['release'] = null;
    let preview: BedrockReleaseInfo['preview'] = null;
    let paperVersions = [...DEFAULT_PAPER_VERSIONS];

    try {
      const res = await fetch(MOJANG_LINKS_API, {
        headers: {
          'User-Agent': 'BedrockForge-Panel/1.0 (Linux)',
          Accept: 'application/json',
        },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          result?: { links?: Array<{ downloadType: string; downloadUrl: string }> };
        };
        const links = data?.result?.links ?? [];
        const parseEntry = (type: string) => {
          const found = links.find((l) => l.downloadType === type);
          if (!found?.downloadUrl) return null;
          validateTrustedDownloadUrl(found.downloadUrl);
          const match = found.downloadUrl.match(/bedrock-server-([0-9.]+)\.zip/i);
          return {
            version: match ? match[1] : 'latest',
            url: found.downloadUrl,
          };
        };
        release = parseEntry('serverBedrockLinux');
        preview = parseEntry('serverBedrockPreviewLinux');
      }
    } catch {
      // keep nulls if Mojang temporarily unavailable
    }

    try {
      const pRes = await fetch(PAPER_PROJECT_API, {
        headers: { 'User-Agent': 'BedrockForge/1.0', Accept: 'application/json' },
      });
      if (pRes.ok) {
        const pData = (await pRes.json()) as { versions?: Record<string, string[]> };
        const v121 = (pData.versions?.['1.21'] || []).filter((v) => !v.includes('-'));
        const v120 = (pData.versions?.['1.20'] || []).filter((v) => !v.includes('-'));
        const combined = [...v121.slice(0, 6), ...v120.slice(0, 2)];
        if (combined.length > 0) {
          paperVersions = combined;
        }
      }
    } catch {
      // fallback to DEFAULT_PAPER_VERSIONS
    }

    const info: BedrockReleaseInfo = {
      release,
      preview,
      paperVersions,
      fetchedAt: new Date().toISOString(),
    };

    this.releaseCache = info;
    this.releaseCacheAt = now;
    return info;
  }

  private pickNextAvailablePort(engine: ServerEngine): number {
    const used = new Set<number>();
    for (const s of this.servers.values()) {
      used.add(s.meta.port);
      if (s.meta.bedrockPort) used.add(s.meta.bedrockPort);
      if (s.meta.javaPort) used.add(s.meta.javaPort);
    }
    let port = engine === 'bedrock' ? 19132 : 25565;
    const step = engine === 'bedrock' ? 2 : 1;
    while (used.has(port) && port < 65000) {
      port += step;
    }
    return port;
  }

  private pickNextBedrockPort(): number {
    const used = new Set<number>();
    for (const s of this.servers.values()) {
      used.add(s.meta.port);
      if (s.meta.bedrockPort) used.add(s.meta.bedrockPort);
    }
    let port = 19132;
    while (used.has(port) && port < 19232) {
      port += 2;
    }
    return port;
  }

  // --- Portable Eclipse Temurin JRE 21 Runtime Installer ---

  private findInstalledJavaBinary(): string | null {
    const jreDir = path.join(JRE_ROOT, 'temurin-21');
    if (!fs.existsSync(jreDir)) return null;
    // Direct or 1-level nested directory (jdk-21.x-jre/bin/java)
    const direct = path.join(jreDir, 'bin', 'java');
    if (fs.existsSync(direct)) return direct;
    for (const entry of fs.readdirSync(jreDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(jreDir, entry.name, 'bin', 'java');
      if (fs.existsSync(nested)) return nested;
    }
    return null;
  }

  private async ensureJava21Runtime(state: RuntimeServerState): Promise<string> {
    const existing = this.findInstalledJavaBinary();
    if (existing) return existing;

    if (this.jreInstallPromise) {
      this.appendLog(state, 'Đang chờ tiến trình tải Java 21 Runtime hoàn tất...', 'system');
      return this.jreInstallPromise;
    }

    this.jreInstallPromise = (async () => {
      const jreDir = path.join(JRE_ROOT, 'temurin-21');
      const tarPath = path.join(CACHE_ROOT, 'temurin-21-jre.tar.gz');
      fs.mkdirSync(jreDir, { recursive: true });

      state.installProgress = 12;
      state.installMessage = 'Đang tải Java 21 Runtime (Eclipse Temurin) cho máy chủ Java...';
      this.appendLog(state, 'Máy chủ chưa có Java — đang tự tải Temurin JRE 21...', 'system');
      this.emitState(state);

      let lastPct = 12;
      await downloadFileWithProgress(TEMURIN_21_JRE_URL, tarPath, (done, total) => {
        if (total > 0) {
          const pct = Math.min(40, 12 + Math.floor((done / total) * 28));
          if (pct >= lastPct + 4) {
            lastPct = pct;
            state.installProgress = pct;
            state.installMessage = `Đang tải Java 21 Runtime (${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)...`;
            this.emitState(state);
          }
        }
      });

      state.installProgress = 44;
      state.installMessage = 'Đang giải nén Java 21 Runtime...';
      this.emitState(state);

      await new Promise<void>((resolve, reject) => {
        const tarProc = spawn('tar', ['-xzf', tarPath, '-C', jreDir], { shell: false });
        tarProc.on('error', reject);
        tarProc.on('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Giải nén Java 21 thất bại (mã thoát ${code}).`));
        });
      });

      fs.rmSync(tarPath, { force: true });

      const javaBin = this.findInstalledJavaBinary();
      if (!javaBin) {
        throw new Error('Không tìm thấy tệp thực thi bin/java sau khi giải nén Temurin JRE 21.');
      }
      fs.chmodSync(javaBin, 0o755);
      this.appendLog(state, 'Đã cài đặt xong Java 21 Runtime (Eclipse Temurin).', 'system');
      return javaBin;
    })();

    try {
      return await this.jreInstallPromise;
    } finally {
      this.jreInstallPromise = null;
    }
  }

  // --- Server Creation ---

  public async createServer(input: CreateServerInput): Promise<ServerSummary> {
    const id = input.id.trim().toLowerCase();
    if (!isValidServerId(id)) {
      throw new Error('Mã máy chủ chỉ gồm chữ thường, số, dấu "-" hoặc "_", dài 2–32 ký tự.');
    }
    if (this.servers.has(id)) {
      throw new Error(`Máy chủ với mã "${id}" đã tồn tại.`);
    }

    const engine: ServerEngine =
      input.engine === 'java' || input.engine === 'java-bedrock' ? input.engine : 'bedrock';
    const name = (input.name || id).trim().slice(0, 64);
    const channel: BedrockChannel = input.channel === 'preview' ? 'preview' : 'release';
    const port =
      input.port && input.port >= 1024 && input.port <= 65530
        ? Math.floor(input.port)
        : this.pickNextAvailablePort(engine);
    const portV6 = port + 1;
    const bedrockPort =
      engine === 'bedrock'
        ? port
        : engine === 'java-bedrock'
        ? input.bedrockPort && input.bedrockPort >= 1024 && input.bedrockPort <= 65530
          ? Math.floor(input.bedrockPort)
          : this.pickNextBedrockPort()
        : null;
    const javaPort = engine === 'java' || engine === 'java-bedrock' ? port : null;

    const dir = resolveServerDir(id);
    fs.mkdirSync(dir, { recursive: true });

    const paperVer = (input.paperVersion || '1.21.11').replace(/[^0-9a-zA-Z.-]/g, '').slice(0, 24);
    const meta: ServerMetaFile = {
      id,
      name,
      ownerUid: input.ownerUid,
      ownerEmail: input.ownerEmail,
      engine,
      channel,
      version: engine === 'bedrock' ? 'Đang tải...' : `Paper ${paperVer}`,
      port,
      portV6,
      bedrockPort,
      javaPort,
      createdAt: new Date().toISOString(),
      tasks: [],
    };

    const state: RuntimeServerState = {
      meta,
      status: 'installing',
      installProgress: 5,
      installMessage:
        engine === 'bedrock'
          ? 'Đang lấy liên kết tải bản Bedrock chính chủ từ Mojang...'
          : engine === 'java-bedrock'
          ? `Đang chuẩn bị PaperMC ${paperVer} + GeyserMC + Floodgate...`
          : `Đang chuẩn bị máy chủ Java PaperMC ${paperVer}...`,
      startedAt: null,
      process: null,
      logs: [],
      nextLogId: 1,
      onlinePlayers: [],
      memoryMb: 0,
      cpuPercent: 0,
      diskMb: 0,
      lastCpuSample: null,
      taskTimers: new Map(),
    };

    this.servers.set(id, state);
    this.saveMeta(state);
    this.appendLog(
      state,
      `Khởi tạo máy chủ "${name}" (ID: ${id}, chế độ: ${
        engine === 'bedrock'
          ? 'Bedrock thuần'
          : engine === 'java-bedrock'
          ? 'Java + Bedrock chơi chung'
          : 'Java thuần (PaperMC)'
      })...`,
      'system'
    );
    this.emitState(state);

    const initOpts = {
      name,
      gamemode: input.gamemode,
      difficulty: input.difficulty,
      maxPlayers: Math.max(1, Math.min(100, Number(input.maxPlayers) || 10)),
      allowCheats: Boolean(input.allowCheats),
      levelSeed: (input.levelSeed || '').trim().slice(0, 64),
      port,
      portV6,
      bedrockPort: bedrockPort ?? 19132,
      paperVersion: paperVer,
    };

    if (engine === 'bedrock') {
      void this.installBedrockBinary(state, initOpts);
    } else {
      void this.installJavaPaperServer(state, initOpts);
    }

    return this.toSummary(state);
  }

  private async installBedrockBinary(
    state: RuntimeServerState,
    initialProps?: {
      name: string;
      gamemode: string;
      difficulty: string;
      maxPlayers: number;
      allowCheats: boolean;
      levelSeed: string;
      port: number;
      portV6: number;
    }
  ): Promise<void> {
    const dir = resolveServerDir(state.meta.id);
    try {
      const releases = await this.fetchLatestReleases();
      const target = state.meta.channel === 'preview' ? releases.preview : releases.release;
      if (!target) {
        throw new Error(`Không tìm thấy gói Bedrock Linux cho kênh ${state.meta.channel}.`);
      }

      state.meta.version = target.version;
      this.saveMeta(state);

      const cacheFileName = `bedrock-${state.meta.channel}-${target.version}-${Date.now()}.zip`;
      const cacheZipPath = path.join(CACHE_ROOT, cacheFileName);

      state.installProgress = 12;
      state.installMessage = `Đang tải Minecraft Bedrock Dedicated Server ${target.version}...`;
      this.appendLog(state, `Đang tải bản chính chủ Mojang BDS ${target.version}...`, 'system');
      this.emitState(state);

      let lastPct = 12;
      await downloadFileWithProgress(target.url, cacheZipPath, (done, total) => {
        if (total > 0) {
          const pct = Math.min(72, 12 + Math.floor((done / total) * 60));
          if (pct >= lastPct + 5) {
            lastPct = pct;
            state.installProgress = pct;
            state.installMessage = `Đang tải BDS ${target.version} (${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)...`;
            this.emitState(state);
          }
        }
      });

      state.installProgress = 78;
      state.installMessage = 'Đang giải nén tệp máy chủ Bedrock...';
      this.appendLog(state, 'Đang giải nén gói Bedrock Dedicated Server...', 'system');
      this.emitState(state);

      safeExtractZip(cacheZipPath, dir, {
        skipExistingFiles: new Set(['server.properties', 'allowlist.json', 'permissions.json']),
      });
      fs.rmSync(cacheZipPath, { force: true });

      const binaryPath = path.join(dir, 'bedrock_server');
      if (!fs.existsSync(binaryPath)) {
        throw new Error('Không tìm thấy tệp thực thi bedrock_server sau khi giải nén.');
      }
      fs.chmodSync(binaryPath, 0o755);
      ensureDefaultConfigFiles(dir);

      if (initialProps) {
        writeServerProperties(dir, {
          'server-name': initialProps.name,
          gamemode: initialProps.gamemode,
          difficulty: initialProps.difficulty,
          'max-players': String(initialProps.maxPlayers),
          'allow-cheats': String(initialProps.allowCheats),
          'level-seed': initialProps.levelSeed,
          'server-port': String(initialProps.port),
          'server-portv6': String(initialProps.portV6),
        });
      }

      state.status = 'stopped';
      state.installProgress = 100;
      state.installMessage = `Đã cài đặt xong Bedrock ${target.version}`;
      state.diskMb = Math.round((getDirectorySizeBytes(dir) / (1024 * 1024)) * 10) / 10;
      this.appendLog(
        state,
        `Cài đặt hoàn tất! Phiên bản Bedrock ${target.version} đã sẵn sàng khởi động.`,
        'system'
      );
      this.emitState(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.status = 'error';
      state.installMessage = `Lỗi cài đặt: ${msg}`;
      this.appendLog(state, `Cài đặt thất bại: ${msg}`, 'error');
      this.emitState(state);
    }
  }

  private async installJavaPaperServer(
    state: RuntimeServerState,
    initialProps?: {
      name: string;
      gamemode: string;
      difficulty: string;
      maxPlayers: number;
      allowCheats: boolean;
      levelSeed: string;
      port: number;
      bedrockPort: number;
      paperVersion: string;
    }
  ): Promise<void> {
    const dir = resolveServerDir(state.meta.id);
    const engine = this.getEngine(state.meta);
    const version =
      initialProps?.paperVersion ||
      state.meta.version.replace(/^Paper\s+/i, '').trim() ||
      '1.21.11';

    try {
      // 1. Ensure portable Java 21 JRE is available
      await this.ensureJava21Runtime(state);

      // 2. Fetch latest PaperMC build for the requested version
      state.installProgress = 48;
      state.installMessage = `Đang tìm bản PaperMC ${version} mới nhất...`;
      this.appendLog(state, `Đang truy vấn PaperMC ${version}...`, 'system');
      this.emitState(state);

      const buildInfoUrl = `${PAPER_PROJECT_API}/versions/${encodeURIComponent(version)}/builds/latest`;
      validateTrustedDownloadUrl(buildInfoUrl);
      const buildRes = await fetch(buildInfoUrl, {
        headers: { 'User-Agent': 'BedrockForge/1.0', Accept: 'application/json' },
      });
      if (!buildRes.ok) {
        throw new Error(`Không tìm thấy bản dựng PaperMC ${version} (HTTP ${buildRes.status}).`);
      }
      const buildData = (await buildRes.json()) as {
        id?: number;
        downloads?: { 'server:default'?: { url?: string; name?: string } };
      };
      const jarUrl = buildData?.downloads?.['server:default']?.url;
      if (!jarUrl) {
        throw new Error('Không tìm thấy liên kết tải paper.jar từ PaperMC.');
      }

      // 3. Download paper.jar
      const paperJarPath = path.join(dir, 'paper.jar');
      state.installProgress = 52;
      state.installMessage = `Đang tải PaperMC ${version} (build #${buildData.id ?? 'latest'})...`;
      this.emitState(state);

      let lastPct = 52;
      await downloadFileWithProgress(jarUrl, paperJarPath, (done, total) => {
        if (total > 0) {
          const pct = Math.min(72, 52 + Math.floor((done / total) * 20));
          if (pct >= lastPct + 4) {
            lastPct = pct;
            state.installProgress = pct;
            state.installMessage = `Đang tải PaperMC ${version} (${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)...`;
            this.emitState(state);
          }
        }
      });

      // 4. If Java + Bedrock mode: install Geyser-Spigot + Floodgate-Spigot
      const pluginsDir = path.join(dir, 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });

      if (engine === 'java-bedrock') {
        state.installProgress = 75;
        state.installMessage = 'Đang tải plugin GeyserMC (cầu nối Bedrock → Java)...';
        this.appendLog(state, 'Đang cài đặt Geyser-Spigot.jar để cho phép Bedrock vào chung...', 'system');
        this.emitState(state);

        await downloadFileWithProgress(
          GEYSER_SPIGOT_URL,
          path.join(pluginsDir, 'Geyser-Spigot.jar')
        );

        state.installProgress = 88;
        state.installMessage = 'Đang tải plugin Floodgate (Bedrock vào không cần tài khoản Java)...';
        this.appendLog(state, 'Đang cài đặt floodgate-spigot.jar...', 'system');
        this.emitState(state);

        await downloadFileWithProgress(
          FLOODGATE_SPIGOT_URL,
          path.join(pluginsDir, 'floodgate-spigot.jar')
        );

        // Pre-write Geyser config so UDP port & Floodgate auth work out of the box
        const geyserConfigDir = path.join(pluginsDir, 'Geyser-Spigot');
        fs.mkdirSync(geyserConfigDir, { recursive: true });
        const geyserCfgPath = path.join(geyserConfigDir, 'config.yml');
        if (!fs.existsSync(geyserCfgPath)) {
          const bPort = initialProps?.bedrockPort ?? state.meta.bedrockPort ?? 19132;
          const jPort = initialProps?.port ?? state.meta.port ?? 25565;
          const safeMotd = (initialProps?.name || state.meta.name).replace(/["\r\n]/g, '');
          const geyserYaml = [
            'bedrock:',
            '  address: 0.0.0.0',
            `  port: ${bPort}`,
            '  clone-remote-port: false',
            `  motd1: "${safeMotd}"`,
            '  motd2: "Java + Bedrock Crossplay"',
            `  server-name: "${safeMotd}"`,
            'remote:',
            '  address: auto',
            `  port: ${jPort}`,
            '  auth-type: floodgate',
            'floodgate-key-file: key.pem',
            'config-version: 4',
            '',
          ].join('\n');
          fs.writeFileSync(geyserCfgPath, geyserYaml, 'utf8');
        }
      }

      // 5. Write eula.txt & Java server.properties
      fs.writeFileSync(
        path.join(dir, 'eula.txt'),
        '# Accepted via BedrockForge Panel\neula=true\n',
        'utf8'
      );

      if (initialProps) {
        writeServerProperties(dir, {
          motd: initialProps.name,
          'server-port': String(initialProps.port),
          gamemode: initialProps.gamemode,
          difficulty: initialProps.difficulty,
          'max-players': String(initialProps.maxPlayers),
          'level-name': 'world',
          'level-seed': initialProps.levelSeed,
          'enable-command-block': String(initialProps.allowCheats),
          'online-mode': 'true',
          'view-distance': '8',
          'simulation-distance': '6',
        });
      }

      state.meta.version = `Paper ${version}${engine === 'java-bedrock' ? ' + Geyser' : ''}`;
      this.saveMeta(state);

      state.status = 'stopped';
      state.installProgress = 100;
      state.installMessage = `Đã cài xong ${state.meta.version}`;
      state.diskMb = Math.round((getDirectorySizeBytes(dir) / (1024 * 1024)) * 10) / 10;
      this.appendLog(
        state,
        `Cài đặt hoàn tất! ${state.meta.version} đã sẵn sàng khởi động.`,
        'system'
      );
      this.emitState(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.status = 'error';
      state.installMessage = `Lỗi cài đặt: ${msg}`;
      this.appendLog(state, `Cài đặt máy chủ Java thất bại: ${msg}`, 'error');
      this.emitState(state);
    }
  }

  public async reinstallOrUpdateServer(id: string): Promise<ServerSummary> {
    const state = this.requireState(id);
    if (state.process) {
      throw new Error('Hãy dừng máy chủ trước khi cập nhật lõi máy chủ.');
    }
    const engine = this.getEngine(state.meta);
    state.status = 'installing';
    state.installProgress = 10;
    state.installMessage =
      engine === 'bedrock'
        ? 'Đang kiểm tra phiên bản Bedrock mới nhất...'
        : 'Đang cập nhật PaperMC và plugin...';
    this.emitState(state);

    if (engine === 'bedrock') {
      void this.installBedrockBinary(state);
    } else {
      void this.installJavaPaperServer(state);
    }
    return this.toSummary(state);
  }

  public startServer(id: string): ServerSummary {
    const state = this.requireState(id);
    if (state.status === 'installing') {
      throw new Error('Máy chủ đang trong quá trình cài đặt, vui lòng đợi hoàn tất.');
    }
    if (state.process || state.status === 'running' || state.status === 'starting') {
      throw new Error('Máy chủ đang chạy rồi.');
    }

    const dir = resolveServerDir(id);
    const engine = this.getEngine(state.meta);

    let spawnCmd: string;
    let spawnArgs: string[];
    let spawnEnv: NodeJS.ProcessEnv = { ...process.env };

    if (engine === 'bedrock') {
      const binaryPath = path.join(dir, 'bedrock_server');
      if (!fs.existsSync(binaryPath)) {
        throw new Error('Không tìm thấy tệp bedrock_server. Hãy bấm "Cập nhật" trước.');
      }
      spawnCmd = binaryPath;
      spawnArgs = [];
      spawnEnv.LD_LIBRARY_PATH = dir;
    } else {
      const paperJar = path.join(dir, 'paper.jar');
      if (!fs.existsSync(paperJar)) {
        throw new Error('Không tìm thấy tệp paper.jar. Hãy bấm "Cập nhật" trước.');
      }
      const javaBin = this.findInstalledJavaBinary();
      if (!javaBin) {
        throw new Error(
          'Java 21 Runtime chưa có sẵn (có thể hệ thống vừa khởi động lại). Hãy bấm "Cập nhật" để tải lại Java 21.'
        );
      }
      // Allocate reasonable heap relative to host memory so it won't OOM inside containers
      const totalMemMb = Math.floor(os.totalmem() / (1024 * 1024));
      const xmxMb = Math.max(768, Math.min(2048, Math.floor(totalMemMb * 0.45)));
      const xmsMb = Math.min(512, xmxMb);
      spawnCmd = javaBin;
      spawnArgs = [`-Xms${xmsMb}M`, `-Xmx${xmxMb}M`, '-jar', 'paper.jar', '--nogui'];
    }

    state.status = 'starting';
    state.startedAt = new Date().toISOString();
    state.onlinePlayers = [];
    state.lastCpuSample = null;
    this.appendLog(
      state,
      engine === 'bedrock'
        ? 'Đang khởi chạy tiến trình bedrock_server...'
        : `Đang khởi chạy PaperMC (${engine === 'java-bedrock' ? 'Java + Bedrock Geyser' : 'Java'})...`,
      'system'
    );
    this.emitState(state);

    const child = spawn(spawnCmd, spawnArgs, {
      cwd: dir,
      env: spawnEnv,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    state.process = child;
    this.emitState(state);

    let stdoutBuffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        this.handleServerOutputLine(state, line, 'info');
      }
    });

    let stderrBuffer = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuffer += chunk.toString('utf8');
      const lines = stderrBuffer.split('\n');
      stderrBuffer = lines.pop() ?? '';
      for (const line of lines) {
        this.handleServerOutputLine(state, line, 'error');
      }
    });

    child.on('error', (err) => {
      this.appendLog(state, `Không thể chạy máy chủ: ${err.message}`, 'error');
      state.process = null;
      state.status = 'error';
      state.memoryMb = 0;
      state.cpuPercent = 0;
      state.onlinePlayers = [];
      this.emitState(state);
    });

    child.on('exit', (code, signal) => {
      if (stdoutBuffer.trim()) this.handleServerOutputLine(state, stdoutBuffer, 'info');
      if (stderrBuffer.trim()) this.handleServerOutputLine(state, stderrBuffer, 'error');

      this.appendLog(
        state,
        `Tiến trình máy chủ đã dừng (mã thoát: ${code ?? 'null'}, tín hiệu: ${signal ?? 'none'}).`,
        code === 0 || state.status === 'stopping' ? 'system' : 'warn'
      );
      state.process = null;
      state.status = 'stopped';
      state.startedAt = null;
      state.memoryMb = 0;
      state.cpuPercent = 0;
      state.lastCpuSample = null;
      state.onlinePlayers = [];
      state.diskMb = Math.round((getDirectorySizeBytes(dir) / (1024 * 1024)) * 10) / 10;
      this.emitState(state);
    });

    return this.toSummary(state);
  }

  private handleServerOutputLine(
    state: RuntimeServerState,
    rawLine: string,
    defaultLevel: ConsoleLine['level']
  ): void {
    const line = rawLine.trimEnd();
    if (!line) return;
    this.appendLog(state, line, defaultLevel);

    // Ready markers for both Bedrock BDS and Java PaperMC
    if (
      line.includes('Server started.') ||
      /Done \([0-9.]+s\)! For help, type "help"/i.test(line)
    ) {
      state.status = 'running';
      this.emitState(state);
    }

    // Bedrock BDS player connect/disconnect
    const connMatch = line.match(/Player connected:\s*([^,]+),\s*xuid:\s*(\S+)/i);
    if (connMatch) {
      const name = connMatch[1].trim();
      const xuid = connMatch[2].trim();
      state.onlinePlayers = [
        ...state.onlinePlayers.filter((p) => p.xuid !== xuid && p.name !== name),
        { name, xuid, connectedAt: new Date().toISOString() },
      ];
      this.emitState(state);
    }

    const discMatch = line.match(/Player disconnected:\s*([^,]+),\s*xuid:\s*(\S+)/i);
    if (discMatch) {
      const name = discMatch[1].trim();
      const xuid = discMatch[2].trim();
      state.onlinePlayers = state.onlinePlayers.filter(
        (p) => p.xuid !== xuid && p.name !== name
      );
      this.emitState(state);
    }

    // Java PaperMC player join/leave
    const javaJoin = line.match(/:\s+([a-zA-Z0-9_.*-]{2,24}) joined the game/);
    if (javaJoin) {
      const name = javaJoin[1].trim();
      state.onlinePlayers = [
        ...state.onlinePlayers.filter((p) => p.name !== name),
        { name, xuid: 'java', connectedAt: new Date().toISOString() },
      ];
      this.emitState(state);
    }

    const javaLeave = line.match(/:\s+([a-zA-Z0-9_.*-]{2,24}) left the game/);
    if (javaLeave) {
      const name = javaLeave[1].trim();
      state.onlinePlayers = state.onlinePlayers.filter((p) => p.name !== name);
      this.emitState(state);
    }
  }

  public stopServer(id: string): ServerSummary {
    const state = this.requireState(id);
    if (!state.process) {
      state.status = 'stopped';
      this.emitState(state);
      return this.toSummary(state);
    }

    state.status = 'stopping';
    this.appendLog(state, 'Đang gửi lệnh "stop" để lưu thế giới an toàn...', 'system');
    this.emitState(state);

    try {
      state.process.stdin.write('stop\n');
    } catch {
      state.process.kill('SIGTERM');
    }

    const pid = state.process.pid;
    setTimeout(() => {
      if (state.process && state.process.pid === pid) {
        this.appendLog(state, 'Tiến trình không dừng kịp sau 20 giây, gửi SIGTERM...', 'warn');
        state.process.kill('SIGTERM');
      }
    }, 20_000);

    return this.toSummary(state);
  }

  public killServer(id: string): ServerSummary {
    const state = this.requireState(id);
    if (state.process) {
      this.appendLog(state, 'Buộc dừng tiến trình (SIGKILL).', 'warn');
      state.process.kill('SIGKILL');
    }
    return this.toSummary(state);
  }

  public async restartServer(id: string): Promise<ServerSummary> {
    const state = this.requireState(id);
    if (!state.process) {
      return this.startServer(id);
    }

    const proc = state.process;
    const waitExit = new Promise<void>((resolve) => {
      proc.once('exit', () => resolve());
      setTimeout(() => resolve(), 22_000);
    });
    this.stopServer(id);
    await waitExit;
    return this.startServer(id);
  }

  public sendCommand(id: string, rawCommand: string): void {
    const state = this.requireState(id);
    if (!state.process || !state.process.stdin.writable) {
      throw new Error('Máy chủ chưa chạy nên không thể gửi lệnh.');
    }
    const cleaned = rawCommand.replace(/[\r\n]+/g, ' ').trim();
    if (!cleaned) {
      throw new Error('Lệnh không được để trống.');
    }
    if (cleaned.length > 512) {
      throw new Error('Lệnh quá dài (tối đa 512 ký tự).');
    }
    const normalized = cleaned.startsWith('/') ? cleaned.slice(1) : cleaned;
    this.appendLog(state, `> ${normalized}`, 'command');
    state.process.stdin.write(`${normalized}\n`);
  }

  public async deleteServer(id: string): Promise<void> {
    const state = this.requireState(id);
    if (state.process) {
      const proc = state.process;
      const waitExit = new Promise<void>((resolve) => {
        proc.once('exit', () => resolve());
        setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 8000);
      });
      this.stopServer(id);
      await waitExit;
    }

    for (const timer of state.taskTimers.values()) {
      clearInterval(timer);
    }
    state.taskTimers.clear();
    this.servers.delete(id);

    const dir = resolveServerDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    const backupDir = resolveSafePath(BACKUPS_ROOT, id);
    fs.rmSync(backupDir, { recursive: true, force: true });
  }

  // --- Backups ---

  public listBackups(id: string): BackupEntry[] {
    this.requireState(id);
    const backupDir = resolveSafePath(BACKUPS_ROOT, id);
    if (!fs.existsSync(backupDir)) return [];
    const items: BackupEntry[] = [];
    for (const name of fs.readdirSync(backupDir)) {
      if (!name.endsWith('.zip')) continue;
      const full = path.join(backupDir, name);
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        items.push({
          filename: name,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
        });
      } catch {
        // skip
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public createBackup(id: string, label = ''): BackupEntry {
    const state = this.requireState(id);
    const serverDir = resolveServerDir(id);
    const backupDir = resolveSafePath(BACKUPS_ROOT, id);
    fs.mkdirSync(backupDir, { recursive: true });

    const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = safeLabel ? `backup-${stamp}-${safeLabel}.zip` : `backup-${stamp}.zip`;
    const outPath = resolveSafePath(backupDir, filename);

    const zip = new AdmZip();
    for (const folder of [
      'worlds',
      'world',
      'world_nether',
      'world_the_end',
      'behavior_packs',
      'resource_packs',
    ]) {
      const p = path.join(serverDir, folder);
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        zip.addLocalFolder(p, folder);
      }
    }
    for (const cfg of [
      META_FILENAME,
      'server.properties',
      'allowlist.json',
      'permissions.json',
      'whitelist.json',
      'ops.json',
      'valid_known_packs.json',
      'world_behavior_packs.json',
      'world_resource_packs.json',
    ]) {
      const p = path.join(serverDir, cfg);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        zip.addLocalFile(p);
      }
    }
    const geyserCfg = path.join(serverDir, 'plugins', 'Geyser-Spigot', 'config.yml');
    if (fs.existsSync(geyserCfg) && fs.statSync(geyserCfg).isFile()) {
      zip.addLocalFile(geyserCfg, 'plugins/Geyser-Spigot');
    }
    zip.writeZip(outPath);

    const stat = fs.statSync(outPath);
    this.appendLog(
      state,
      `Đã tạo bản sao lưu "${filename}" (${(stat.size / (1024 * 1024)).toFixed(2)} MB).`,
      'system'
    );

    return {
      filename,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
    };
  }

  public resolveBackupPath(id: string, filename: string): string {
    this.requireState(id);
    if (!/^[a-zA-Z0-9._-]+\.zip$/.test(filename)) {
      throw new Error('Tên tệp sao lưu không hợp lệ.');
    }
    const backupDir = resolveSafePath(BACKUPS_ROOT, id);
    const target = resolveSafePath(backupDir, filename);
    if (!fs.existsSync(target)) {
      throw new Error('Không tìm thấy tệp sao lưu.');
    }
    return target;
  }

  public deleteBackup(id: string, filename: string): void {
    const target = this.resolveBackupPath(id, filename);
    fs.rmSync(target, { force: true });
  }

  public async restoreBackup(id: string, filename: string): Promise<void> {
    const backupPath = this.resolveBackupPath(id, filename);
    await this.restoreBackupFromZipFile(id, backupPath, filename);
  }

  public async restoreBackupFromZipFile(
    id: string,
    zipPath: string,
    sourceLabel = 'Google Drive'
  ): Promise<void> {
    const state = this.requireState(id);
    if (state.process) {
      throw new Error('Vui lòng dừng máy chủ trước khi khôi phục bản sao lưu.');
    }
    const serverDir = resolveServerDir(id);
    for (const folder of ['worlds', 'world', 'world_nether', 'world_the_end']) {
      fs.rmSync(path.join(serverDir, folder), { recursive: true, force: true });
    }
    safeExtractZip(zipPath, serverDir, {
      skipExistingFiles: new Set([META_FILENAME]),
    });
    this.appendLog(state, `Đã khôi phục dữ liệu thế giới từ "${sourceLabel}".`, 'system');
    state.diskMb = Math.round((getDirectorySizeBytes(serverDir) / (1024 * 1024)) * 10) / 10;
    this.emitState(state);
  }

  public async importServerFromBackupZip(
    zipPath: string,
    owner: AuthenticatedUser,
    hints?: {
      serverId?: string;
      serverName?: string;
      engine?: ServerEngine;
    }
  ): Promise<ServerSummary> {
    let embeddedMeta: Partial<ServerMetaFile> = {};
    try {
      const zip = new AdmZip(zipPath);
      const metaEntry = zip.getEntry(META_FILENAME);
      if (metaEntry) {
        const parsed = JSON.parse(metaEntry.getData().toString('utf8')) as Partial<ServerMetaFile>;
        if (parsed && typeof parsed === 'object') {
          embeddedMeta = parsed;
        }
      }
    } catch {
      throw new Error('Tệp sao lưu .zip không hợp lệ hoặc bị hỏng.');
    }

    const rawCandidateId = (hints?.serverId || embeddedMeta.id || 'drive-world')
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/^-+/, '')
      .slice(0, 24);
    let id = isValidServerId(rawCandidateId) ? rawCandidateId : 'drive-world';
    if (this.servers.has(id)) {
      const suffix = `-${String(Date.now()).slice(-4)}`;
      id = `${id.slice(0, 32 - suffix.length)}${suffix}`;
    }

    const rawEngine = hints?.engine || embeddedMeta.engine;
    const engine: ServerEngine =
      rawEngine === 'java' || rawEngine === 'java-bedrock' ? rawEngine : 'bedrock';
    const channel: BedrockChannel = embeddedMeta.channel === 'preview' ? 'preview' : 'release';
    const name = (hints?.serverName || embeddedMeta.name || `Khôi phục (${id})`)
      .trim()
      .slice(0, 64);
    const defaultPort = engine === 'bedrock' ? 19132 : 25565;
    const port =
      typeof embeddedMeta.port === 'number' &&
      embeddedMeta.port >= 1024 &&
      embeddedMeta.port <= 65530
        ? Math.floor(embeddedMeta.port)
        : defaultPort;
    const portV6 = port + 1;
    const bedrockPort =
      engine === 'java-bedrock'
        ? typeof embeddedMeta.bedrockPort === 'number' &&
          embeddedMeta.bedrockPort >= 1024 &&
          embeddedMeta.bedrockPort <= 65530
          ? Math.floor(embeddedMeta.bedrockPort)
          : 19132
        : engine === 'bedrock'
        ? port
        : null;
    const javaPort = engine === 'bedrock' ? null : port;

    const serverDir = resolveServerDir(id);
    fs.mkdirSync(serverDir, { recursive: true });
    safeExtractZip(zipPath, serverDir, {
      skipExistingFiles: new Set([META_FILENAME]),
    });

    const paperVer =
      typeof embeddedMeta.version === 'string' && /^Paper\s+/i.test(embeddedMeta.version)
        ? embeddedMeta.version.replace(/^Paper\s+/i, '').trim()
        : '1.21.11';

    const meta: ServerMetaFile = {
      id,
      name,
      ownerUid: owner.uid,
      ownerEmail: owner.email,
      engine,
      channel,
      version:
        engine === 'bedrock'
          ? embeddedMeta.version || 'Đang tải...'
          : `Paper ${paperVer}`,
      port,
      portV6,
      bedrockPort,
      javaPort,
      publicHost: embeddedMeta.publicHost || '',
      publicPort: embeddedMeta.publicPort ?? null,
      publicBedrockHost: embeddedMeta.publicBedrockHost || '',
      publicBedrockPort: embeddedMeta.publicBedrockPort ?? null,
      createdAt: new Date().toISOString(),
      tasks: Array.isArray(embeddedMeta.tasks) ? embeddedMeta.tasks : [],
    };

    const state: RuntimeServerState = {
      meta,
      status: 'installing',
      installProgress: 10,
      installMessage:
        'Đã khôi phục thế giới từ Google Drive — đang tự động tải lõi máy chủ để sẵn sàng chạy...',
      startedAt: null,
      process: null,
      logs: [],
      nextLogId: 1,
      onlinePlayers: [],
      memoryMb: 0,
      cpuPercent: 0,
      diskMb: Math.round((getDirectorySizeBytes(serverDir) / (1024 * 1024)) * 10) / 10,
      lastCpuSample: null,
      taskTimers: new Map(),
    };

    this.servers.set(id, state);
    this.saveMeta(state);
    this.rebuildTaskTimers(state);
    this.appendLog(
      state,
      `Đã nhập bản sao lưu từ Google Drive cho máy chủ "${name}" (ID: ${id}). Đang tải lõi máy chủ...`,
      'system'
    );
    this.emitState(state);

    if (engine === 'bedrock') {
      void this.installBedrockBinary(state);
    } else {
      void this.installJavaPaperServer(state);
    }

    return this.toSummary(state);
  }

  // --- Scheduled Tasks ---

  public saveTasks(id: string, tasks: ScheduledTask[]): ScheduledTask[] {
    const state = this.requireState(id);
    const sanitized: ScheduledTask[] = tasks.slice(0, 20).map((t) => ({
      id: String(t.id || `task-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32),
      name: String(t.name || 'Tác vụ tự động').trim().slice(0, 64),
      type: t.type === 'backup' || t.type === 'restart' ? t.type : 'command',
      command: t.command
        ? String(t.command).replace(/[\r\n]+/g, ' ').trim().slice(0, 256)
        : undefined,
      intervalMinutes: Math.max(1, Math.min(1440, Math.floor(Number(t.intervalMinutes) || 30))),
      enabled: Boolean(t.enabled),
      lastRunAt: t.lastRunAt ?? null,
    }));

    state.meta.tasks = sanitized;
    this.saveMeta(state);
    this.rebuildTaskTimers(state);
    this.emitState(state);
    return sanitized;
  }

  private rebuildTaskTimers(state: RuntimeServerState): void {
    for (const timer of state.taskTimers.values()) {
      clearInterval(timer);
    }
    state.taskTimers.clear();

    for (const task of state.meta.tasks) {
      if (!task.enabled) continue;
      const ms = task.intervalMinutes * 60 * 1000;
      const timer = setInterval(() => {
        void this.executeScheduledTask(state, task.id);
      }, ms);
      state.taskTimers.set(task.id, timer);
    }
  }

  private async executeScheduledTask(state: RuntimeServerState, taskId: string): Promise<void> {
    const task = state.meta.tasks.find((t) => t.id === taskId);
    if (!task || !task.enabled) return;

    task.lastRunAt = new Date().toISOString();
    this.saveMeta(state);

    try {
      if (task.type === 'backup') {
        this.createBackup(state.meta.id, 'auto');
      } else if (task.type === 'restart' && state.process) {
        this.appendLog(state, `[Lịch tự động] Khởi động lại máy chủ (${task.name})...`, 'system');
        await this.restartServer(state.meta.id);
      } else if (task.type === 'command' && task.command && state.process) {
        this.sendCommand(state.meta.id, task.command);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendLog(state, `[Lịch tự động] Lỗi tác vụ "${task.name}": ${msg}`, 'warn');
    }
    this.emitState(state);
  }

  // --- Real Linux /proc Process Telemetry ---

  private readRealProcessStats(
    pid: number,
    prevSample: { procTicks: number; timeMs: number } | null
  ): {
    memoryMb: number;
    cpuPercent: number;
    nextSample: { procTicks: number; timeMs: number } | null;
  } {
    let memoryMb = 0;
    let cpuPercent = 0;
    let nextSample = prevSample;

    try {
      const statusText = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const rssMatch = statusText.match(/^VmRSS:\s+(\d+)\s+kB/m);
      if (rssMatch) {
        memoryMb = Math.round((Number(rssMatch[1]) / 1024) * 10) / 10;
      }
    } catch {
      // ignore
    }

    try {
      const statText = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeParen = statText.lastIndexOf(')');
      if (closeParen !== -1) {
        const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
        const utime = Number(fields[11] || 0);
        const stime = Number(fields[12] || 0);
        const procTicks = utime + stime;
        const nowMs = Date.now();
        if (prevSample && nowMs > prevSample.timeMs) {
          const deltaTicks = Math.max(0, procTicks - prevSample.procTicks);
          const deltaSec = (nowMs - prevSample.timeMs) / 1000;
          const rawPct = (deltaTicks / 100 / deltaSec) * 100;
          const cores = Math.max(1, os.cpus().length);
          cpuPercent = Math.min(100, Math.round((rawPct / cores) * 10) / 10);
        }
        nextSample = { procTicks, timeMs: nowMs };
      }
    } catch {
      // ignore
    }

    return { memoryMb, cpuPercent, nextSample };
  }

  private startMetricsLoop(): void {
    if (this.metricsTimer) return;
    this.metricsTimer = setInterval(() => {
      for (const state of this.servers.values()) {
        if (state.process?.pid) {
          const stats = this.readRealProcessStats(state.process.pid, state.lastCpuSample);
          state.memoryMb = stats.memoryMb;
          state.cpuPercent = stats.cpuPercent;
          state.lastCpuSample = stats.nextSample;
          this.emitState(state);
        }
      }
    }, 3000);
  }

  public shutdownAll(): void {
    if (this.metricsTimer) {
      clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    for (const state of this.servers.values()) {
      for (const timer of state.taskTimers.values()) {
        clearInterval(timer);
      }
      if (state.process) {
        try {
          state.process.stdin.write('stop\n');
        } catch {
          state.process.kill('SIGTERM');
        }
      }
    }
  }
}

export const bedrockManager = new BedrockServerManager();
