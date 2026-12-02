import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, Mail, ShieldCheck } from 'lucide-react';
import { api, setSessionToken, type AuthUserInfo } from '../lib/api';
import { signInWithGoogle } from '../lib/firebase';

interface AuthGateProps {
  hasAnyUser: boolean;
  onEmailAuthenticated: (user: AuthUserInfo, token: string) => void;
}

export function AuthGate({ hasAnyUser, onEmailAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>(() =>
    hasAnyUser ? 'login' : 'register'
  );
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestRegister, setSuggestRegister] = useState(false);

  useEffect(() => {
    if (!hasAnyUser) {
      setMode('register');
    }
  }, [hasAnyUser]);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuggestRegister(false);

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Vui lòng nhập đúng địa chỉ Gmail (ví dụ: tenban@gmail.com).');
      return;
    }
    if (password.length < 6) {
      setError('Mật khẩu cần ít nhất 6 ký tự.');
      return;
    }

    setLoading(true);
    try {
      const res =
        mode === 'register'
          ? await api.registerEmail(cleanEmail, password, name.trim() || undefined)
          : await api.loginEmail(cleanEmail, password);
      setSessionToken(res.token);
      onEmailAuthenticated(res.user, res.token);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không thể kết nối máy chủ đăng nhập. Vui lòng thử lại.';
      setError(msg);
      if (mode === 'login' && msg.includes('chưa có tài khoản')) {
        setSuggestRegister(true);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setSuggestRegister(false);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : '';
      if (code === 'auth/popup-closed-by-user') {
        setError('Bạn đã đóng cửa sổ đăng nhập Google.');
      } else if (code === 'auth/popup-blocked') {
        setError(
          'Trình duyệt đang chặn cửa sổ bật lên (popup). Hãy dùng cách nhập Gmail + Mật khẩu ở trên.'
        );
      } else {
        setError(
          'Đăng nhập nhanh bằng Google không khả dụng trên trình duyệt này. Bạn cứ dùng Gmail + Mật khẩu ở ngay phía trên là vào được luôn.'
        );
      }
    } finally {
      setGoogleLoading(false);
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

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0F14] border border-white/[0.08] mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
              setSuggestRegister(false);
            }}
            className={`h-9 rounded-md text-xs font-semibold transition-colors ${
              mode === 'register'
                ? 'bg-[#1A2433] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Tạo tài khoản mới
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
              setSuggestRegister(false);
            }}
            className={`h-9 rounded-md text-xs font-semibold transition-colors ${
              mode === 'login' ? 'bg-[#1A2433] text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Đã có tài khoản
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed mb-5">
          {mode === 'register'
            ? 'Nhập Gmail và đặt 1 mật khẩu riêng (tối thiểu 6 ký tự) để tạo tài khoản ngay — không cần cài đặt Firebase hay bật xác thực 2 bước.'
            : 'Nhập Gmail và mật khẩu bảng điều khiển bạn đã tạo trước đó.'}
        </p>

        <form onSubmit={handleEmailSubmit} noValidate className="space-y-3.5">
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
            <div className="relative">
              <input
                id="auth-pass"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Tối thiểu 6 ký tự..."
                className="w-full h-10 pl-3 pr-10 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300 space-y-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                <span>{error}</span>
              </div>
              {suggestRegister && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                    setSuggestRegister(false);
                  }}
                  className="w-full h-8 rounded bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 font-medium transition-colors"
                >
                  Chuyển sang Tạo tài khoản mới với Gmail này
                </button>
              )}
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
                ? 'Tạo tài khoản & vào ngay'
                : 'Đăng nhập'}
            </span>
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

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

        <div className="mt-5 pt-4 border-t border-white/[0.06] flex items-start gap-2.5 text-[11px] text-slate-500 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Không dùng mật khẩu thật của hộp thư Gmail — hãy đặt 1 mật khẩu riêng cho trang này. Phiên đăng nhập tự động giữ 30 ngày.
          </span>
        </div>
      </div>
    </div>
  );
}
