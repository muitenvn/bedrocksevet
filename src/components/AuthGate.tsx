import React, { useState } from 'react';
import { AlertCircle, ArrowRight, Mail, ShieldCheck } from 'lucide-react';
import {
  api,
  getApiBaseUrl,
  isGitHubPagesHost,
  setApiBaseUrl,
  setSessionToken,
  type AuthUserInfo,
} from '../lib/api';
import { signInWithGoogle } from '../lib/firebase';

interface AuthGateProps {
  onEmailAuthenticated: (user: AuthUserInfo, token: string) => void;
}

export function AuthGate({ onEmailAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onGitHubPages = isGitHubPagesHost();
  const [showBackendConfig, setShowBackendConfig] = useState(false);
  const [backendUrl, setBackendUrl] = useState(() => getApiBaseUrl());

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'register') {
      if (password.length < 8) {
        setError('Mật khẩu cần ít nhất 8 ký tự để bảo vệ máy chủ của bạn.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Mật khẩu nhập lại chưa khớp.');
        return;
      }
    }

    setLoading(true);
    try {
      const res =
        mode === 'register'
          ? await api.registerEmail(email.trim(), password, name.trim() || undefined)
          : await api.loginEmail(email.trim(), password);
      setSessionToken(res.token);
      onEmailAuthenticated(res.user, res.token);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Không thể kết nối máy chủ đăng nhập. Kiểm tra lại đường dẫn máy chủ hoặc thử lại.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : '';
      if (code === 'auth/popup-closed-by-user') {
        setError('Bạn đã đóng cửa sổ đăng nhập Google.');
      } else if (code === 'auth/popup-blocked') {
        setError('Trình duyệt đang chặn cửa sổ bật lên (popup). Hãy dùng cách nhập Gmail + Mật khẩu ở trên.');
      } else if (code === 'auth/unauthorized-domain') {
        setError(
          `Tên miền "${window.location.hostname}" chưa hỗ trợ nút Google nhanh. Hãy dùng đăng nhập bằng Gmail + Mật khẩu ngay ở phía trên (không cần cài đặt Firebase).`
        );
      } else {
        setError(err instanceof Error ? err.message : 'Đăng nhập Google thất bại.');
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSaveBackendUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const clean = setApiBaseUrl(backendUrl);
      setBackendUrl(clean);
      setShowBackendConfig(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Địa chỉ máy chủ không hợp lệ.');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F14] text-[#E6EDF3] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#121821] border border-white/[0.08] rounded-xl p-7 sm:p-8">
        <div className="flex items-center gap-3 mb-6">
          <svg viewBox="0 0 28 28" className="w-9 h-9 shrink-0" aria-hidden="true">
            <polygon points="14,2 25,8 14,14 3,8" fill="#22C55E" />
            <polygon points="3,8 14,14 14,26 3,20" fill="#15803D" />
            <polygon points="25,8 14,14 14,26 25,20" fill="#166534" />
          </svg>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white">BedrockForge</h1>
            <p className="text-xs text-slate-400">
              Quản lý máy chủ Minecraft Bedrock &amp; Java
            </p>
          </div>
        </div>

        {/* Mode Switcher: Login vs Register */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0F14] border border-white/[0.08] mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`h-9 rounded-md text-xs font-semibold transition-colors ${
              mode === 'login' ? 'bg-[#1A2433] text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Đăng nhập Gmail
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`h-9 rounded-md text-xs font-semibold transition-colors ${
              mode === 'register'
                ? 'bg-[#1A2433] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Tạo tài khoản mới
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed mb-5">
          {mode === 'login'
            ? 'Nhập Gmail và mật khẩu bảng điều khiển của bạn — không cần cài đặt Firebase hay bật xác thực 2 bước.'
            : 'Đăng ký trực tiếp bằng Gmail và một mật khẩu riêng (tối thiểu 8 ký tự). Lần sau trình duyệt sẽ tự động nhớ phiên đăng nhập.'}
        </p>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
              Địa chỉ Gmail
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tenban@gmail.com"
                className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Tên hiển thị (tùy chọn)
              </label>
              <input
                id="auth-name"
                type="text"
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ví dụ: Phúc"
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-pass" className="block text-xs font-medium text-slate-300 mb-1.5">
              Mật khẩu riêng cho bảng điều khiển
            </label>
            <input
              id="auth-pass"
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              required
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? 'Tối thiểu 8 ký tự...' : 'Nhập mật khẩu...'}
              className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {mode === 'register' && (
            <div>
              <label
                htmlFor="auth-pass-confirm"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Nhập lại mật khẩu
              </label>
              <input
                id="auth-pass-confirm"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Xác nhận mật khẩu..."
                className="w-full h-10 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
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
            className="w-full h-10 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors"
          >
            <span>
              {loading
                ? 'Đang xử lý...'
                : mode === 'register'
                ? 'Tạo tài khoản & vào bảng điều khiển'
                : 'Đăng nhập'}
            </span>
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        {/* Secondary Google Login option when running on AI Studio / Cloud Run */}
        {!onGitHubPages && (
          <>
            <div className="my-5 flex items-center gap-3 text-[11px] text-slate-500">
              <div className="flex-1 h-px bg-white/[0.08]" />
              <span>hoặc</span>
              <div className="flex-1 h-px bg-white/[0.08]" />
            </div>

            <button
              type="button"
              disabled={googleLoading}
              onClick={() => void handleGoogleSignIn()}
              className="w-full h-10 px-4 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3.02h3.88c2.27-2.09 3.54-5.17 3.54-8.89z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.02c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.12A11.99 11.99 0 0 0 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.27V6.61H1.27A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.27 5.39l4.01-3.12z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.78c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A11.99 11.99 0 0 0 1.27 6.61l4.01 3.12c.95-2.84 3.6-4.95 6.72-4.95z"
                />
              </svg>
              <span>{googleLoading ? 'Đang mở Google...' : 'Tiếp tục nhanh bằng Google'}</span>
            </button>
          </>
        )}

        {/* Remote Backend URL editor when opened from GitHub Pages */}
        {onGitHubPages && (
          <div className="mt-5 pt-4 border-t border-white/[0.06]">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Máy chủ điều khiển</span>
              <button
                type="button"
                onClick={() => setShowBackendConfig((v) => !v)}
                className="text-emerald-400 hover:text-emerald-300"
              >
                {showBackendConfig ? 'Đóng' : 'Đổi link'}
              </button>
            </div>
            {showBackendConfig ? (
              <form onSubmit={handleSaveBackendUrl} className="mt-2 flex gap-2">
                <input
                  type="url"
                  value={backendUrl}
                  onChange={(e) => setBackendUrl(e.target.value)}
                  placeholder="https://..."
                  className="flex-1 h-8 px-2.5 rounded bg-[#0B0F14] border border-white/[0.1] font-mono text-[11px] text-white"
                />
                <button
                  type="submit"
                  className="h-8 px-3 rounded bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white whitespace-nowrap"
                >
                  Lưu
                </button>
              </form>
            ) : (
              <div className="mt-1 font-mono text-[11px] text-slate-500 truncate">{backendUrl}</div>
            )}
          </div>
        )}

        <div className="mt-5 pt-4 border-t border-white/[0.06] flex items-start gap-2.5 text-[11px] text-slate-500 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Mật khẩu được mã hóa bằng scrypt với muối ngẫu nhiên riêng từng tài khoản và khóa tạm thời khi nhập sai nhiều lần. Không dùng mật khẩu Gmail thật của bạn — hãy đặt mật khẩu riêng cho trang này.
          </span>
        </div>
      </div>
    </div>
  );
}
