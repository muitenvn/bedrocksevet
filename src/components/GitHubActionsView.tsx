import React, { useEffect, useState } from 'react';
import { Copy, Check, Download, AlertTriangle, GitBranch } from 'lucide-react';
import type { ServerSummary } from '../../server/types';
import { api } from '../lib/api';

interface GitHubActionsViewProps {
  server: ServerSummary | null;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function GitHubActionsView({ server, onNotify }: GitHubActionsViewProps) {
  const [workflowText, setWorkflowText] = useState('');
  const [workflowPath, setWorkflowPath] = useState('.github/workflows/bedrock-server.yml');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .getBedrockWorkflow()
      .then((res) => {
        setWorkflowPath(res.path);
        setWorkflowText(res.content);
      })
      .catch(() => {
        setWorkflowText('# Không thể đọc tệp .github/workflows/bedrock-server.yml');
      });
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(workflowText);
      setCopied(true);
      onNotify('Đã sao chép nội dung file GitHub Actions.', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify('Trình duyệt chặn sao chép tự động, hãy chọn và copy thủ công.', 'error');
    }
  };

  const handleDownload = () => {
    const blob = new Blob([workflowText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bedrock-server.yml';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Important GitHub Actions Risk & Limit Warning */}
      <div className="bg-[#121821] border border-amber-500/35 rounded-xl p-5 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
          <div className="text-sm font-semibold text-amber-300">
            Cảnh báo quan trọng khi chạy máy chủ game trên GitHub Actions
          </div>
          <p>
            1. <strong className="text-white">Giới hạn 6 giờ mỗi lượt chạy:</strong> GitHub Actions tự dừng job sau tối đa 6 giờ. File workflow đã được cài sẵn hẹn giờ gửi lệnh <span className="font-mono text-slate-200">stop</span> và tự đóng gói bản sao lưu thế giới vào GitHub Artifacts trước khi hết giờ.
          </p>
          <p>
            2. <strong className="text-white">Rủi ro điều khoản GitHub (ToS):</strong> GitHub không khuyến khích dùng gói Actions miễn phí để treo máy chủ game 24/7 liên tục. Nếu lạm dụng nhiều giờ liên tiếp, tài khoản có thể bị hạn chế Actions. Hãy chỉ dùng để thử nghiệm hoặc chơi ngắn hạn với bạn bè.
          </p>
          <p>
            3. <strong className="text-white">Kết nối UDP qua Playit.gg:</strong> Runner của GitHub không mở trực tiếp cổng UDP 19132, nên workflow hỗ trợ tự chạy <span className="font-mono text-slate-200">playit.gg</span> nếu bạn thêm secret <span className="font-mono text-emerald-300">PLAYIT_SECRET_KEY</span>.
          </p>
        </div>
      </div>

      {/* 3-Step Setup Guide */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4">
          <div className="text-xs font-mono text-emerald-400 mb-1">Bước 01</div>
          <div className="text-sm font-semibold text-white mb-1">Đưa mã nguồn lên GitHub</div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Dự án đã tạo sẵn 2 file workflow trong <span className="font-mono text-slate-200">.github/workflows/</span> gồm <span className="font-mono text-slate-200">bedrock-server.yml</span> (chạy server Bedrock) và <span className="font-mono text-slate-200">ci-build.yml</span> (kiểm tra build).
          </p>
        </div>

        <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4">
          <div className="text-xs font-mono text-emerald-400 mb-1">Bước 02</div>
          <div className="text-sm font-semibold text-white mb-1">Thêm Secret Playit.gg</div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Tạo tunnel Minecraft Bedrock (UDP 19132) miễn phí trên <span className="font-mono text-slate-200">playit.gg</span>, lấy Secret Key rồi dán vào <span className="text-slate-200">Settings → Secrets and variables → Actions → PLAYIT_SECRET_KEY</span>.
          </p>
        </div>

        <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4">
          <div className="text-xs font-mono text-emerald-400 mb-1">Bước 03</div>
          <div className="text-sm font-semibold text-white mb-1">Bấm Run Workflow</div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Vào tab <span className="text-slate-200">Actions → Chạy Server Minecraft Bedrock → Run workflow</span>, chọn chế độ chơi, độ khó, số phút chạy rồi bấm chạy. Khi xong nhớ tải Artifact sao lưu thế giới.
          </p>
        </div>
      </div>

      {/* Workflow File Viewer */}
      <section className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranch className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-mono text-xs text-white truncate">{workflowPath}</span>
            {server && (
              <span className="text-xs text-slate-500 hidden sm:inline">
                · Đồng bộ cấu hình sẵn cho máy chủ {server.name}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="h-8 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Đã sao chép' : 'Sao chép YAML'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Tải file .yml</span>
            </button>
          </div>
        </div>
        <pre className="p-5 bg-[#080B0F] overflow-x-auto max-h-[520px] font-mono text-xs leading-relaxed text-slate-200">
          <code>{workflowText}</code>
        </pre>
      </section>
    </div>
  );
}
