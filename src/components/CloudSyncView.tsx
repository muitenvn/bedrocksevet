import React, { useEffect, useState } from 'react';
import type { User } from '../lib/firebase';
import {
  Cloud,
  CloudUpload,
  LogIn,
  LogOut,
  Play,
  Plus,
  Trash2,
  Terminal,
  History,
  Server,
} from 'lucide-react';
import type { ServerSummary } from '../../server/types';
import { api } from '../lib/api';
import {
  createCommandMacro,
  deleteCommandMacro,
  deleteServerCloudProfile,
  logCloudActivity,
  saveServerCloudProfile,
  signInWithGoogle,
  signOutFirebase,
  subscribeActivityLogs,
  subscribeCommandMacros,
  subscribeServerCloudProfiles,
  type ActivityLog,
  type CommandMacro,
  type ServerCloudProfile,
} from '../lib/firebase';

interface CloudSyncViewProps {
  firebaseUser: User | null;
  activeServer: ServerSummary | null;
  onServerCreated: (server: ServerSummary) => void;
  onSendCommand: (cmd: string) => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const MACRO_PRESETS = [
  {
    name: 'Phát bộ đồ khởi đầu',
    category: 'items' as const,
    description: 'Tặng công cụ sắt, thức ăn và đuốc cho toàn bộ người chơi.',
    commands: [
      'say Dang phat bo do khoi dau cho moi nguoi!',
      'give @a iron_pickaxe 1',
      'give @a iron_sword 1',
      'give @a cooked_beef 16',
      'give @a torch 32',
    ],
  },
  {
    name: 'Dọn lag + Trời quang ban ngày',
    category: 'world' as const,
    description: 'Xóa vật phẩm rơi đất, chỉnh ban ngày và tắt mưa.',
    commands: [
      'say Don dep vat pham roi dat de giam lag...',
      'kill @e[type=item]',
      'time set day',
      'weather clear',
    ],
  },
  {
    name: 'Chuẩn bị đấu PvP công bằng',
    category: 'players' as const,
    description: 'Bật PvP, hồi máu đầy, xóa hiệu ứng cũ và thông báo bắt đầu.',
    commands: [
      'gamerule pvp true',
      'effect @a clear',
      'effect @a instant_health 1 10',
      'title @a title Tran dau PvP bat dau!',
    ],
  },
];

export function CloudSyncView({
  firebaseUser,
  activeServer,
  onServerCreated,
  onSendCommand,
  onNotify,
}: CloudSyncViewProps) {
  const [profiles, setProfiles] = useState<ServerCloudProfile[]>([]);
  const [macros, setMacros] = useState<CommandMacro[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);

  const [notes, setNotes] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Macro creation form
  const [macroName, setMacroName] = useState('');
  const [macroCategory, setMacroCategory] = useState<CommandMacro['category']>('world');
  const [macroDesc, setMacroDesc] = useState('');
  const [macroCmdText, setMacroCmdText] = useState('time set day\nweather clear');
  const [savingMacro, setSavingMacro] = useState(false);
  const [runningMacroId, setRunningMacroId] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseUser) {
      setProfiles([]);
      setMacros([]);
      setActivityLogs([]);
      return;
    }

    const unsubProfiles = subscribeServerCloudProfiles(
      firebaseUser.uid,
      setProfiles,
      (err) => onNotify(`Lỗi đồng bộ cấu hình Firebase: ${err.message}`, 'error')
    );
    const unsubMacros = subscribeCommandMacros(
      firebaseUser.uid,
      setMacros,
      (err) => onNotify(`Lỗi đồng bộ Macro Firebase: ${err.message}`, 'error')
    );
    const unsubLogs = subscribeActivityLogs(
      firebaseUser.uid,
      setActivityLogs,
      (err) => onNotify(`Lỗi đồng bộ nhật ký Firebase: ${err.message}`, 'error')
    );

    return () => {
      unsubProfiles();
      unsubMacros();
      unsubLogs();
    };
  }, [firebaseUser, onNotify]);

  const handleGoogleSignIn = async () => {
    try {
      await signInWithGoogle();
      onNotify('Đã kết nối tài khoản Google với Firebase Firestore.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đăng nhập Google thất bại.', 'error');
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase();
    onNotify('Đã ngắt kết nối tài khoản đám mây Firebase.', 'success');
  };

  const handleSaveActiveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeServer) return;
    setSavingProfile(true);
    try {
      const propsRes = await api.getProperties(activeServer.id).catch(() => ({ properties: {} as Record<string, string> }));
      await saveServerCloudProfile({
        serverId: activeServer.id,
        name: activeServer.name,
        channel: activeServer.channel,
        gamemode: (['survival', 'creative', 'adventure'].includes(activeServer.gamemode)
          ? activeServer.gamemode
          : 'survival') as 'survival' | 'creative' | 'adventure',
        difficulty: (['peaceful', 'easy', 'normal', 'hard'].includes(activeServer.difficulty)
          ? activeServer.difficulty
          : 'normal') as 'peaceful' | 'easy' | 'normal' | 'hard',
        maxPlayers: activeServer.maxPlayers,
        allowCheats: propsRes.properties['allow-cheats'] !== 'false',
        levelSeed: propsRes.properties['level-seed'] || '',
        port: activeServer.port,
        notes,
      });
      await logCloudActivity(
        activeServer.id,
        'cloud_save',
        `Đã lưu cấu hình máy chủ "${activeServer.name}" lên Firebase`
      );
      setNotes('');
      onNotify(`Đã lưu cấu hình "${activeServer.name}" lên Firebase Firestore.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu lên Firebase thất bại.', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleRestoreProfile = async (profile: ServerCloudProfile) => {
    setRestoringId(profile.id);
    try {
      const uniqueId = `${profile.serverId.slice(0, 22)}-${Date.now().toString().slice(-4)}`;
      const res = await api.createServer({
        id: uniqueId,
        name: profile.name,
        engine: 'bedrock',
        channel: profile.channel,
        gamemode: profile.gamemode,
        difficulty: profile.difficulty,
        maxPlayers: profile.maxPlayers,
        allowCheats: profile.allowCheats,
        levelSeed: profile.levelSeed,
        port: profile.port,
      });
      onServerCreated(res.server);
      await logCloudActivity(
        res.server.id,
        'cloud_restore',
        `Tạo lại máy chủ "${profile.name}" từ bản lưu Firebase`
      );
      onNotify(`Đang cài đặt lại máy chủ "${profile.name}" từ bản lưu đám mây...`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Khôi phục máy chủ thất bại.', 'error');
    } finally {
      setRestoringId(null);
    }
  };

  const handleCreateMacro = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = macroCmdText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      onNotify('Hãy nhập ít nhất 1 lệnh Bedrock (mỗi dòng 1 lệnh).', 'error');
      return;
    }
    setSavingMacro(true);
    try {
      await createCommandMacro({
        name: macroName.trim(),
        category: macroCategory,
        description: macroDesc.trim(),
        commands: lines,
      });
      setMacroName('');
      setMacroDesc('');
      setMacroCmdText('');
      onNotify('Đã lưu Macro lệnh lên Firebase Firestore.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu Macro thất bại.', 'error');
    } finally {
      setSavingMacro(false);
    }
  };

  const handleRunMacro = async (macro: CommandMacro) => {
    if (!activeServer || (activeServer.status !== 'running' && activeServer.status !== 'starting')) {
      onNotify('Hãy khởi động máy chủ trước khi chạy Macro lệnh.', 'error');
      return;
    }
    setRunningMacroId(macro.id);
    try {
      for (const cmd of macro.commands) {
        await onSendCommand(cmd);
      }
      await logCloudActivity(
        activeServer.id,
        'run_macro',
        `Chạy macro "${macro.name}" (${macro.commands.length} lệnh)`
      );
      onNotify(`Đã chạy xong macro "${macro.name}" (${macro.commands.length} lệnh).`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Chạy Macro thất bại.', 'error');
    } finally {
      setRunningMacroId(null);
    }
  };

  if (!firebaseUser) {
    return (
      <div className="max-w-xl mx-auto my-8 bg-[#121821] border border-white/[0.08] rounded-xl p-8 text-center">
        <div className="w-12 h-12 rounded-xl bg-emerald-600/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto mb-4">
          <Cloud className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-semibold text-white">Đồng bộ đám mây với Firebase</h2>
        <p className="mt-2 text-sm text-slate-400 leading-relaxed">
          Đăng nhập tài khoản Google để lưu cấu hình máy chủ Bedrock, bộ Macro lệnh nhiều bước và lịch sử thao tác lên Firebase Firestore — giúp bạn khôi phục cấu hình ngay cả khi máy chủ web khởi động lại.
        </p>
        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          className="mt-6 h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-medium text-white inline-flex items-center gap-2 transition-colors"
        >
          <LogIn className="w-4 h-4" />
          <span>Đăng nhập bằng Google</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Signed-in Firebase Account Bar */}
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Cloud className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">
              Đã kết nối Firebase · {firebaseUser.displayName || firebaseUser.email}
            </div>
            <div className="text-xs text-slate-400 truncate">
              {firebaseUser.email} · Dữ liệu cấu hình và Macro được lưu riêng tư theo tài khoản của bạn.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          className="h-9 px-3.5 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-300 inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Đăng xuất Google</span>
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* Saved Server Cloud Profiles */}
        <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center gap-2">
            <Server className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">
              Hồ sơ máy chủ trên Firebase ({profiles.length})
            </h3>
          </div>

          {activeServer && (
            <form onSubmit={handleSaveActiveServer} className="p-4 border-b border-white/[0.06] space-y-2.5">
              <div className="text-xs text-slate-300">
                Lưu máy chủ hiện tại <strong className="text-white">{activeServer.name}</strong> ({activeServer.gamemode}, {activeServer.difficulty}, UDP {activeServer.port}) lên Firebase:
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ghi chú (ví dụ: Địa chỉ playit.gg hoặc mô tả thế giới)..."
                  className="flex-1 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>{savingProfile ? 'Đang lưu...' : 'Lưu lên đám mây'}</span>
                </button>
              </div>
            </form>
          )}

          {profiles.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Chưa có hồ sơ máy chủ nào lưu trên Firebase.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {profiles.map((p) => (
                <div
                  key={p.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{p.name}</div>
                    <div className="text-xs font-mono text-slate-400 mt-0.5">
                      {p.channel} · {p.gamemode} · {p.difficulty} · {p.maxPlayers} người · UDP {p.port}
                    </div>
                    {p.notes && (
                      <div className="text-xs text-slate-400 mt-1 break-words">{p.notes}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={restoringId === p.id}
                      onClick={() => void handleRestoreProfile(p)}
                      className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
                    >
                      {restoringId === p.id ? 'Đang tạo...' : 'Tạo lại máy chủ'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void deleteServerCloudProfile(p.id).then(() =>
                          onNotify('Đã xóa hồ sơ khỏi Firebase.', 'success')
                        )
                      }
                      aria-label="Xóa hồ sơ"
                      className="h-8 w-8 rounded-lg hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Cloud Command Macros */}
        <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">
              Macro lệnh nhiều bước ({macros.length})
            </h3>
          </div>

          <form onSubmit={handleCreateMacro} className="p-4 border-b border-white/[0.06] space-y-3">
            <div className="flex flex-wrap gap-1.5">
              <span className="text-[11px] text-slate-500 self-center mr-1">Mẫu nhanh:</span>
              {MACRO_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    setMacroName(preset.name);
                    setMacroCategory(preset.category);
                    setMacroDesc(preset.description);
                    setMacroCmdText(preset.commands.join('\n'));
                  }}
                  className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-slate-300 transition-colors"
                >
                  {preset.name}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                required
                maxLength={64}
                value={macroName}
                onChange={(e) => setMacroName(e.target.value)}
                placeholder="Tên Macro (ví dụ: Sự kiện phát thưởng)"
                className="sm:col-span-8 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              <select
                value={macroCategory}
                onChange={(e) => setMacroCategory(e.target.value as CommandMacro['category'])}
                className="sm:col-span-4 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white"
              >
                <option value="world">Thế giới</option>
                <option value="items">Vật phẩm</option>
                <option value="players">Người chơi</option>
                <option value="admin">Quản trị</option>
              </select>
            </div>

            <input
              type="text"
              maxLength={240}
              value={macroDesc}
              onChange={(e) => setMacroDesc(e.target.value)}
              placeholder="Mô tả ngắn (tùy chọn)"
              className="w-full h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
            />

            <textarea
              rows={3}
              required
              value={macroCmdText}
              onChange={(e) => setMacroCmdText(e.target.value)}
              placeholder={'Mỗi dòng 1 lệnh Bedrock (tối đa 20 lệnh), ví dụ:\nsay Bat dau su kien!\ngive @a diamond 5'}
              className="w-full p-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
            />

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingMacro}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingMacro ? 'Đang lưu...' : 'Lưu Macro lên Firebase'}</span>
              </button>
            </div>
          </form>

          {macros.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Chưa có Macro nào. Chọn một mẫu nhanh phía trên hoặc tự tạo chuỗi lệnh yêu thích.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {macros.map((m) => (
                <div key={m.id} className="px-5 py-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">{m.name}</div>
                      {m.description && (
                        <div className="text-xs text-slate-400 truncate">{m.description}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={runningMacroId === m.id}
                        onClick={() => void handleRunMacro(m)}
                        className="h-8 px-3 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 text-xs font-medium text-emerald-300 flex items-center gap-1"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Chạy ({m.commands.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void deleteCommandMacro(m.id).then(() =>
                            onNotify('Đã xóa Macro khỏi Firebase.', 'success')
                          )
                        }
                        aria-label="Xóa Macro"
                        className="h-8 w-8 rounded-lg hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#080B0F] font-mono text-[11px] text-slate-400 space-y-0.5">
                    {m.commands.map((c, idx) => (
                      <div key={idx} className="truncate">
                        /{c}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Activity Logs */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center gap-2">
          <History className="w-4 h-4 text-slate-400" />
          <h3 className="text-sm font-semibold text-white">
            Lịch sử thao tác lưu trên Firebase ({activityLogs.length})
          </h3>
        </div>
        {activityLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Chưa có lịch sử nào được ghi nhận.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {activityLogs.map((log) => (
              <div
                key={log.id}
                className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
              >
                <div className="text-slate-200">
                  <span className="font-mono text-emerald-400 mr-2">{log.serverId}</span>
                  <span>{log.summary}</span>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                  {log.createdAt?.toDate
                    ? log.createdAt.toDate().toLocaleString('vi-VN', { hour12: false })
                    : 'Vừa xong'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
