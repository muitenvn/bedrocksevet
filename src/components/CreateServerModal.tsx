import React, { useState } from 'react';
import { X, Server, AlertCircle, Layers, Cpu, Smartphone } from 'lucide-react';
import type {
  BedrockChannel,
  BedrockReleaseInfo,
  ServerEngine,
  ServerSummary,
} from '../../server/types';
import { api } from '../lib/api';

interface CreateServerModalProps {
  releases: BedrockReleaseInfo | null;
  onClose: () => void;
  onCreated: (server: ServerSummary) => void;
}

const FALLBACK_PAPER_VERSIONS = ['1.21.11', '1.21.10', '1.21.8', '1.21.4'];

export function CreateServerModal({ releases, onClose, onCreated }: CreateServerModalProps) {
  const [engine, setEngine] = useState<ServerEngine>('bedrock');
  const [name, setName] = useState('Thế Giới Sinh Tồn');
  const [id, setId] = useState('survival-1');
  const [channel, setChannel] = useState<BedrockChannel>('release');
  const paperOptions =
    releases?.paperVersions && releases.paperVersions.length > 0
      ? releases.paperVersions
      : FALLBACK_PAPER_VERSIONS;
  const [paperVersion, setPaperVersion] = useState(paperOptions[0] || '1.21.11');
  const [gamemode, setGamemode] = useState<'survival' | 'creative' | 'adventure'>('survival');
  const [difficulty, setDifficulty] = useState<'peaceful' | 'easy' | 'normal' | 'hard'>('normal');
  const [maxPlayers, setMaxPlayers] = useState(10);
  const [allowCheats, setAllowCheats] = useState(true);
  const [levelSeed, setLevelSeed] = useState('');
  const [port, setPort] = useState('');
  const [bedrockPort, setBedrockPort] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.createServer({
        id: id.trim().toLowerCase(),
        name: name.trim(),
        engine,
        channel,
        paperVersion: engine === 'bedrock' ? undefined : paperVersion,
        gamemode,
        difficulty,
        maxPlayers,
        allowCheats,
        levelSeed: levelSeed.trim(),
        port: port.trim() ? Number(port) : undefined,
        bedrockPort:
          engine === 'java-bedrock' && bedrockPort.trim() ? Number(bedrockPort) : undefined,
      });
      onCreated(res.server);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tạo máy chủ.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-server-title"
    >
      <div className="w-full max-w-2xl bg-[#121821] border border-white/[0.1] rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <Server className="w-5 h-5 text-emerald-400" />
            <h2 id="create-server-title" className="text-base font-semibold text-white">
              Tạo máy chủ Minecraft mới
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="w-9 h-9 rounded-lg hover:bg-white/[0.06] flex items-center justify-center text-slate-400 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5">
          {/* Engine Mode Selector */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-2">
              Chọn chế độ máy chủ
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setEngine('bedrock')}
                className={`text-left p-3.5 rounded-lg border transition-colors ${
                  engine === 'bedrock'
                    ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                    : 'bg-[#0B0F14] border-white/[0.08] text-slate-300 hover:border-white/20'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Bedrock thuần</span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Mojang BDS chính chủ · Cổng UDP 19132. Nhẹ, tối ưu cho điện thoại/console/Windows.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setEngine('java')}
                className={`text-left p-3.5 rounded-lg border transition-colors ${
                  engine === 'java'
                    ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                    : 'bg-[#0B0F14] border-white/[0.08] text-slate-300 hover:border-white/20'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Cpu className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Java thuần</span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  PaperMC chạy Java 21 · Cổng TCP 25565. Hỗ trợ cài plugin trong thư mục plugins/.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setEngine('java-bedrock')}
                className={`text-left p-3.5 rounded-lg border transition-colors ${
                  engine === 'java-bedrock'
                    ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                    : 'bg-[#0B0F14] border-white/[0.08] text-slate-300 hover:border-white/20'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Layers className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Java + Bedrock</span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  PaperMC + GeyserMC + Floodgate. Java (TCP) &amp; Bedrock (UDP) chơi chung 1 thế giới.
                </p>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Tên máy chủ hiển thị
              </label>
              <input
                type="text"
                required
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ví dụ: Sinh tồn cùng bạn bè"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Mã thư mục máy chủ (ID)
              </label>
              <input
                type="text"
                required
                pattern="[a-z0-9][a-z0-9-_]{1,31}"
                value={id}
                onChange={(e) => setId(e.target.value.toLowerCase().replace(/[^a-z0-9-_]/g, ''))}
                placeholder="survival-1"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
              />
              <p className="mt-1 text-xs text-slate-500">
                Chữ thường không dấu, số, dấu gạch ngang (2–32 ký tự).
              </p>
            </div>
          </div>

          {/* Engine-specific version selector */}
          {engine === 'bedrock' ? (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-2">
                Phiên bản Minecraft Bedrock chính chủ từ Mojang
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setChannel('release')}
                  className={`text-left p-3.5 rounded-lg border transition-colors ${
                    channel === 'release'
                      ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                      : 'bg-[#0B0F14] border-white/[0.08] text-slate-300 hover:border-white/20'
                  }`}
                >
                  <div className="text-sm font-semibold">Bản ổn định (Release)</div>
                  <div className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                    {releases?.release?.version
                      ? `Phiên bản ${releases.release.version}`
                      : 'Tự động tải bản mới nhất'}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setChannel('preview')}
                  className={`text-left p-3.5 rounded-lg border transition-colors ${
                    channel === 'preview'
                      ? 'bg-emerald-500/10 border-emerald-500/50 text-white'
                      : 'bg-[#0B0F14] border-white/[0.08] text-slate-300 hover:border-white/20'
                  }`}
                >
                  <div className="text-sm font-semibold">Bản thử nghiệm (Preview)</div>
                  <div className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                    {releases?.preview?.version
                      ? `Phiên bản ${releases.preview.version}`
                      : 'Tự động tải bản Preview'}
                  </div>
                </button>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-lg bg-[#0B0F14] border border-white/[0.08] space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Phiên bản PaperMC (Java 21 LTS)
                  </label>
                  <select
                    value={paperVersion}
                    onChange={(e) => setPaperVersion(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg bg-[#121821] border border-white/[0.1] font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
                  >
                    {paperOptions.map((ver) => (
                      <option key={ver} value={ver}>
                        PaperMC {ver}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="text-xs text-slate-400 leading-relaxed">
                  Lần đầu tạo máy chủ Java sẽ tự tải gói Java 21 (~45 MB) và PaperMC
                  {engine === 'java-bedrock'
                    ? ' kèm GeyserMC + Floodgate (~65 MB, người chơi Bedrock vào không cần tài khoản Java).'
                    : '.'}{' '}
                  Khi tạo máy chủ, bạn đồng ý với điều khoản Minecraft EULA của Mojang.
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Chế độ chơi
              </label>
              <select
                value={gamemode}
                onChange={(e) => setGamemode(e.target.value as 'survival' | 'creative' | 'adventure')}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="survival">Sinh tồn (Survival)</option>
                <option value="creative">Sáng tạo (Creative)</option>
                <option value="adventure">Phiêu lưu (Adventure)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Độ khó
              </label>
              <select
                value={difficulty}
                onChange={(e) =>
                  setDifficulty(e.target.value as 'peaceful' | 'easy' | 'normal' | 'hard')
                }
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="peaceful">Hòa bình (Peaceful)</option>
                <option value="easy">Dễ (Easy)</option>
                <option value="normal">Thường (Normal)</option>
                <option value="hard">Khó (Hard)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Số người chơi tối đa
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={maxPlayers}
                onChange={(e) => setMaxPlayers(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div
            className={`grid grid-cols-1 gap-4 ${
              engine === 'java-bedrock' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
            }`}
          >
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Seed thế giới (tùy chọn)
              </label>
              <input
                type="text"
                value={levelSeed}
                onChange={(e) => setLevelSeed(e.target.value)}
                placeholder="Để trống để tạo ngẫu nhiên"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {engine === 'bedrock'
                  ? 'Cổng Bedrock UDP (mặc định 19132)'
                  : 'Cổng Java TCP (mặc định 25565)'}
              </label>
              <input
                type="number"
                min={1024}
                max={65530}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={engine === 'bedrock' ? '19132' : '25565'}
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-sm text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            {engine === 'java-bedrock' && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Cổng Bedrock UDP (mặc định 19132)
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65530}
                  value={bedrockPort}
                  onChange={(e) => setBedrockPort(e.target.value)}
                  placeholder="19132"
                  className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono tabular-nums text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            )}
          </div>

          <label className="flex items-center gap-3 p-3.5 rounded-lg bg-[#0B0F14] border border-white/[0.08] cursor-pointer">
            <input
              type="checkbox"
              checked={allowCheats}
              onChange={(e) => setAllowCheats(e.target.checked)}
              className="w-4 h-4 accent-emerald-500 rounded"
            />
            <div>
              <div className="text-sm font-medium text-white">
                {engine === 'bedrock'
                  ? 'Cho phép lệnh quản trị (Allow Cheats)'
                  : 'Cho phép khối lệnh (Command Blocks)'}
              </div>
              <div className="text-xs text-slate-400">
                Cho phép chạy lệnh quản trị như /gamemode, /give, /tp, /time, /weather trực tiếp từ bảng điều khiển.
              </div>
            </div>
          </label>

          {error && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              className="h-10 px-4 rounded-lg border border-white/[0.1] text-sm text-slate-300 hover:bg-white/[0.05] transition-colors whitespace-nowrap"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-medium text-white transition-colors whitespace-nowrap"
            >
              {submitting
                ? 'Đang tạo và tải máy chủ...'
                : engine === 'bedrock'
                ? 'Tạo máy chủ Bedrock'
                : engine === 'java'
                ? 'Tạo máy chủ Java'
                : 'Tạo máy chủ Java + Bedrock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
