import React, { useCallback, useEffect, useState } from 'react';
import { Users, ShieldCheck, UserPlus, Trash2, Save, UserX, Crown } from 'lucide-react';
import type {
  AllowlistEntry,
  OnlinePlayer,
  PermissionEntry,
  ServerSummary,
} from '../../server/types';
import { api } from '../lib/api';

interface PlayersViewProps {
  server: ServerSummary;
  onSendCommand: (cmd: string) => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function PlayersView({ server, onSendCommand, onNotify }: PlayersViewProps) {
  const [allowlist, setAllowlist] = useState<AllowlistEntry[]>([]);
  const [permissions, setPermissions] = useState<PermissionEntry[]>([]);
  const [onlinePlayers, setOnlinePlayers] = useState<OnlinePlayer[]>(server.onlinePlayers);
  const [loading, setLoading] = useState(true);

  const [newAllowName, setNewAllowName] = useState('');
  const [newAllowXuid, setNewAllowXuid] = useState('');
  const [newAllowBypass, setNewAllowBypass] = useState(false);

  const [newPermXuid, setNewPermXuid] = useState('');
  const [newPermLevel, setNewPermLevel] = useState<PermissionEntry['permission']>('operator');

  const isRunning = server.status === 'running' || server.status === 'starting';

  const loadPlayers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getPlayers(server.id);
      setAllowlist(res.allowlist);
      setPermissions(res.permissions);
      setOnlinePlayers(res.onlinePlayers);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể tải danh sách người chơi.', 'error');
    } finally {
      setLoading(false);
    }
  }, [server.id, onNotify]);

  useEffect(() => {
    void loadPlayers();
  }, [loadPlayers]);

  useEffect(() => {
    setOnlinePlayers(server.onlinePlayers);
  }, [server.onlinePlayers]);

  const handleAddAllowlist = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newAllowName.trim();
    if (!name) return;
    const next: AllowlistEntry[] = [
      ...allowlist.filter((item) => item.name.toLowerCase() !== name.toLowerCase()),
      {
        name,
        xuid: newAllowXuid.trim() || undefined,
        ignoresPlayerLimit: newAllowBypass,
      },
    ];
    try {
      const res = await api.saveAllowlist(server.id, next);
      setAllowlist(res.allowlist);
      setNewAllowName('');
      setNewAllowXuid('');
      setNewAllowBypass(false);
      onNotify(`Đã thêm "${name}" vào Allowlist.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu Allowlist thất bại.', 'error');
    }
  };

  const handleRemoveAllowlist = async (name: string) => {
    const next = allowlist.filter((item) => item.name !== name);
    try {
      const res = await api.saveAllowlist(server.id, next);
      setAllowlist(res.allowlist);
      onNotify(`Đã xóa "${name}" khỏi Allowlist.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa thất bại.', 'error');
    }
  };

  const handleAddPermission = async (e: React.FormEvent) => {
    e.preventDefault();
    const xuid = newPermXuid.trim();
    if (!xuid) return;
    const next: PermissionEntry[] = [
      ...permissions.filter((p) => p.xuid !== xuid),
      { xuid, permission: newPermLevel },
    ];
    try {
      const res = await api.savePermissions(server.id, next);
      setPermissions(res.permissions);
      setNewPermXuid('');
      onNotify(`Đã cập nhật quyền ${newPermLevel} cho XUID ${xuid}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu quyền thất bại.', 'error');
    }
  };

  const handleRemovePermission = async (xuid: string) => {
    const next = permissions.filter((p) => p.xuid !== xuid);
    try {
      const res = await api.savePermissions(server.id, next);
      setPermissions(res.permissions);
      onNotify(`Đã gỡ phân quyền của XUID ${xuid}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa quyền thất bại.', 'error');
    }
  };

  const quickAction = async (cmd: string, label: string) => {
    try {
      await onSendCommand(cmd);
      onNotify(`Đã thực thi: ${label}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Thực thi thất bại.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Online Players */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">
              Người chơi đang trực tuyến ({onlinePlayers.length} / {server.maxPlayers})
            </h2>
          </div>
          {isRunning && (
            <button
              type="button"
              onClick={() => void quickAction('list', 'Kiểm tra danh sách người chơi')}
              className="h-8 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-300"
            >
              Chạy lệnh /list
            </button>
          )}
        </div>

        {onlinePlayers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {isRunning
              ? 'Hiện chưa có người chơi nào kết nối vào máy chủ.'
              : 'Máy chủ đang tắt. Danh sách người chơi trực tuyến sẽ hiển thị khi máy chủ chạy.'}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {onlinePlayers.map((p) => (
              <div
                key={p.xuid || p.name}
                className="px-5 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div>
                  <div className="text-sm font-medium text-white">{p.name}</div>
                  <div className="text-xs font-mono text-slate-400">
                    XUID: {p.xuid} · Vào lúc{' '}
                    {new Date(p.connectedAt).toLocaleTimeString('vi-VN', { hour12: false })}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() => void quickAction(`op "${p.name}"`, `Cấp OP cho ${p.name}`)}
                    className="h-8 px-2.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 text-xs text-emerald-300 flex items-center gap-1"
                  >
                    <Crown className="w-3.5 h-3.5" />
                    <span>Cấp OP</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() => void quickAction(`deop "${p.name}"`, `Gỡ OP của ${p.name}`)}
                    className="h-8 px-2.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-300"
                  >
                    Gỡ OP
                  </button>
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() =>
                      void quickAction(`gamemode creative "${p.name}"`, `Chuyển ${p.name} sang Sáng tạo`)
                    }
                    className="h-8 px-2.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-300"
                  >
                    Sáng tạo
                  </button>
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() =>
                      void quickAction(`gamemode survival "${p.name}"`, `Chuyển ${p.name} sang Sinh tồn`)
                    }
                    className="h-8 px-2.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-xs text-slate-300"
                  >
                    Sinh tồn
                  </button>
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() => void quickAction(`kick "${p.name}"`, `Đuổi ${p.name}`)}
                    className="h-8 px-2.5 rounded-md bg-red-500/15 hover:bg-red-500/30 text-xs text-red-300 flex items-center gap-1"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>Kick</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Allowlist */}
        <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08]">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-slate-400" />
              <h3 className="text-sm font-semibold text-white">Danh sách cho phép (allowlist.json)</h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Bật tùy chọn allow-list trong mục Cấu hình để chỉ cho phép các Gamertag dưới đây vào server.
            </p>
          </div>

          <form onSubmit={handleAddAllowlist} className="p-4 border-b border-white/[0.06] space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={newAllowName}
                onChange={(e) => setNewAllowName(e.target.value)}
                placeholder="Xbox Gamertag (ví dụ: SteveVN)"
                className="h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              <input
                type="text"
                value={newAllowXuid}
                onChange={(e) => setNewAllowXuid(e.target.value)}
                placeholder="XUID (tùy chọn)"
                className="h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newAllowBypass}
                  onChange={(e) => setNewAllowBypass(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Bỏ qua giới hạn người chơi tối đa</span>
              </label>
              <button
                type="submit"
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Thêm người chơi</span>
              </button>
            </div>
          </form>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-500">Đang tải...</div>
          ) : allowlist.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Chưa có ai trong allowlist.json.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {allowlist.map((entry) => (
                <div
                  key={entry.name}
                  className="px-5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white truncate">{entry.name}</div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {entry.xuid ? `XUID ${entry.xuid}` : 'Chưa gán XUID'}
                      {entry.ignoresPlayerLimit ? ' · Vào khi đầy phòng' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveAllowlist(entry.name)}
                    aria-label={`Xóa ${entry.name}`}
                    className="h-8 w-8 rounded-md hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Permissions */}
        <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-slate-400" />
              <h3 className="text-sm font-semibold text-white">Phân quyền cố định (permissions.json)</h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Gán quyền Operator / Member / Visitor cố định theo mã XUID của người chơi.
            </p>
          </div>

          <form onSubmit={handleAddPermission} className="p-4 border-b border-white/[0.06] space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <input
                type="text"
                required
                value={newPermXuid}
                onChange={(e) => setNewPermXuid(e.target.value)}
                placeholder="Nhập XUID (ví dụ: 2535412345678901)"
                className="sm:col-span-7 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              <select
                value={newPermLevel}
                onChange={(e) =>
                  setNewPermLevel(e.target.value as PermissionEntry['permission'])
                }
                className="sm:col-span-5 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="operator">Quản trị (operator)</option>
                <option value="member">Thành viên (member)</option>
                <option value="visitor">Khách (visitor)</option>
              </select>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Lưu phân quyền</span>
              </button>
            </div>
          </form>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-500">Đang tải...</div>
          ) : permissions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Chưa có phân quyền tùy chỉnh nào trong permissions.json.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {permissions.map((p) => (
                <div key={p.xuid} className="px-5 py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-mono text-xs text-white">{p.xuid}</div>
                    <div className="text-[11px] text-slate-400">
                      Quyền:{' '}
                      <span
                        className={
                          p.permission === 'operator'
                            ? 'text-emerald-400 font-medium'
                            : 'text-slate-300'
                        }
                      >
                        {p.permission}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemovePermission(p.xuid)}
                    aria-label={`Xóa quyền ${p.xuid}`}
                    className="h-8 w-8 rounded-md hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
