"use client";
import { useState, useEffect, useRef } from "react";

const AUTH_STORAGE_KEY = "auth_session";

// Kiểm tra phiên đăng nhập hợp lệ trong localStorage
export function getStoredAuth() {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.username || !session?.token) return null;
    if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

/* ====================== BỘ ICON SVG HIỆN ĐẠI ====================== */
const UserIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);

const LockIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

const EyeIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const EyeOffIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
    <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
    <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
    <line x1="2" x2="22" y1="2" y2="22" />
  </svg>
);

const AlertIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" x2="12" y1="8" y2="12" />
    <line x1="12" x2="12.01" y1="16" y2="16" />
  </svg>
);

const CheckCircleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
    <polyline points="22 4 12 14.01 9 11.01" />
  </svg>
);

const ShieldIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

/* ====================== COMPONENT CHÍNH ====================== */
export default function LoginPage({ onLoginSuccess } = {}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const passwordInputRef = useRef(null);

  const redirectToHome = (auth) => {
    if (typeof onLoginSuccess === "function") {
      onLoginSuccess(auth);
      return;
    }
    if (typeof window !== "undefined") {
      window.location.replace("/");
    }
  };

  // Tự động chuyển vào trang chính nếu đã có phiên đăng nhập còn hạn
  useEffect(() => {
    const existing = getStoredAuth();
    if (existing) {
      redirectToHome(existing);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Bật/tắt ẩn hiện mật khẩu mượt mà:
  // - Dùng onMouseDown preventDefault để không làm mất focus khỏi ô password
  // - Giữ nguyên vị trí con trỏ (selectionStart/End) khi đổi type="password" <-> "text"
  const handleTogglePassword = (e) => {
    e.preventDefault();
    const input = passwordInputRef.current;
    const start = input?.selectionStart ?? password.length;
    const end = input?.selectionEnd ?? password.length;

    setShowPassword((prev) => !prev);

    requestAnimationFrame(() => {
      if (input && document.activeElement === input) {
        input.setSelectionRange(start, end);
      }
    });
  };

  const handleKeyState = (e) => {
    if (typeof e.getModifierState === "function") {
      setCapsLockOn(e.getModifierState("CapsLock"));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;

    setError("");
    setNotice("");

    const cleanUser = username.trim();
    const cleanPass = password.trim();

    if (!cleanUser) {
      setError("Vui lòng nhập tên đăng nhập.");
      return;
    }
    if (!cleanPass) {
      setError("Vui lòng nhập mật khẩu.");
      passwordInputRef.current?.focus();
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: cleanUser, password: cleanPass }),
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || json?.status !== "success" || !json?.auth) {
        throw new Error(json?.message || "Tên đăng nhập hoặc mật khẩu không chính xác.");
      }

      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(json.auth));
      setNotice(`Xin chào ${json.auth.fullName || json.auth.username}! Đang chuyển hướng...`);
      redirectToHome(json.auth);
    } catch (err) {
      setError(err.message || "Không thể kết nối máy chủ đăng nhập.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-shell">
      <style>{LOGIN_CSS}</style>

      <main className="login-card" aria-labelledby="login-heading">
        <div className="login-header">
          <div className="login-badge" aria-hidden="true">
            <ShieldIcon />
          </div>
          <h1 id="login-heading" className="login-title">
            Đăng Nhập Hệ Thống
          </h1>
          <p className="login-subtitle">
            Nhập tài khoản  để tiếp tục
          </p>
        </div>

        <div aria-live="polite">
          {error && (
            <div className="login-alert error" role="alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="login-alert success" role="status">
              <CheckCircleIcon />
              <span>{notice}</span>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="login-field">
            <label htmlFor="login-username" className="login-label">
              Tên đăng nhập
            </label>
            <div className="input-group">
              <span className="input-icon-left">
                <UserIcon />
              </span>
              <input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck="false"
                autoFocus
                placeholder="nhập username"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError("");
                }}
                disabled={loading}
                className="login-input has-left-icon"
              />
            </div>
          </div>

          <div className="login-field">
            <div className="label-bar">
              <label htmlFor="login-password" className="login-label">
                Mật khẩu
              </label>
              {capsLockOn && (
                <span className="capslock-tag" title="Phím Caps Lock đang bật">
                  Caps Lock đang bật
                </span>
              )}
            </div>
            <div className="input-group">
              <span className="input-icon-left">
                <LockIcon />
              </span>
              <input
                ref={passwordInputRef}
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Nhập mật khẩu..."
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={handleKeyState}
                onKeyUp={handleKeyState}
                onBlur={() => setCapsLockOn(false)}
                disabled={loading}
                className="login-input has-left-icon has-right-icon"
              />
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={handleTogglePassword}
                onClick={(e) => e.preventDefault()}
                disabled={loading}
                className="input-toggle-btn"
                aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                title={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
              >
                {showPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={loading} className="login-submit">
            {loading && <span className="spinner" aria-hidden="true" />}
            <span>{loading ? "Đang xác thực..." : "Đăng nhập"}</span>
          </button>
        </form>
      </main>
    </div>
  );
}

/* ====================== CSS TỐI GIẢN & CHỐNG NHẢY LAYOUT ====================== */
const LOGIN_CSS = `
*,*::before,*::after{box-sizing:border-box}
.login-shell{
  min-height:100vh;
  display:flex;
  align-items:center;
  justify-content:center;
  padding:16px;
  background:linear-gradient(135deg,#f1f5f9 0%,#e2e8f0 100%);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  color:#0f172a;
}
.login-card{
  width:100%;
  max-width:400px;
  background:#ffffff;
  border:1px solid #e2e8f0;
  border-radius:16px;
  padding:28px 24px;
  box-shadow:0 10px 25px -5px rgba(15,23,42,.08),0 4px 10px -6px rgba(15,23,42,.04);
}
.login-header{text-align:center;margin-bottom:22px}
.login-badge{
  width:48px;height:48px;
  margin:0 auto 12px;
  border-radius:12px;
  background:#ecfdf5;
  color:#04aa6d;
  border:1px solid #a7f3d0;
  display:flex;align-items:center;justify-content:center;
}
.login-title{margin:0 0 6px;font-size:21px;font-weight:700;letter-spacing:-.01em;color:#0f172a}
.login-subtitle{margin:0;font-size:13.5px;color:#64748b;line-height:1.4}

.login-alert{
  display:flex;align-items:center;gap:8px;
  padding:10px 12px;margin-bottom:16px;
  border-radius:10px;border:1px solid;
  font-size:13.5px;line-height:1.4;
}
.login-alert.error{background:#fef2f2;border-color:#fecaca;color:#991b1b}
.login-alert.success{background:#ecfdf5;border-color:#a7f3d0;color:#065f46}

.login-field{margin-bottom:16px}
.label-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.login-label{display:block;font-size:13.5px;font-weight:600;color:#334155;margin-bottom:6px}
.label-bar .login-label{margin-bottom:0}
.capslock-tag{
  font-size:11.5px;font-weight:600;
  color:#b45309;background:#fffbeb;border:1px solid #fde68a;
  padding:1px 7px;border-radius:999px;
}

.input-group{position:relative;display:flex;align-items:center}
.input-icon-left{
  position:absolute;left:12px;
  display:flex;align-items:center;justify-content:center;
  color:#94a3b8;pointer-events:none;
  transition:color .15s;
}
.input-group:focus-within .input-icon-left{color:#04aa6d}

.login-input{
  width:100%;height:44px;
  font:inherit;font-size:15px;
  color:#0f172a;background:#fff;
  border:1.5px solid #cbd5e1;border-radius:10px;
  padding:0 12px;
  transition:border-color .15s,box-shadow .15s;
  font-variant-numeric:tabular-nums;
}
.login-input.has-left-icon{padding-left:40px}
.login-input.has-right-icon{padding-right:42px}
.login-input::placeholder{color:#94a3b8}
.login-input:focus{
  outline:none;
  border-color:#04aa6d;
  box-shadow:0 0 0 3.5px rgba(4,170,109,.15);
}
.login-input:disabled{background:#f8fafc;color:#94a3b8;cursor:not-allowed}

/* Ẩn nút con mắt mặc định của Edge/IE để không bị trùng 2 icon mắt */
.login-input::-ms-reveal,.login-input::-ms-clear{display:none}

.input-toggle-btn{
  position:absolute;right:6px;
  width:32px;height:32px;
  display:flex;align-items:center;justify-content:center;
  border:none;border-radius:8px;
  background:transparent;color:#64748b;
  cursor:pointer;padding:0;
  transition:background-color .15s,color .15s;
}
.input-toggle-btn:hover:not(:disabled){background:#f1f5f9;color:#0f172a}
.input-toggle-btn:disabled{opacity:.45;cursor:not-allowed}

.login-submit{
  width:100%;height:44px;margin-top:6px;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  border:none;border-radius:10px;
  background:#04aa6d;color:#ffffff;
  font:inherit;font-size:15px;font-weight:600;
  cursor:pointer;
  box-shadow:0 2px 6px rgba(4,170,109,.25);
  transition:background-color .15s,transform .05s;
}
.login-submit:hover:not(:disabled){background:#038d5a}
.login-submit:active:not(:disabled){transform:translateY(1px)}
.login-submit:disabled{opacity:.65;cursor:not-allowed}

.spinner{
  width:16px;height:16px;
  border:2px solid rgba(255,255,255,.35);
  border-top-color:#ffffff;
  border-radius:50%;
  animation:spin .7s linear infinite;
}
@keyframes spin{to{transform:rotate(360deg)}}

@media (max-width:440px){
  .login-card{padding:22px 18px;border-radius:14px}
}
`;
