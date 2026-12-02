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

export async function requireGoogleAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  const user = await verifyFirebaseIdToken(token);
  if (!user) {
    res.status(401).json({
      error: 'Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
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
