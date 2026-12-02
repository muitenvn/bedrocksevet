import React, { useEffect, useMemo, useState } from 'react';
import { Save, RotateCcw, Search, Sliders } from 'lucide-react';
import type { ServerSummary } from '../../server/types';
import { api } from '../lib/api';

interface ConfigViewProps {
  server: ServerSummary;
  onServerUpdated: (server: ServerSummary) => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

interface SettingDef {
  key: string;
  label: string;
  description: string;
  group: 'basic' | 'world' | 'network' | 'security';
  type: 'text' | 'number' | 'boolean' | 'select';
  options?: Array<{ value: string; label: string }>;
}

const BEDROCK_SETTING_DEFS: SettingDef[] = [
  {
    key: 'server-name',
    label: 'Tên máy chủ (MOTD)',
    description: 'Tên hiển thị trong danh sách máy chủ Minecraft Bedrock.',
    group: 'basic',
    type: 'text',
  },
  {
    key: 'gamemode',
    label: 'Chế độ chơi mặc định',
    description: 'Chế độ chơi gán cho người chơi mới vào thế giới.',
    group: 'basic',
    type: 'select',
    options: [
      { value: 'survival', label: 'Sinh tồn (survival)' },
      { value: 'creative', label: 'Sáng tạo (creative)' },
      { value: 'adventure', label: 'Phiêu lưu (adventure)' },
    ],
  },
  {
    key: 'force-gamemode',
    label: 'Ép chế độ chơi mặc định',
    description: 'Mỗi lần vào lại server sẽ đưa người chơi về đúng chế độ mặc định.',
    group: 'basic',
    type: 'boolean',
  },
  {
    key: 'difficulty',
    label: 'Độ khó',
    description: 'Mức sát thương và độ nguy hiểm của quái vật.',
    group: 'basic',
    type: 'select',
    options: [
      { value: 'peaceful', label: 'Hòa bình (peaceful)' },
      { value: 'easy', label: 'Dễ (easy)' },
      { value: 'normal', label: 'Thường (normal)' },
      { value: 'hard', label: 'Khó (hard)' },
    ],
  },
  {
    key: 'allow-cheats',
    label: 'Cho phép lệnh quản trị (Cheats)',
    description: 'Cho phép chạy các lệnh như /give, /tp, /gamemode.',
    group: 'basic',
    type: 'boolean',
  },
  {
    key: 'max-players',
    label: 'Số người chơi tối đa',
    description: 'Giới hạn người chơi truy cập cùng lúc.',
    group: 'basic',
    type: 'number',
  },
  {
    key: 'level-name',
    label: 'Tên thư mục thế giới',
    description: 'Tên thư mục bên trong worlds/ dùng để tải thế giới.',
    group: 'world',
    type: 'text',
  },
  {
    key: 'level-seed',
    label: 'Seed thế giới',
    description: 'Chuỗi seed dùng khi tạo thế giới mới.',
    group: 'world',
    type: 'text',
  },
  {
    key: 'level-type',
    label: 'Loại địa hình (level-type)',
    description: 'DEFAULT (mặc định) hoặc FLAT (thế giới phẳng).',
    group: 'world',
    type: 'select',
    options: [
      { value: 'DEFAULT', label: 'Mặc định (DEFAULT)' },
      { value: 'FLAT', label: 'Thế giới phẳng (FLAT)' },
      { value: 'LEGACY', label: 'Cổ điển (LEGACY)' },
    ],
  },
  {
    key: 'texturepack-required',
    label: 'Bắt buộc tải gói tài nguyên',
    description: 'Yêu cầu người chơi chấp nhận Resource Pack của máy chủ trước khi vào.',
    group: 'world',
    type: 'boolean',
  },
  {
    key: 'server-port',
    label: 'Cổng IPv4 (UDP)',
    description: 'Cổng mặc định của Minecraft Bedrock là 19132.',
    group: 'network',
    type: 'number',
  },
  {
    key: 'server-portv6',
    label: 'Cổng IPv6 (UDP)',
    description: 'Cổng IPv6 mặc định là 19133.',
    group: 'network',
    type: 'number',
  },
  {
    key: 'view-distance',
    label: 'Tầm nhìn tối đa (Chunks)',
    description: 'Số chunk tối đa gửi tới người chơi (khuyến nghị 8–16 để đỡ tốn RAM).',
    group: 'network',
    type: 'number',
  },
  {
    key: 'tick-distance',
    label: 'Khoảng cách mô phỏng (Tick distance)',
    description: 'Phạm vi chunk xung quanh người chơi được cập nhật logic (4–12).',
    group: 'network',
    type: 'number',
  },
  {
    key: 'player-idle-timeout',
    label: 'Tự kick khi treo máy (phút)',
    description: 'Đặt 0 để tắt tự động ngắt kết nối khi AFK.',
    group: 'network',
    type: 'number',
  },
  {
    key: 'online-mode',
    label: 'Xác thực tài khoản Xbox Live (online-mode)',
    description: 'Nên bật để bảo vệ máy chủ khỏi giả mạo tài khoản.',
    group: 'security',
    type: 'boolean',
  },
  {
    key: 'allow-list',
    label: 'Bật danh sách cho phép (Allowlist)',
    description: 'Chỉ những người chơi có tên trong allowlist.json mới được vào.',
    group: 'security',
    type: 'boolean',
  },
  {
    key: 'default-player-permission-level',
    label: 'Quyền mặc định của người chơi mới',
    description: 'Khách (visitor), Thành viên (member) hoặc Quản trị (operator).',
    group: 'security',
    type: 'select',
    options: [
      { value: 'visitor', label: 'Khách (visitor)' },
      { value: 'member', label: 'Thành viên (member)' },
      { value: 'operator', label: 'Quản trị viên (operator)' },
    ],
  },
  {
    key: 'server-authoritative-movement',
    label: 'Chống hack di chuyển phía máy chủ',
    description: 'Kiểm tra chuyển động trên máy chủ để hạn chế gian lận.',
    group: 'security',
    type: 'select',
    options: [
      { value: 'client-auth', label: 'Tin tưởng client (client-auth)' },
      { value: 'server-auth', label: 'Máy chủ kiểm tra (server-auth)' },
      { value: 'server-auth-with-rewind', label: 'Kiểm tra + đồng bộ mượt (recommended)' },
    ],
  },
];

const JAVA_SETTING_DEFS: SettingDef[] = [
  {
    key: 'motd',
    label: 'Tên hiển thị máy chủ (MOTD)',
    description: 'Dòng mô tả hiển thị trong danh sách máy chủ Minecraft Java.',
    group: 'basic',
    type: 'text',
  },
  {
    key: 'gamemode',
    label: 'Chế độ chơi mặc định',
    description: 'Chế độ chơi gán cho người chơi mới vào thế giới.',
    group: 'basic',
    type: 'select',
    options: [
      { value: 'survival', label: 'Sinh tồn (survival)' },
      { value: 'creative', label: 'Sáng tạo (creative)' },
      { value: 'adventure', label: 'Phiêu lưu (adventure)' },
    ],
  },
  {
    key: 'difficulty',
    label: 'Độ khó',
    description: 'Mức sát thương và độ nguy hiểm của quái vật.',
    group: 'basic',
    type: 'select',
    options: [
      { value: 'peaceful', label: 'Hòa bình (peaceful)' },
      { value: 'easy', label: 'Dễ (easy)' },
      { value: 'normal', label: 'Thường (normal)' },
      { value: 'hard', label: 'Khó (hard)' },
    ],
  },
  {
    key: 'enable-command-block',
    label: 'Bật Khối Lệnh (Command Blocks)',
    description: 'Cho phép đặt và chạy lệnh trong Command Block.',
    group: 'basic',
    type: 'boolean',
  },
  {
    key: 'pvp',
    label: 'Cho phép PvP',
    description: 'Cho phép người chơi tấn công lẫn nhau.',
    group: 'basic',
    type: 'boolean',
  },
  {
    key: 'max-players',
    label: 'Số người chơi tối đa',
    description: 'Giới hạn người chơi truy cập cùng lúc.',
    group: 'basic',
    type: 'number',
  },
  {
    key: 'level-name',
    label: 'Tên thư mục thế giới',
    description: 'Mặc định là world (đi kèm world_nether và world_the_end).',
    group: 'world',
    type: 'text',
  },
  {
    key: 'level-seed',
    label: 'Seed thế giới',
    description: 'Chuỗi seed dùng khi tạo thế giới mới.',
    group: 'world',
    type: 'text',
  },
  {
    key: 'spawn-protection',
    label: 'Bán kính bảo vệ điểm hồi sinh',
    description: 'Số khối quanh điểm spawn chỉ OP mới được phá (0 = tắt bảo vệ).',
    group: 'world',
    type: 'number',
  },
  {
    key: 'server-port',
    label: 'Cổng Java (TCP)',
    description: 'Cổng mặc định của Minecraft Java là 25565.',
    group: 'network',
    type: 'number',
  },
  {
    key: 'view-distance',
    label: 'Tầm nhìn tối đa (Chunks)',
    description: 'Số chunk gửi tới người chơi (khuyến nghị 8–10 trên container web).',
    group: 'network',
    type: 'number',
  },
  {
    key: 'simulation-distance',
    label: 'Khoảng cách mô phỏng (Simulation distance)',
    description: 'Phạm vi chunk xung quanh người chơi cập nhật mob/redstone (khuyến nghị 6–8).',
    group: 'network',
    type: 'number',
  },
  {
    key: 'online-mode',
    label: 'Xác thực tài khoản Mojang/Microsoft (online-mode)',
    description: 'Bật để chỉ cho tài khoản bản quyền; tắt nếu chơi chế độ offline/LAN.',
    group: 'security',
    type: 'boolean',
  },
  {
    key: 'white-list',
    label: 'Bật danh sách cho phép (Whitelist)',
    description: 'Chỉ những người chơi có tên trong whitelist.json mới được vào.',
    group: 'security',
    type: 'boolean',
  },
];

const GROUP_LABELS: Record<SettingDef['group'], string> = {
  basic: 'Cơ bản & Lối chơi',
  world: 'Thế giới & Bảo vệ',
  network: 'Mạng & Hiệu năng',
  security: 'Bảo mật & Phân quyền',
};

export function ConfigView({ server, onServerUpdated, onNotify }: ConfigViewProps) {
  const [props, setProps] = useState<Record<string, string>>({});
  const [original, setOriginal] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const activeDefs = server.engine === 'bedrock' ? BEDROCK_SETTING_DEFS : JAVA_SETTING_DEFS;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getProperties(server.id)
      .then((res) => {
        if (!cancelled) {
          setProps(res.properties);
          setOriginal(res.properties);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onNotify(err instanceof Error ? err.message : 'Không thể tải cấu hình.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [server.id, onNotify]);

  const isDirty = useMemo(() => {
    const keys = new Set([...Object.keys(props), ...Object.keys(original)]);
    for (const k of keys) {
      if ((props[k] ?? '') !== (original[k] ?? '')) return true;
    }
    return false;
  }, [props, original]);

  const knownKeys = useMemo(() => new Set(activeDefs.map((d) => d.key)), [activeDefs]);

  const filteredDefs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeDefs;
    return activeDefs.filter(
      (d) =>
        d.key.toLowerCase().includes(q) ||
        d.label.toLowerCase().includes(q) ||
        d.description.toLowerCase().includes(q)
    );
  }, [search, activeDefs]);

  const extraKeys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.keys(props)
      .filter((k) => !knownKeys.has(k))
      .filter((k) => !q || k.toLowerCase().includes(q) || (props[k] || '').toLowerCase().includes(q))
      .sort();
  }, [props, knownKeys, search]);

  const updateKey = (key: string, val: string) => {
    setProps((prev) => ({ ...prev, [key]: val }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await api.saveProperties(server.id, props);
      setProps(res.properties);
      setOriginal(res.properties);
      onServerUpdated(res.server);
      onNotify(
        server.status === 'running'
          ? 'Đã lưu server.properties. Hãy khởi động lại máy chủ để áp dụng thay đổi.'
          : 'Đã lưu cấu hình server.properties thành công.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu cấu hình thất bại.', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-10 text-center text-xs text-slate-400">
        Đang đọc tệp server.properties...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm thông số (ví dụ: gamemode, port, view-distance)..."
            className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              showAdvanced
                ? 'bg-white/[0.1] border-white/20 text-white'
                : 'border-white/[0.1] text-slate-300 hover:bg-white/[0.05]'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Thông số nâng cao ({extraKeys.length})</span>
          </button>
          {isDirty && (
            <button
              type="button"
              onClick={() => setProps(original)}
              className="h-9 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-300 flex items-center gap-1.5 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Hoàn tác</span>
            </button>
          )}
          <button
            type="button"
            disabled={!isDirty || saving}
            onClick={handleSave}
            className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Đang lưu...' : 'Lưu cấu hình'}</span>
          </button>
        </div>
      </div>

      {/* Grouped Settings */}
      {(['basic', 'world', 'network', 'security'] as const).map((group) => {
        const items = filteredDefs.filter((d) => d.group === group);
        if (items.length === 0) return null;
        return (
          <section
            key={group}
            className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden"
          >
            <div className="px-5 py-3 border-b border-white/[0.08] bg-[#0E131B]">
              <h3 className="text-sm font-semibold text-white">{GROUP_LABELS[group]}</h3>
            </div>
            <div className="divide-y divide-white/[0.06]">
              {items.map((def) => {
                const value = props[def.key] ?? '';
                return (
                  <div
                    key={def.key}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-100">{def.label}</div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {def.description}{' '}
                        <span className="font-mono text-slate-500">({def.key})</span>
                      </div>
                    </div>
                    <div className="sm:w-64 shrink-0">
                      {def.type === 'boolean' ? (
                        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0F14] border border-white/[0.08]">
                          <button
                            type="button"
                            onClick={() => updateKey(def.key, 'true')}
                            className={`h-8 rounded-md text-xs font-medium transition-colors ${
                              value === 'true'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            Bật (true)
                          </button>
                          <button
                            type="button"
                            onClick={() => updateKey(def.key, 'false')}
                            className={`h-8 rounded-md text-xs font-medium transition-colors ${
                              value !== 'true'
                                ? 'bg-[#1D2634] text-white'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            Tắt (false)
                          </button>
                        </div>
                      ) : def.type === 'select' && def.options ? (
                        <select
                          value={value}
                          onChange={(e) => updateKey(def.key, e.target.value)}
                          className="w-full h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white focus:outline-none focus:border-emerald-500"
                        >
                          {!def.options.some((o) => o.value === value) && value && (
                            <option value={value}>{value}</option>
                          )}
                          {def.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={def.type === 'number' ? 'number' : 'text'}
                          value={value}
                          onChange={(e) => updateKey(def.key, e.target.value)}
                          className="w-full h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {/* Extra / Advanced raw properties */}
      {showAdvanced && extraKeys.length > 0 && (
        <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-white/[0.08] bg-[#0E131B]">
            <h3 className="text-sm font-semibold text-white">Tất cả thông số nâng cao khác</h3>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {extraKeys.map((key) => (
              <div
                key={key}
                className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <span className="font-mono text-xs text-slate-300">{key}</span>
                <input
                  type="text"
                  value={props[key] ?? ''}
                  onChange={(e) => updateKey(key, e.target.value)}
                  className="sm:w-64 h-8 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
