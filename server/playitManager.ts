import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayitTunnelInfo } from './types.ts';
import { PLAYIT_ROOT, ensureDataDirectories, validateTrustedDownloadUrl } from './security.ts';

const PLAYIT_DAEMON_URL =
  'https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-amd64';
const PLAYIT_CLI_URL =
  'https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-cli-linux-amd64';

const ANSI_ESCAPE_REGEX = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_PLAYIT_LOGS = 120;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getValidEnvSecret(): string | null {
  const raw = process.env.PLAYIT_SECRET_KEY?.trim();
  if (!raw) return null;
  return /^[a-f0-9]{64}$/i.test(raw) ? raw : null;
}

class PlayitTunnelManager extends EventEmitter {
  private daemonProc: ChildProcessWithoutNullStreams | null = null;
  private cliProc: ChildProcessWithoutNullStreams | null = null;
  private status: PlayitTunnelInfo['status'] = 'stopped';
  private claimUrl: string | null = null;
  private detectedAddresses = new Set<string>();
  private lastMessage = 'Đường hầm công khai Playit.gg chưa bật.';
  private logs: string[] = [];
  private sessionNotSetupCount = 0;

  public getInfo(): PlayitTunnelInfo {
    return {
      status: this.status,
      claimUrl: this.claimUrl,
      detectedAddresses: Array.from(this.detectedAddresses),
      lastMessage: this.lastMessage,
      usingEnvSecret: Boolean(getValidEnvSecret()),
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

    if (/AgentDisabledOverLimit/i.test(clean)) {
      this.status = 'error';
      this.lastMessage =
        'Tài khoản Playit.gg miễn phí đang vượt giới hạn Agent. Hãy vào https://playit.gg/account/agents xóa bớt Agent cũ rồi bật lại.';
    } else if (/reason=SessionNotSetup|SessionNotSetup/i.test(clean)) {
      this.sessionNotSetupCount += 1;
      if (this.sessionNotSetupCount >= 2) {
        this.status = 'error';
        this.lastMessage =
          'Máy chủ web trên AI Studio / Cloud Run chặn kết nối UDP ra ngoài nên Playit.gg không thể tạo IP công khai tại đây (lỗi SessionNotSetup). Hãy chạy máy chủ trên GitHub Actions hoặc VPS/PC để Playit cấp IP vào Minecraft thật.';
      }
    } else if (
      /tunnel running|agent registered|registered with playit|secret provisioned|connected to playit/i.test(
        clean
      ) &&
      this.status !== 'waiting_claim'
    ) {
      this.sessionNotSetupCount = 0;
      this.status = 'running';
      this.lastMessage =
        'Đường hầm Playit.gg đã kết nối. Hãy thêm Tunnel (UDP 19132 / TCP 25565) trên playit.gg để lấy IP.';
    }

    this.emitUpdate();
  }

  private attachStreamLogs(proc: ChildProcessWithoutNullStreams): void {
    let outBuf = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split('\n');
      outBuf = lines.pop() ?? '';
      for (const line of lines) this.pushLog(line);
    });

    let errBuf = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      errBuf += chunk.toString('utf8');
      const lines = errBuf.split('\n');
      errBuf = lines.pop() ?? '';
      for (const line of lines) this.pushLog(line);
    });
  }

  private async downloadBinary(downloadUrl: string, fileName: string): Promise<string> {
    ensureDataDirectories();
    const binPath = path.join(PLAYIT_ROOT, fileName);
    if (fs.existsSync(binPath) && fs.statSync(binPath).size > 500_000) {
      fs.chmodSync(binPath, 0o755);
      return binPath;
    }

    const url = validateTrustedDownloadUrl(downloadUrl);
    const res = await fetch(url.toString(), {
      headers: { 'User-Agent': 'BedrockForge/1.0' },
      redirect: 'follow',
    });
    if (!res.ok || !res.body) {
      throw new Error(`Tải ${fileName} thất bại (HTTP ${res.status}).`);
    }
    if (res.url) {
      validateTrustedDownloadUrl(res.url);
    }

    const tmpPath = `${binPath}.part`;
    const ws = fs.createWriteStream(tmpPath);
    const reader = res.body.getReader();
    try {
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
    } catch (err) {
      fs.rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  private async ensurePlayitBinaries(): Promise<{ daemonBin: string; cliBin: string }> {
    ensureDataDirectories();
    const daemonPath = path.join(PLAYIT_ROOT, 'playit');
    const cliPath = path.join(PLAYIT_ROOT, 'playit-cli');
    const needDownload =
      !fs.existsSync(daemonPath) ||
      fs.statSync(daemonPath).size <= 500_000 ||
      !fs.existsSync(cliPath) ||
      fs.statSync(cliPath).size <= 500_000;

    if (needDownload) {
      this.status = 'downloading';
      this.lastMessage = 'Đang tải tác nhân đường hầm Playit.gg v2 (playitd + playit-cli)...';
      this.emitUpdate();
    }

    const [daemonBin, cliBin] = await Promise.all([
      this.downloadBinary(PLAYIT_DAEMON_URL, 'playit'),
      this.downloadBinary(PLAYIT_CLI_URL, 'playit-cli'),
    ]);
    return { daemonBin, cliBin };
  }

  private async waitForSocket(socketPath: string, timeoutMs = 6000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.daemonProc || this.daemonProc.exitCode !== null) {
        return false;
      }
      if (fs.existsSync(socketPath)) {
        return true;
      }
      await sleep(150);
    }
    return fs.existsSync(socketPath);
  }

  private spawnCliAttach(cliBin: string, socketPath: string): void {
    if (!this.daemonProc || this.status === 'stopped') return;
    if (this.cliProc) {
      try {
        this.cliProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.cliProc = null;
    }

    const attachChild = spawn(cliBin, ['--socket-path', socketPath, 'attach', '--stdout'], {
      cwd: PLAYIT_ROOT,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.cliProc = attachChild;
    this.attachStreamLogs(attachChild);

    attachChild.on('exit', () => {
      if (this.cliProc === attachChild) {
        this.cliProc = null;
      }
    });
  }

  private spawnCliSetup(cliBin: string, socketPath: string): void {
    if (!this.daemonProc || this.status === 'stopped') return;

    const setupChild = spawn(cliBin, ['--socket-path', socketPath, '--stdout', 'setup'], {
      cwd: PLAYIT_ROOT,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.cliProc = setupChild;
    this.attachStreamLogs(setupChild);

    setupChild.on('error', (err) => {
      this.pushLog(`Lỗi playit-cli setup: ${err.message}`);
    });

    setupChild.on('exit', (code) => {
      if (this.cliProc === setupChild) {
        this.cliProc = null;
      }
      // After user clicks the claim URL and setup finishes cleanly, attach to stream live tunnel addresses
      if (code === 0 && this.daemonProc && this.status !== 'stopped') {
        this.claimUrl = null;
        this.status = 'running';
        this.lastMessage =
          'Đã xác nhận Playit.gg thành công! Đang kết nối đường hầm và nhận địa chỉ IP:Port...';
        this.emitUpdate();
        this.spawnCliAttach(cliBin, socketPath);
      }
    });
  }

  public async start(): Promise<PlayitTunnelInfo> {
    if (this.daemonProc) {
      return this.getInfo();
    }

    this.logs = [];
    this.claimUrl = null;
    this.detectedAddresses.clear();
    this.sessionNotSetupCount = 0;

    try {
      const { daemonBin, cliBin } = await this.ensurePlayitBinaries();
      const rawEnvSecret = process.env.PLAYIT_SECRET_KEY?.trim();
      const envSecret = getValidEnvSecret();
      if (rawEnvSecret && !envSecret) {
        this.pushLog(
          'Phát hiện biến môi trường PLAYIT_SECRET_KEY không phải khóa Playit hợp lệ (cần 64 ký tự hex) — tự động chuyển sang chế độ xác nhận bằng liên kết.'
        );
      }
      const secretPath = path.join(PLAYIT_ROOT, 'playit.toml');
      const socketPath = path.join(PLAYIT_ROOT, 'playit.sock');

      // Ensure directory exists and remove any stale IPC socket before starting playitd
      fs.mkdirSync(PLAYIT_ROOT, { recursive: true });
      fs.rmSync(socketPath, { force: true });

      const daemonArgs = envSecret
        ? ['--socket-path', socketPath, '--secret', envSecret]
        : ['--socket-path', socketPath, '--secret-path', secretPath];

      this.status = 'starting';
      this.lastMessage = 'Đang khởi chạy Playit.gg và tạo liên kết xác nhận...';
      this.emitUpdate();

      const daemon = spawn(daemonBin, daemonArgs, {
        cwd: PLAYIT_ROOT,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.daemonProc = daemon;
      this.attachStreamLogs(daemon);

      daemon.on('error', (err) => {
        if (this.daemonProc === daemon) this.daemonProc = null;
        this.status = 'error';
        this.lastMessage = `Không thể chạy Playit.gg: ${err.message}`;
        this.emitUpdate();
      });

      daemon.on('exit', (code) => {
        if (this.daemonProc === daemon) this.daemonProc = null;
        if (this.cliProc) {
          try {
            this.cliProc.kill('SIGTERM');
          } catch {
            // ignore
          }
          this.cliProc = null;
        }
        fs.rmSync(socketPath, { force: true });
        if (this.status !== 'stopped') {
          this.status = code === 0 ? 'stopped' : 'error';
          this.lastMessage =
            code === 0
              ? 'Đã tắt đường hầm Playit.gg.'
              : `Playit.gg đã dừng đột ngột (mã thoát: ${code ?? 'null'}).`;
        }
        this.emitUpdate();
      });

      // Wait for playitd to bind its local Unix socket, then run playit-cli setup or attach
      const socketReady = await this.waitForSocket(socketPath, 6000);
      if (!socketReady) {
        const currentStatus = this.getInfo().status;
        if (currentStatus !== 'error' && currentStatus !== 'stopped') {
          this.status = 'error';
          this.lastMessage = 'Playit.gg khởi tạo socket IPC quá thời gian chờ.';
          this.emitUpdate();
        }
        return this.getInfo();
      }

      const hasSecretAlready =
        Boolean(envSecret) || (fs.existsSync(secretPath) && fs.statSync(secretPath).size > 20);

      if (hasSecretAlready) {
        this.status = 'starting';
        this.lastMessage = 'Đang thử kết nối đường hầm UDP tới Playit.gg bằng khóa đã lưu...';
        this.emitUpdate();
        this.spawnCliAttach(cliBin, socketPath);
      } else {
        this.spawnCliSetup(cliBin, socketPath);
      }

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
    this.sessionNotSetupCount = 0;
    if (this.cliProc) {
      try {
        this.cliProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.cliProc = null;
    }
    if (this.daemonProc) {
      try {
        this.daemonProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.daemonProc = null;
    }
    fs.rmSync(path.join(PLAYIT_ROOT, 'playit.sock'), { force: true });
    this.emitUpdate();
    return this.getInfo();
  }

  public reset(): PlayitTunnelInfo {
    this.stop();
    fs.rmSync(path.join(PLAYIT_ROOT, 'playit.toml'), { force: true });
    this.logs = [];
    this.detectedAddresses.clear();
    this.lastMessage = 'Đã xóa khóa Playit.gg đã lưu. Bấm Bật Playit.gg để tạo liên kết mới.';
    this.emitUpdate();
    return this.getInfo();
  }
}

export const playitManager = new PlayitTunnelManager();
