import React, { useState } from 'react';
import { Lock, ShieldCheck, ArrowRight, AlertCircle } from 'lucide-react';
import { api, setAuthToken } from '../lib/api';

interface AuthGateProps {
  configured: boolean;
  viaEnv: boolean;
  onAuthenticated: () => void;
}

export function AuthGate({ configured, viaEnv, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!configured) {
      if (password.length < 6) {
        setError('Mật khẩu cần ít nhất 6 ký tự.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Mật khẩu xác nhận chưa khớp.');
        return;
      }
    }

    setLoading(true);
    try {
      const res = configured
        ? await api.loginAdmin(password)
        : await api.claimAdmin(password);
      setAuthToken(res.token);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F14] text-[#E6EDF3] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#121821] border border-white/[0.08] rounded-xl p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-lg bg-emerald-600/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            {configured ? <Lock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white">BedrockForge</h1>
            <p className="text-xs text-slate-400">
              Bảng điều khiển máy chủ Minecraft Bedrock
            </p>
          </div>
        </div>

        <h2 className="text-xl font-semibold text-white mb-2">
          {configured ? 'Đăng nhập quản trị' : 'Thiết lập mật khẩu quản trị lần đầu'}
        </h2>
        <p className="text-sm text-slate-400 leading-relaxed mb-6">
          {configured
            ? viaEnv
              ? 'Nhập mật khẩu quản trị đã cấu hình trong biến môi trường để điều khiển máy chủ và tệp tin.'
              : 'Nhập mật khẩu quản trị để mở bảng điều khiển máy chủ Minecraft Bedrock.'
            : 'Vì bảng điều khiển có quyền chạy máy chủ và sửa tệp tin trực tiếp, hãy đặt một mật khẩu quản trị để bảo vệ phiên làm việc của bạn.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="admin-pass" className="block text-xs font-medium text-slate-300 mb-1.5">
              Mật khẩu quản trị
            </label>
            <input
              id="admin-pass"
              type="password"
              autoFocus
              required
              minLength={configured ? 1 : 6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={configured ? 'Nhập mật khẩu...' : 'Tối thiểu 6 ký tự...'}
              className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
            />
          </div>

          {!configured && (
            <div>
              <label htmlFor="admin-pass-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                Nhập lại mật khẩu
              </label>
              <input
                id="admin-pass-confirm"
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Xác nhận mật khẩu..."
                className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full h-11 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors"
          >
            <span>
              {loading
                ? 'Đang xử lý...'
                : configured
                ? 'Mở bảng điều khiển'
                : 'Lưu mật khẩu và bắt đầu'}
            </span>
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        <p className="mt-6 pt-5 border-t border-white/[0.06] text-xs text-slate-500 leading-relaxed">
          Mật khẩu được băm bằng scrypt trên máy chủ; phiên đăng nhập chỉ lưu tạm trong bộ nhớ trình duyệt. Bạn có thể cấu hình cố định qua biến <span className="font-mono text-slate-300">PANEL_ADMIN_PASSWORD</span>.
        </p>
      </div>
    </div>
  );
}
