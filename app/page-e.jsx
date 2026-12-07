"use client";
import { useEffect, useState } from "react";
import MainDataApp from "../components/MainDataApp";

const AUTH_STORAGE_KEY = "auth_session";

export default function HomePage() {
  const [auth, setAuth] = useState(null);
  const [checking, setChecking] = useState(true);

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
      {/* Thanh hiển thị thông tin sinh viên đang đăng nhập */}
      <div
        style={{
          maxWidth: 1100,
          margin: "12px auto 0",
          padding: "8px 14px",
          background: "#ecfdf5",
          border: "1px solid #a7f3d0",
          borderRadius: 10,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          fontSize: 14,
          color: "#065f46",
        }}
      >
        <span>
          Xin chào, <strong>{auth.fullName || auth.username}</strong> ({auth.username} ·{" "}
          {auth.role})
        </span>
        <button
          type="button"
          onClick={handleLogout}
          style={{
            padding: "6px 12px",
            borderRadius: 8,
            border: "1px solid #fca5a5",
            background: "#fff",
            color: "#dc2626",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Đăng xuất
        </button>
      </div>

      {/* Ứng dụng quản lý dữ liệu & bản đồ */}
      <MainDataApp />
    </div>
  );
}
