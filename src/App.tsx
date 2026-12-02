import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Terminal,
  FolderOpen,
  Settings,
  Users,
  Package,
  Archive,
  GitBranch,
  Plus,
  Play,
  Square,
  RotateCw,
  Trash2,
  LogOut,
  Menu,
  X,
  Server,
  CheckCircle2,
  AlertCircle,
  Cloud,
} from 'lucide-react';
import type {
  ConsoleLine,
  PlayitTunnelInfo,
  ServerEngine,
  ServerStatus,
  ServerSummary,
} from '../server/types';
import {
  api,
  getApiBaseUrl,
  getFreshIdToken,
  getWebSocketUrl,
  isGitHubPagesHost,
  setApiBaseUrl,
  setSessionToken,
  type AuthUserInfo,
  type SystemInfo,
} from './lib/api';
import {
  auth,
  logCloudActivity,
  onAuthStateChanged,
  signOutFirebase,
  type User,
} from './lib/firebase';
import { AuthGate } from './components/AuthGate';
import { CreateServerModal } from './components/CreateServerModal';
import { ConsoleView } from './components/ConsoleView';
import { FileManagerView } from './components/FileManagerView';
import { ConfigView } from './components/ConfigView';
import { PlayersView } from './components/PlayersView';
import { PacksView } from './components/PacksView';
import { BackupsTasksView } from './components/BackupsTasksView';
import { GitHubActionsView } from './components/GitHubActionsView';
import { CloudSyncView } from './components/CloudSyncView';
import { GoogleDriveBackupPanel } from './components/GoogleDriveBackupPanel';

type TabId =
  | 'console'
  | 'files'
  | 'config'
  | 'players'
  | 'packs'
  | 'backups'
  | 'cloud'
  | 'github';

interface ToastMessage {
  id: number;
  text: string;
  type: 'success' | 'error';
}

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'console', label: 'Bảng điều khiển', icon: Terminal },
  { id: 'files', label: 'Trình quản lý tệp', icon: FolderOpen },
  { id: 'config', label: 'Cấu hình', icon: Settings },
  { id: 'players', label: 'Người chơi & Quyền', icon: Users },
  { id: 'packs', label: 'Addon & Gói', icon: Package },
  { id: 'backups', label: 'Sao lưu & Lịch', icon: Archive },
  { id: 'cloud', label: 'Đám mây & Macro', icon: Cloud },
  { id: 'github', label: 'GitHub Actions', icon: GitBranch },
];

const STATUS_META: Record<ServerStatus, { label: string; textClass: string }> = {
  stopped: { label: 'Đã dừng', textClass: 'text-slate-400' },
  installing: { label: 'Đang cài đặt', textClass: 'text-sky-400' },
  starting: { label: 'Đang khởi động', textClass: 'text-amber-400' },
  running: { label: 'Đang chạy', textClass: 'text-emerald-400' },
  stopping: { label: 'Đang dừng', textClass: 'text-amber-400' },
  error: { label: 'Gặp lỗi', textClass: 'text-red-400' },
};

const ENGINE_LABEL: Record<ServerEngine, string> = {
  bedrock: 'Bedrock',
  java: 'Java',
  'java-bedrock': 'Java + Bedrock',
};

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [hasAnyUser, setHasAnyUser] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUserInfo | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [playit, setPlayit] = useState<PlayitTunnelInfo | null>(null);
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('console');
  const [logs, setLogs] = useState<ConsoleLine[]>([]);
  const [wsConnected, setWsConnected] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [powerBusy, setPowerBusy] = useState(false);
  const [confirmDeleteServer, setConfirmDeleteServer] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getApiBaseUrl());
  const [editingBackend, setEditingBackend] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const notify = useCallback((text: string, type: 'success' | 'error' = 'success') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, text, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // 1. Restore saved session (HttpOnly cookie for Gmail+Password OR Firebase Google Sign-In)
  useEffect(() => {
    let cancelled = false;
    let firebaseResolved = false;
    let sessionResolved = false;

    const finishCheckIfReady = () => {
      if (!cancelled && firebaseResolved && sessionResolved) {
        setAuthChecked(true);
      }
    };

    const unsubFirebase = onAuthStateChanged(auth, (u) => {
      firebaseResolved = true;
      setFirebaseUser(u);
      if (u) {
        setCurrentUser({
          uid: u.uid,
          email: u.email || '',
          name: u.displayName || u.email || 'Tài khoản Google',
        });
      }
      finishCheckIfReady();
    });

    api
      .getSession()
      .then((res) => {
        if (!cancelled) {
          setHasAnyUser(Boolean(res.hasAnyUser));
          if (res.authenticated && res.user) {
            if (res.token) setSessionToken(res.token);
            setCurrentUser((prev) => prev ?? res.user);
          }
        }
      })
      .catch(() => {
        // ignore network errors during initial probe
      })
      .finally(() => {
        sessionResolved = true;
        finishCheckIfReady();
      });

    return () => {
      cancelled = true;
      unsubFirebase();
    };
  }, []);

  // 2. Load initial servers & host system info when signed in
  const refreshAll = useCallback(async () => {
    try {
      const [sysRes, srvRes] = await Promise.all([api.systemInfo(), api.listServers()]);
      setSystemInfo(sysRes);
      setPlayit(sysRes.playit);
      setServers(srvRes.servers);
      setSelectedId((prev) => {
        if (prev && srvRes.servers.some((s) => s.id === prev)) return prev;
        return srvRes.servers[0]?.id ?? null;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể tải dữ liệu máy chủ.';
      notify(msg, 'error');
    }
  }, [notify]);

  useEffect(() => {
    if (currentUser) {
      void refreshAll();
    }
  }, [currentUser, refreshAll]);

  // 3. WebSocket real-time subscription with active session token or Firebase ID Token
  useEffect(() => {
    if (!currentUser) return;

    let closedManually = false;
    let reconnectTimer: number | null = null;

    const connect = async () => {
      try {
        const token = await getFreshIdToken(false);
        if (!token || closedManually) return;
        const ws = new WebSocket(getWebSocketUrl(token, selectedIdRef.current ?? undefined));
        wsRef.current = ws;

        ws.onopen = () => {
          setWsConnected(true);
          if (selectedIdRef.current) {
            ws.send(JSON.stringify({ type: 'subscribe', serverId: selectedIdRef.current }));
          }
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data as string) as
              | { type: 'init'; server: ServerSummary; logs: ConsoleLine[] }
              | { type: 'console'; serverId: string; line: ConsoleLine }
              | { type: 'state'; server: ServerSummary }
              | { type: 'playit'; playit: PlayitTunnelInfo }
              | { type: 'error'; message: string };

            if (msg.type === 'init') {
              setLogs(msg.logs);
              setServers((prev) =>
                prev.map((s) => (s.id === msg.server.id ? msg.server : s))
              );
            } else if (msg.type === 'console') {
              if (msg.serverId === selectedIdRef.current) {
                setLogs((prev) => {
                  if (prev.some((l) => l.id === msg.line.id)) return prev;
                  const next = [...prev, msg.line];
                  return next.length > 600 ? next.slice(next.length - 600) : next;
                });
              }
            } else if (msg.type === 'state') {
              setServers((prev) => {
                const exists = prev.some((s) => s.id === msg.server.id);
                if (!exists) return [msg.server, ...prev];
                return prev.map((s) => (s.id === msg.server.id ? msg.server : s));
              });
            } else if (msg.type === 'playit') {
              setPlayit(msg.playit);
            } else if (msg.type === 'error') {
              notify(msg.message, 'error');
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onclose = () => {
          setWsConnected(false);
          if (!closedManually) {
            reconnectTimer = window.setTimeout(() => void connect(), 2500);
          }
        };
      } catch {
        if (!closedManually) {
          reconnectTimer = window.setTimeout(() => void connect(), 3000);
        }
      }
    };

    void connect();

    return () => {
      closedManually = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [currentUser, notify]);

  // Subscribe when selected server changes
  useEffect(() => {
    setConfirmDeleteServer(false);
    if (!selectedId) {
      setLogs([]);
      return;
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe', serverId: selectedId }));
    } else if (currentUser) {
      api
        .getServer(selectedId)
        .then((res) => {
          setLogs(res.logs);
        })
        .catch(() => {
          // ignore
        });
    }
  }, [selectedId, currentUser]);

  const selectedServer = servers.find((s) => s.id === selectedId) ?? null;

  const handlePower = async (action: 'start' | 'stop' | 'restart') => {
    if (!selectedServer) return;
    setPowerBusy(true);
    try {
      const res =
        action === 'start'
          ? await api.startServer(selectedServer.id)
          : action === 'stop'
          ? await api.stopServer(selectedServer.id)
          : await api.restartServer(selectedServer.id);
      setServers((prev) => prev.map((s) => (s.id === res.server.id ? res.server : s)));
      if (action === 'start') {
        notify('Đã gửi lệnh khởi động máy chủ.', 'success');
        void logCloudActivity(
          selectedServer.id,
          'start',
          `Khởi động máy chủ "${selectedServer.name}"`
        ).catch(() => {});
      }
      if (action === 'stop') {
        notify('Đang dừng máy chủ và lưu thế giới...', 'success');
        void logCloudActivity(
          selectedServer.id,
          'stop',
          `Dừng máy chủ "${selectedServer.name}"`
        ).catch(() => {});
      }
      if (action === 'restart') {
        notify('Đã khởi động lại máy chủ.', 'success');
        void logCloudActivity(
          selectedServer.id,
          'restart',
          `Khởi động lại máy chủ "${selectedServer.name}"`
        ).catch(() => {});
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Thao tác nguồn thất bại.', 'error');
    } finally {
      setPowerBusy(false);
    }
  };

  const handleSendCommand = async (cmd: string) => {
    if (!selectedServer) return;
    await api.sendCommand(selectedServer.id, cmd);
  };

  const handleDeleteSelectedServer = async () => {
    if (!selectedServer) return;
    try {
      const targetId = selectedServer.id;
      await api.deleteServer(targetId);
      setServers((prev) => {
        const remaining = prev.filter((s) => s.id !== targetId);
        setSelectedId(remaining[0]?.id ?? null);
        return remaining;
      });
      setConfirmDeleteServer(false);
      notify(`Đã xóa máy chủ "${selectedServer.name}".`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Xóa máy chủ thất bại.', 'error');
    }
  };

  const handleSignOut = async () => {
    wsRef.current?.close();
    setSessionToken(null);
    await api.logout().catch(() => {});
    if (firebaseUser) {
      await signOutFirebase().catch(() => {});
    }
    setCurrentUser(null);
    setServers([]);
    setSelectedId(null);
    setLogs([]);
    setSystemInfo(null);
    setPlayit(null);
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#0B0F14] flex items-center justify-center text-sm text-slate-400">
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthGate
        hasAnyUser={hasAnyUser}
        onEmailAuthenticated={(user, token) => {
          setSessionToken(token);
          setHasAnyUser(true);
          setCurrentUser(user);
        }}
      />
    );
  }

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const isServerActive =
    selectedServer && (selectedServer.status === 'running' || selectedServer.status === 'starting');

  const sidebarContent = (
    <div className="h-full flex flex-col bg-[#10161F] border-r border-white/[0.08]">
      {/* Brand Zone */}
      <div className="h-16 px-5 border-b border-white/[0.08] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <svg viewBox="0 0 28 28" className="w-7 h-7 shrink-0" aria-hidden="true">
            <polygon points="14,2 25,8 14,14 3,8" fill="#22C55E" />
            <polygon points="3,8 14,14 14,26 3,20" fill="#15803D" />
            <polygon points="25,8 14,14 14,26 25,20" fill="#166534" />
          </svg>
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            BedrockForge
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Đóng menu"
          className="lg:hidden w-8 h-8 rounded-lg hover:bg-white/[0.06] flex items-center justify-center text-slate-400"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Server Switcher */}
      <div className="p-4 border-b border-white/[0.08] space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-400">
            Máy chủ ({servers.length})
          </span>
          <button
            type="button"
            onClick={() => {
              setShowCreateModal(true);
              setMobileMenuOpen(false);
            }}
            className="text-xs font-medium text-emerald-400 hover:text-emerald-300 flex items-center gap-1 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tạo mới</span>
          </button>
        </div>

        {servers.length === 0 ? (
          <button
            type="button"
            onClick={() => {
              setShowCreateModal(true);
              setMobileMenuOpen(false);
            }}
            className="w-full py-2.5 px-3 rounded-lg border border-dashed border-white/[0.15] hover:border-emerald-500/50 text-xs text-slate-400 hover:text-emerald-300 transition-colors text-left"
          >
            + Tạo máy chủ Minecraft đầu tiên
          </button>
        ) : (
          <div className="space-y-1 max-h-44 overflow-y-auto">
            {servers.map((srv) => {
              const active = srv.id === selectedId;
              const st = STATUS_META[srv.status];
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(srv.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full px-3 py-2 rounded-lg text-left transition-colors ${
                    active
                      ? 'bg-emerald-500/12 text-white border border-emerald-500/30'
                      : 'text-slate-300 hover:bg-white/[0.05] border border-transparent'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{srv.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400 flex items-center gap-1.5 truncate">
                    <span className={st.textClass}>{st.label}</span>
                    <span>·</span>
                    <span>{ENGINE_LABEL[srv.engine]}</span>
                    <span>·</span>
                    <span className="font-mono tabular-nums">:{srv.port}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          const disabled = !selectedServer && item.id !== 'github' && item.id !== 'cloud';
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => {
                setActiveTab(item.id);
                setMobileMenuOpen(false);
              }}
              className={`w-full h-10 px-3 rounded-lg flex items-center gap-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#192330] text-white'
                  : disabled
                  ? 'text-slate-600 cursor-not-allowed'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04]'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-400' : ''}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom Host Info, Google Profile & Danger Zone */}
      <div className="p-4 border-t border-white/[0.08] space-y-3 shrink-0">
        {selectedServer && (
          <div>
            {confirmDeleteServer ? (
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 space-y-2">
                <div className="text-xs text-red-200">
                  Xóa toàn bộ thế giới &amp; tệp của &ldquo;{selectedServer.name}&rdquo;?
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDeleteSelectedServer()}
                    className="flex-1 h-7 rounded bg-red-600 hover:bg-red-500 text-xs font-medium text-white"
                  >
                    Xóa vĩnh viễn
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteServer(false)}
                    className="h-7 px-2.5 rounded bg-white/[0.08] text-xs text-slate-300"
                  >
                    Hủy
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteServer(true)}
                className="w-full h-9 px-3 rounded-lg text-xs text-slate-400 hover:text-red-400 hover:bg-red-500/10 flex items-center gap-2 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Xóa máy chủ đang chọn</span>
              </button>
            )}
          </div>
        )}

        {systemInfo && (
          <div className="text-[11px] font-mono tabular-nums text-slate-500 space-y-0.5">
            <div>
              Máy chủ web: {systemInfo.cpuCount} CPU · {systemInfo.usedMemMb}/{systemInfo.totalMemMb} MB
            </div>
            <div>{systemInfo.platform}</div>
          </div>
        )}

        {isGitHubPagesHost() && (
          <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Máy chủ điều khiển</span>
              <button
                type="button"
                onClick={() => setEditingBackend((v) => !v)}
                className="text-emerald-400 hover:text-emerald-300"
              >
                {editingBackend ? 'Đóng' : 'Đổi link'}
              </button>
            </div>
            {editingBackend ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  try {
                    const saved = setApiBaseUrl(backendUrlInput);
                    setBackendUrlInput(saved);
                    setEditingBackend(false);
                    notify(`Đã đổi máy chủ điều khiển sang ${saved}`, 'success');
                    void refreshAll();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Link backend không hợp lệ.', 'error');
                  }
                }}
                className="space-y-1.5"
              >
                <input
                  type="url"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  placeholder="https://..."
                  className="w-full h-8 px-2 rounded bg-[#080B0F] border border-white/[0.1] font-mono text-[11px] text-white"
                />
                <button
                  type="submit"
                  className="w-full h-7 rounded bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white"
                >
                  Lưu &amp; kết nối lại
                </button>
              </form>
            ) : (
              <div className="text-[11px] font-mono text-slate-500 truncate" title={backendUrlInput}>
                {backendUrlInput}
              </div>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-white/[0.06] space-y-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-200 truncate">
              {currentUser.name || 'Tài khoản của bạn'}
            </div>
            <div className="text-[11px] text-slate-500 truncate">{currentUser.email}</div>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full h-9 px-3 rounded-lg border border-white/[0.08] hover:bg-white/[0.05] text-xs text-slate-300 flex items-center justify-center gap-1.5 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0B0F14] text-[#E6EDF3] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 max-w-[85vw] h-full">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Đóng thanh bên"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/60"
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1-2 primary controls on right */}
        <header className="h-16 px-4 sm:px-6 border-b border-white/[0.08] bg-[#0E131B] sticky top-0 z-30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Mở menu"
              className="lg:hidden w-9 h-9 rounded-lg hover:bg-white/[0.06] flex items-center justify-center text-slate-300 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold text-white truncate">
                <span className="truncate">
                  {selectedServer ? selectedServer.name : 'BedrockForge'}
                </span>
                <span className="text-slate-600 font-normal">/</span>
                <span className="text-slate-300 font-medium truncate">{activeNavMeta.label}</span>
              </div>
              {selectedServer && (
                <div className="text-xs text-slate-400 flex items-center gap-1.5 truncate">
                  <span className={STATUS_META[selectedServer.status].textClass}>
                    {STATUS_META[selectedServer.status].label}
                  </span>
                  <span>·</span>
                  <span>{ENGINE_LABEL[selectedServer.engine]}</span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{selectedServer.version}</span>
                  <span className="hidden sm:inline">·</span>
                  <span className="hidden sm:inline font-mono tabular-nums">
                    {selectedServer.engine === 'bedrock'
                      ? `UDP ${selectedServer.port}`
                      : selectedServer.engine === 'java'
                      ? `TCP ${selectedServer.port}`
                      : `TCP ${selectedServer.javaPort ?? 25565} / UDP ${selectedServer.bedrockPort ?? 19132}`}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Right Primary Power Actions */}
          <div className="flex items-center gap-2 shrink-0">
            {selectedServer ? (
              <>
                {isServerActive ? (
                  <>
                    <button
                      type="button"
                      disabled={powerBusy}
                      onClick={() => void handlePower('restart')}
                      className="h-9 px-3.5 rounded-lg border border-white/[0.12] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Khởi động lại</span>
                    </button>
                    <button
                      type="button"
                      disabled={powerBusy}
                      onClick={() => void handlePower('stop')}
                      className="h-9 px-4 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>Dừng máy chủ</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={powerBusy || selectedServer.status === 'installing'}
                    onClick={() => void handlePower('start')}
                    className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>
                      {selectedServer.status === 'installing' ? 'Đang cài đặt...' : 'Khởi động'}
                    </span>
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>Tạo máy chủ</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'github' ? (
            <GitHubActionsView server={selectedServer} onNotify={notify} />
          ) : activeTab === 'cloud' ? (
            <CloudSyncView
              firebaseUser={firebaseUser}
              activeServer={selectedServer}
              onServerCreated={(created) => {
                setServers((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
                setSelectedId(created.id);
                setActiveTab('console');
              }}
              onSendCommand={handleSendCommand}
              onNotify={notify}
            />
          ) : !selectedServer ? (
            <div className="max-w-2xl mx-auto my-12 bg-[#121821] border border-white/[0.08] rounded-xl p-8 text-center">
              <div className="w-12 h-12 rounded-xl bg-emerald-600/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto mb-4">
                <Server className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-semibold text-white">
                Chưa có máy chủ Minecraft nào
              </h1>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed max-w-lg mx-auto">
                Tạo máy chủ <strong className="text-slate-200">Bedrock thuần</strong> (Mojang BDS),{' '}
                <strong className="text-slate-200">Java thuần</strong> (PaperMC) hoặc{' '}
                <strong className="text-slate-200">Java + Bedrock chơi chung</strong> (PaperMC + GeyserMC + Floodgate) ngay trên máy chủ Linux của ứng dụng này, kèm Playit.gg tích hợp để lấy IP công khai thật.
              </p>

              {systemInfo?.releases && (
                <div className="mt-5 text-xs font-mono text-slate-400 flex flex-wrap items-center justify-center gap-2">
                  <span>
                    Bedrock:{' '}
                    <strong className="text-slate-200">
                      {systemInfo.releases.release?.version ?? 'Mới nhất'}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    PaperMC Java:{' '}
                    <strong className="text-slate-200">
                      {systemInfo.releases.paperVersions?.[0] ?? '1.21.11'}
                    </strong>
                  </span>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-medium text-white flex items-center gap-2 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>Tạo máy chủ Minecraft đầu tiên</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('github')}
                  className="h-10 px-4 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-sm text-slate-300 flex items-center gap-2 transition-colors"
                >
                  <GitBranch className="w-4 h-4" />
                  <span>Xem file GitHub Actions</span>
                </button>
              </div>

              <div className="mt-8">
                <GoogleDriveBackupPanel
                  activeServer={null}
                  compact
                  onServerImported={(created) => {
                    setServers((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
                    setSelectedId(created.id);
                    setActiveTab('console');
                  }}
                  onNotify={notify}
                />
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'console' && (
                <ConsoleView
                  server={selectedServer}
                  logs={logs}
                  wsConnected={wsConnected}
                  playit={playit}
                  onPlayitUpdated={setPlayit}
                  onClearLogs={() => setLogs([])}
                  onSendCommand={handleSendCommand}
                  onServerUpdated={(updated) =>
                    setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
                  }
                  onOpenGitHubTab={() => setActiveTab('github')}
                  onNotify={notify}
                />
              )}
              {activeTab === 'files' && (
                <FileManagerView serverId={selectedServer.id} onNotify={notify} />
              )}
              {activeTab === 'config' && (
                <ConfigView
                  server={selectedServer}
                  onServerUpdated={(updated) =>
                    setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
                  }
                  onNotify={notify}
                />
              )}
              {activeTab === 'players' && (
                <PlayersView
                  server={selectedServer}
                  onSendCommand={handleSendCommand}
                  onNotify={notify}
                />
              )}
              {activeTab === 'packs' && (
                <PacksView serverId={selectedServer.id} onNotify={notify} />
              )}
              {activeTab === 'backups' && (
                <BackupsTasksView
                  server={selectedServer}
                  onTasksUpdated={(tasks) =>
                    setServers((prev) =>
                      prev.map((s) => (s.id === selectedServer.id ? { ...s, tasks } : s))
                    )
                  }
                  onServerImported={(created) => {
                    setServers((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
                    setSelectedId(created.id);
                    setActiveTab('console');
                  }}
                  onNotify={notify}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Create Server Modal */}
      {showCreateModal && (
        <CreateServerModal
          releases={systemInfo?.releases ?? null}
          onClose={() => setShowCreateModal(false)}
          onCreated={(created) => {
            setServers((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
            setSelectedId(created.id);
            setActiveTab('console');
            setShowCreateModal(false);
            notify(`Đang tải và cài đặt máy chủ "${created.name}"...`, 'success');
          }}
        />
      )}

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm w-[calc(100vw-2rem)]">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`px-4 py-3 rounded-lg border text-xs flex items-start gap-2.5 shadow-lg ${
                toast.type === 'error'
                  ? 'bg-[#1D1215] border-red-500/35 text-red-200'
                  : 'bg-[#111D18] border-emerald-500/35 text-emerald-100'
              }`}
            >
              {toast.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{toast.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
