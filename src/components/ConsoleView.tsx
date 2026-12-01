import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Send,
  Trash2,
  ArrowDownToLine,
  Sun,
  CloudRain,
  Shield,
  Gift,
  Megaphone,
  Terminal,
  RefreshCw,
  Info,
  Skull,
  Copy,
  Check,
  Globe,
  Pencil,
  ExternalLink,
} from 'lucide-react';
import type { ConsoleLine, ServerSummary } from '../../server/types';
import { api } from '../lib/api';

interface ConsoleViewProps {
  server: ServerSummary;
  logs: ConsoleLine[];
  wsConnected: boolean;
  onClearLogs: () => void;
  onSendCommand: (cmd: string) => Promise<void>;
  onServerUpdated: (server: ServerSummary) => void;
  onOpenGitHubTab: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const POPULAR_ITEMS = [
  { id: 'diamond', label: 'Kim cương (diamond)' },
  { id: 'netherite_ingot', label: 'Thỏi Netherite (netherite_ingot)' },
  { id: 'enchanted_golden_apple', label: 'Táo vàng phù phép' },
  { id: 'elytra', label: 'Cánh cứng (elytra)' },
  { id: 'firework_rocket', label: 'Pháo hoa (firework_rocket)' },
  { id: 'totem_of_undying', label: 'Vật tổ bất tử (totem_of_undying)' },
  { id: 'command_block', label: 'Khối lệnh (command_block)' },
  { id: 'netherite_sword', label: 'Kiếm Netherite' },
  { id: 'obsidian', label: 'Hắc diện thạch (obsidian)' },
  { id: 'tnt', label: 'Thuốc nổ TNT (tnt)' },
  { id: 'ender_pearl', label: 'Ngọc Ender (ender_pearl)' },
  { id: 'cooked_beef', label: 'Thịt bò nướng (cooked_beef)' },
];

const POPULAR_EFFECTS = [
  { id: 'speed', label: 'Tốc độ (speed)' },
  { id: 'night_vision', label: 'Nhìn trong đêm (night_vision)' },
  { id: 'regeneration', label: 'Hồi phục (regeneration)' },
  { id: 'strength', label: 'Sức mạnh (strength)' },
  { id: 'resistance', label: 'Kháng sát thương (resistance)' },
  { id: 'fire_resistance', label: 'Chống lửa (fire_resistance)' },
  { id: 'water_breathing', label: 'Thở dưới nước' },
  { id: 'jump_boost', label: 'Nhảy cao (jump_boost)' },
  { id: 'invisibility', label: 'Tàng hình (invisibility)' },
];

const POPULAR_MOBS = [
  { id: 'villager', label: 'Dân làng (villager)' },
  { id: 'iron_golem', label: 'Người sắt (iron_golem)' },
  { id: 'wolf', label: 'Sói (wolf)' },
  { id: 'horse', label: 'Ngựa (horse)' },
  { id: 'creeper', label: 'Creeper' },
  { id: 'warden', label: 'Warden' },
  { id: 'wither', label: 'Wither' },
  { id: 'lightning_bolt', label: 'Tia sét (lightning_bolt)' },
];

const GAMERULES = [
  { key: 'keepinventory', label: 'Giữ vật phẩm khi chết' },
  { key: 'showcoordinates', label: 'Hiển thị tọa độ trên màn hình' },
  { key: 'pvp', label: 'Cho phép người chơi đánh nhau (PvP)' },
  { key: 'mobgriefing', label: 'Quái phá hủy khối (Creeper/Enderman)' },
  { key: 'dodaylightcycle', label: 'Chu kỳ ngày / đêm tự động' },
  { key: 'doweathercycle', label: 'Chu kỳ thời tiết tự động' },
  { key: 'falldamage', label: 'Sát thương khi rơi từ trên cao' },
  { key: 'firedamage', label: 'Sát thương lửa / dung nham' },
  { key: 'tntexplodes', label: 'Cho phép TNT phát nổ' },
  { key: 'naturalregeneration', label: 'Hồi máu tự nhiên khi no' },
  { key: 'doimmediaterespawn', label: 'Hồi sinh ngay lập tức' },
  { key: 'domobspawning', label: 'Sinh sản quái vật tự nhiên' },
];

const COMMAND_SUGGESTIONS = [
  'list',
  'help',
  'say ',
  'time set day',
  'time set night',
  'weather clear',
  'weather rain',
  'gamemode creative @a',
  'gamemode survival @a',
  'gamerule keepinventory true',
  'gamerule showcoordinates true',
  'give @a diamond 64',
  'tp @a 0 100 0',
  'effect @a clear',
  'op ',
  'deop ',
  'kick ',
  'allowlist add ',
  'allowlist list',
  'difficulty normal',
  'xp 100L @a',
  'kill @e[type=item]',
  'reload',
  'save query',
];

function formatUptime(startedAt: string | null, nowMs: number): string {
  if (!startedAt) return 'Chưa chạy';
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  if (h > 0) return `${h}g ${String(m).padStart(2, '0')}p ${String(s).padStart(2, '0')}s`;
  return `${m}p ${String(s).padStart(2, '0')}s`;
}

export function ConsoleView({
  server,
  logs,
  wsConnected,
  onClearLogs,
  onSendCommand,
  onServerUpdated,
  onOpenGitHubTab,
  onNotify,
}: ConsoleViewProps) {
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [autoScroll, setAutoScroll] = useState(true);
  const [cmdTab, setCmdTab] = useState<'world' | 'gamerule' | 'items' | 'admin'>('world');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Connection address copy & custom Playit.gg/VPS editor state
  const [copiedField, setCopiedField] = useState<'ip' | 'port' | 'full' | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);
  const [customHostInput, setCustomHostInput] = useState(server.publicHost || '');
  const [customPortInput, setCustomPortInput] = useState(
    server.publicPort ? String(server.publicPort) : ''
  );
  const [savingAddress, setSavingAddress] = useState(false);

  // Command Builder states
  const [target, setTarget] = useState('@a');
  const [itemId, setItemId] = useState('diamond');
  const [itemCount, setItemCount] = useState(16);
  const [effectId, setEffectId] = useState('speed');
  const [effectSeconds, setEffectSeconds] = useState(120);
  const [effectAmplifier, setEffectAmplifier] = useState(1);
  const [tpDest, setTpDest] = useState('0 100 0');
  const [mobId, setMobId] = useState('villager');
  const [broadcastMsg, setBroadcastMsg] = useState('');
  const [xpAmount, setXpAmount] = useState('30L');
  const [busyUpdate, setBusyUpdate] = useState(false);

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomHostInput(server.publicHost || '');
    setCustomPortInput(server.publicPort ? String(server.publicPort) : '');
    setEditingAddress(false);
  }, [server.id, server.publicHost, server.publicPort]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (autoScroll) {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [logs, autoScroll]);

  const isRunning = server.status === 'running' || server.status === 'starting';

  const filteredSuggestions = useMemo(() => {
    const q = command.trim().toLowerCase();
    if (!q) return [];
    return COMMAND_SUGGESTIONS.filter((c) => c.toLowerCase().includes(q) && c !== q).slice(0, 5);
  }, [command]);

  const runCmd = async (cmdText: string) => {
    const trimmed = cmdText.trim();
    if (!trimmed) return;
    if (!isRunning) {
      onNotify('Hãy khởi động máy chủ trước khi gửi lệnh.', 'error');
      return;
    }
    try {
      await onSendCommand(trimmed);
      setHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 50));
      setHistoryIndex(-1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gửi lệnh thất bại.', 'error');
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = command;
    setCommand('');
    await runCmd(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(next);
      setCommand(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setCommand('');
      } else {
        const next = historyIndex - 1;
        setHistoryIndex(next);
        setCommand(history[next]);
      }
    }
  };

  const handleUpdateBinary = async () => {
    setBusyUpdate(true);
    try {
      await api.updateServer(server.id);
      onNotify('Đang tải và cập nhật bản Bedrock mới nhất từ Mojang...', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cập nhật thất bại.', 'error');
    } finally {
      setBusyUpdate(false);
    }
  };

  const handleForceKill = async () => {
    try {
      await api.killServer(server.id);
      onNotify('Đã gửi tín hiệu buộc dừng máy chủ.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể buộc dừng.', 'error');
    }
  };

  const displayHost =
    server.publicHost.trim() ||
    (typeof window !== 'undefined' ? window.location.hostname : server.localIp || 'localhost');
  const displayPort = server.publicPort ?? server.port;
  const fullAddress = `${displayHost}:${displayPort}`;
  const minecraftDeepLink = `minecraft://?addExternalServer=${encodeURIComponent(
    server.name
  )}|${encodeURIComponent(displayHost)}:${displayPort}`;

  const copyText = async (value: string, field: 'ip' | 'port' | 'full', label: string) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopiedField(field);
      onNotify(`Đã sao chép ${label}: ${value}`, 'success');
      window.setTimeout(() => {
        setCopiedField((curr) => (curr === field ? null : curr));
      }, 2000);
    } catch {
      onNotify('Trình duyệt chặn tự động sao chép, bạn hãy bôi đen và copy thủ công.', 'error');
    }
  };

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAddress(true);
    try {
      const parsedPort = customPortInput.trim() ? Number(customPortInput.trim()) : null;
      const res = await api.updateConnection(server.id, customHostInput.trim(), parsedPort);
      onServerUpdated(res.server);
      setEditingAddress(false);
      onNotify('Đã lưu địa chỉ kết nối công khai của máy chủ.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu địa chỉ kết nối thất bại.', 'error');
    } finally {
      setSavingAddress(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Prominent Server Connection Address (IP & Port) Box */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Globe className="w-4 h-4 text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-white">
              Địa chỉ kết nối Minecraft Bedrock (IP &amp; Port)
            </h2>
            <span className="text-xs text-slate-500 hidden sm:inline">·</span>
            <span className="text-xs text-slate-400 hidden sm:inline truncate">
              {server.publicHost
                ? 'Đang hiển thị địa chỉ công khai bạn đã cài'
                : `IP nội bộ máy chủ: ${server.localIp}`}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setEditingAddress((v) => !v)}
              className="h-8 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>{server.publicHost ? 'Sửa IP công khai' : 'Gắn IP Playit.gg / VPS'}</span>
            </button>
            <a
              href={minecraftDeepLink}
              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Mở trong Minecraft</span>
            </a>
          </div>
        </div>

        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
          {/* IP / Host Box */}
          <div className="lg:col-span-6 space-y-1.5">
            <div className="text-xs text-slate-400">Địa chỉ máy chủ (Server Address / IP)</div>
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0 h-10 px-3.5 rounded-lg bg-[#080B0F] border border-white/[0.1] flex items-center font-mono text-sm text-white select-all overflow-x-auto whitespace-nowrap">
                {displayHost}
              </div>
              <button
                type="button"
                onClick={() => void copyText(displayHost, 'ip', 'IP máy chủ')}
                className="h-10 px-3.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedField === 'ip' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedField === 'ip' ? 'Đã chép' : 'Sao chép IP'}</span>
              </button>
            </div>
          </div>

          {/* Port Box */}
          <div className="lg:col-span-3 space-y-1.5">
            <div className="text-xs text-slate-400">
              Cổng UDP (Port) · IPv6: <span className="font-mono">{server.portV6}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex-1 h-10 px-3.5 rounded-lg bg-[#080B0F] border border-white/[0.1] flex items-center font-mono tabular-nums text-sm font-semibold text-emerald-300 select-all">
                {displayPort}
              </div>
              <button
                type="button"
                onClick={() => void copyText(String(displayPort), 'port', 'cổng Port')}
                className="h-10 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.13] text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedField === 'port' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedField === 'port' ? 'Đã chép' : 'Chép Port'}</span>
              </button>
            </div>
          </div>

          {/* Combined Copy Button */}
          <div className="lg:col-span-3 space-y-1.5">
            <div className="text-xs text-slate-400">Gửi nhanh cho bạn bè</div>
            <button
              type="button"
              onClick={() => void copyText(fullAddress, 'full', 'địa chỉ IP:Port')}
              className="w-full h-10 px-3.5 rounded-lg border border-emerald-500/35 bg-emerald-600/15 hover:bg-emerald-600/25 text-xs font-medium text-emerald-200 flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              {copiedField === 'full' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedField === 'full' ? 'Đã chép IP:Port' : 'Sao chép IP:Port'}</span>
            </button>
          </div>
        </div>

        {/* Inline Editor for Custom Playit.gg / VPS Public IP & Port */}
        {editingAddress && (
          <form
            onSubmit={handleSaveConnection}
            className="px-5 py-4 bg-[#0E131B] border-t border-white/[0.08] flex flex-col md:flex-row md:items-end gap-3"
          >
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Địa chỉ IP / Tên miền công khai (Playit.gg hoặc IP VPS)
              </label>
              <input
                type="text"
                value={customHostInput}
                onChange={(e) => setCustomHostInput(e.target.value)}
                placeholder="Ví dụ: ten-server.gl.at.ply.gg (để trống để dùng mặc định)"
                className="w-full h-9 px-3 rounded-lg bg-[#080B0F] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="w-full md:w-40">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Port công khai (tùy chọn)
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={customPortInput}
                onChange={(e) => setCustomPortInput(e.target.value)}
                placeholder={String(server.port)}
                className="w-full h-9 px-3 rounded-lg bg-[#080B0F] border border-white/[0.1] font-mono tabular-nums text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={savingAddress}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
              >
                {savingAddress ? 'Đang lưu...' : 'Lưu địa chỉ'}
              </button>
              <button
                type="button"
                onClick={() => setEditingAddress(false)}
                className="h-9 px-3 rounded-lg border border-white/[0.1] text-xs text-slate-300 hover:bg-white/[0.05] whitespace-nowrap"
              >
                Hủy
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Real Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-px bg-white/[0.08] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="bg-[#121821] px-4 py-3.5">
          <div className="text-xs text-slate-400">Bộ nhớ RAM (thực đo)</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
            {server.memoryMb.toFixed(1)} MB
          </div>
        </div>
        <div className="bg-[#121821] px-4 py-3.5">
          <div className="text-xs text-slate-400">CPU tiến trình</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
            {server.cpuPercent.toFixed(1)}%
          </div>
        </div>
        <div className="bg-[#121821] px-4 py-3.5">
          <div className="text-xs text-slate-400">Dung lượng thư mục</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
            {server.diskMb.toFixed(1)} MB
          </div>
        </div>
        <div className="bg-[#121821] px-4 py-3.5">
          <div className="text-xs text-slate-400">Người chơi</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
            {server.onlinePlayers.length} / {server.maxPlayers}
          </div>
        </div>
        <div className="bg-[#121821] px-4 py-3.5 col-span-2 lg:col-span-1">
          <div className="text-xs text-slate-400">Thời gian hoạt động</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
            {formatUptime(server.startedAt, nowMs)}
          </div>
        </div>
      </div>

      {/* Install Progress Banner when downloading/extracting */}
      {server.status === 'installing' && (
        <div className="bg-[#121821] border border-emerald-500/30 rounded-xl p-4">
          <div className="flex items-center justify-between gap-4 text-sm mb-2">
            <span className="font-medium text-emerald-300">{server.installMessage}</span>
            <span className="font-mono tabular-nums text-xs text-slate-300">
              {server.installProgress}%
            </span>
          </div>
          <div className="w-full h-2 bg-[#0B0F14] rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${Math.max(4, server.installProgress)}%` }}
            />
          </div>
        </div>
      )}

      {/* Honest Network / UDP Notice */}
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-slate-300 leading-relaxed">
          <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-medium text-white">Lưu ý kết nối cổng UDP {server.port}: </span>
            Máy chủ Bedrock chạy thật ngay trong container web này, nhưng môi trường web Cloud Run chỉ mở cổng HTTP/HTTPS chứ không mở trực tiếp cổng UDP ra Internet. Để vào chơi từ điện thoại/PC bên ngoài, bạn cần chạy thêm đường hầm <span className="font-mono text-slate-200">playit.gg</span> hoặc chạy bằng file workflow trong mục GitHub Actions.
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenGitHubTab}
            className="h-8 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-white transition-colors whitespace-nowrap"
          >
            Xem GitHub Actions
          </button>
          {server.status === 'stopped' && (
            <button
              type="button"
              disabled={busyUpdate}
              onClick={handleUpdateBinary}
              className="h-8 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs font-medium text-slate-300 flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyUpdate ? 'animate-spin' : ''}`} />
              <span>Cập nhật BDS</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Live Console + Quick Command Studio */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Live Terminal (7 cols on XL) */}
        <section className="xl:col-span-7 bg-[#121821] border border-white/[0.08] rounded-xl flex flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/[0.08]">
            <div className="flex items-center gap-2.5 min-w-0">
              <Terminal className="w-4 h-4 text-slate-400 shrink-0" />
              <h2 className="text-sm font-semibold text-white truncate">Nhật ký Console trực tiếp</h2>
              <span className="text-xs text-slate-500 hidden sm:inline">·</span>
              <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap">
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsConnected ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {wsConnected ? 'Đang truyền trực tiếp' : 'Đang kết nối lại...'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setAutoScroll((v) => !v)}
                className={`h-8 px-2.5 rounded-md text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  autoScroll
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'text-slate-400 hover:bg-white/[0.06]'
                }`}
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                <span>Tự cuộn</span>
              </button>
              <button
                type="button"
                onClick={onClearLogs}
                title="Xóa màn hình nhật ký"
                className="h-8 px-2.5 rounded-md text-xs text-slate-400 hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Xóa</span>
              </button>
              {isRunning && (
                <button
                  type="button"
                  onClick={handleForceKill}
                  title="Buộc tắt tiến trình ngay lập tức"
                  className="h-8 px-2.5 rounded-md text-xs text-red-400 hover:bg-red-500/15 flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <Skull className="w-3.5 h-3.5" />
                  <span>Buộc tắt</span>
                </button>
              )}
            </div>
          </div>

          <div className="h-[430px] overflow-y-auto bg-[#080B0F] p-4 font-mono text-xs leading-relaxed space-y-1">
            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-500 text-center px-4">
                <p>Chưa có nhật ký nào từ máy chủ.</p>
                <p className="mt-1 text-slate-600">
                  Nhấn nút &ldquo;Khởi động&rdquo; ở thanh trên cùng để chạy tiến trình bedrock_server thật.
                </p>
              </div>
            ) : (
              logs.map((line) => {
                const timeStr = new Date(line.timestamp).toLocaleTimeString('vi-VN', {
                  hour12: false,
                });
                const color =
                  line.level === 'error'
                    ? 'text-red-400'
                    : line.level === 'warn'
                    ? 'text-amber-300'
                    : line.level === 'command'
                    ? 'text-emerald-300 font-medium'
                    : line.level === 'system'
                    ? 'text-sky-300'
                    : 'text-slate-200';
                return (
                  <div key={line.id} className="flex gap-2.5 break-all">
                    <span className="text-slate-600 shrink-0 tabular-nums select-none">
                      {timeStr}
                    </span>
                    <span className={color}>{line.text}</span>
                  </div>
                );
              })
            )}
            <div ref={logEndRef} />
          </div>

          {/* Command Autocomplete Suggestions */}
          {filteredSuggestions.length > 0 && (
            <div className="px-3 py-1.5 bg-[#0E131B] border-t border-white/[0.06] flex flex-wrap gap-1.5">
              {filteredSuggestions.map((sug) => (
                <button
                  key={sug}
                  type="button"
                  onClick={() => setCommand(sug)}
                  className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] font-mono text-[11px] text-slate-300 transition-colors"
                >
                  {sug}
                </button>
              ))}
            </div>
          )}

          {/* Command Input */}
          <form
            onSubmit={handleFormSubmit}
            className="p-3 bg-[#121821] border-t border-white/[0.08] flex items-center gap-2"
          >
            <span className="font-mono text-sm text-emerald-400 pl-1 select-none">/</span>
            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={!isRunning}
              placeholder={
                isRunning
                  ? 'Nhập lệnh Bedrock (ví dụ: say Xin chào, time set day, give @a diamond 64)...'
                  : 'Khởi động máy chủ để gửi lệnh trực tiếp...'
              }
              className="flex-1 h-9 bg-transparent font-mono text-xs text-white placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!isRunning || !command.trim()}
              className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Gửi lệnh</span>
            </button>
          </form>
        </section>

        {/* Quick Command Studio (5 cols on XL) */}
        <section className="xl:col-span-5 bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-white/[0.08]">
            <h2 className="text-sm font-semibold text-white">Kho lệnh nhanh & Trình tạo lệnh</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Bấm trực tiếp để gửi lệnh tới máy chủ mà không cần nhớ cú pháp.
            </p>
          </div>

          {/* Segmented Category Tabs */}
          <div className="p-2 border-b border-white/[0.08] grid grid-cols-4 gap-1 bg-[#0E131B]">
            {[
              { id: 'world', label: 'Thế giới', icon: Sun },
              { id: 'gamerule', label: 'Luật chơi', icon: Shield },
              { id: 'items', label: 'Vật phẩm', icon: Gift },
              { id: 'admin', label: 'Quản trị', icon: Megaphone },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = cmdTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCmdTab(tab.id as typeof cmdTab)}
                  className={`h-9 px-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1A2433] text-white'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="p-4 space-y-5 max-h-[455px] overflow-y-auto">
            {cmdTab === 'world' && (
              <>
                <div>
                  <div className="text-xs font-medium text-slate-300 mb-2">Thời gian trong game</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { label: 'Bình minh', cmd: 'time set sunrise' },
                      { label: 'Ban ngày', cmd: 'time set day' },
                      { label: 'Hoàng hôn', cmd: 'time set sunset' },
                      { label: 'Nửa đêm', cmd: 'time set midnight' },
                    ].map((btn) => (
                      <button
                        key={btn.cmd}
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(btn.cmd)}
                        className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-300 mb-2">Thời tiết</div>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { label: 'Trời quang', cmd: 'weather clear' },
                      { label: 'Trời mưa', cmd: 'weather rain' },
                      { label: 'Giông bão', cmd: 'weather thunder' },
                    ].map((btn) => (
                      <button
                        key={btn.cmd}
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(btn.cmd)}
                        className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <CloudRain className="w-3.5 h-3.5 text-slate-400" />
                        <span>{btn.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-300 mb-2">Độ khó thế giới</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { label: 'Hòa bình', cmd: 'difficulty peaceful' },
                      { label: 'Dễ', cmd: 'difficulty easy' },
                      { label: 'Thường', cmd: 'difficulty normal' },
                      { label: 'Khó', cmd: 'difficulty hard' },
                    ].map((btn) => (
                      <button
                        key={btn.cmd}
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(btn.cmd)}
                        className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-300 mb-2">Dọn dẹp & Tiện ích</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd('kill @e[type=item]')}
                      className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Dọn vật phẩm rơi đất
                    </button>
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd('setworldspawn')}
                      className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Đặt điểm hồi sinh gốc
                    </button>
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd('gamemode survival @a')}
                      className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Tất cả sang Sinh tồn
                    </button>
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd('gamemode creative @a')}
                      className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Tất cả sang Sáng tạo
                    </button>
                  </div>
                </div>
              </>
            )}

            {cmdTab === 'gamerule' && (
              <div className="divide-y divide-white/[0.06]">
                {GAMERULES.map((rule) => (
                  <div
                    key={rule.key}
                    className="py-2.5 flex items-center justify-between gap-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-200 truncate">{rule.label}</div>
                      <div className="text-[11px] font-mono text-slate-500">{rule.key}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(`gamerule ${rule.key} true`)}
                        className="h-7 px-2.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 disabled:opacity-40 text-[11px] font-medium text-emerald-300 transition-colors"
                      >
                        Bật
                      </button>
                      <button
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(`gamerule ${rule.key} false`)}
                        className="h-7 px-2.5 rounded bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-[11px] font-medium text-slate-300 transition-colors"
                      >
                        Tắt
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {cmdTab === 'items' && (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Đối tượng áp dụng (tên người chơi hoặc @a, @p, @r)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                      className="flex-1 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                    {['@a', '@p', '@r'].map((sel) => (
                      <button
                        key={sel}
                        type="button"
                        onClick={() => setTarget(sel)}
                        className={`h-9 px-2.5 rounded-lg font-mono text-xs border transition-colors ${
                          target === sel
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#0B0F14] border-white/[0.08] text-slate-400 hover:text-white'
                        }`}
                      >
                        {sel}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Give item */}
                <div className="pt-3 border-t border-white/[0.06] space-y-2">
                  <div className="text-xs font-medium text-slate-300">Cấp vật phẩm (/give)</div>
                  <div className="grid grid-cols-12 gap-2">
                    <select
                      value={itemId}
                      onChange={(e) => setItemId(e.target.value)}
                      className="col-span-8 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
                    >
                      {POPULAR_ITEMS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={640}
                      value={itemCount}
                      onChange={(e) => setItemCount(Number(e.target.value))}
                      className="col-span-4 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-xs text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!isRunning}
                    onClick={() => runCmd(`give ${target} ${itemId} ${itemCount}`)}
                    className="w-full h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white transition-colors"
                  >
                    Cấp {itemCount} {itemId} cho {target}
                  </button>
                </div>

                {/* Effect */}
                <div className="pt-3 border-t border-white/[0.06] space-y-2">
                  <div className="text-xs font-medium text-slate-300">Cấp hiệu ứng (/effect)</div>
                  <div className="grid grid-cols-12 gap-2">
                    <select
                      value={effectId}
                      onChange={(e) => setEffectId(e.target.value)}
                      className="col-span-6 h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
                    >
                      {POPULAR_EFFECTS.map((ef) => (
                        <option key={ef.id} value={ef.id}>
                          {ef.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={99999}
                      value={effectSeconds}
                      onChange={(e) => setEffectSeconds(Number(e.target.value))}
                      title="Thời gian (giây)"
                      className="col-span-3 h-9 px-2 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-xs text-white"
                    />
                    <input
                      type="number"
                      min={0}
                      max={255}
                      value={effectAmplifier}
                      onChange={(e) => setEffectAmplifier(Number(e.target.value))}
                      title="Cấp độ (0 = cấp I)"
                      className="col-span-3 h-9 px-2 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-xs text-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() =>
                        runCmd(`effect ${target} ${effectId} ${effectSeconds} ${effectAmplifier}`)
                      }
                      className="h-9 rounded-lg bg-[#0B0F14] hover:bg-white/[0.08] border border-white/[0.1] disabled:opacity-40 text-xs font-medium text-white transition-colors"
                    >
                      Áp dụng hiệu ứng
                    </button>
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd(`effect ${target} clear`)}
                      className="h-9 rounded-lg bg-[#0B0F14] hover:bg-white/[0.08] border border-white/[0.1] disabled:opacity-40 text-xs text-slate-300 transition-colors"
                    >
                      Xóa mọi hiệu ứng
                    </button>
                  </div>
                </div>

                {/* Teleport & Summon */}
                <div className="pt-3 border-t border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-300">Dịch chuyển (/tp)</div>
                    <input
                      type="text"
                      value={tpDest}
                      onChange={(e) => setTpDest(e.target.value)}
                      placeholder="0 100 0 hoặc tên người chơi"
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd(`tp ${target} ${tpDest}`)}
                      className="w-full h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs text-white transition-colors"
                    >
                      Dịch chuyển {target}
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-300">Triệu hồi (/summon)</div>
                    <select
                      value={mobId}
                      onChange={(e) => setMobId(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white"
                    >
                      {POPULAR_MOBS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd(`summon ${mobId}`)}
                      className="w-full h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs text-white transition-colors"
                    >
                      Triệu hồi {mobId}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {cmdTab === 'admin' && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Gửi thông báo tới toàn bộ người chơi
                  </label>
                  <input
                    type="text"
                    value={broadcastMsg}
                    onChange={(e) => setBroadcastMsg(e.target.value)}
                    placeholder="Ví dụ: Máy chủ sẽ bảo trì sau 5 phút..."
                    className="w-full h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={!isRunning || !broadcastMsg.trim()}
                      onClick={() => {
                        void runCmd(`say ${broadcastMsg.trim()}`);
                        setBroadcastMsg('');
                      }}
                      className="h-9 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white transition-colors"
                    >
                      Gửi khung chat (/say)
                    </button>
                    <button
                      type="button"
                      disabled={!isRunning || !broadcastMsg.trim()}
                      onClick={() => {
                        void runCmd(`title @a title ${broadcastMsg.trim()}`);
                        setBroadcastMsg('');
                      }}
                      className="h-9 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-medium text-white transition-colors"
                    >
                      Hiện giữa màn hình (/title)
                    </button>
                  </div>
                </div>

                <div className="pt-3 border-t border-white/[0.06] space-y-2">
                  <div className="text-xs font-medium text-slate-300">Cấp kinh nghiệm (/xp)</div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={xpAmount}
                      onChange={(e) => setXpAmount(e.target.value)}
                      placeholder="30L (cấp) hoặc 500 (điểm)"
                      className="flex-1 h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => runCmd(`xp ${xpAmount} ${target}`)}
                      className="h-9 px-4 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-medium text-white transition-colors whitespace-nowrap"
                    >
                      Cấp XP cho {target}
                    </button>
                  </div>
                </div>

                <div className="pt-3 border-t border-white/[0.06]">
                  <div className="text-xs font-medium text-slate-300 mb-2">Lệnh hệ thống Bedrock</div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { label: 'Danh sách người chơi', cmd: 'list' },
                      { label: 'Tải lại gói / hàm', cmd: 'reload' },
                      { label: 'Tải lại Allowlist', cmd: 'allowlist reload' },
                      { label: 'Tải lại Quyền OP', cmd: 'permission reload' },
                      { label: 'Lưu thế giới (hold)', cmd: 'save hold' },
                      { label: 'Tiếp tục lưu (resume)', cmd: 'save resume' },
                    ].map((btn) => (
                      <button
                        key={btn.cmd}
                        type="button"
                        disabled={!isRunning}
                        onClick={() => runCmd(btn.cmd)}
                        className="h-9 px-3 rounded-lg bg-[#0B0F14] hover:bg-white/[0.07] border border-white/[0.08] disabled:opacity-40 text-xs text-slate-200 transition-colors whitespace-nowrap"
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
