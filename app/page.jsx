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

  const handleLogout = () => {
    const current = auth;
    localStorage.removeItem(AUTH_STORAGE_KEY);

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
    <div style={{ position: "relative" }}>
      {/* Nút icon Đăng xuất nằm yên ở góc trên cùng bên phải, không cố định theo màn hình */}
      <button
        type="button"
        onClick={handleLogout}
        aria-label="Đăng xuất"
        title={`Đăng xuất (${auth?.fullName || auth?.username || ""})`}
        style={{
          position: "absolute",
          top: 12,
          right: 12,
          zIndex: 20,
          width: 38,
          height: 38,
          padding: 0,
          borderRadius: 999,
          border: "1px solid #fecaca",
          background: "#ffffff",
          color: "#dc2626",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          boxShadow: "0 2px 8px rgba(15, 23, 42, 0.08)",
        }}
      >
        <svg
          width="16"
          height="16"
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
      </button>

      <MainDataApp />
    </div>
  );
}
