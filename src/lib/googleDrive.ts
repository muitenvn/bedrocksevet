import type { ServerEngine } from '../../server/types';
import { clearDriveAccessToken } from './firebase';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const BACKUP_FOLDER_NAME = 'BedrockForge Backups';

export interface DriveBackupItem {
  id: string;
  name: string;
  sizeBytes: number;
  modifiedTime: string;
  serverId: string;
  serverName: string;
  engine: ServerEngine;
  version: string;
  webViewLink?: string;
}

interface DriveApiFile {
  id: string;
  name: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  appProperties?: Record<string, string>;
}

async function handleDriveResponse<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    clearDriveAccessToken();
    throw new Error('Phiên kết nối Google Drive đã hết hạn. Vui lòng kết nối lại Google Drive.');
  }
  if (!res.ok) {
    let msg = `Lỗi Google Drive (HTTP ${res.status}).`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) {
        msg = `Google Drive: ${body.error.message}`;
      }
    } catch {
      // ignore parse errors
    }
    throw new Error(msg);
  }
  if (res.status === 204) {
    return {} as T;
  }
  return (await res.json()) as T;
}

export async function ensureBackupFolder(accessToken: string): Promise<string> {
  const q =
    "mimeType='application/vnd.google-apps.folder' and name='BedrockForge Backups' and trashed=false";
  const searchUrl = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const searchData = await handleDriveResponse<{ files?: Array<{ id: string; name: string }> }>(
    searchRes
  );
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await fetch(`${DRIVE_API_BASE}/files?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: {
        bedrockForge: 'true',
        type: 'backupFolder',
      },
    }),
  });
  const created = await handleDriveResponse<{ id: string }>(createRes);
  return created.id;
}

export async function listDriveBackups(accessToken: string): Promise<DriveBackupItem[]> {
  const q =
    "mimeType!='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='bedrockForge' and value='true' }";
  const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(
    q
  )}&orderBy=modifiedTime desc&pageSize=50&fields=files(id,name,size,modifiedTime,webViewLink,appProperties)`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await handleDriveResponse<{ files?: DriveApiFile[] }>(res);
  return (data.files ?? []).map((f) => {
    const props = f.appProperties ?? {};
    const engine: ServerEngine =
      props.engine === 'java' || props.engine === 'java-bedrock' ? props.engine : 'bedrock';
    return {
      id: f.id,
      name: f.name,
      sizeBytes: Number(f.size) || 0,
      modifiedTime: f.modifiedTime || new Date().toISOString(),
      serverId: props.serverId || 'restored-server',
      serverName: props.serverName || f.name.replace(/\.zip$/i, ''),
      engine,
      version: props.version || '',
      webViewLink: f.webViewLink,
    };
  });
}

export async function uploadBackupToDrive(
  accessToken: string,
  blob: Blob,
  meta: {
    filename: string;
    serverId: string;
    serverName: string;
    engine: ServerEngine;
    version: string;
  }
): Promise<DriveBackupItem> {
  const folderId = await ensureBackupFolder(accessToken);

  const fileMetadata = {
    name: meta.filename,
    parents: [folderId],
    mimeType: 'application/zip',
    appProperties: {
      bedrockForge: 'true',
      serverId: meta.serverId.slice(0, 64),
      serverName: meta.serverName.slice(0, 80),
      engine: meta.engine,
      version: meta.version.slice(0, 40),
    },
  };

  // Step 1: Start resumable upload session (supports large Minecraft worlds cleanly)
  const initRes = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,size,modifiedTime,webViewLink,appProperties`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/zip',
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify(fileMetadata),
    }
  );
  if (initRes.status === 401) {
    clearDriveAccessToken();
    throw new Error('Phiên kết nối Google Drive đã hết hạn. Vui lòng kết nối lại Google Drive.');
  }
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(`Không thể khởi tạo tải lên Google Drive (HTTP ${initRes.status}): ${errText.slice(0, 120)}`);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive không trả về địa chỉ tải lên.');
  }

  // Step 2: Upload the backup zip binary
  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/zip',
    },
    body: blob,
  });
  const created = await handleDriveResponse<DriveApiFile>(uploadRes);
  const props = created.appProperties ?? {};

  return {
    id: created.id,
    name: created.name || meta.filename,
    sizeBytes: Number(created.size) || blob.size,
    modifiedTime: created.modifiedTime || new Date().toISOString(),
    serverId: props.serverId || meta.serverId,
    serverName: props.serverName || meta.serverName,
    engine: meta.engine,
    version: props.version || meta.version,
    webViewLink: created.webViewLink,
  };
}

export async function downloadDriveBackupBlob(
  accessToken: string,
  fileId: string
): Promise<Blob> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (res.status === 401) {
    clearDriveAccessToken();
    throw new Error('Phiên kết nối Google Drive đã hết hạn. Vui lòng kết nối lại Google Drive.');
  }
  if (!res.ok) {
    throw new Error(`Không thể tải bản sao lưu từ Google Drive (HTTP ${res.status}).`);
  }
  return res.blob();
}

export async function deleteDriveBackup(accessToken: string, fileId: string): Promise<void> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await handleDriveResponse<Record<string, never>>(res);
}
