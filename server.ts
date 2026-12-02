import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import multer from 'multer';
import { WebSocketServer, type WebSocket } from 'ws';
import { bedrockManager } from './server/bedrockManager.ts';
import { playitManager } from './server/playitManager.ts';
import {
  readAllowlist,
  readPermissions,
  readServerProperties,
  writeAllowlist,
  writePermissions,
  writeServerProperties,
} from './server/configManager.ts';
import {
  createFolder,
  createFolderZipBuffer,
  deleteEntry,
  extractArchiveInDir,
  installUploadedPack,
  listDirectory,
  listInstalledPacks,
  readTextFile,
  renameEntry,
  togglePackEnabled,
  writeTextFile,
} from './server/fileManager.ts';
import {
  CACHE_ROOT,
  type AuthenticatedUser,
  checkAuthRateLimit,
  clearAuthFailures,
  clearSessionCookie,
  ensureDataDirectories,
  extractBearerToken,
  hasAnyEmailUser,
  issueSessionToken,
  loginEmailAccount,
  parseCookieHeader,
  recordAuthFailure,
  registerEmailAccount,
  requireGoogleAuth,
  resolveSafePath,
  resolveServerDir,
  setSessionCookie,
  verifyAnyAuthToken,
} from './server/security.ts';
import type { ConsoleLine, PlayitTunnelInfo, ServerEngine, ServerSummary } from './server/types.ts';

ensureDataDirectories();

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);

const ALLOWED_CORS_ORIGINS = new Set<string>([
  'https://muitenvn.github.io',
  'https://bedrockhost-web.ai.studio',
  'http://localhost:3000',
  'http://localhost:5173',
]);
if (process.env.APP_URL?.trim()) {
  try {
    ALLOWED_CORS_ORIGINS.add(new URL(process.env.APP_URL.trim()).origin);
  } catch {
    // ignore malformed APP_URL
  }
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_CORS_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '4mb' }));

// Configure Multer for temporary file uploads inside confined cache folder
const UPLOAD_TMP_DIR = path.join(CACHE_ROOT, 'uploads');
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
const upload = multer({
  dest: UPLOAD_TMP_DIR,
  limits: {
    fileSize: 60 * 1024 * 1024, // 60 MB max upload per file
    files: 10,
  },
});

const backupUpload = multer({
  dest: UPLOAD_TMP_DIR,
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB max backup zip upload
    files: 1,
  },
});

function sendError(res: express.Response, err: unknown, status = 400): void {
  const message = err instanceof Error ? err.message : 'Đã xảy ra lỗi không xác định.';
  res.status(status).json({ error: message });
}

function assertOwned(req: express.Request): void {
  const user = req.authUser!;
  bedrockManager.assertUserAccess(req.params.id, user);
}

// --- Public Health & Email/Password Auth Routes ---

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptimeSec: Math.floor(process.uptime()) });
});

app.get('/api/auth/session', async (req, res) => {
  const hasAnyUser = hasAnyEmailUser();
  try {
    const token = extractBearerToken(req);
    const user = await verifyAnyAuthToken(token);
    if (!user) {
      res.json({ authenticated: false, user: null, hasAnyUser });
      return;
    }
    const freshToken = issueSessionToken(user);
    res.json({ authenticated: true, user, token: freshToken, hasAnyUser });
  } catch {
    res.json({ authenticated: false, user: null, hasAnyUser });
  }
});

app.post('/api/auth/register', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const rateKey = `reg:${req.ip || 'unknown'}:${email}`;
  try {
    checkAuthRateLimit(rateKey);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const user = registerEmailAccount(email, password, name);
    clearAuthFailures(rateKey);
    const token = issueSessionToken(user);
    setSessionCookie(res, token, req);
    res.status(201).json({ user, token });
  } catch (err) {
    recordAuthFailure(rateKey);
    sendError(res, err, 400);
  }
});

app.post('/api/auth/login', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const rateKey = `login:${req.ip || 'unknown'}:${email}`;
  try {
    checkAuthRateLimit(rateKey);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = loginEmailAccount(email, password);
    clearAuthFailures(rateKey);
    const token = issueSessionToken(user);
    setSessionCookie(res, token, req);
    res.json({ user, token });
  } catch (err) {
    recordAuthFailure(rateKey);
    sendError(res, err, 401);
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

// --- GitHub OAuth (Popup + postMessage flow for AI Studio iframe compatibility) ---

const GITHUB_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const githubOAuthStates = new Map<string, number>();

function pruneGitHubStates(): void {
  const now = Date.now();
  for (const [key, expiresAt] of githubOAuthStates.entries()) {
    if (expiresAt <= now) githubOAuthStates.delete(key);
  }
}

function getGitHubCallbackUrl(): string {
  const rawAppUrl = process.env.APP_URL?.trim();
  const base =
    rawAppUrl && /^https?:\/\//i.test(rawAppUrl)
      ? rawAppUrl.replace(/\/+$/, '')
      : 'https://bedrockhost-web.ai.studio';
  return `${base}/auth/github/callback`;
}

function renderOAuthPopupHtml(payload: Record<string, unknown>, message: string): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const safeMsg = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Đăng nhập GitHub - BedrockForge</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0B0F14; color: #E6EDF3; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .box { max-width: 380px; background: #121821; border: 1px solid rgba(255,255,255,.1); border-radius: 12px; padding: 20px; font-size: 14px; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="box">${safeMsg}</div>
    <script>
      (function () {
        var payload = ${safeJson};
        if (window.opener) {
          try { window.opener.postMessage(payload, '*'); } catch (e) {}
          window.close();
        } else if (payload.type === 'OAUTH_AUTH_SUCCESS') {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}

app.get('/api/auth/github/url', (_req, res) => {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  const redirectUri = getGitHubCallbackUrl();

  if (!clientId || !clientSecret) {
    res.status(503).json({
      error: `Chưa cấu hình đăng nhập GitHub (cần thêm GITHUB_CLIENT_ID và GITHUB_CLIENT_SECRET trong AI Studio với Callback URL: ${redirectUri}).`,
      redirectUri,
    });
    return;
  }

  pruneGitHubStates();
  const state = crypto.randomBytes(24).toString('hex');
  githubOAuthStates.set(state, Date.now() + GITHUB_OAUTH_STATE_TTL_MS);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'read:user user:email',
    state,
  });

  res.json({
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    redirectUri,
  });
});

async function handleGitHubCallback(req: express.Request, res: express.Response): Promise<void> {
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
  const oauthErr = typeof req.query.error === 'string' ? req.query.error.trim() : '';

  if (oauthErr) {
    res.status(400).send(
      renderOAuthPopupHtml(
        { type: 'OAUTH_AUTH_ERROR', error: 'Bạn đã hủy đăng nhập GitHub.' },
        'Bạn đã hủy đăng nhập GitHub. Cửa sổ này sẽ tự đóng.'
      )
    );
    return;
  }

  pruneGitHubStates();
  if (!code || !state || !githubOAuthStates.has(state)) {
    res.status(400).send(
      renderOAuthPopupHtml(
        { type: 'OAUTH_AUTH_ERROR', error: 'Phiên xác thực GitHub không hợp lệ hoặc đã hết hạn.' },
        'Phiên xác thực GitHub không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.'
      )
    );
    return;
  }
  githubOAuthStates.delete(state);

  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    res.status(503).send(
      renderOAuthPopupHtml(
        { type: 'OAUTH_AUTH_ERROR', error: 'Thiếu cấu hình GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET.' },
        'Máy chủ chưa cấu hình GitHub OAuth.'
      )
    );
    return;
  }

  try {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'BedrockForge/1.0',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: getGitHubCallbackUrl(),
      }),
    });
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error_description?: string;
    };
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'Không thể đổi mã xác thực từ GitHub.');
    }

    const ghHeaders = {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'BedrockForge/1.0',
    };

    const userRes = await fetch('https://api.github.com/user', { headers: ghHeaders });
    if (!userRes.ok) {
      throw new Error(`Không thể đọc thông tin tài khoản GitHub (HTTP ${userRes.status}).`);
    }
    const ghUser = (await userRes.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      email?: string | null;
    };
    if (!ghUser.id || !ghUser.login) {
      throw new Error('Dữ liệu tài khoản GitHub không hợp lệ.');
    }

    let resolvedEmail = (ghUser.email || '').trim().toLowerCase();
    if (!resolvedEmail) {
      const emailsRes = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as Array<{
          email?: string;
          primary?: boolean;
          verified?: boolean;
        }>;
        const primaryVerified =
          emails.find((e) => e.primary && e.verified && e.email) ??
          emails.find((e) => e.verified && e.email);
        if (primaryVerified?.email) {
          resolvedEmail = primaryVerified.email.trim().toLowerCase();
        }
      }
    }
    if (!resolvedEmail) {
      resolvedEmail = `${ghUser.login.toLowerCase()}@users.noreply.github.com`;
    }

    const user = {
      uid: `github_${ghUser.id}`,
      email: resolvedEmail,
      name: (ghUser.name || ghUser.login).trim().slice(0, 64),
      isBootstrapOwner:
        resolvedEmail === 'nguyenhphuc956@gmail.com' || ghUser.login.toLowerCase() === 'muitenvn',
    };

    const token = issueSessionToken(user);
    setSessionCookie(res, token, req);

    res.send(
      renderOAuthPopupHtml(
        { type: 'OAUTH_AUTH_SUCCESS', provider: 'github', user, token },
        'Đăng nhập GitHub thành công! Cửa sổ này sẽ tự động đóng...'
      )
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Đăng nhập GitHub thất bại.';
    res.status(400).send(
      renderOAuthPopupHtml({ type: 'OAUTH_AUTH_ERROR', error: msg }, msg)
    );
  }
}

app.get(['/auth/github/callback', '/auth/github/callback/'], (req, res) => {
  void handleGitHubCallback(req, res);
});

// --- Authenticated API Routes (supports Gmail+Password & Google Sign-In) ---

const api = express.Router();
api.use(requireGoogleAuth);

// Current user profile
api.get('/me', (req, res) => {
  res.json({ user: req.authUser });
});

// System & Mojang/PaperMC releases info
api.get('/system', async (_req, res) => {
  try {
    const releases = await bedrockManager.fetchLatestReleases().catch(() => null);
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    res.json({
      platform: `${os.platform()} ${os.arch()}`,
      nodeVersion: process.version,
      cpuCount: os.cpus().length,
      totalMemMb,
      usedMemMb: totalMemMb - freeMemMb,
      playitConfigured: Boolean(process.env.PLAYIT_SECRET_KEY?.trim()),
      playit: playitManager.getInfo(),
      releases,
    });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// Playit.gg Live Tunnel Controls
api.get('/playit', (_req, res) => {
  res.json({ playit: playitManager.getInfo() });
});

api.post('/playit/start', async (_req, res) => {
  try {
    const info = await playitManager.start();
    res.json({ playit: info });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/playit/stop', (_req, res) => {
  res.json({ playit: playitManager.stop() });
});

api.post('/playit/reset', (_req, res) => {
  res.json({ playit: playitManager.reset() });
});

// GitHub Actions workflow template read
api.get('/workflows/bedrock', (_req, res) => {
  try {
    const wfPath = path.resolve(process.cwd(), '.github/workflows/bedrock-server.yml');
    const content = fs.existsSync(wfPath) ? fs.readFileSync(wfPath, 'utf8') : '';
    res.json({ path: '.github/workflows/bedrock-server.yml', content });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// Servers CRUD & lifecycle
api.get('/servers', (req, res) => {
  res.json({ servers: bedrockManager.listServersForUser(req.authUser!) });
});

api.post('/servers', async (req, res) => {
  try {
    const user = req.authUser!;
    const body = req.body ?? {};
    const engine: ServerEngine =
      body.engine === 'java' || body.engine === 'java-bedrock' ? body.engine : 'bedrock';
    const summary = await bedrockManager.createServer({
      id: String(body.id || ''),
      name: String(body.name || ''),
      engine,
      channel: body.channel === 'preview' ? 'preview' : 'release',
      paperVersion: typeof body.paperVersion === 'string' ? body.paperVersion : '1.21.11',
      gamemode: ['survival', 'creative', 'adventure'].includes(body.gamemode)
        ? body.gamemode
        : 'survival',
      difficulty: ['peaceful', 'easy', 'normal', 'hard'].includes(body.difficulty)
        ? body.difficulty
        : 'normal',
      maxPlayers: Number(body.maxPlayers) || 10,
      allowCheats: Boolean(body.allowCheats),
      levelSeed: typeof body.levelSeed === 'string' ? body.levelSeed : '',
      port: body.port ? Number(body.port) : undefined,
      bedrockPort: body.bedrockPort ? Number(body.bedrockPort) : undefined,
      ownerUid: user.uid,
      ownerEmail: user.email,
    });
    res.status(201).json({ server: summary });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.get('/servers/:id', (req, res) => {
  try {
    assertOwned(req);
    res.json({
      server: bedrockManager.getServerSummary(req.params.id),
      logs: bedrockManager.getConsoleLogs(req.params.id),
    });
  } catch (err) {
    sendError(res, err, 404);
  }
});

api.delete('/servers/:id', async (req, res) => {
  try {
    assertOwned(req);
    await bedrockManager.deleteServer(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/start', (req, res) => {
  try {
    assertOwned(req);
    res.json({ server: bedrockManager.startServer(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/stop', (req, res) => {
  try {
    assertOwned(req);
    res.json({ server: bedrockManager.stopServer(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/kill', (req, res) => {
  try {
    assertOwned(req);
    res.json({ server: bedrockManager.killServer(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/restart', async (req, res) => {
  try {
    assertOwned(req);
    res.json({ server: await bedrockManager.restartServer(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/update', async (req, res) => {
  try {
    assertOwned(req);
    res.json({ server: await bedrockManager.reinstallOrUpdateServer(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/command', (req, res) => {
  try {
    assertOwned(req);
    const command = typeof req.body?.command === 'string' ? req.body.command : '';
    bedrockManager.sendCommand(req.params.id, command);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.put('/servers/:id/connection', (req, res) => {
  try {
    assertOwned(req);
    const publicHost = typeof req.body?.publicHost === 'string' ? req.body.publicHost : '';
    const rawPort = req.body?.publicPort;
    const publicPort =
      rawPort === null || rawPort === undefined || rawPort === '' ? null : Number(rawPort);
    const publicBedrockHost =
      typeof req.body?.publicBedrockHost === 'string' ? req.body.publicBedrockHost : undefined;
    const rawBedrockPort = req.body?.publicBedrockPort;
    const publicBedrockPort =
      rawBedrockPort === undefined
        ? undefined
        : rawBedrockPort === null || rawBedrockPort === ''
        ? null
        : Number(rawBedrockPort);

    const server = bedrockManager.updateConnectionAddress(req.params.id, {
      publicHost,
      publicPort,
      publicBedrockHost,
      publicBedrockPort,
    });
    res.json({ server });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/connection/test', async (req, res) => {
  try {
    assertOwned(req);
    const host = typeof req.body?.host === 'string' ? req.body.host : '';
    const port = Number(req.body?.port) || 19132;
    const result = await bedrockManager.testConnectionAddress(req.params.id, host, port);
    res.json({ result });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// Properties, Allowlist & Permissions
api.get('/servers/:id/properties', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    res.json({ properties: readServerProperties(dir) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.put('/servers/:id/properties', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const updates = req.body?.properties;
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new Error('Dữ liệu cấu hình không hợp lệ.');
    }
    const updated = writeServerProperties(dir, updates as Record<string, string>);
    res.json({ properties: updated, server: bedrockManager.getServerSummary(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.get('/servers/:id/players', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const summary = bedrockManager.getServerSummary(req.params.id);
    res.json({
      onlinePlayers: summary.onlinePlayers,
      allowlist: readAllowlist(dir),
      permissions: readPermissions(dir),
    });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.put('/servers/:id/allowlist', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const saved = writeAllowlist(dir, entries);
    try {
      bedrockManager.sendCommand(req.params.id, 'allowlist reload');
    } catch {
      // server stopped or java mode
    }
    res.json({ allowlist: saved });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.put('/servers/:id/permissions', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const saved = writePermissions(dir, entries);
    try {
      bedrockManager.sendCommand(req.params.id, 'permission reload');
    } catch {
      // server stopped
    }
    res.json({ permissions: saved });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// File Manager Routes
api.get('/servers/:id/files', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json({ path: relPath, entries: listDirectory(dir, relPath) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.get('/servers/:id/files/content', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(readTextFile(dir, relPath));
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.put('/servers/:id/files/content', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    writeTextFile(dir, relPath, content);
    res.json({ saved: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/files/mkdir', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.body?.path === 'string' ? req.body.path : '';
    createFolder(dir, relPath);
    res.json({ created: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/files/rename', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const fromPath = typeof req.body?.from === 'string' ? req.body.from : '';
    const toPath = typeof req.body?.to === 'string' ? req.body.to : '';
    renameEntry(dir, fromPath, toPath);
    res.json({ renamed: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.delete('/servers/:id/files', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    deleteEntry(dir, relPath);
    res.json({ deleted: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/files/extract', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const result = extractArchiveInDir(dir, relPath);
    res.json(result);
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/files/upload', upload.array('files', 10), (req, res) => {
  const uploadedFiles = (req.files as Express.Multer.File[]) || [];
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const targetRelDir = typeof req.body?.path === 'string' ? req.body.path : '';
    const destDir = resolveSafePath(dir, targetRelDir);
    fs.mkdirSync(destDir, { recursive: true });

    const savedNames: string[] = [];
    for (const file of uploadedFiles) {
      const safeName = path.basename(file.originalname).replace(/[\\/\0]/g, '_');
      if (!safeName) continue;
      const finalPath = resolveSafePath(destDir, safeName);
      fs.renameSync(file.path, finalPath);
      savedNames.push(safeName);
    }
    res.json({ uploaded: savedNames });
  } catch (err) {
    for (const f of uploadedFiles) {
      fs.rmSync(f.path, { force: true });
    }
    sendError(res, err, 400);
  }
});

api.get('/servers/:id/files/download', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    const full = resolveSafePath(dir, relPath);
    if (!fs.existsSync(full)) {
      res.status(404).json({ error: 'Không tìm thấy tệp hoặc thư mục.' });
      return;
    }
    if (fs.statSync(full).isDirectory()) {
      const buf = createFolderZipBuffer(dir, relPath);
      const name = `${path.basename(full) || req.params.id}.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/"/g, '')}"`);
      res.send(buf);
      return;
    }
    res.download(full);
  } catch (err) {
    sendError(res, err, 400);
  }
});

// Addon / Pack routes
api.get('/servers/:id/packs', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    res.json({ packs: listInstalledPacks(dir) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/packs/upload', upload.single('pack'), (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'Chưa chọn tệp .mcpack hoặc .mcaddon.' });
    return;
  }
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const result = installUploadedPack(dir, file.path, file.originalname);
    res.json({ installed: result.installed, packs: listInstalledPacks(dir) });
  } catch (err) {
    sendError(res, err, 400);
  } finally {
    fs.rmSync(file.path, { force: true });
  }
});

api.post('/servers/:id/packs/toggle', (req, res) => {
  try {
    assertOwned(req);
    const dir = resolveServerDir(req.params.id);
    const uuid = String(req.body?.uuid || '');
    const type = req.body?.type === 'resource' ? 'resource' : 'behavior';
    const version = Array.isArray(req.body?.version)
      ? ([
          Number(req.body.version[0]) || 1,
          Number(req.body.version[1]) || 0,
          Number(req.body.version[2]) || 0,
        ] as [number, number, number])
      : ([1, 0, 0] as [number, number, number]);
    const enabled = Boolean(req.body?.enabled);
    res.json({ packs: togglePackEnabled(dir, uuid, type, version, enabled) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// Backup routes
api.get('/servers/:id/backups', (req, res) => {
  try {
    assertOwned(req);
    res.json({ backups: bedrockManager.listBackups(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/:id/backups', (req, res) => {
  try {
    assertOwned(req);
    const label = typeof req.body?.label === 'string' ? req.body.label : '';
    const backup = bedrockManager.createBackup(req.params.id, label);
    res.status(201).json({ backup, backups: bedrockManager.listBackups(req.params.id) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.get('/servers/:id/backups/:filename/download', (req, res) => {
  try {
    assertOwned(req);
    const full = bedrockManager.resolveBackupPath(req.params.id, req.params.filename);
    res.download(full);
  } catch (err) {
    sendError(res, err, 404);
  }
});

api.post('/servers/:id/backups/:filename/restore', async (req, res) => {
  try {
    assertOwned(req);
    await bedrockManager.restoreBackup(req.params.id, req.params.filename);
    res.json({ restored: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

api.post('/servers/import-backup', backupUpload.single('file'), async (req, res) => {
  const uploaded = req.file;
  try {
    if (!uploaded) {
      res.status(400).json({ error: 'Thiếu tệp sao lưu .zip để khôi phục.' });
      return;
    }
    const rawEngine = req.body?.engine;
    const engine: ServerEngine | undefined =
      rawEngine === 'bedrock' || rawEngine === 'java' || rawEngine === 'java-bedrock'
        ? rawEngine
        : undefined;
    const summary = await bedrockManager.importServerFromBackupZip(uploaded.path, req.authUser!, {
      serverId: typeof req.body?.serverId === 'string' ? req.body.serverId : undefined,
      serverName: typeof req.body?.serverName === 'string' ? req.body.serverName : undefined,
      engine,
    });
    res.status(201).json({ server: summary });
  } catch (err) {
    sendError(res, err, 400);
  } finally {
    if (uploaded) fs.rmSync(uploaded.path, { force: true });
  }
});

api.post(
  '/servers/:id/backups/restore-upload',
  backupUpload.single('file'),
  async (req, res) => {
    const uploaded = req.file;
    try {
      assertOwned(req);
      if (!uploaded) {
        res.status(400).json({ error: 'Thiếu tệp sao lưu .zip để khôi phục.' });
        return;
      }
      const sourceLabel =
        typeof req.body?.sourceLabel === 'string' && req.body.sourceLabel.trim()
          ? req.body.sourceLabel.trim().slice(0, 80)
          : uploaded.originalname || 'Google Drive';
      await bedrockManager.restoreBackupFromZipFile(req.params.id, uploaded.path, sourceLabel);
      res.json({ restored: true });
    } catch (err) {
      sendError(res, err, 400);
    } finally {
      if (uploaded) fs.rmSync(uploaded.path, { force: true });
    }
  }
);

api.delete('/servers/:id/backups/:filename', (req, res) => {
  try {
    assertOwned(req);
    bedrockManager.deleteBackup(req.params.id, req.params.filename);
    res.json({ deleted: true });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// Scheduled tasks routes
api.put('/servers/:id/tasks', (req, res) => {
  try {
    assertOwned(req);
    const tasks = Array.isArray(req.body?.tasks) ? req.body.tasks : [];
    const saved = bedrockManager.saveTasks(req.params.id, tasks);
    res.json({ tasks: saved });
  } catch (err) {
    sendError(res, err, 400);
  }
});

app.use('/api', api);

// --- HTTP + WebSocket Server ---

const httpServer = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

interface WsClientMeta {
  ws: WebSocket;
  user: AuthenticatedUser;
  serverId: string | null;
}
const wsClients = new Set<WsClientMeta>();

httpServer.on('upgrade', (request, socket, head) => {
  void (async () => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const cookies = parseCookieHeader(request.headers.cookie);
      const token = url.searchParams.get('token') || cookies.bf_session || null;
      const user = await verifyAnyAuthToken(token);
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const serverId = url.searchParams.get('serverId');
      wss.handleUpgrade(request, socket, head, (ws) => {
        const client: WsClientMeta = { ws, user, serverId };
        wsClients.add(client);

        ws.send(JSON.stringify({ type: 'playit', playit: playitManager.getInfo() }));

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString('utf8')) as {
              type?: string;
              serverId?: string;
              command?: string;
            };
            if (msg.type === 'subscribe' && typeof msg.serverId === 'string') {
              bedrockManager.assertUserAccess(msg.serverId, user);
              client.serverId = msg.serverId;
              const summary = bedrockManager.getServerSummary(msg.serverId);
              const logs = bedrockManager.getConsoleLogs(msg.serverId);
              ws.send(JSON.stringify({ type: 'init', server: summary, logs }));
            } else if (
              msg.type === 'command' &&
              typeof msg.serverId === 'string' &&
              typeof msg.command === 'string'
            ) {
              bedrockManager.assertUserAccess(msg.serverId, user);
              bedrockManager.sendCommand(msg.serverId, msg.command);
            }
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: err instanceof Error ? err.message : 'Lỗi xử lý lệnh WebSocket.',
              })
            );
          }
        });

        ws.on('close', () => {
          wsClients.delete(client);
        });

        if (serverId && bedrockManager.canUserAccess(serverId, user)) {
          try {
            const summary = bedrockManager.getServerSummary(serverId);
            const logs = bedrockManager.getConsoleLogs(serverId);
            ws.send(JSON.stringify({ type: 'init', server: summary, logs }));
          } catch {
            // ignore
          }
        }
      });
    } catch {
      socket.destroy();
    }
  })();
});

bedrockManager.on('console', (payload: { serverId: string; line: ConsoleLine }) => {
  const frame = JSON.stringify({ type: 'console', ...payload });
  for (const client of wsClients) {
    if (
      client.ws.readyState === 1 &&
      client.serverId === payload.serverId &&
      bedrockManager.canUserAccess(payload.serverId, client.user)
    ) {
      client.ws.send(frame);
    }
  }
});

bedrockManager.on('state', (summary: ServerSummary) => {
  const frame = JSON.stringify({ type: 'state', server: summary });
  for (const client of wsClients) {
    if (client.ws.readyState === 1 && bedrockManager.canUserAccess(summary.id, client.user)) {
      client.ws.send(frame);
    }
  }
});

playitManager.on('update', (playit: PlayitTunnelInfo) => {
  const frame = JSON.stringify({ type: 'playit', playit });
  for (const client of wsClients) {
    if (client.ws.readyState === 1) {
      client.ws.send(frame);
    }
  }
});

// --- Vite Dev Middleware / Production Static Serving ---

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`BedrockForge đang chạy tại http://0.0.0.0:${PORT}`);
  });
}

process.on('SIGINT', () => {
  playitManager.stop();
  bedrockManager.shutdownAll();
  process.exit(0);
});

process.on('SIGTERM', () => {
  playitManager.stop();
  bedrockManager.shutdownAll();
  process.exit(0);
});

void startServer();
