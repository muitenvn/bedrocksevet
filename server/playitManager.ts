import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayitTunnelInfo } from './types.ts';
import { PLAYIT_ROOT, ensureDataDirectories, validateTrustedDownloadUrl } from './security.ts';

const PLAYIT_DOWNLOAD_URL =
  'https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-amd64';

const ANSI_ESCAPE_REGEX = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_PLAYIT_LOGS = 120;

class PlayitTunnelManager extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private status: PlayitTunnelInfo['status'] = 'stopped';
  private claimUrl: string | null = null;
  private detectedAddresses = new Set<string>();
  private lastMessage = 'Đường hầm công khai Playit.gg chưa bật.';
  private logs: string[] = [];

  public getInfo(): PlayitTunnelInfo {
    return {
      status: this.status,
      claimUrl: this.claimUrl,
      detectedAddresses: Array.from(this.detectedAddresses),
      lastMessage: this.lastMessage,
      usingEnvSecret: Boolean(process.env.PLAYIT_SECRET_KEY?.trim()),
      logs: [...this.logs],
    };
  }

  private emitUpdate(): void {
    this.emit('update', this.getInfo());
  }

  private pushLog(raw: string): void {
    const clean = raw.replace(ANSI_ESCAPE_REGEX, '').replace(/\r/g, '').trim();
    if (!clean) return;

    this.logs.push(clean);
    if (this.logs.length > MAX_PLAYIT_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_PLAYIT_LOGS);
    }

    // Parse claim link (https://playit.gg/claim/xxxxxxxxxx)
    const claimMatch = clean.match(/https:\/\/playit\.gg\/claim\/[a-zA-Z0-9_-]+/);
    if (claimMatch) {
      this.claimUrl = claimMatch[0];
      this.status = 'waiting_claim';
      this.lastMessage =
        'Mở liên kết xác nhận Playit.gg bên dưới để liên kết máy chủ và tạo địa chỉ IP:Port công khai.';
    }

    // Parse live tunnel addresses assigned by playit.gg (e.g. xxx.gl.joinmc.link or xxx.gl.at.ply.gg:12345)
    const addrMatches = clean.match(
      /[a-z0-9][a-z0-9-]*\.(?:gl\.joinmc\.link|gl\.at\.ply\.gg|at\.ply\.gg|joinmc\.link|ply\.gg)(?::\d{1,5})?/gi
    );
    if (addrMatches) {
      for (const m of addrMatches) {
        this.detectedAddresses.add(m.toLowerCase());
      }
      this.status = 'running';
      this.claimUrl = null;
      this.lastMessage = 'Đường hầm Playit.gg đang hoạt động và đã sẵn sàng nhận kết nối.';
    }

    if (/tunnel running|agent registered|registered with playit/i.test(clean) && this.status !== 'waiting_claim') {
      this.status = 'running';
      this.lastMessage = 'Đường hầm Playit.gg đã kết nối. Hãy thêm Tunnel (UDP 19132 / TCP 25565) trên playit.gg để lấy IP.';
    }

    this.emitUpdate();
  }

  private async ensurePlayitBinary(): Promise<string> {
    ensureDataDirectories();
    const binPath = path.join(PLAYIT_ROOT, 'playit');
    if (fs.existsSync(binPath) && fs.statSync(binPath).size > 1_000_000) {
      fs.chmodSync(binPath, 0o755);
      return binPath;
    }

    this.status = 'downloading';
    this.lastMessage = 'Đang tải tác nhân đường hầm Playit.gg chính chủ...';
    this.emitUpdate();

    const url = validateTrustedDownloadUrl(PLAYIT_DOWNLOAD_URL);
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'BedrockForge/1.0' },
      redirect: 'follow',
    });
    if (!res.ok || !res.body) {
      throw new Error(`Tải playit-agent thất bại (HTTP ${res.status}).`);
    }

    const tmpPath = `${binPath}.part`;
    const ws = fs.createWriteStream(tmpPath);
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) ws.write(value);
    }
    await new Promise<void>((resolve, reject) => {
      ws.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    fs.renameSync(tmpPath, binPath);
    fs.chmodSync(binPath, 0o755);
    return binPath;
  }

  public async start(): Promise<PlayitTunnelInfo> {
    if (this.proc) {
      return this.getInfo();
    }

    this.logs = [];
    this.claimUrl = null;
    this.detectedAddresses.clear();

    try {
      const binPath = await this.ensurePlayitBinary();
      const envSecret = process.env.PLAYIT_SECRET_KEY?.trim();
      const secretPath = path.join(PLAYIT_ROOT, 'playit.toml');
      const args = envSecret
        ? ['--secret', envSecret]
        : ['--secret-path', secretPath];

      this.status = 'starting';
      this.lastMessage = 'Đang khởi chạy Playit.gg và tạo liên kết xác nhận...';
      this.emitUpdate();

      const child = spawn(binPath, args, {
        cwd: PLAYIT_ROOT,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child;

      let outBuf = '';
      child.stdout.on('data', (chunk: Buffer) => {
        outBuf += chunk.toString('utf8');
        const lines = outBuf.split('\n');
        outBuf = lines.pop() ?? '';
        for (const line of lines) this.pushLog(line);
      });

      let errBuf = '';
      child.stderr.on('data', (chunk: Buffer) => {
        errBuf += chunk.toString('utf8');
        const lines = errBuf.split('\n');
        errBuf = lines.pop() ?? '';
        for (const line of lines) this.pushLog(line);
      });

      child.on('error', (err) => {
        this.proc = null;
        this.status = 'error';
        this.lastMessage = `Không thể chạy Playit.gg: ${err.message}`;
        this.emitUpdate();
      });

      child.on('exit', (code) => {
        this.proc = null;
        if (this.status !== 'stopped') {
          this.status = code === 0 ? 'stopped' : 'error';
          this.lastMessage =
            code === 0
              ? 'Đã tắt đường hầm Playit.gg.'
              : `Playit.gg đã dừng đột ngột (mã thoát: ${code ?? 'null'}).`;
        }
        this.emitUpdate();
      });

      return this.getInfo();
    } catch (err) {
      this.status = 'error';
      this.lastMessage = err instanceof Error ? err.message : 'Lỗi khởi chạy Playit.gg.';
      this.emitUpdate();
      throw err;
    }
  }

  public stop(): PlayitTunnelInfo {
    this.status = 'stopped';
    this.lastMessage = 'Đã tắt đường hầm Playit.gg.';
    this.claimUrl = null;
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.emitUpdate();
    return this.getInfo();
  }
}

export const playitManager = new PlayitTunnelManager();
