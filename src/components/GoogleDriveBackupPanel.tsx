import React, { useCallback, useEffect, useState } from 'react';
import {
  CloudUpload,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Trash2,
  FolderPlus,
  ExternalLink,
  AlertTriangle,
  Unlink,
} from 'lucide-react';
import type { ServerEngine, ServerSummary } from '../../server/types';
import { api } from '../lib/api';
import {
  auth,
  clearDriveAccessToken,
  connectGoogleDrive,
  getDriveAccessToken,
  subscribeDriveTokenChanges,
} from '../lib/firebase';
import {
  deleteDriveBackup,
  downloadDriveBackupBlob,
  listDriveBackups,
  uploadBackupToDrive,
  type DriveBackupItem,
} from '../lib/googleDrive';

interface GoogleDriveBackupPanelProps {
  activeServer: ServerSummary | null;
  onServerImported: (server: ServerSummary) => void;
  onLocalBackupsChanged?: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  compact?: boolean;
}

const ENGINE_LABELS: Record<ServerEngine, string> = {
  bedrock: 'Bedrock',
  java: 'Java',
  'java-bedrock': 'Java + Bedrock',
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function GoogleDriveBackupPanel({
  activeServer,
  onServerImported,
  onLocalBackupsChanged,
  onNotify,
  compact = false,
}: GoogleDriveBackupPanelProps) {
  const [connected, setConnected] = useState(() => Boolean(getDriveAccessToken()));
  const [connecting, setConnecting] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveBackupItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [busyActionLabel, setBusyActionLabel] = useState('');

  // Mandatory explicit confirmation modal state for destructive/mutating Drive operations
  const [pendingDelete, setPendingDelete] = useState<DriveBackupItem | null>(null);
  const [pendingOverwrite, setPendingOverwrite] = useState<DriveBackupItem | null>(null);

  useEffect(() => {
    return subscribeDriveTokenChanges((isConn) => {
      setConnected(isConn);
      if (!isConn) {
        setDriveFiles([]);
      }
    });
  }, []);

  const loadDriveList = useCallback(async () => {
    const token = getDriveAccessToken();
    if (!token) {
      setConnected(false);
      return;
    }
    setLoadingList(true);
    try {
      const items = await listDriveBackups(token);
      setDriveFiles(items);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Không thể tải danh sách sao lưu trên Google Drive.',
        'error'
      );
      if (!getDriveAccessToken()) setConnected(false);
    } finally {
      setLoadingList(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (connected) {
      void loadDriveList();
    }
  }, [connected, loadDriveList]);

  const handleConnectDrive = async () => {
    setConnecting(true);
    try {
      await connectGoogleDrive();
      setConnected(true);
      onNotify('Đã kết nối Google Drive thành công!', 'success');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        onNotify('Bạn đã đóng cửa sổ kết nối Google Drive.', 'error');
      } else if (code === 'auth/popup-blocked') {
        onNotify(
          'Trình duyệt đang chặn cửa sổ bật lên. Hãy cho phép popup cho trang này rồi bấm lại.',
          'error'
        );
      } else {
        onNotify(
          err instanceof Error ? err.message : 'Kết nối Google Drive thất bại.',
          'error'
        );
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnectDrive = () => {
    clearDriveAccessToken();
    setConnected(false);
    setDriveFiles([]);
    onNotify('Đã ngắt kết nối Google Drive trên phiên trình duyệt này.', 'success');
  };

  const handleSaveCurrentServerToDrive = async () => {
    if (!activeServer) return;
    let token = getDriveAccessToken();
    if (!token) {
      onNotify('Vui lòng kết nối Google Drive trước khi lưu.', 'error');
      return;
    }

    setUploading(true);
    try {
      const created = await api.createBackup(activeServer.id, 'drive');
      onLocalBackupsChanged?.();
      const blob = await api.downloadBackupBlob(activeServer.id, created.backup.filename);
      token = getDriveAccessToken();
      if (!token) {
        throw new Error('Phiên Google Drive đã hết hạn. Vui lòng kết nối lại.');
      }

      const driveFileName = `bedrockforge-${activeServer.id}-${new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19)}.zip`;

      const uploaded = await uploadBackupToDrive(token, blob, {
        filename: driveFileName,
        serverId: activeServer.id,
        serverName: activeServer.name,
        engine: activeServer.engine,
        version: activeServer.version,
      });

      setDriveFiles((prev) => [uploaded, ...prev.filter((f) => f.id !== uploaded.id)]);
      onNotify(
        `Đã lưu "${activeServer.name}" (${formatSize(uploaded.sizeBytes)}) lên thư mục BedrockForge Backups trên Google Drive!`,
        'success'
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Lưu máy chủ lên Google Drive thất bại.',
        'error'
      );
      if (!getDriveAccessToken()) setConnected(false);
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmOverwriteServer = async () => {
    if (!pendingOverwrite || !activeServer) return;
    const item = pendingOverwrite;
    setPendingOverwrite(null);

    const token = getDriveAccessToken();
    if (!token) {
      setConnected(false);
      onNotify('Phiên Google Drive đã hết hạn. Vui lòng kết nối lại.', 'error');
      return;
    }

    setBusyFileId(item.id);
    setBusyActionLabel('Đang tải từ Drive và ghi đè thế giới...');
    try {
      const blob = await downloadDriveBackupBlob(token, item.id);
      await api.restoreBackupFromBlob(activeServer.id, blob, item.name);
      onNotify(
        `Đã khôi phục thế giới từ Google Drive ("${item.name}") vào máy chủ "${activeServer.name}".`,
        'success'
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Khôi phục từ Google Drive thất bại.',
        'error'
      );
    } finally {
      setBusyFileId(null);
      setBusyActionLabel('');
    }
  };

  const handleImportAsServer = async (item: DriveBackupItem) => {
    const token = getDriveAccessToken();
    if (!token) {
      setConnected(false);
      onNotify('Phiên Google Drive đã hết hạn. Vui lòng kết nối lại.', 'error');
      return;
    }

    setBusyFileId(item.id);
    setBusyActionLabel('Đang tải từ Drive và dựng lại máy chủ...');
    try {
      const blob = await downloadDriveBackupBlob(token, item.id);
      const res = await api.importServerFromBackupBlob(blob, item.name, {
        serverId: item.serverId,
        serverName: item.serverName,
        engine: item.engine,
      });
      onNotify(
        `Đã khôi phục máy chủ "${res.server.name}" từ Google Drive! Lõi máy chủ đang tự động cài đặt để sẵn sàng chạy.`,
        'success'
      );
      onServerImported(res.server);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Tạo lại máy chủ từ Google Drive thất bại.',
        'error'
      );
    } finally {
      setBusyFileId(null);
      setBusyActionLabel('');
    }
  };

  const handleConfirmDeleteFromDrive = async () => {
    if (!pendingDelete) return;
    const item = pendingDelete;
    setPendingDelete(null);

    const token = getDriveAccessToken();
    if (!token) {
      setConnected(false);
      onNotify('Phiên Google Drive đã hết hạn. Vui lòng kết nối lại.', 'error');
      return;
    }

    setBusyFileId(item.id);
    setBusyActionLabel('Đang xóa khỏi Google Drive...');
    try {
      await deleteDriveBackup(token, item.id);
      setDriveFiles((prev) => prev.filter((f) => f.id !== item.id));
      onNotify(`Đã xóa vĩnh viễn "${item.name}" khỏi Google Drive.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa tệp trên Google Drive thất bại.', 'error');
    } finally {
      setBusyFileId(null);
      setBusyActionLabel('');
    }
  };

  const driveAccountEmail = auth.currentUser?.email || '';

  return (
    <section className="bg-[#121821] border border-emerald-500/25 rounded-xl overflow-hidden text-left">
      <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">
              Lưu &amp; Khôi phục trên Google Drive
            </h2>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Lưu thế giới Minecraft, cấu hình và addon vào thư mục{' '}
            <span className="font-mono text-slate-300">BedrockForge Backups</span> trên Google Drive
            của bạn — đổi phiên hoặc đặt lại máy chủ web vẫn lấy lại được trong 1 bấm.
          </p>
        </div>

        {connected && (
          <div className="flex items-center gap-2">
            {driveAccountEmail && (
              <span className="text-[11px] text-slate-400 hidden sm:inline truncate max-w-[180px]">
                {driveAccountEmail}
              </span>
            )}
            <button
              type="button"
              onClick={() => void loadDriveList()}
              disabled={loadingList}
              title="Làm mới danh sách trên Google Drive"
              className="h-8 px-2.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-300 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>
            <button
              type="button"
              onClick={handleDisconnectDrive}
              title="Ngắt kết nối Google Drive"
              className="h-8 px-2.5 rounded-lg border border-white/[0.1] hover:bg-red-500/15 hover:text-red-300 text-xs text-slate-400 flex items-center gap-1"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Ngắt</span>
            </button>
          </div>
        )}
      </div>

      {!connected ? (
        <div className={compact ? 'p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4' : 'p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4'}>
          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-200">
              Kết nối Google Drive để lưu giữ thế giới lâu dài
            </div>
            <p className="text-xs text-slate-400 leading-relaxed max-w-xl">
              Ứng dụng chỉ xin quyền truy cập riêng các tệp sao lưu do chính BedrockForge tạo ra
              trong thư mục <span className="font-mono text-slate-300">BedrockForge Backups</span>,
              không đọc các tệp cá nhân khác trên Drive của bạn.
            </p>
          </div>

          <button
            type="button"
            disabled={connecting}
            onClick={() => void handleConnectDrive()}
            className="h-10 px-4 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-60 text-[#1F1F1F] font-medium text-xs flex items-center justify-center gap-2.5 shadow-sm border border-slate-300 shrink-0 transition-colors"
          >
            <svg viewBox="0 0 48 48" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill="#FBBC05"
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
            <span>{connecting ? 'Đang kết nối...' : 'Sign in with Google · Kết nối Drive'}</span>
          </button>
        </div>
      ) : (
        <div>
          {activeServer && (
            <div className="px-5 py-3.5 border-b border-white/[0.06] bg-emerald-500/[0.05] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-white">
                  Lưu máy chủ hiện tại: <span className="text-emerald-300">{activeServer.name}</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Tự động nén toàn bộ thế giới, cấu hình, addon rồi đẩy thẳng lên Google Drive.
                </div>
              </div>
              <button
                type="button"
                disabled={uploading || Boolean(busyFileId)}
                onClick={() => void handleSaveCurrentServerToDrive()}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-2 shrink-0"
              >
                <CloudUpload className="w-4 h-4" />
                <span>{uploading ? 'Đang nén & tải lên Drive...' : 'Lưu lên Google Drive ngay'}</span>
              </button>
            </div>
          )}

          {loadingList ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Đang đọc danh sách bản sao lưu trên Google Drive...
            </div>
          ) : driveFiles.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Chưa có bản sao lưu nào trong thư mục <span className="font-mono text-slate-400">BedrockForge Backups</span> trên Google Drive của bạn.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {driveFiles.map((item) => {
                const isBusy = busyFileId === item.id;
                return (
                  <div
                    key={item.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-white truncate">
                          {item.serverName}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-slate-300">
                          {ENGINE_LABELS[item.engine]}
                        </span>
                        {item.webViewLink && (
                          <a
                            href={item.webViewLink}
                            target="_blank"
                            rel="noreferrer"
                            title="Mở trên Google Drive"
                            className="text-slate-400 hover:text-emerald-300"
                          >
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                        {item.name} · {formatSize(item.sizeBytes)} ·{' '}
                        {new Date(item.modifiedTime).toLocaleString('vi-VN', { hour12: false })}
                      </div>
                      {isBusy && (
                        <div className="text-[11px] text-emerald-300 mt-1">{busyActionLabel}</div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      <button
                        type="button"
                        disabled={Boolean(busyFileId) || uploading}
                        onClick={() => void handleImportAsServer(item)}
                        className="h-8 px-2.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 disabled:opacity-50 text-emerald-300 text-xs font-medium flex items-center gap-1.5"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>Tạo lại máy chủ</span>
                      </button>

                      {activeServer && (
                        <button
                          type="button"
                          disabled={Boolean(busyFileId) || uploading}
                          onClick={() => setPendingOverwrite(item)}
                          title={`Ghi đè thế giới vào "${activeServer.name}"`}
                          className="h-8 px-2.5 rounded-lg border border-amber-500/30 hover:bg-amber-500/15 disabled:opacity-50 text-amber-300 text-xs flex items-center gap-1"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Nạp vào máy này</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={Boolean(busyFileId) || uploading}
                        onClick={() => setPendingDelete(item)}
                        title="Xóa bản sao lưu này khỏi Google Drive"
                        className="h-8 w-8 rounded-lg hover:bg-red-500/15 disabled:opacity-50 text-slate-400 hover:text-red-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Mandatory explicit confirmation dialog before deleting a file from Google Drive */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#121821] border border-red-500/35 rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-500/15 text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">
                  Xác nhận xóa tệp trên Google Drive
                </h3>
                <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                  Bạn có chắc chắn muốn xóa vĩnh viễn bản sao lưu{' '}
                  <strong className="font-mono text-red-300 break-all">{pendingDelete.name}</strong>{' '}
                  ({formatSize(pendingDelete.sizeBytes)}) khỏi Google Drive của bạn không? Hành động
                  này không thể hoàn tác.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="h-9 px-3.5 rounded-lg border border-white/[0.12] hover:bg-white/[0.06] text-xs text-slate-200"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteFromDrive()}
                className="h-9 px-4 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-medium text-white"
              >
                Xác nhận xóa khỏi Drive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory explicit confirmation dialog before overwriting an existing server's world */}
      {pendingOverwrite && activeServer && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#121821] border border-amber-500/35 rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-300 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">
                  Xác nhận ghi đè thế giới từ Google Drive
                </h3>
                <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                  Thao tác này sẽ xóa thế giới hiện tại của máy chủ{' '}
                  <strong className="text-white">{activeServer.name}</strong> và thay thế bằng bản
                  sao lưu{' '}
                  <strong className="font-mono text-amber-300 break-all">
                    {pendingOverwrite.name}
                  </strong>{' '}
                  từ Google Drive. (Hãy đảm bảo máy chủ đã dừng trước khi xác nhận.)
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingOverwrite(null)}
                className="h-9 px-3.5 rounded-lg border border-white/[0.12] hover:bg-white/[0.06] text-xs text-slate-200"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmOverwriteServer()}
                className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs font-medium text-white"
              >
                Xác nhận ghi đè thế giới
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
