import React, { useState } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase';

export function AuthGate() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code =
        typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : '';
      if (code === 'auth/popup-closed-by-user') {
        setError('Bạn đã đóng cửa sổ đăng nhập Google. Hãy bấm lại để tiếp tục.');
      } else if (code === 'auth/popup-blocked') {
        setError('Trình duyệt đang chặn cửa sổ bật lên (popup). Hãy cho phép popup cho trang này rồi thử lại.');
      } else if (code === 'auth/unauthorized-domain') {
        setError(
          `Tên miền "${window.location.hostname}" chưa được cấp phép trong Firebase. Hãy vào Firebase Console → Authentication → Settings → Authorized domains và thêm "${window.location.hostname}".`
        );
      } else {
        setError(err instanceof Error ? err.message : 'Đăng nhập Google thất bại.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F14] text-[#E6EDF3] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#121821] border border-white/[0.08] rounded-xl p-8">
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

        <h2 className="text-xl font-semibold text-white mb-2">
          Đăng nhập bằng tài khoản Google
        </h2>
        <p className="text-sm text-slate-400 leading-relaxed mb-6">
          Không cần nhớ thêm mật khẩu riêng. Đăng nhập một lần bằng Google, hệ thống sẽ tự động lưu phiên làm việc, tách riêng máy chủ theo tài khoản của bạn và đồng bộ sẵn cấu hình lên Firebase.
        </p>

        {error && (
          <div className="mb-4 flex items-start gap-2.5 p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGoogleSignIn()}
          className="w-full h-11 px-4 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
        >
          <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0" aria-hidden="true">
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
          <span>{loading ? 'Đang mở đăng nhập Google...' : 'Tiếp tục với Google'}</span>
        </button>

        <div className="mt-6 pt-5 border-t border-white/[0.06] flex items-start gap-2.5 text-xs text-slate-400 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Mọi yêu cầu điều khiển máy chủ và quản lý tệp đều được xác thực trực tiếp bằng mã chữ ký Google ID Token trên máy chủ.
          </span>
        </div>
      </div>
    </div>
  );
}
