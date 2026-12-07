"use client";
import { useEffect, useState } from "react";
import MainDataApp from "../components/MainDataApp";

const AUTH_STORAGE_KEY = "auth_session";
const SCROLL_EXPAND_THRESHOLD = 80;

export default function HomePage() {
  const [auth, setAuth] = useState(null);
  const [checking, setChecking] = useState(true);
  const [expandedOnScroll, setExpandedOnScroll] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) {
        window.location.replace("/login");
        return;
      }

      const session = JSON.parse(raw);
      const isExpired =
        session?.expiresAt && new Date(session.expiresAt).getTime() <= Date.now();

      if (!session?.username || !session?.token || isExpired) {
        localStorage.removeItem(AUTH_STORAGE_KEY);
        window.location.replace("/login");
        return;
      }

      setAuth(session);
      setChecking(false);
    } catch {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      window.location.replace("/login");
    }
  }, []);

  // Chỉ mở rộng thanh tài khoản + nút Đăng xuất khi người dùng kéo trang xuống
  useEffect(() => {
    if (checking) return;

    const updateScrollState = () => {
      const currentY =
        window.scrollY ||
        window.pageYOffset ||
        document.documentElement.scrollTop ||
        0;
      setExpandedOnScroll(currentY > SCROLL_EXPAND_THRESHOLD);
    };

    updateScrollState();
    window.addEventListener("scroll", updateScrollState, { passive: true });
    return () => window.removeEventListener("scroll", updateScrollState);
  }, [checking]);

  const handleLogout = async () => {
    const current = auth;
    localStorage.removeItem(AUTH_STORAGE_KEY);

    // Gọi ngầm API để xóa token trên Google Sheets (không chặn chuyển trang)
    if (current?.username && current?.token) {
      fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "logout",
          username: current.username,
          token: current.token,
        }),
      }).catch(() => {});
    }

    window.location.replace("/login");
  };

  if (checking) {
    return (
      <div style={{ padding: 24, textAlign: "center", color: "#475569" }}>
        Đang kiểm tra phiên đăng nhập...
      </div>
    );
  }

  return (
    <div>
      {/* Cụm góc trên cùng bên phải: thu gọn khi ở đầu trang, mở ra khi người dùng kéo xuống */}
      <div
        style={{
          position: "fixed",
          top: 12,
          right: 12,
          zIndex: 1000,
          display: "flex",
          alignItems: "center",
          gap: expandedOnScroll ? 10 : 0,
          maxWidth: expandedOnScroll ? "calc(100vw - 24px)" : 44,
          height: 40,
          padding: expandedOnScroll ? "0 10px 0 12px" : 0,
          borderRadius: 999,
          background: expandedOnScroll
            ? "rgba(255, 255, 255, 0.96)"
            : "rgba(255, 255, 255, 0.88)",
          border: "1px solid #cbd5e1",
          boxShadow: "0 4px 14px rgba(15, 23, 42, 0.12)",
          backdropFilter: "blur(8px)",
          overflow: "hidden",
          transition: "max-width 0.25s ease, padding 0.25s ease, gap 0.25s ease",
        }}
      >
        <span
          title={`${auth.fullName || auth.username} (${auth.username} · ${auth.role})`}
          style={{
            opacity: expandedOnScroll ? 1 : 0,
            maxWidth: expandedOnScroll ? 260 : 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 13,
            color: "#065f46",
            transition: "opacity 0.2s ease, max-width 0.25s ease",
          }}
        >
          <strong>{auth.fullName || auth.username}</strong>
        </span>

        <button
          type="button"
          onClick={handleLogout}
          aria-label="Đăng xuất"
          title={`Đăng xuất (${auth.username})`}
          style={{
            width: expandedOnScroll ? "auto" : 40,
            height: expandedOnScroll ? 28 : 40,
            padding: expandedOnScroll ? "0 10px" : 0,
            borderRadius: 999,
            border: expandedOnScroll ? "1px solid #fca5a5" : "none",
            background: expandedOnScroll ? "#fef2f2" : "transparent",
            color: "#dc2626",
            fontWeight: 600,
            fontSize: 12.5,
            whiteSpace: "nowrap",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            cursor: "pointer",
            flexShrink: 0,
            transition: "all 0.2s ease",
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" x2="9" y1="12" y2="12" />
          </svg>
          {expandedOnScroll && <span>Đăng xuất</span>}
        </button>
      </div>

      {/* Ứng dụng quản lý dữ liệu & bản đồ */}
      <MainDataApp />
    </div>
  );
}
