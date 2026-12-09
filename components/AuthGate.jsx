"use client";
import { useState, useEffect, useCallback } from "react";

// URL Web App của GAS Auth (kiểm tra login & active)
const AUTH_GAS_URL =
  "https://script.google.com/macros/s/AKfycbwWgP0kwNZ8WBxR8MJLBNAIMcVnXsWnj77u5Q2bhpFsGh_GhQ83z2MwwWc0fOjVzqw/exec";
const STORAGE_KEY = "auth_gate";

/**
 * AuthGate bọc ngoài {children} trong layout.js:
 * - Không sửa bất kỳ dòng nào của page chính.
 * - Tự động chặn các lời gọi fetch GET của page chính (trừ chính AUTH_GAS_URL)
 *   để kiểm tra token & status === "active" trên Google Sheets.
 * - Khi admin xóa "active" trên Sheet, chỉ cần tải lại / render lại bảng (gọi GET)
 *   là AuthGate tự động đăng xuất và quay về màn hình Login.
 */
export default function AuthGate({ children }) {
  const [auth, setAuth] = useState(null);
  const [ready, setReady] = useState(false);

  // State cho form Login tối giản
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Trạng thái điều khiển trên đầu trang (đưa ra khỏi page chính để giữ page sạch khi xuất bản)
  const [reloading, setReloading] = useState(false);
  const [simulateError, setSimulateError] = useState(false);

  const forceLogout = useCallback((reason = "") => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* bỏ qua */
    }
    setAuth(null);
    if (reason) setError(reason);
  }, []);

  // Hàm gọi GAS kiểm tra token & status === "active"
  const verifySessionActive = useCallback(
    async (session) => {
      if (!session?.username || !session?.token) {
        forceLogout();
        return false;
      }
      try {
        const res = await fetch(AUTH_GAS_URL, {
          method: "POST",
          redirect: "follow",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "check",
            username: session.username,
            token: session.token,
          }),
        });
        const json = await res.json().catch(() => null);
        if (!json || json.status !== "success" || json.active !== true) {
          forceLogout(json?.message || "Tài khoản đã bị tắt quyền active hoặc hết phiên.");
          return false;
        }
        return true;
      } catch {
        // Nếu rớt mạng tạm thời khi kiểm tra, giữ phiên hiện tại để tránh văng oan
        return true;
      }
    },
    [forceLogout]
  );

  // 1. Đọc phiên lưu trong localStorage khi mở trang
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved?.username && saved?.token) {
        setAuth(saved);
      }
    } catch {
      /* bỏ qua */
    } finally {
      setReady(true);
    }
  }, []);

  // 2. Bắt mọi lời gọi window.fetch dạng GET của page chính để kiểm tra active
  useEffect(() => {
    if (!auth || typeof window === "undefined") return;

    const origFetch = window.fetch.bind(window);

    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = String(init?.method || (typeof input !== "string" ? input?.method : "") || "GET").toUpperCase();

      // Chỉ kiểm soát hàm GET của ứng dụng chính (bỏ qua POST và bỏ qua request tới chính AUTH_GAS_URL)
      const isAppGet = method === "GET" && url && !url.startsWith(AUTH_GAS_URL);

      if (isAppGet) {
        // Gọi bằng origFetch để không bị đệ quy
        const checkRes = await origFetch(AUTH_GAS_URL, {
          method: "POST",
          redirect: "follow",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "check",
            username: auth.username,
            token: auth.token,
          }),
        }).catch(() => null);

        const checkJson = await checkRes?.json().catch(() => null);
        if (checkJson && (checkJson.status !== "success" || checkJson.active !== true)) {
          forceLogout(checkJson.message || "Tài khoản đã bị khóa (mất trạng thái active).");
          // Trả về response rỗng để page chính không báo lỗi crash khi đang unmount
          return new Response(JSON.stringify({ status: "error", message: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
      }

      return origFetch(input, init);
    };

    return () => {
      window.fetch = origFetch;
    };
  }, [auth, forceLogout]);

  // Chặn mọi POST của page chính khi bật "Giả lập lỗi gửi API" trên thanh điều khiển của AuthGate
  useEffect(() => {
    if (!auth || !simulateError || typeof window === "undefined") return;

    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = String(
        init?.method || (typeof input !== "string" ? input?.method : "") || "GET"
      ).toUpperCase();

      if (method === "POST" && url && !url.startsWith(AUTH_GAS_URL)) {
        throw new Error("Giả lập lỗi gửi API (từ AuthGate)");
      }
      return origFetch(input, init);
    };

    return () => {
      window.fetch = origFetch;
    };
  }, [auth, simulateError]);

  // Kích hoạt tải lại dữ liệu từ bên ngoài thông qua sự kiện tùy chỉnh hoặc tìm nút Reload hiện có
  const handleReloadData = useCallback(() => {
    if (reloading || typeof document === "undefined") return;
    setReloading(true);
    try {
      window.dispatchEvent(new CustomEvent("authgate:reload"));
      const buttons = Array.from(document.querySelectorAll("button"));
      const reloadBtn = buttons.find((b) => /reload/i.test(b.textContent || ""));
      if (reloadBtn && !reloadBtn.disabled) {
        reloadBtn.click();
      }
    } finally {
      setTimeout(() => setReloading(false), 600);
    }
  }, [reloading]);

  // Xử lý đăng nhập
  const handleLogin = async (e) => {
    e.preventDefault();
    if (loading) return;
    setError("");

    const u = username.trim();
    const p = password.trim();
    if (!u || !p) {
      setError("Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(AUTH_GAS_URL, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "login", username: u, password: p }),
      });
      const json = await res.json().catch(() => null);
      if (!json || json.status !== "success" || !json.auth) {
        throw new Error(json?.message || "Đăng nhập thất bại.");
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify(json.auth));
      setAuth(json.auth);
      setPassword("");
    } catch (err) {
      setError(err.message || "Lỗi kết nối máy chủ đăng nhập.");
    } finally {
      setLoading(false);
    }
  };

  if (!ready) return null;

  // Chưa đăng nhập (hoặc vừa bị tắt active) -> Hiển thị cổng Login gọn nhẹ
  if (!auth) {
    return (
      <div style={styles.shell}>
        <form onSubmit={handleLogin} style={styles.card}>
          <h2 style={styles.title}>Đăng Nhập Hệ Thống</h2>
          <p style={styles.sub}>Tài khoản phải có trạng thái <b>active</b> trên Google Sheets</p>

          {error && <div style={styles.errBox}>{error}</div>}

          <label style={styles.label}>Tên đăng nhập</label>
          <input
            type="text"
            autoFocus
            placeholder="nhập Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={loading}
            style={styles.input}
          />

          <label style={styles.label}>Mật khẩu</label>
          <div style={{ position: "relative", marginBottom: 14 }}>
            <input
              type={showPass ? "text" : "password"}
              placeholder="Nhập mật khẩu..."
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={loading}
              style={{ ...styles.input, marginBottom: 0, paddingRight: 64 }}
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setShowPass((p) => !p)}
              disabled={loading}
              style={styles.eyeBtn}
            >
              {showPass ? "Ẩn" : "Hiện"}
            </button>
          </div>

          <button type="submit" disabled={loading} style={styles.submitBtn}>
            {loading ? "Đang đăng nhập..." : "Đăng nhập"}
          </button>
        </form>
      </div>
    );
  }

  // Đã đăng nhập -> Render thanh điều khiển gọn (Reload + Giả lập lỗi + Đăng xuất) + children
  return (
    <div style={styles.appWrap}>
      <div style={styles.topBar}>
        <div style={styles.topLeft}>
          <button
            type="button"
            onClick={handleReloadData}
            disabled={reloading}
            style={styles.reloadBtn}
          >
            {reloading ? "Đang tải..." : "Reload dữ liệu"}
          </button>

          <label style={styles.simLabel}>
            <input
              type="checkbox"
              checked={simulateError}
              onChange={(e) => setSimulateError(e.target.checked)}
              style={{ width: 15, height: 15, margin: 0, cursor: "pointer" }}
            />
            <span>Giả lập lỗi gửi API</span>
          </label>
        </div>

        <button
          type="button"
          onClick={() => forceLogout()}
          aria-label="Đăng xuất"
          title={`Đăng xuất (${auth.fullName || auth.username})`}
          style={styles.logoutBtn}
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
      </div>

      {children}
    </div>
  );
}

const styles = {
  shell: {
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    background: "#f1f5f9",
    fontFamily: "-apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif",
  },
  card: {
    width: "100%",
    maxWidth: 380,
    background: "#fff",
    border: "1px solid #e2e8f0",
    borderRadius: 14,
    padding: 24,
    boxShadow: "0 8px 20px rgba(15, 23, 42, 0.06)",
  },
  title: { margin: "0 0 4px", fontSize: 20, fontWeight: 700, color: "#0f172a", textAlign: "center" },
  sub: { margin: "0 0 18px", fontSize: 13, color: "#64748b", textAlign: "center" },
  errBox: {
    padding: "8px 12px",
    marginBottom: 14,
    borderRadius: 8,
    background: "#fef2f2",
    border: "1px solid #fecaca",
    color: "#991b1b",
    fontSize: 13.5,
  },
  label: { display: "block", fontSize: 13.5, fontWeight: 600, color: "#334155", marginBottom: 5 },
  input: {
    width: "100%",
    height: 42,
    padding: "0 12px",
    marginBottom: 14,
    borderRadius: 8,
    border: "1px solid #cbd5e1",
    fontSize: 15,
    boxSizing: "border-box",
  },
  eyeBtn: {
    position: "absolute",
    right: 6,
    top: 5,
    height: 32,
    padding: "0 8px",
    border: "none",
    background: "transparent",
    color: "#475569",
    fontSize: 12.5,
    fontWeight: 600,
    cursor: "pointer",
  },
  submitBtn: {
    width: "100%",
    height: 42,
    border: "none",
    borderRadius: 8,
    background: "#04aa6d",
    color: "#fff",
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
  },
  appWrap: {
    position: "relative",
    maxWidth: 1100,
    margin: "0 auto",
    padding: "12px 12px 0",
    overflowX: "hidden",
    fontFamily: "-apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif",
  },
  topBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 36,
    marginBottom: 8,
  },
  topLeft: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  reloadBtn: {
    height: 36,
    padding: "0 13px",
    borderRadius: 8,
    border: "1px solid #cbd5e1",
    background: "#fff",
    color: "#1f2937",
    fontSize: 13.5,
    fontWeight: 600,
    cursor: "pointer",
  },
  simLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 36,
    padding: "0 11px",
    borderRadius: 8,
    border: "1px solid #d1d5db",
    background: "#fff",
    color: "#334155",
    fontSize: 13,
    cursor: "pointer",
    userSelect: "none",
  },
  logoutBtn: {
    width: 34,
    height: 34,
    padding: 0,
    flexShrink: 0,
    borderRadius: 999,
    border: "1px solid #fecaca",
    background: "#fff",
    color: "#dc2626",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    boxShadow: "0 1px 4px rgba(15, 23, 42, 0.08)",
  },
};
