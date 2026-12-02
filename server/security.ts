import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { Request, Response, NextFunction } from 'express';

function resolveDataRoot(): string {
  const envVal = process.env.BEDROCK_DATA_DIR?.trim();
  const appRoot = path.resolve(process.cwd());
  if (!envVal) {
    return path.join(os.tmpdir(), 'bedrockforge-data');
  }
  if (!path.isAbsolute(envVal)) {
    const safeName = envVal.replace(/[^a-zA-Z0-9._-]/g, '_') || 'bedrockforge-data';
    return path.join(os.tmpdir(), safeName);
  }
  const resolved = path.resolve(envVal);
  if (resolved === appRoot || resolved.startsWith(appRoot + path.sep)) {
    return path.join(os.tmpdir(), path.basename(resolved) || 'bedrockforge-data');
  }
  return resolved;
}

export const DATA_ROOT = resolveDataRoot();
export const SERVERS_ROOT = path.join(DATA_ROOT, 'servers');
export const BACKUPS_ROOT = path.join(DATA_ROOT, 'backups');
export const CACHE_ROOT = path.join(DATA_ROOT, 'cache');
export const JRE_ROOT = path.join(DATA_ROOT, 'jre');
export const PLAYIT_ROOT = path.join(DATA_ROOT, 'playit');

const BOOTSTRAP_OWNER_EMAIL = 'nguyenhphuc956@gmail.com';
const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  name: string;
  isBootstrapOwner: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

let cachedFirebaseProjectId: string | null = null;
function getFirebaseProjectId(): string {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
  if (!raw.projectId) {
    throw new Error('Thiếu cấu hình projectId trong firebase-applet-config.json.');
  }
  cachedFirebaseProjectId = raw.projectId;
  return cachedFirebaseProjectId;
}

let cachedCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const res = await fetch(FIREBASE_CERTS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Không thể tải khóa công khai xác thực Google (HTTP ${res.status}).`);
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(21600, Math.max(60, Number(maxAgeMatch[1]))) : 3600;

  cachedCerts = (await res.json()) as Record<string, string>;
  cachedCertsExpiresAt = now + maxAgeSec * 1000;
  return cachedCerts;
}

export async function verifyFirebaseIdToken(
  token: string | undefined | null
): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
  };

  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const projectId = getFirebaseProjectId();
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    payload.sub.length > 128 ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300 ||
    payload.email_verified !== true ||
    typeof payload.email !== 'string' ||
    !payload.email
  ) {
    return null;
  }

  // Optional allowlist restriction via environment variable
  const allowedEmailsRaw = process.env.PANEL_ALLOWED_EMAILS?.trim();
  if (allowedEmailsRaw) {
    const allowSet = new Set(
      allowedEmailsRaw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    );
    if (allowSet.size > 0 && !allowSet.has(payload.email.toLowerCase())) {
      return null;
    }
  }

  try {
    let certs = await fetchGooglePublicCerts();
    let pem = certs[header.kid];
    if (!pem) {
      // Refresh once in case Google rotated keys
      cachedCertsExpiresAt = 0;
      certs = await fetchGooglePublicCerts();
      pem = certs[header.kid];
      if (!pem) return null;
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigBuf = Buffer.from(sigB64, 'base64url');
    if (!verifier.verify(pem, sigBuf)) {
      return null;
    }
  } catch {
    return null;
  }

  return {
    uid: payload.sub,
    email: payload.email.toLowerCase(),
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : payload.email,
    isBootstrapOwner: payload.email.toLowerCase() === BOOTSTRAP_OWNER_EMAIL,
  };
}

const SESSION_COOKIE_NAME = 'bf_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 8;
const AUTH_LOCK_MS = 5 * 60 * 1000;

interface StoredEmailUser {
  uid: string;
  email: string;
  name: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

interface RateLimitEntry {
  attempts: number;
  firstAttemptAt: number;
  lockedUntil: number;
}

const authRateLimits = new Map<string, RateLimitEntry>();
let cachedSessionSecret: Buffer | null = null;

function getSessionSecret(): Buffer {
  if (cachedSessionSecret) return cachedSessionSecret;
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  const secretPath = path.join(DATA_ROOT, '.session_secret');
  if (fs.existsSync(secretPath)) {
    const raw = fs.readFileSync(secretPath, 'utf8').trim();
    if (raw.length >= 32) {
      cachedSessionSecret = Buffer.from(raw, 'hex');
      return cachedSessionSecret;
    }
  }
  const secret = crypto.randomBytes(32);
  fs.writeFileSync(secretPath, secret.toString('hex'), { mode: 0o600 });
  cachedSessionSecret = secret;
  return cachedSessionSecret;
}

function getUsersFilePath(): string {
  return path.join(DATA_ROOT, 'users.json');
}

function readStoredUsers(): StoredEmailUser[] {
  const filePath = getUsersFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredEmailUser[]) : [];
  } catch {
    return [];
  }
}

function writeStoredUsers(users: StoredEmailUser[]): void {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.writeFileSync(getUsersFilePath(), JSON.stringify(users, null, 2), { mode: 0o600 });
}

function checkAllowedEmail(email: string): void {
  const allowedEmailsRaw = process.env.PANEL_ALLOWED_EMAILS?.trim();
  if (!allowedEmailsRaw) return;
  const allowSet = new Set(
    allowedEmailsRaw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
  if (allowSet.size > 0 && !allowSet.has(email.toLowerCase())) {
    throw new Error('Địa chỉ email này chưa nằm trong danh sách được phép truy cập bảng điều khiển.');
  }
}

export function checkAuthRateLimit(key: string): void {
  const now = Date.now();
  const entry = authRateLimits.get(key);
  if (!entry) return;
  if (entry.lockedUntil > now) {
    const remainSec = Math.ceil((entry.lockedUntil - now) / 1000);
    throw new Error(`Thử đăng nhập sai quá nhiều lần. Vui lòng chờ ${remainSec} giây rồi thử lại.`);
  }
  if (now - entry.firstAttemptAt > AUTH_WINDOW_MS) {
    authRateLimits.delete(key);
  }
}

export function recordAuthFailure(key: string): void {
  const now = Date.now();
  const entry = authRateLimits.get(key);
  if (!entry || now - entry.firstAttemptAt > AUTH_WINDOW_MS) {
    authRateLimits.set(key, { attempts: 1, firstAttemptAt: now, lockedUntil: 0 });
    return;
  }
  entry.attempts += 1;
  if (entry.attempts >= AUTH_MAX_ATTEMPTS) {
    entry.lockedUntil = now + AUTH_LOCK_MS;
  }
}

export function clearAuthFailures(key: string): void {
  authRateLimits.delete(key);
}

function hashPassword(password: string, saltHex: string): string {
  return crypto
    .scryptSync(password, saltHex, 64, { N: 16384, r: 8, p: 1 })
    .toString('hex');
}

function normalizeAndValidateEmail(rawEmail: string): string {
  const email = rawEmail.trim().toLowerCase();
  if (!email || email.length > 180 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new Error('Địa chỉ Gmail / Email không hợp lệ (ví dụ: tenban@gmail.com).');
  }
  return email;
}

export function hasAnyEmailUser(): boolean {
  return readStoredUsers().length > 0;
}

export function registerEmailAccount(
  rawEmail: string,
  password: string,
  rawName?: string
): AuthenticatedUser {
  const email = normalizeAndValidateEmail(rawEmail);
  checkAllowedEmail(email);

  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    throw new Error('Mật khẩu cần dài từ 6 đến 128 ký tự để bảo vệ máy chủ của bạn.');
  }

  const users = readStoredUsers();
  if (users.some((u) => u.email === email)) {
    throw new Error('Gmail này đã được đăng ký rồi. Hãy chuyển sang tab Đăng nhập.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(password, salt);
  const uid = `email_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 24)}`;
  const cleanName =
    typeof rawName === 'string' && rawName.trim()
      ? rawName.trim().slice(0, 64)
      : email.split('@')[0];

  users.push({
    uid,
    email,
    name: cleanName,
    salt,
    passwordHash,
    createdAt: new Date().toISOString(),
  });
  writeStoredUsers(users);

  return {
    uid,
    email,
    name: cleanName,
    isBootstrapOwner: email === BOOTSTRAP_OWNER_EMAIL,
  };
}

export function loginEmailAccount(rawEmail: string, password: string): AuthenticatedUser {
  const email = normalizeAndValidateEmail(rawEmail);
  checkAllowedEmail(email);

  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    throw new Error('Email hoặc mật khẩu chưa đúng.');
  }

  const users = readStoredUsers();
  const found = users.find((u) => u.email === email);
  if (!found) {
    throw new Error('Gmail này chưa có tài khoản. Hãy bấm sang tab Tạo tài khoản mới.');
  }

  const candidateHex = hashPassword(password, found.salt);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(found.passwordHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Mật khẩu chưa đúng. Vui lòng kiểm tra lại.');
  }

  return {
    uid: found.uid,
    email: found.email,
    name: found.name,
    isBootstrapOwner: found.email === BOOTSTRAP_OWNER_EMAIL,
  };
}

export function issueSessionToken(user: AuthenticatedUser): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    uid: user.uid,
    email: user.email,
    name: user.name,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SEC,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`bf_v1.${payloadB64}`)
    .digest('base64url');
  return `bf_v1.${payloadB64}.${sigB64}`;
}

export function verifySessionToken(token: string | undefined | null): AuthenticatedUser | null {
  if (!token || typeof token !== 'string' || !token.startsWith('bf_v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`bf_v1.${payloadB64}`)
    .digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      name?: string;
      exp?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof payload.uid !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    const email = payload.email.toLowerCase();
    try {
      checkAllowedEmail(email);
    } catch {
      return null;
    }
    return {
      uid: payload.uid,
      email,
      name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : email,
      isBootstrapOwner: email === BOOTSTRAP_OWNER_EMAIL,
    };
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isSecureRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || xfProto.includes('https');
}

export function setSessionCookie(res: Response, token: string, req: Request): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SEC}`,
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, req: Request): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.length > 0) {
    return req.query.token;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return null;
}

export async function verifyAnyAuthToken(
  token: string | undefined | null
): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== 'string') return null;
  if (token.startsWith('bf_v1.')) {
    return verifySessionToken(token);
  }
  return verifyFirebaseIdToken(token);
}

export async function requireGoogleAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  const user = await verifyAnyAuthToken(token);
  if (!user) {
    res.status(401).json({
      error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
    });
    return;
  }
  req.authUser = user;
  next();
}

export function ensureDataDirectories(): void {
  for (const dir of [DATA_ROOT, SERVERS_ROOT, BACKUPS_ROOT, CACHE_ROOT, JRE_ROOT, PLAYIT_ROOT]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function isValidServerId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-_]{1,31}$/.test(id);
}

export function resolveServerDir(serverId: string): string {
  if (!isValidServerId(serverId)) {
    throw new Error(
      'Mã máy chủ không hợp lệ (chỉ dùng chữ thường, số, dấu gạch ngang hoặc gạch dưới, dài 2–32 ký tự).'
    );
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

// --- Strict Public Hostname / IPv4 Validation ---

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function validatePublicHost(rawInput: string): string {
  const trimmed = rawInput.trim().toLowerCase();
  if (!trimmed) return '';

  // Strip accidental http:// or https:// or trailing slash
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('/') || /\s/.test(trimmed)) {
    throw new Error(
      'Chỉ nhập địa chỉ IP hoặc tên miền (ví dụ: ten-server.gl.at.ply.gg hoặc 103.45.67.89), không nhập http:// hay dấu cách.'
    );
  }
  if (trimmed.includes(':')) {
    throw new Error('Không ghép :port vào ô IP — hãy nhập số cổng vào ô Port riêng bên cạnh.');
  }
  if (trimmed.length > 253) {
    throw new Error('Địa chỉ máy chủ quá dài (tối đa 253 ký tự).');
  }

  // Case 1: IPv4 address
  if (net.isIPv4(trimmed)) {
    if (isPrivateOrReservedIpv4(trimmed)) {
      throw new Error(
        `Địa chỉ ${trimmed} là IP nội bộ/mạng LAN nên bạn bè bên ngoài sẽ không vào được. Hãy dùng IP công khai của VPS hoặc đường hầm Playit.gg.`
      );
    }
    return trimmed;
  }

  // Reject IPv6 literal in host box for simplicity
  if (net.isIPv6(trimmed)) {
    throw new Error('Vui lòng nhập địa chỉ IPv4 công khai hoặc tên miền (ví dụ: server.gl.at.ply.gg).');
  }

  // Case 2: Public domain name (FQDN) — MUST contain at least one dot and valid TLD
  if (!trimmed.includes('.')) {
    throw new Error(
      `Địa chỉ "${rawInput.trim()}" không phải IP hay tên miền hợp lệ (thiếu đuôi tên miền như .ply.gg, .joinmc.link, .com hoặc dạng IP x.x.x.x).`
    );
  }

  const labels = trimmed.split('.');
  if (labels.length < 2) {
    throw new Error('Tên miền không hợp lệ.');
  }
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      throw new Error(
        `Tên miền "${rawInput.trim()}" chứa ký tự không hợp lệ (chỉ dùng chữ cái không dấu, số, dấu gạch ngang và dấu chấm).`
      );
    }
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) {
    throw new Error(`Đuôi tên miền ".${tld}" không hợp lệ.`);
  }
  if (['local', 'localhost', 'internal', 'lan', 'invalid', 'example'].includes(tld)) {
    throw new Error(`Tên miền ".${tld}" là tên miền nội bộ, Minecraft bên ngoài không thể kết nối.`);
  }
  if (trimmed.endsWith('.run.app')) {
    throw new Error(
      'Tên miền .run.app là địa chỉ web (chỉ chạy HTTPS), không hỗ trợ cổng game Minecraft TCP/UDP. Hãy dùng nút Bật Playit.gg để lấy địa chỉ thật!'
    );
  }

  return trimmed;
}

// --- Strict HTTPS Download Allowlists ---

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  // Mojang BDS
  'www.minecraft.net',
  'minecraft.azureedge.net',
  'net-secondary.web.minecraft-services.net',
  'piston-data.mojang.com',
  // PaperMC
  'fill.papermc.io',
  'fill-data.papermc.io',
  // GeyserMC & Floodgate
  'download.geysermc.org',
  // Eclipse Adoptium JRE & Playit.gg releases
  'api.adoptium.net',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

export function validateTrustedDownloadUrl(urlString: string): URL {
  const parsed = new URL(urlString);
  if (parsed.protocol !== 'https:') {
    throw new Error('Chỉ chấp nhận tải xuống qua giao thức HTTPS.');
  }
  if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname)) {
    throw new Error(`Tên miền tải xuống không nằm trong danh sách tin cậy: ${parsed.hostname}`);
  }
  return parsed;
}
