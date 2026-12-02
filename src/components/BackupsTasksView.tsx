import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Download,
  RotateCcw,
  Trash2,
  Clock,
  Plus,
  CheckCircle2,
  CircleOff,
} from 'lucide-react';
import type { BackupEntry, ScheduledTask, ServerSummary } from '../../server/types';
import { api } from '../lib/api';
import { GoogleDriveBackupPanel } from './GoogleDriveBackupPanel';

interface BackupsTasksViewProps {
  server: ServerSummary;
  onTasksUpdated: (tasks: ScheduledTask[]) => void;
  onServerImported: (server: ServerSummary) => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupsTasksView({
  server,
  onTasksUpdated,
  onServerImported,
  onNotify,
}: BackupsTasksViewProps) {
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(true);
  const [label, setLabel] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);

  // Scheduled task form
  const [tasks, setTasks] = useState<ScheduledTask[]>(server.tasks);
  const [taskName, setTaskName] = useState('');
  const [taskType, setTaskType] = useState<ScheduledTask['type']>('command');
  const [taskCommand, setTaskCommand] = useState('say Đừng quên lưu đồ và xây dựng vui vẻ!');
  const [taskInterval, setTaskInterval] = useState(30);

  useEffect(() => {
    setTasks(server.tasks);
  }, [server.tasks]);

  const loadBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const res = await api.listBackups(server.id);
      setBackups(res.backups);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải danh sách sao lưu.', 'error');
    } finally {
      setLoadingBackups(false);
    }
  }, [server.id, onNotify]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingBackup(true);
    try {
      const res = await api.createBackup(server.id, label.trim());
      setBackups(res.backups);
      setLabel('');
      onNotify(`Đã tạo bản sao lưu ${res.backup.filename}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tạo sao lưu thất bại.', 'error');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleRestore = async (filename: string) => {
    try {
      await api.restoreBackup(server.id, filename);
      setConfirmRestore(null);
      onNotify(`Đã khôi phục thế giới từ "${filename}".`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Khôi phục thất bại.', 'error');
    }
  };

  const handleDeleteBackup = async (filename: string) => {
    try {
      await api.deleteBackup(server.id, filename);
      setBackups((prev) => prev.filter((b) => b.filename !== filename));
      onNotify(`Đã xóa bản sao lưu ${filename}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa sao lưu thất bại.', 'error');
    }
  };

  const persistTasks = async (next: ScheduledTask[], successMsg: string) => {
    try {
      const res = await api.saveTasks(server.id, next);
      setTasks(res.tasks);
      onTasksUpdated(res.tasks);
      onNotify(successMsg, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu lịch tác vụ thất bại.', 'error');
    }
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const newTask: ScheduledTask = {
      id: `task-${Date.now()}`,
      name: taskName.trim() || (taskType === 'backup' ? 'Sao lưu tự động' : taskType === 'restart' ? 'Khởi động lại định kỳ' : 'Chạy lệnh định kỳ'),
      type: taskType,
      command: taskType === 'command' ? taskCommand.trim() : undefined,
      intervalMinutes: Math.max(1, Math.min(1440, Number(taskInterval) || 30)),
      enabled: true,
      lastRunAt: null,
    };
    await persistTasks([...tasks, newTask], 'Đã thêm tác vụ tự động.');
    setTaskName('');
  };

  const handleToggleTask = async (id: string) => {
    const next = tasks.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t));
    await persistTasks(next, 'Đã cập nhật trạng thái tác vụ.');
  };

  const handleDeleteTask = async (id: string) => {
    const next = tasks.filter((t) => t.id !== id);
    await persistTasks(next, 'Đã xóa tác vụ tự động.');
  };

  return (
    <div className="space-y-6">
      <GoogleDriveBackupPanel
        activeServer={server}
        onServerImported={onServerImported}
        onLocalBackupsChanged={() => void loadBackups()}
        onNotify={onNotify}
      />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
      {/* World Backups */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2">
            <Archive className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">Sao lưu & Khôi phục thế giới</h2>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Đóng gói thư mục worlds/, server.properties, allowlist.json và permissions.json thành tệp .zip để tải về máy hoặc khôi phục lại khi cần.
          </p>
        </div>

        <form onSubmit={handleCreateBackup} className="p-4 border-b border-white/[0.06] flex gap-2">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Nhãn gợi nhớ (ví dụ: truoc-khi-cai-addon)..."
            className="flex-1 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            disabled={creatingBackup}
            className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
          >
            {creatingBackup ? 'Đang nén...' : 'Tạo bản sao lưu'}
          </button>
        </form>

        {loadingBackups ? (
          <div className="p-8 text-center text-xs text-slate-500">Đang tải danh sách sao lưu...</div>
        ) : backups.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Chưa có bản sao lưu nào. Nên tạo và tải bản sao lưu về máy trước khi tắt phiên web.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {backups.map((b) => (
              <div
                key={b.filename}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <div className="min-w-0">
                  <div className="font-mono text-xs text-slate-100 truncate">{b.filename}</div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                    {formatSize(b.sizeBytes)} ·{' '}
                    {new Date(b.createdAt).toLocaleString('vi-VN', { hour12: false })}
                  </div>
                </div>
                {confirmRestore === b.filename ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleRestore(b.filename)}
                      className="h-7 px-2.5 rounded bg-amber-600 hover:bg-amber-500 text-xs font-medium text-white"
                    >
                      Xác nhận ghi đè
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRestore(null)}
                      className="h-7 px-2 rounded bg-white/[0.06] text-xs text-slate-300"
                    >
                      Hủy
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title="Tải về máy (.zip)"
                      onClick={() =>
                        void api
                          .downloadBackup(server.id, b.filename)
                          .catch((err) =>
                            onNotify(err instanceof Error ? err.message : 'Tải thất bại.', 'error')
                          )
                      }
                      className="h-8 w-8 rounded-md hover:bg-white/[0.08] text-slate-400 hover:text-white flex items-center justify-center"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Khôi phục thế giới từ bản này"
                      onClick={() => setConfirmRestore(b.filename)}
                      className="h-8 w-8 rounded-md hover:bg-amber-500/15 text-slate-400 hover:text-amber-300 flex items-center justify-center"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Xóa bản sao lưu"
                      onClick={() => void handleDeleteBackup(b.filename)}
                      className="h-8 w-8 rounded-md hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Scheduled Tasks */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-400" />
            <h2 className="text-sm font-semibold text-white">Lịch tác vụ tự động</h2>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Tự động gửi thông báo, dọn vật phẩm rơi đất, sao lưu thế giới hoặc khởi động lại theo chu kỳ.
          </p>
        </div>

        <form onSubmit={handleAddTask} className="p-4 border-b border-white/[0.06] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={taskName}
              onChange={(e) => setTaskName(e.target.value)}
              placeholder="Tên tác vụ (ví dụ: Dọn rác mỗi 15p)"
              className="h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
            />
            <div className="flex gap-2">
              <select
                value={taskType}
                onChange={(e) => setTaskType(e.target.value as ScheduledTask['type'])}
                className="flex-1 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="command">Chạy lệnh console</option>
                <option value="backup">Sao lưu thế giới</option>
                <option value="restart">Khởi động lại</option>
              </select>
              <input
                type="number"
                min={1}
                max={1440}
                value={taskInterval}
                onChange={(e) => setTaskInterval(Number(e.target.value))}
                title="Chu kỳ lặp (phút)"
                className="w-20 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-xs text-white"
              />
            </div>
          </div>

          {taskType === 'command' && (
            <input
              type="text"
              required
              value={taskCommand}
              onChange={(e) => setTaskCommand(e.target.value)}
              placeholder="Lệnh Bedrock (ví dụ: kill @e[type=item] hoặc say Lưu ý...)"
              className="w-full h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          )}

          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Chu kỳ tính theo phút (1–1440 phút).</span>
            <button
              type="submit"
              className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Thêm tác vụ</span>
            </button>
          </div>
        </form>

        {tasks.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Chưa có lịch tác vụ tự động nào.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {tasks.map((t) => (
              <div
                key={t.id}
                className="px-5 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white truncate">{t.name}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Mỗi <span className="font-mono tabular-nums text-slate-200">{t.intervalMinutes} phút</span>
                    {' · '}
                    {t.type === 'command'
                      ? `Lệnh: ${t.command}`
                      : t.type === 'backup'
                      ? 'Sao lưu thế giới'
                      : 'Khởi động lại'}
                  </div>
                  {t.lastRunAt && (
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      Lần chạy cuối: {new Date(t.lastRunAt).toLocaleTimeString('vi-VN', { hour12: false })}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleToggleTask(t.id)}
                    className={`h-8 px-2.5 rounded-md text-xs flex items-center gap-1 transition-colors ${
                      t.enabled
                        ? 'bg-emerald-600/20 text-emerald-300'
                        : 'bg-white/[0.06] text-slate-400'
                    }`}
                  >
                    {t.enabled ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <CircleOff className="w-3.5 h-3.5" />
                    )}
                    <span>{t.enabled ? 'Đang bật' : 'Tạm dừng'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteTask(t.id)}
                    className="h-8 w-8 rounded-md hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
