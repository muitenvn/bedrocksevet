import fs from 'node:fs';
import path from 'node:path';
import type { AllowlistEntry, PermissionEntry } from './types.ts';
import { resolveSafePath } from './security.ts';

export function readServerProperties(serverDir: string): Record<string, string> {
  const propPath = resolveSafePath(serverDir, 'server.properties');
  const result: Record<string, string> = {};
  if (!fs.existsSync(propPath)) return result;

  const lines = fs.readFileSync(propPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

export function writeServerProperties(
  serverDir: string,
  updates: Record<string, string>
): Record<string, string> {
  const propPath = resolveSafePath(serverDir, 'server.properties');
  const sanitizedUpdates = new Map<string, string>();

  for (const [key, val] of Object.entries(updates)) {
    const cleanKey = key.replace(/[^a-zA-Z0-9._-]/g, '');
    if (!cleanKey) continue;
    const cleanVal = String(val).replace(/[\r\n]/g, '').trim();
    sanitizedUpdates.set(cleanKey, cleanVal);
  }

  const existingLines = fs.existsSync(propPath)
    ? fs.readFileSync(propPath, 'utf8').split(/\r?\n/)
    : [];

  const updatedKeys = new Set<string>();
  const outputLines = existingLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) return line;
    const key = line.slice(0, eqIdx).trim();
    if (sanitizedUpdates.has(key)) {
      updatedKeys.add(key);
      return `${key}=${sanitizedUpdates.get(key)}`;
    }
    return line;
  });

  for (const [key, val] of sanitizedUpdates.entries()) {
    if (!updatedKeys.has(key)) {
      outputLines.push(`${key}=${val}`);
    }
  }

  fs.writeFileSync(propPath, outputLines.join('\n').replace(/\n*$/, '\n'), 'utf8');
  return readServerProperties(serverDir);
}

export function readAllowlist(serverDir: string): AllowlistEntry[] {
  const filePath = resolveSafePath(serverDir, 'allowlist.json');
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.name === 'string')
      .map((item) => ({
        name: String(item.name).trim(),
        xuid: typeof item.xuid === 'string' && item.xuid.trim() ? item.xuid.trim() : undefined,
        ignoresPlayerLimit: Boolean(item.ignoresPlayerLimit),
      }));
  } catch {
    return [];
  }
}

export function writeAllowlist(serverDir: string, entries: AllowlistEntry[]): AllowlistEntry[] {
  const filePath = resolveSafePath(serverDir, 'allowlist.json');
  const cleaned = entries
    .filter((e) => e && typeof e.name === 'string' && e.name.trim().length > 0)
    .map((e) => {
      const entry: AllowlistEntry = {
        name: e.name.trim().slice(0, 64),
        ignoresPlayerLimit: Boolean(e.ignoresPlayerLimit),
      };
      if (e.xuid && e.xuid.trim()) {
        entry.xuid = e.xuid.trim().slice(0, 32);
      }
      return entry;
    });
  fs.writeFileSync(filePath, JSON.stringify(cleaned, null, 2) + '\n', 'utf8');
  return cleaned;
}

export function readPermissions(serverDir: string): PermissionEntry[] {
  const filePath = resolveSafePath(serverDir, 'permissions.json');
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    const allowed = new Set(['visitor', 'member', 'operator']);
    return parsed
      .filter((item) => item && typeof item.xuid === 'string' && allowed.has(item.permission))
      .map((item) => ({
        xuid: String(item.xuid).trim(),
        permission: item.permission as PermissionEntry['permission'],
      }));
  } catch {
    return [];
  }
}

export function writePermissions(serverDir: string, entries: PermissionEntry[]): PermissionEntry[] {
  const filePath = resolveSafePath(serverDir, 'permissions.json');
  const allowed = new Set(['visitor', 'member', 'operator']);
  const cleaned = entries
    .filter((e) => e && typeof e.xuid === 'string' && e.xuid.trim() && allowed.has(e.permission))
    .map((e) => ({
      xuid: e.xuid.trim().slice(0, 32),
      permission: e.permission,
    }));
  fs.writeFileSync(filePath, JSON.stringify(cleaned, null, 2) + '\n', 'utf8');
  return cleaned;
}

export function getLevelName(serverDir: string): string {
  const props = readServerProperties(serverDir);
  return props['level-name']?.trim() || 'Bedrock level';
}

export function ensureDefaultConfigFiles(serverDir: string): void {
  const allowPath = path.join(serverDir, 'allowlist.json');
  if (!fs.existsSync(allowPath)) {
    fs.writeFileSync(allowPath, '[]\n', 'utf8');
  }
  const permPath = path.join(serverDir, 'permissions.json');
  if (!fs.existsSync(permPath)) {
    fs.writeFileSync(permPath, '[]\n', 'utf8');
  }
}
