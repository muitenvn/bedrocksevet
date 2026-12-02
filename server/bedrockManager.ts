import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type {
  BackupEntry,
  BedrockChannel,
  BedrockReleaseInfo,
  ConsoleLine,
  OnlinePlayer,
  ScheduledTask,
  ServerStatus,
  ServerSummary,
} from './types.ts';
import {
  BACKUPS_ROOT,
  CACHE_ROOT,
  SERVERS_ROOT,
  ensureDataDirectories,
  isValidServerId,
  resolveSafePath,
  resolveServerDir,
  safeExtractZip,
  validateMojangDownloadUrl,
} from './security.ts';
import {
  ensureDefaultConfigFiles,
  readServerProperties,
  writeServerProperties,
} from './configManager.ts';
import { getDirectorySizeBytes } from './fileManager.ts';

const MOJANG_LINKS_API = 'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links';
const META_FILENAME = '.bedrockforge-meta.json';
const MAX_CONSOLE_LINES = 600;

interface ServerMetaFile {
  id: string;
  name: string;
  channel: BedrockChannel;
  version: string;
  port: number;
  portV6: number;
  publicHost?: string;
  publicPort?: number | null;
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
  channel: BedrockChannel;
  gamemode: 'survival' | 'creative' | 'adventure';
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  maxPlayers: number;
  allowCheats: boolean;
  levelSeed?: string;
  port?: number;
}

class BedrockServerManager extends EventEmitter {
  private servers = new Map<string, RuntimeServerState>();
  private releaseCache: BedrockReleaseInfo | null = null;
  private releaseCacheAt = 0;
  private metricsTimer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    ensureDataDirectories();
    this.loadExistingServers();
    this.startMetricsLoop();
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
        const state: RuntimeServerState = {
          meta: {
            ...meta,
            tasks: Array.isArray(meta.tasks) ? meta.tasks : [],
          },
          status: 'stopped',
          installProgress: fs.existsSync(path.join(dir, 'bedrock_server')) ? 100 : 0,
          installMessage: fs.existsSync(path.join(dir, 'bedrock_server'))
            ? 'Sẵn sàng khởi động'
            : 'Chưa cài đặt tệp thực thi',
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

  private appendLog(
    state: RuntimeServerState,
    text: string,
    level: ConsoleLine['level'] = 'info'
  ): void {
    const clean = text.replace(/\r/g, '').trimEnd();
    if (!clean) return;

    let inferredLevel = level;
    if (level === 'info') {
      if (/\[?ERROR\]?/i.test(clean) || /failed/i.test(clean)) {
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

    return {
      id: state.meta.id,
      name: props['server-name'] || state.meta.name,
      channel: state.meta.channel,
      version: state.meta.version,
      port: Number(props['server-port']) || state.meta.port,
      portV6: Number(props['server-portv6']) || state.meta.portV6,
      publicHost: state.meta.publicHost || '',
      publicPort: typeof state.meta.publicPort === 'number' ? state.meta.publicPort : null,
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
      levelName: props['level-name'] || 'Bedrock level',
      tasks: [...state.meta.tasks],
    };
  }

  public updateConnectionAddress(
    id: string,
    publicHost: string,
    publicPort: number | null
  ): ServerSummary {
    const state = this.requireState(id);
    const cleanedHost = publicHost.trim().slice(0, 128);
    if (cleanedHost && !/^[a-zA-Z0-9.:_-]+$/.test(cleanedHost)) {
      throw new Error('Địa chỉ IP hoặc tên miền chứa ký tự không hợp lệ.');
    }
    let cleanedPort: number | null = null;
    if (publicPort !== null && publicPort !== undefined && !Number.isNaN(publicPort)) {
      const p = Math.floor(Number(publicPort));
      if (p < 1 || p > 65535) {
        throw new Error('Số cổng (Port) phải nằm trong khoảng 1–65535.');
      }
      cleanedPort = p;
    }
    state.meta.publicHost = cleanedHost;
    state.meta.publicPort = cleanedPort;
    this.saveMeta(state);
    this.emitState(state);
    return this.toSummary(state);
  }

  public listServers(): ServerSummary[] {
    return Array.from(this.servers.values())
      .map((s) => this.toSummary(s))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getServerSummary(id: string): ServerSummary {
    const state = this.requireState(id);
    return this.toSummary(state);
  }

  public getConsoleLogs(id: string): ConsoleLine[] {
    const state = this.requireState(id);
    return [...state.logs];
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

  // --- Mojang Official Bedrock Dedicated Server Links ---

  public async fetchLatestReleases(forceRefresh = false): Promise<BedrockReleaseInfo> {
    const now = Date.now();
    if (!forceRefresh && this.releaseCache && now - this.releaseCacheAt < 15 * 60 * 1000) {
      return this.releaseCache;
    }

    const res = await fetch(MOJANG_LINKS_API, {
      headers: {
        'User-Agent': 'BedrockForge-Panel/1.0 (Linux)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Không thể kết nối máy chủ Mojang (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as {
      result?: { links?: Array<{ downloadType: string; downloadUrl: string }> };
    };
    const links = data?.result?.links ?? [];

    const parseEntry = (type: string) => {
      const found = links.find((l) => l.downloadType === type);
      if (!found?.downloadUrl) return null;
      validateMojangDownloadUrl(found.downloadUrl);
      const match = found.downloadUrl.match(/bedrock-server-([0-9.]+)\.zip/i);
      return {
        version: match ? match[1] : 'latest',
        url: found.downloadUrl,
      };
    };

    const info: BedrockReleaseInfo = {
      release: parseEntry('serverBedrockLinux'),
      preview: parseEntry('serverBedrockPreviewLinux'),
      fetchedAt: new Date().toISOString(),
    };

    this.releaseCache = info;
    this.releaseCacheAt = now;
    return info;
  }

  private pickNextAvailablePort(): number {
    const used = new Set<number>();
    for (const s of this.servers.values()) {
      used.add(s.meta.port);
    }
    let port = 19132;
    while (used.has(port) && port < 19232) {
      port += 2;
    }
    return port;
  }

  public async createServer(input: CreateServerInput): Promise<ServerSummary> {
    const id = input.id.trim().toLowerCase();
    if (!isValidServerId(id)) {
      throw new Error('Mã máy chủ chỉ gồm chữ thường, số, dấu "-" hoặc "_", dài 2–32 ký tự.');
    }
    if (this.servers.has(id)) {
      throw new Error(`Máy chủ với mã "${id}" đã tồn tại.`);
    }

    const name = (input.name || id).trim().slice(0, 64);
    const channel: BedrockChannel = input.channel === 'preview' ? 'preview' : 'release';
    const port =
      input.port && input.port >= 1024 && input.port <= 65530
        ? Math.floor(input.port)
        : this.pickNextAvailablePort();
    const portV6 = port + 1;

    const dir = resolveServerDir(id);
    fs.mkdirSync(dir, { recursive: true });

    const meta: ServerMetaFile = {
      id,
      name,
      channel,
      version: 'Đang tải...',
      port,
      portV6,
      createdAt: new Date().toISOString(),
      tasks: [],
    };

    const state: RuntimeServerState = {
      meta,
      status: 'installing',
      installProgress: 5,
      installMessage: 'Đang lấy liên kết tải bản Bedrock chính chủ từ Mojang...',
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
    this.appendLog(state, `Khởi tạo máy chủ "${name}" (ID: ${id}, kênh: ${channel})...`, 'system');
    this.emitState(state);

    // Run installation asynchronously so UI receives real-time progress over WebSocket
    void this.installBedrockBinary(state, {
      name,
      gamemode: input.gamemode,
      difficulty: input.difficulty,
      maxPlayers: Math.max(1, Math.min(100, Number(input.maxPlayers) || 10)),
      allowCheats: Boolean(input.allowCheats),
      levelSeed: (input.levelSeed || '').trim().slice(0, 64),
      port,
      portV6,
    });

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

      const validatedUrl = validateMojangDownloadUrl(target.url);
      state.meta.version = target.version;
      this.saveMeta(state);

      const cacheFileName = `bedrock-${state.meta.channel}-${target.version}.zip`;
      const cacheZipPath = path.join(CACHE_ROOT, cacheFileName);

      if (fs.existsSync(cacheZipPath) && fs.statSync(cacheZipPath).size > 5 * 1024 * 1024) {
        state.installProgress = 65;
        state.installMessage = `Dùng gói cài đặt Bedrock ${target.version} đã lưu sẵn trên máy chủ...`;
        this.appendLog(state, `Sử dụng bản cache Mojang BDS ${target.version}.`, 'system');
        this.emitState(state);
      } else {
        state.installProgress = 12;
        state.installMessage = `Đang tải Minecraft Bedrock Dedicated Server ${target.version}...`;
        this.appendLog(state, `Đang tải bản chính chủ Mojang BDS ${target.version}...`, 'system');
        this.emitState(state);

        const response = await fetch(validatedUrl.toString(), {
          headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) BedrockForge/1.0' },
        });
        if (!response.ok || !response.body) {
          throw new Error(`Tải gói cài đặt thất bại (HTTP ${response.status}).`);
        }

        const totalBytes = Number(response.headers.get('content-length') || 0);
        const tmpZipPath = `${cacheZipPath}.part`;
        const fileStream = fs.createWriteStream(tmpZipPath);
        const reader = response.body.getReader();
        let downloaded = 0;
        let lastBroadcastPct = 12;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            fileStream.write(value);
            downloaded += value.byteLength;
            if (totalBytes > 0) {
              const pct = Math.min(72, 12 + Math.floor((downloaded / totalBytes) * 60));
              if (pct >= lastBroadcastPct + 5) {
                lastBroadcastPct = pct;
                state.installProgress = pct;
                const mbDone = (downloaded / (1024 * 1024)).toFixed(1);
                const mbTotal = (totalBytes / (1024 * 1024)).toFixed(1);
                state.installMessage = `Đang tải BDS ${target.version} (${mbDone} / ${mbTotal} MB)...`;
                this.emitState(state);
              }
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
        });
        fs.renameSync(tmpZipPath, cacheZipPath);
      }

      state.installProgress = 78;
      state.installMessage = 'Đang giải nén tệp máy chủ Bedrock...';
      this.appendLog(state, 'Đang giải nén gói Bedrock Dedicated Server...', 'system');
      this.emitState(state);

      safeExtractZip(cacheZipPath, dir, {
        skipExistingFiles: new Set(['server.properties', 'allowlist.json', 'permissions.json']),
      });
      // Remove downloaded archive after extraction to keep disk usage low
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

  public async reinstallOrUpdateServer(id: string): Promise<ServerSummary> {
    const state = this.requireState(id);
    if (state.process) {
      throw new Error('Hãy dừng máy chủ trước khi cập nhật phiên bản Bedrock.');
    }
    state.status = 'installing';
    state.installProgress = 10;
    state.installMessage = 'Đang kiểm tra phiên bản Bedrock mới nhất...';
    this.emitState(state);
    void this.installBedrockBinary(state);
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
    const binaryPath = path.join(dir, 'bedrock_server');
    if (!fs.existsSync(binaryPath)) {
      throw new Error('Không tìm thấy tệp bedrock_server. Hãy bấm "Cập nhật / Cài lại" trước.');
    }

    state.status = 'starting';
    state.startedAt = new Date().toISOString();
    state.onlinePlayers = [];
    state.lastCpuSample = null;
    this.appendLog(state, 'Đang khởi chạy tiến trình bedrock_server...', 'system');
    this.emitState(state);

    const child = spawn(binaryPath, [], {
      cwd: dir,
      env: {
        ...process.env,
        LD_LIBRARY_PATH: dir,
      },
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
      this.appendLog(state, `Không thể chạy bedrock_server: ${err.message}`, 'error');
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

    if (line.includes('Server started.')) {
      state.status = 'running';
      this.emitState(state);
    }

    // Parse official BDS player connect/disconnect lines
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
        this.appendLog(state, 'Tiến trình không dừng kịp sau 15 giây, gửi SIGTERM...', 'warn');
        state.process.kill('SIGTERM');
      }
    }, 15_000);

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
      setTimeout(() => resolve(), 18_000);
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
    // Strip leading slash if user typed "/time set day"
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
    const worldsDir = path.join(serverDir, 'worlds');
    if (fs.existsSync(worldsDir)) {
      zip.addLocalFolder(worldsDir, 'worlds');
    }
    for (const cfg of ['server.properties', 'allowlist.json', 'permissions.json']) {
      const p = path.join(serverDir, cfg);
      if (fs.existsSync(p)) {
        zip.addLocalFile(p);
      }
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
    const state = this.requireState(id);
    if (state.process) {
      throw new Error('Vui lòng dừng máy chủ trước khi khôi phục bản sao lưu.');
    }
    const backupPath = this.resolveBackupPath(id, filename);
    const serverDir = resolveServerDir(id);
    const worldsDir = path.join(serverDir, 'worlds');
    fs.rmSync(worldsDir, { recursive: true, force: true });
    safeExtractZip(backupPath, serverDir);
    this.appendLog(state, `Đã khôi phục dữ liệu thế giới từ "${filename}".`, 'system');
    state.diskMb = Math.round((getDirectorySizeBytes(serverDir) / (1024 * 1024)) * 10) / 10;
    this.emitState(state);
  }

  // --- Scheduled Tasks ---

  public saveTasks(id: string, tasks: ScheduledTask[]): ScheduledTask[] {
    const state = this.requireState(id);
    const sanitized: ScheduledTask[] = tasks.slice(0, 20).map((t) => ({
      id: String(t.id || `task-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32),
      name: String(t.name || 'Tác vụ tự động').trim().slice(0, 64),
      type: t.type === 'backup' || t.type === 'restart' ? t.type : 'command',
      command: t.command ? String(t.command).replace(/[\r\n]+/g, ' ').trim().slice(0, 256) : undefined,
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
  ): { memoryMb: number; cpuPercent: number; nextSample: { procTicks: number; timeMs: number } | null } {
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
      // process may have just exited
    }

    try {
      const statText = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeParen = statText.lastIndexOf(')');
      if (closeParen !== -1) {
        const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
        // utime is field index 11, stime is field index 12 after ')'
        const utime = Number(fields[11] || 0);
        const stime = Number(fields[12] || 0);
        const procTicks = utime + stime;
        const nowMs = Date.now();
        if (prevSample && nowMs > prevSample.timeMs) {
          const deltaTicks = Math.max(0, procTicks - prevSample.procTicks);
          const deltaSec = (nowMs - prevSample.timeMs) / 1000;
          // Standard Linux USER_HZ = 100 ticks/sec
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
