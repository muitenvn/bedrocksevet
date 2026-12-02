import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Request, Response, NextFunction } from 'express';

export const DATA_ROOT = process.env.BEDROCK_DATA_DIR?.trim()
  ? path.resolve(process.env.BEDROCK_DATA_DIR.trim())
  : path.join(os.tmpdir(), 'bedrockforge-data');
export const SERVERS_ROOT = path.join(DATA_ROOT, 'servers');
export const BACKUPS_ROOT = path.join(DATA_ROOT, 'backups');
export const CACHE_ROOT = path.join(DATA_ROOT, 'cache');
const AUTH_FILE = path.join(DATA_ROOT, 'auth.json');

const SESSION_SECRET =
  process.env.PANEL_SESSION_SECRET?.trim() ||
  crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface StoredAuth {
  salt: string;
  hash: string;
  createdAt: string;
}

interface RateLimitBucket {
  failures: number;
  resetAt: number;
}

const loginRateLimits = new Map<string, RateLimitBucket>();

export function ensureDataDirectories(): void {
  for (const dir of [DATA_ROOT, SERVERS_ROOT, BACKUPS_ROOT, CACHE_ROOT]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function isValidServerId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-_]{1,31}$/.test(id);
}

export function resolveServerDir(serverId: string): string {
  if (!isValidServerId(serverId)) {
    throw new Error('Mã máy chủ không hợp lệ (chỉ dùng chữ thường, số, dấu gạch ngang hoặc gạch dưới, dài 2–32 ký tự).');
  }
  const resolved = path.resolve(SERVERS_ROOT, serverId);
  if (!resolved.startsWith(SERVERS_ROOT + path.sep)) {
    throw new Error('Đường dẫn máy chủ nằm ngoài phạm vi cho phép.');
  }
  return resolved;
}

export function resolveSafePath(baseDir: string, relativePath = ''): string {
  if (relativePath.includes('\0')) {
    throw new Error('Đường dẫn chứa ký tự không hợp lệ.');
  }
  const normalizedBase = path.resolve(baseDir);
  const cleaned = relativePath.replace(/^\/+/, '');
  const target = path.resolve(normalizedBase, cleaned);

  if (target !== normalizedBase && !target.startsWith(normalizedBase + path.sep)) {
    throw new Error('Truy cập ngoài thư mục máy chủ bị chặn.');
  }

  // Prevent symlink traversal if the path or its existing parent exists on disk
  let probe = target;
  while (probe !== normalizedBase && !fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe) && fs.existsSync(normalizedBase)) {
    const realBase = fs.realpathSync(normalizedBase);
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
      throw new Error('Liên kết tượng trưng (symlink) ra ngoài thư mục máy chủ bị chặn.');
    }
  }

  return target;
}

export function safeExtractZip(
  zipPath: string,
  destDir: string,
  options?: { skipExistingFiles?: Set<string> }
): { extractedCount: number } {
  const normalizedDest = path.resolve(destDir);
  fs.mkdirSync(normalizedDest, { recursive: true });

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  let extractedCount = 0;

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (!entryName || entryName.startsWith('/') || entryName.includes('\0')) {
      continue;
    }

    const normalizedName = path.posix.normalize(entryName);
    if (normalizedName === '..' || normalizedName.startsWith('../')) {
      continue;
    }

    const outPath = path.resolve(normalizedDest, normalizedName);
    if (outPath !== normalizedDest && !outPath.startsWith(normalizedDest + path.sep)) {
      continue;
    }

    if (entry.isDirectory) {
      fs.mkdirSync(outPath, { recursive: true });
      continue;
    }

    const baseName = path.posix.basename(normalizedName);
    if (
      options?.skipExistingFiles?.has(baseName) &&
      normalizedName === baseName &&
      fs.existsSync(outPath)
    ) {
      continue;
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, entry.getData());
    extractedCount += 1;
  }

  return { extractedCount };
}

export function validateMojangDownloadUrl(urlString: string): URL {
  const parsed = new URL(urlString);
  if (parsed.protocol !== 'https:') {
    throw new Error('Chỉ chấp nhận tải xuống qua giao thức HTTPS.');
  }
  const allowedHosts = new Set([
    'www.minecraft.net',
    'minecraft.azureedge.net',
    'net-secondary.web.minecraft-services.net',
    'piston-data.mojang.com',
  ]);
  if (!allowedHosts.has(parsed.hostname)) {
    throw new Error(`Tên miền tải xuống không nằm trong danh sách tin cậy: ${parsed.hostname}`);
  }
  return parsed;
}

// --- Authentication & Session Management ---

function getEnvPassword(): string | null {
  const val = process.env.PANEL_ADMIN_PASSWORD?.trim();
  return val && val.length > 0 ? val : null;
}

function readStoredAuth(): StoredAuth | null {
  if (!fs.existsSync(AUTH_FILE)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) as StoredAuth;
    if (typeof raw.salt === 'string' && typeof raw.hash === 'string') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function getAuthStatus(): { configured: boolean; viaEnv: boolean } {
  if (getEnvPassword()) {
    return { configured: true, viaEnv: true };
  }
  return { configured: readStoredAuth() !== null, viaEnv: false };
}

function hashPasswordScrypt(password: string, salt: string): Buffer {
  return crypto.scryptSync(password, salt, 64);
}

export function claimAdminPassword(password: string): string {
  const status = getAuthStatus();
  if (status.configured) {
    throw new Error('Mật khẩu quản trị đã được thiết lập trước đó.');
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    throw new Error('Mật khẩu cần dài từ 6 đến 128 ký tự.');
  }
  ensureDataDirectories();
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(password, salt).toString('hex');
  const payload: StoredAuth = {
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return createSessionToken();
}

function verifyPassword(password: string): boolean {
  const envPass = getEnvPassword();
  if (envPass) {
    const a = crypto.createHash('sha256').update(password).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const stored = readStoredAuth();
  if (!stored) return false;
  const candidate = hashPasswordScrypt(password, stored.salt);
  const expected = Buffer.from(stored.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const bucket = loginRateLimits.get(ip);
  if (!bucket || now > bucket.resetAt) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (bucket.failures >= 5) {
    return { allowed: false, retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const bucket = loginRateLimits.get(ip);
  if (!bucket || now > bucket.resetAt) {
    loginRateLimits.set(ip, { failures: 1, resetAt: now + 3 * 60 * 1000 });
  } else {
    bucket.failures += 1;
  }
}

export function clearLoginFailures(ip: string): void {
  loginRateLimits.delete(ip);
}

export function loginAdmin(password: string, ip: string): string {
  const limit = checkLoginRateLimit(ip);
  if (!limit.allowed) {
    throw new Error(`Thử sai quá nhiều lần. Vui lòng chờ ${limit.retryAfterSec} giây.`);
  }
  if (!verifyPassword(password)) {
    recordLoginFailure(ip);
    throw new Error('Mật khẩu quản trị không đúng.');
  }
  clearLoginFailures(ip);
  return createSessionToken();
}

export function createSessionToken(): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp, nonce })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.length > 0) {
    return req.query.token;
  }
  return null;
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!verifySessionToken(token)) {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
    return;
  }
  next();
}
