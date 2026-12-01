import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { FileEntry, InstalledPack } from './types.ts';
import { resolveSafePath, safeExtractZip } from './security.ts';
import { getLevelName } from './configManager.ts';

const EDITABLE_EXTENSIONS = new Set([
  '.properties',
  '.json',
  '.txt',
  '.yml',
  '.yaml',
  '.cfg',
  '.conf',
  '.ini',
  '.log',
  '.md',
  '.mcfunction',
  '.js',
  '.ts',
  '.sh',
  '.csv',
  '.xml',
  '.lang',
]);

const MAX_READ_BYTES = 2 * 1024 * 1024; // 2 MB text editor guard

export function isEditableFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (lower === 'server.properties' || lower === 'valid_known_packs.json') return true;
  return EDITABLE_EXTENSIONS.has(path.extname(lower));
}

export function listDirectory(serverDir: string, relativePath = ''): FileEntry[] {
  const targetDir = resolveSafePath(serverDir, relativePath);
  if (!fs.existsSync(targetDir)) {
    throw new Error('Thư mục không tồn tại.');
  }
  const stat = fs.statSync(targetDir);
  if (!stat.isDirectory()) {
    throw new Error('Đường dẫn không phải thư mục.');
  }

  const base = path.resolve(serverDir);
  const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const full = path.join(targetDir, dirent.name);
    let itemStat: fs.Stats;
    try {
      itemStat = fs.statSync(full);
    } catch {
      continue;
    }
    const rel = path.relative(base, full).split(path.sep).join('/');
    entries.push({
      name: dirent.name,
      path: rel,
      isDirectory: itemStat.isDirectory(),
      size: itemStat.isDirectory() ? 0 : itemStat.size,
      modifiedAt: itemStat.mtime.toISOString(),
      editable: !itemStat.isDirectory() && isEditableFile(dirent.name),
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, 'vi');
  });

  return entries;
}

export function readTextFile(
  serverDir: string,
  relativePath: string
): { path: string; content: string; size: number } {
  const target = resolveSafePath(serverDir, relativePath);
  if (!fs.existsSync(target)) {
    throw new Error('Tệp không tồn tại.');
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    throw new Error('Không thể đọc nội dung văn bản của thư mục.');
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new Error('Tệp quá lớn (> 2MB) để chỉnh sửa trực tiếp trên web. Hãy tải về máy để xem.');
  }
  return {
    path: relativePath.replace(/^\/+/, ''),
    content: fs.readFileSync(target, 'utf8'),
    size: stat.size,
  };
}

export function writeTextFile(serverDir: string, relativePath: string, content: string): void {
  const target = resolveSafePath(serverDir, relativePath);
  if (Buffer.byteLength(content, 'utf8') > MAX_READ_BYTES) {
    throw new Error('Nội dung tệp vượt quá giới hạn 2MB.');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

export function createFolder(serverDir: string, relativePath: string): void {
  const target = resolveSafePath(serverDir, relativePath);
  if (fs.existsSync(target)) {
    throw new Error('Thư mục hoặc tệp đã tồn tại.');
  }
  fs.mkdirSync(target, { recursive: true });
}

export function renameEntry(serverDir: string, fromPath: string, toPath: string): void {
  const src = resolveSafePath(serverDir, fromPath);
  const dst = resolveSafePath(serverDir, toPath);
  if (src === path.resolve(serverDir) || dst === path.resolve(serverDir)) {
    throw new Error('Không thể đổi tên thư mục gốc của máy chủ.');
  }
  if (!fs.existsSync(src)) {
    throw new Error('Tệp hoặc thư mục nguồn không tồn tại.');
  }
  if (fs.existsSync(dst)) {
    throw new Error('Tên đích đã tồn tại.');
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
}

export function deleteEntry(serverDir: string, relativePath: string): void {
  const target = resolveSafePath(serverDir, relativePath);
  const base = path.resolve(serverDir);
  if (target === base) {
    throw new Error('Không thể xóa thư mục gốc máy chủ từ trình quản lý tệp.');
  }
  if (path.basename(target) === 'bedrock_server' && path.dirname(target) === base) {
    throw new Error('Không thể xóa tệp thực thi cốt lõi bedrock_server.');
  }
  if (!fs.existsSync(target)) {
    throw new Error('Tệp hoặc thư mục không tồn tại.');
  }
  fs.rmSync(target, { recursive: true, force: true });
}

export function extractArchiveInDir(serverDir: string, archiveRelPath: string): { extractedCount: number } {
  const archiveFull = resolveSafePath(serverDir, archiveRelPath);
  if (!fs.existsSync(archiveFull) || fs.statSync(archiveFull).isDirectory()) {
    throw new Error('Tệp nén không tồn tại.');
  }
  const destDir = path.dirname(archiveFull);
  return safeExtractZip(archiveFull, destDir);
}

export function createFolderZipBuffer(serverDir: string, relativePath: string): Buffer {
  const target = resolveSafePath(serverDir, relativePath);
  if (!fs.existsSync(target)) {
    throw new Error('Đường dẫn không tồn tại.');
  }
  const zip = new AdmZip();
  if (fs.statSync(target).isDirectory()) {
    zip.addLocalFolder(target);
  } else {
    zip.addLocalFile(target);
  }
  return zip.toBuffer();
}

export function getDirectorySizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          total += fs.statSync(full).size;
        }
      } catch {
        // ignore transient file errors
      }
    }
  }
  return total;
}

// --- Addon / Behavior & Resource Pack Management ---

interface PackWorldEntry {
  pack_id: string;
  version: [number, number, number];
}

function readWorldPackList(serverDir: string, type: 'behavior' | 'resource'): PackWorldEntry[] {
  const levelName = getLevelName(serverDir);
  const filename = type === 'behavior' ? 'world_behavior_packs.json' : 'world_resource_packs.json';
  const filePath = resolveSafePath(serverDir, path.join('worlds', levelName, filename));
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeWorldPackList(
  serverDir: string,
  type: 'behavior' | 'resource',
  entries: PackWorldEntry[]
): void {
  const levelName = getLevelName(serverDir);
  const filename = type === 'behavior' ? 'world_behavior_packs.json' : 'world_resource_packs.json';
  const filePath = resolveSafePath(serverDir, path.join('worlds', levelName, filename));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(entries, null, 2) + '\n', 'utf8');
}

export function listInstalledPacks(serverDir: string): InstalledPack[] {
  const results: InstalledPack[] = [];
  const enabledBehavior = new Set(readWorldPackList(serverDir, 'behavior').map((p) => p.pack_id));
  const enabledResource = new Set(readWorldPackList(serverDir, 'resource').map((p) => p.pack_id));

  for (const type of ['behavior', 'resource'] as const) {
    const dirName = type === 'behavior' ? 'behavior_packs' : 'resource_packs';
    const packsDir = resolveSafePath(serverDir, dirName);
    if (!fs.existsSync(packsDir)) continue;

    for (const dirent of fs.readdirSync(packsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const manifestPath = path.join(packsDir, dirent.name, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const uuid = String(manifest?.header?.uuid || '');
        const versionArr = Array.isArray(manifest?.header?.version)
          ? manifest.header.version.slice(0, 3).map(Number)
          : [1, 0, 0];
        if (!uuid) continue;
        results.push({
          folderName: dirent.name,
          uuid,
          version: [versionArr[0] || 1, versionArr[1] || 0, versionArr[2] || 0],
          name: String(manifest?.header?.name || dirent.name),
          description: String(manifest?.header?.description || ''),
          type,
          enabled: type === 'behavior' ? enabledBehavior.has(uuid) : enabledResource.has(uuid),
        });
      } catch {
        // skip malformed pack manifest
      }
    }
  }

  return results;
}

export function togglePackEnabled(
  serverDir: string,
  uuid: string,
  type: 'behavior' | 'resource',
  version: [number, number, number],
  enabled: boolean
): InstalledPack[] {
  const current = readWorldPackList(serverDir, type).filter((p) => p.pack_id !== uuid);
  if (enabled) {
    current.push({ pack_id: uuid, version });
  }
  writeWorldPackList(serverDir, type, current);
  return listInstalledPacks(serverDir);
}

export function installUploadedPack(
  serverDir: string,
  tempFilePath: string,
  originalFilename: string
): { installed: InstalledPack[] } {
  const safeBaseName = path
    .basename(originalFilename, path.extname(originalFilename))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 48) || `pack_${Date.now()}`;

  const tempExtract = resolveSafePath(serverDir, path.join('.tmp_pack_extract', `${safeBaseName}_${Date.now()}`));
  fs.mkdirSync(tempExtract, { recursive: true });

  const installedNow: InstalledPack[] = [];
  try {
    safeExtractZip(tempFilePath, tempExtract);

    // Find all manifest.json folders (supports both .mcpack and .mcaddon with nested packs)
    const manifestDirs: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      if (fs.existsSync(path.join(dir, 'manifest.json'))) {
        manifestDirs.push(dir);
        return;
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.name.toLowerCase().endsWith('.mcpack') || entry.name.toLowerCase().endsWith('.zip')) {
          const nestedDir = path.join(dir, `${path.basename(entry.name, path.extname(entry.name))}_unpacked`);
          safeExtractZip(full, nestedDir);
          walk(nestedDir, depth + 1);
        }
      }
    };
    walk(tempExtract, 0);

    if (manifestDirs.length === 0) {
      throw new Error('Không tìm thấy tệp manifest.json hợp lệ bên trong gói addon (.mcpack/.mcaddon).');
    }

    for (let i = 0; i < manifestDirs.length; i++) {
      const mDir = manifestDirs[i];
      const manifest = JSON.parse(fs.readFileSync(path.join(mDir, 'manifest.json'), 'utf8'));
      const modules = Array.isArray(manifest.modules) ? manifest.modules : [];
      const isResource = modules.some((m: { type?: string }) => m.type === 'resources');
      const packType: 'behavior' | 'resource' = isResource ? 'resource' : 'behavior';
      const targetRoot = resolveSafePath(
        serverDir,
        packType === 'resource' ? 'resource_packs' : 'behavior_packs'
      );
      fs.mkdirSync(targetRoot, { recursive: true });

      const folderName = `${safeBaseName}_${packType}_${i + 1}`;
      const finalDest = resolveSafePath(targetRoot, folderName);
      fs.rmSync(finalDest, { recursive: true, force: true });
      fs.cpSync(mDir, finalDest, { recursive: true });

      const uuid = String(manifest?.header?.uuid || '');
      const verArr = Array.isArray(manifest?.header?.version)
        ? manifest.header.version.slice(0, 3).map(Number)
        : [1, 0, 0];
      const version: [number, number, number] = [verArr[0] || 1, verArr[1] || 0, verArr[2] || 0];

      if (uuid) {
        togglePackEnabled(serverDir, uuid, packType, version, true);
        installedNow.push({
          folderName,
          uuid,
          version,
          name: String(manifest?.header?.name || folderName),
          description: String(manifest?.header?.description || ''),
          type: packType,
          enabled: true,
        });
      }
    }

    return { installed: installedNow };
  } finally {
    fs.rmSync(tempExtract, { recursive: true, force: true });
  }
}
