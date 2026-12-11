"use client";
import { useState, useEffect, useCallback, useRef } from "react";

// Endpoint xác thực qua Next.js Server (nếu có route.js);
// tự động fallback sang FALLBACK_AUTH_GAS_URL nếu không có server route hoặc chạy tĩnh.
const AUTH_SERVER_ENDPOINT = "/api/auth/login-notUse";
const FALLBACK_AUTH_GAS_URL =
  "https://script.google.com/macros/s/AKfycbwWgP0kwNZ8WBxR8MJLBNAIMcVnXsWnj77u5Q2bhpFsGh_GhQ83z2MwwWc0fOjVzqw/exec";
const STORAGE_KEY = "auth_gate";

const isHttpOrigin = () =>
  typeof window !== "undefined" && /^https?:$/i.test(window.location?.protocol || "");

/**
 * AuthGate bọc ngoài {children} trong layout.js:
 * - Không sửa bất kỳ dòng nào của page chính.
 * - Hoạt động cả khi CÓ lẫn KHÔNG CÓ app/api/auth/login/route.js (tự động fallback GAS Auth).
 * - Dùng 1 useEffect duy nhất bọc window.fetch để kiểm soát đồng thời:
 *   + GET (trừ request auth): kiểm tra token & status === "active" trên Google Sheets;
 *     chỉ logout khi máy chủ xác nhận rõ tài khoản mất "active" hoặc token sai.
 *   + POST (trừ request auth): ném lỗi giả lập khi bật checkbox "Giả lập lỗi gửi API".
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

  // Trạng thái điều khiển trên thanh đầu trang (đưa ra khỏi page chính)
  const [simulateError, setSimulateError] = useState(false);
  const simulateErrorRef = useRef(false);
  useEffect(() => {
    simulateErrorRef.current = simulateError;
  }, [simulateError]);

  const useDirectAuthRef = useRef(!isHttpOrigin());

  const forceLogout = useCallback((reason = "") => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* Bỏ qua nếu trình duyệt chặn localStorage */
    }
    setAuth(null);
    if (reason) setError(reason);
  }, []);

  // Gọi xác thực qua /api/auth/login; nếu không có route.js (404 / lỗi server) thì tự fallback sang GAS Auth
  const callAuthEndpoint = useCallback(async (fetchFn, payload) => {
    const callDirectGas = async () => {
      if (!FALLBACK_AUTH_GAS_URL) return null;
      const res = await fetchFn(FALLBACK_AUTH_GAS_URL, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      }).catch(() => null);

      const json = await res?.json().catch(() => null);
      if (!json) return null;
      // Chuẩn hóa cờ active cho cả GAS cũ (chỉ trả { status: "success", auth }) lẫn GAS mới ({ status: "success", active: true })
      if (json.status === "success" && json.active === undefined) {
        return { ...json, active: true };
      }
      return json;
    };

    if (!useDirectAuthRef.current && isHttpOrigin()) {
      try {
        const res = await fetchFn(AUTH_SERVER_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => null);

        // Nếu dự án không có file app/api/auth/login/route.js (404) hoặc route trả lỗi hệ thống (5xx) -> chuyển sang GAS trực tiếp
        if (res.status === 404 || res.status >= 500 || (!res.ok && !json)) {
          useDirectAuthRef.current = true;
        } else if (json) {
          if (json.status === "success" && json.active === undefined) {
            return { ...json, active: true };
          }
          return json;
        }
      } catch {
        useDirectAuthRef.current = true;
      }
    }

    return callDirectGas();
  }, []);

  // 1. Đọc phiên lưu trong localStorage khi mở trang
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved?.username && saved?.token) {
        setAuth(saved);
      }
    } catch {
      /* Bỏ qua nếu dữ liệu lưu hỏng */
    } finally {
      setReady(true);
    }
  }, []);

  // 2. Một useEffect duy nhất ghi đè window.fetch để kiểm soát GET (check active) và POST (giả lập lỗi)
  useEffect(() => {
    if (!auth || typeof window === "undefined") return;

    const origFetch = window.fetch.bind(window);

    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = String(
        init?.method || (typeof input !== "string" ? input?.method : "") || "GET"
      ).toUpperCase();

      const isAuthRequest =
        url.startsWith(AUTH_SERVER_ENDPOINT) ||
        (FALLBACK_AUTH_GAS_URL && url.startsWith(FALLBACK_AUTH_GAS_URL));

      // Chặn POST của ứng dụng chính nếu đang bật "Giả lập lỗi gửi API"
      if (method === "POST" && url && !isAuthRequest && simulateErrorRef.current) {
        throw new Error("Giả lập lỗi gửi API (từ auth_gate)");
      }

      // Chặn GET của ứng dụng chính (kể cả khi reload dữ liệu) để kiểm tra active
      if (method === "GET" && url && !isAuthRequest) {
        const checkJson = await callAuthEndpoint(origFetch, {
          action: "check",
          username: auth.username,
          token: auth.token,
        });

        // Chỉ logout khi server/GAS phản hồi rõ ràng là thất bại hoặc active === false
        // (không đá văng oan nếu checkJson === null do rớt mạng tạm thời)
        if (checkJson && (checkJson.status === "error" || checkJson.active === false)) {
          forceLogout(checkJson.message || "Tài khoản đã bị khóa (mất trạng thái active).");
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
  }, [auth, forceLogout, callAuthEndpoint]);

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
      const json = await callAuthEndpoint(window.fetch.bind(window), {
        action: "login",
        username: u,
        password: p,
      });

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
          <p style={styles.sub}>
            Tài khoản phải có trạng thái <b>active</b> trên Google Sheets
          </p>

          {error && <div style={styles.errBox}>{error}</div>}

          <label style={styles.label}>Tên đăng nhập</label>
          <input
            type="text"
            autoFocus
            placeholder="Nhập Username..."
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

  // Đã đăng nhập -> Render thanh điều khiển căn giữa (Giả lập lỗi + Đăng xuất) + children
  return (
    <div style={styles.appWrap}>
      <div style={styles.topBar}>
        <label style={styles.simLabel}>
          <input
            type="checkbox"
            checked={simulateError}
            onChange={(e) => setSimulateError(e.target.checked)}
            style={{ width: 15, height: 15, margin: 0, cursor: "pointer" }}
          />
          <span>Giả lập lỗi gửi API</span>
        </label>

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
    width: "100%",
    maxWidth: 1100,
    margin: "0 auto",
    padding: "10px 8px 0",
    boxSizing: "border-box",
    overflowX: "hidden",
    fontFamily: "-apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif",
  },
  topBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 8,
    minHeight: 34,
    marginBottom: 8,
  },
  simLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 34,
    padding: "0 11px",
    borderRadius: 8,
    border: "1px solid #d1d5db",
    background: "#fff",
    color: "#334155",
    fontSize: 13,
    cursor: "pointer",
    userSelect: "none",
    boxSizing: "border-box",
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
