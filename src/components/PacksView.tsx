import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Package, Upload, Layers, Palette } from 'lucide-react';
import type { InstalledPack } from '../../server/types';
import { api } from '../lib/api';

interface PacksViewProps {
  serverId: string;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function PacksView({ serverId, onNotify }: PacksViewProps) {
  const [packs, setPacks] = useState<InstalledPack[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadPacks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listPacks(serverId);
      setPacks(res.packs);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đọc danh sách addon.', 'error');
    } finally {
      setLoading(false);
    }
  }, [serverId, onNotify]);

  useEffect(() => {
    void loadPacks();
  }, [loadPacks]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await api.uploadPack(serverId, file);
      setPacks(res.packs);
      onNotify(
        `Đã cài đặt và kích hoạt ${res.installed.length} gói từ "${file.name}". Khởi động lại máy chủ để áp dụng.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cài đặt addon thất bại.', 'error');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleToggle = async (pack: InstalledPack) => {
    try {
      const res = await api.togglePack(serverId, {
        uuid: pack.uuid,
        type: pack.type,
        version: pack.version,
        enabled: !pack.enabled,
      });
      setPacks(res.packs);
      onNotify(
        `${!pack.enabled ? 'Đã bật' : 'Đã tắt'} gói "${pack.name}". Khởi động lại máy chủ để áp dụng.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đổi trạng thái gói.', 'error');
    }
  };

  const behaviorPacks = packs.filter((p) => p.type === 'behavior');
  const resourcePacks = packs.filter((p) => p.type === 'resource');

  return (
    <div className="space-y-6">
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-white">Cài đặt Addon (.mcpack / .mcaddon)</h2>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            Hệ thống tự động đọc <span className="font-mono text-slate-300">manifest.json</span>, phân loại vào thư mục <span className="font-mono text-slate-300">behavior_packs</span> hoặc <span className="font-mono text-slate-300">resource_packs</span> và ghi vào tệp cấu hình thế giới hiện tại.
          </p>
        </div>
        <div className="shrink-0">
          <input
            ref={inputRef}
            type="file"
            accept=".mcpack,.mcaddon,.zip"
            className="hidden"
            onChange={handleUpload}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="h-10 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            <span>{uploading ? 'Đang cài gói...' : 'Tải lên .mcpack / .mcaddon'}</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-10 text-center text-xs text-slate-500">
          Đang quét các gói addon đã cài...
        </div>
      ) : packs.length === 0 ? (
        <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-10 text-center">
          <Package className="w-8 h-8 text-slate-600 mx-auto mb-3" />
          <div className="text-sm font-medium text-slate-200">Chưa có Addon tùy chỉnh nào</div>
          <p className="text-xs text-slate-500 mt-1">
            Tải lên tệp .mcpack hoặc .mcaddon để thêm vật phẩm, quái vật, kịch bản hoặc gói đồ họa cho thế giới.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {[
            { title: 'Behavior Packs (Hành vi & Kịch bản)', icon: Layers, list: behaviorPacks },
            { title: 'Resource Packs (Tài nguyên & Đồ họa)', icon: Palette, list: resourcePacks },
          ].map(({ title, icon: Icon, list }) => (
            <section
              key={title}
              className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-white/[0.08] bg-[#0E131B] flex items-center gap-2">
                <Icon className="w-4 h-4 text-slate-400" />
                <h3 className="text-sm font-semibold text-white">
                  {title} ({list.length})
                </h3>
              </div>
              {list.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">Chưa có gói nào.</div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {list.map((pack) => (
                    <div
                      key={`${pack.type}-${pack.uuid}-${pack.folderName}`}
                      className="px-5 py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-white truncate">{pack.name}</div>
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          {pack.description || pack.folderName}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 mt-1">
                          v{pack.version.join('.')} · {pack.uuid.slice(0, 18)}…
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggle(pack)}
                        className={`h-8 px-3 rounded-lg text-xs font-medium shrink-0 transition-colors ${
                          pack.enabled
                            ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            : 'bg-white/[0.06] hover:bg-white/[0.12] text-slate-300'
                        }`}
                      >
                        {pack.enabled ? 'Đang bật' : 'Đang tắt'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
