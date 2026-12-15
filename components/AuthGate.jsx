"use client";
import { useState, useEffect, useCallback, useRef } from "react";

/*
 * Bao children bằng cổng đăng nhập và đồng bộ dữ liệu Google Sheets qua cache.
 *
 * Luồng dữ liệu:
 * A. Phiên: localStorage -> auth state/ref -> xác thực hoặc đăng xuất.
 * B. GET: page -> fetch wrapper -> cache (nếu có), nếu không thì xác thực + tải mạng.
 * C. POST: page -> fetch wrapper -> gửi mạng -> xóa cache sau khi ghi thành công/lỗi mạng.
 * D. Làm mới: sự kiện/tab/mạng/nút -> tải nền -> so signature -> cập nhật hoặc báo mới.
 */

/* ====================== 1. CẤU HÌNH ====================== */
const AUTH_GAS_URL =
  "https://script.google.com/macros/s/AKfycbwWgP0kwNZ8WBxR8MJLBNAIMcVnXsWnj77u5Q2bhpFsGh_GhQ83z2MwwWc0fOjVzqw/exec";
const DATA_PATH = "/api/google-sheets";
const STORAGE_KEY = "auth_gate";
const DATA_CACHE_KEY = "sheets_data_cache_v1";
const ERROR_CACHE_KEY = "errorRowState";
const RELOAD_EVENT_NAME = "authgate:reload";
const RELOAD_BUTTON_TEXT = "Reload dữ liệu";

const FRESH_WINDOW_MS = 3000; // cache mới hơn mức này coi là còn tươi
const AUTH_TIMEOUT_MS = 15000; // timeout gọi GAS Auth
const BG_TIMEOUT_MS = 25000; // timeout tải dữ liệu nền
const REFRESH_RETRY_MS = 800;
const REFRESH_MAX_TRIES = 12;
const SHOW_SIMULATE_ERROR = true;
const MSG_REVOKED = "Tài khoản đã bị khóa hoặc mất trạng thái active.";

/* ====================== 2. HÀM TIỆN ÍCH ====================== */
// Cache: signature chỉ tính trên các trường dữ liệu mà page cần hiển thị.
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ":" + str.length;
}

function buildDataSignature(payload) {
  if (!payload || typeof payload !== "object") return "";
  return hashString(
    JSON.stringify({
      header: payload.header || [],
      inputType: payload.inputType || [],
      data: payload.data || [],
    })
  );
}

function readDataCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || "null");
    if (parsed?.payload?.status === "success" && parsed.signature) return parsed;
  } catch {
    /* cache hỏng hoặc bị chặn storage */
  }
  return null;
}

function writeDataCache(payload) {
  const signature = buildDataSignature(payload);
  try {
    localStorage.setItem(
      DATA_CACHE_KEY,
      JSON.stringify({ signature, updatedAt: Date.now(), payload })
    );
  } catch {
    /* vượt hạn mức 5MB hoặc bị chặn storage */
  }
  return signature;
}

function clearDataCache() {
  try {
    localStorage.removeItem(DATA_CACHE_KEY);
  } catch {
    /* bỏ qua */
  }
}

const hasPendingErrors = () => {
  try {
    const list = JSON.parse(localStorage.getItem(ERROR_CACHE_KEY) || "[]");
    return Array.isArray(list) && list.length > 0;
  } catch {
    return false;
  }
};

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function describeRequest(input, init) {
  let raw = "";
  if (typeof input === "string") raw = input;
  else if (typeof URL !== "undefined" && input instanceof URL) raw = input.href;
  else raw = input?.url || "";
  const method = String(
    init?.method || (input && typeof input === "object" && input.method) || "GET"
  ).toUpperCase();
  let isData = false;
  try {
    const u = new URL(raw, window.location.origin);
    isData = u.origin === window.location.origin && u.pathname === DATA_PATH;
  } catch {
    /* URL không hợp lệ */
  }
  return { method, isData };
}

async function postToAuthGas(fetchFn, payload, timeoutMs = AUTH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(AUTH_GAS_URL, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(
        /^\s*</.test(text)
          ? "GAS Auth trả về trang HTML (kiểm tra quyền Deploy Web App: Anyone)."
          : "GAS Auth không trả về JSON hợp lệ."
      );
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("Hết thời gian chờ phản hồi từ máy chủ đăng nhập.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/* ====================== 3. COMPONENT ====================== */
export default function AuthGate({ children }) {
  // Trạng thái giao diện đăng nhập; authRef là bản đồng bộ để fetch wrapper đọc tức thời.
  const [auth, setAuth] = useState(null);
  const [ready, setReady] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Tùy chọn giả lập lỗi và trạng thái đồng bộ/cache.
  const [simulateError, setSimulateError] = useState(false);
  const [syncState, setSyncState] = useState("idle"); // idle | syncing | offline
  const [hasNewUpdate, setHasNewUpdate] = useState(false);

  const authRef = useRef(null);
  const simulateRef = useRef(false);
  const epochRef = useRef(0);
  const displayedSigRef = useRef("");
  const inflightEpochRef = useRef(0);
  const refreshTimerRef = useRef(null);
  const revalidateFnRef = useRef(null);
  const applyReloadFnRef = useRef(null);
  const rootRef = useRef(null);

  const setAuthSafe = useCallback((next) => {
    authRef.current = next;
    setAuth(next);
  }, []);

  const cancelRefresh = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const isUserTypingInForm = useCallback(() => {
    if (typeof document === "undefined") return false;
    const el = document.activeElement;
    if (!el || !rootRef.current?.contains(el)) return false;
    const tag = el.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return false;
    return Boolean(el.closest("form"));
  }, []);

  /* ---- LUỒNG A: đăng xuất / thu hồi quyền, xóa phiên và cache ---- */
  const forceLogout = useCallback(
    (reason = "") => {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* bỏ qua */
      }
      clearDataCache();
      epochRef.current += 1;
      inflightEpochRef.current = 0;
      displayedSigRef.current = "";
      cancelRefresh();
      setAuthSafe(null);
      setSyncState("idle");
      setHasNewUpdate(false);
      if (reason) setError(reason);
    },
    [cancelRefresh, setAuthSafe]
  );

  /* ---- LUỒNG A: khôi phục phiên từ localStorage khi mở trang ---- */
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved?.username && saved?.token) setAuthSafe(saved);
    } catch {
      /* bỏ qua */
    }
    setReady(true);
  }, [setAuthSafe]);

  /* ---- Đồng bộ đăng xuất giữa nhiều tab ---- */
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === STORAGE_KEY && !e.newValue && authRef.current) {
        forceLogout();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [forceLogout]);

  /*
   * Cài fetch wrapper một lần. Các ref giữ trạng thái mới nhất để wrapper và các
   * callback nền không phải cài lại mỗi lần React render.
   */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const original = window.fetch;
    const rawFetch = original.bind(window);

    const verifyActive = async (a) => {
      try {
        const json = await postToAuthGas(rawFetch, {
          action: "verify",
          username: a.username,
          token: a.token,
        });
        if (json && (json.status === "error" || json.active === false)) {
          return { ok: false, message: json.message };
        }
      } catch {
        /* mạng chập chờn: không đá văng oan */
      }
      return { ok: true };
    };

    const fetchForPage = async (input, init) => {
      const res = await rawFetch(input, init);
      const json = await res.clone().json().catch(() => null);
      return { res, json };
    };

    const fetchInBackground = async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), BG_TIMEOUT_MS);
      try {
        const res = await rawFetch(`${DATA_PATH}?t=${Date.now()}`, {
          method: "GET",
          cache: "no-store",
          signal: ctrl.signal,
        });
        const json = await res.json().catch(() => null);
        return { res, json };
      } finally {
        clearTimeout(timer);
      }
    };

    /* ---- Kích hoạt page.jsx nạp lại dữ liệu từ cache mới (không remount) ---- */
    // Chuyển kết quả tải nền vào page qua nút cũ hoặc sự kiện chuẩn.
    const triggerPageReload = () => {
      if (!authRef.current) return false;
      if (hasPendingErrors()) return false;

      // Ưu tiên 1: Nút "Reload dữ liệu" nếu dùng với bản page.jsx cũ
      const btn = Array.from(rootRef.current?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent.trim() === RELOAD_BUTTON_TEXT
      );
      if (btn) {
        if (btn.disabled) return false;
        btn.click();
        return true;
      }

      // Ưu tiên 2: Sự kiện chuẩn `authgate:reload` của page.jsx mới (kiểm tra bảng đang rảnh)
      const isTableBusy = Boolean(rootRef.current?.querySelector(".wrap.busy"));
      if (isTableBusy) return false;

      window.dispatchEvent(new CustomEvent(RELOAD_EVENT_NAME));
      return true;
    };

    applyReloadFnRef.current = () => {
      cancelRefresh();
      setHasNewUpdate(false);
      triggerPageReload();
    };

    // Trì hoãn áp dụng khi người dùng đang nhập form để tránh mất thao tác.
    const scheduleRefresh = () => {
      if (refreshTimerRef.current) return;
      let tries = 0;

      const attempt = () => {
        refreshTimerRef.current = null;
        if (!authRef.current || hasPendingErrors()) return;

        // Nếu người dùng đang gõ dở trong Form, không tự cập nhật làm gián đoạn thao tác
        if (isUserTypingInForm()) {
          setHasNewUpdate(true);
          return;
        }

        if (triggerPageReload()) {
          setHasNewUpdate(false);
          return;
        }

        if (++tries < REFRESH_MAX_TRIES) {
          refreshTimerRef.current = setTimeout(attempt, REFRESH_RETRY_MS);
        } else {
          setHasNewUpdate(true);
        }
      };

      refreshTimerRef.current = setTimeout(attempt, 0);
    };

    /* ---- LUỒNG D: xác thực + tải nền, so signature rồi lên lịch áp dụng ---- */
    const backgroundRevalidate = (force = false) => {
      const a = authRef.current;
      if (!a) return;
      const epoch = epochRef.current;
      if (!force && inflightEpochRef.current === epoch) return;
      inflightEpochRef.current = epoch;
      setSyncState("syncing");

      (async () => {
        let next = "idle";
        try {
          const [verify, fresh] = await Promise.all([
            verifyActive(a),
            fetchInBackground(),
          ]);
          if (!verify.ok) {
            forceLogout(verify.message || MSG_REVOKED);
            return;
          }
          if (epoch !== epochRef.current) return;
          if (!fresh.res.ok || fresh.json?.status !== "success") {
            next = "offline";
            return;
          }

          const sig = writeDataCache(fresh.json);
          if (sig !== displayedSigRef.current) {
            scheduleRefresh();
          } else {
            setHasNewUpdate(false);
          }
        } catch {
          if (epoch === epochRef.current) next = "offline";
        } finally {
          if (inflightEpochRef.current === epoch) {
            inflightEpochRef.current = 0;
          }
          if (epoch === epochRef.current) {
            setSyncState(next);
          }
        }
      })();
    };

    revalidateFnRef.current = backgroundRevalidate;

    /*
     * LUỒNG B: GET dùng cache-first để trả dữ liệu nhanh. Cache cũ được revalidate
     * nền; nếu chưa có cache thì xác thực và tải dữ liệu trước khi trả response.
     */
    const handleRead = async (input, init) => {
      const cached = readDataCache();

      if (cached) {
        displayedSigRef.current = cached.signature;
        if (Date.now() - cached.updatedAt > FRESH_WINDOW_MS) {
          backgroundRevalidate(false);
        }
        return jsonResponse(cached.payload);
      }

      const a = authRef.current;
      const epoch = epochRef.current;
      setSyncState("syncing");
      try {
        const [verify, fresh] = await Promise.all([
          verifyActive(a),
          fetchForPage(input, init),
        ]);

        if (!verify.ok) {
          forceLogout(verify.message || MSG_REVOKED);
          return jsonResponse({ status: "error", message: "Unauthorized" }, 401);
        }
        if (
          fresh.res.ok &&
          fresh.json?.status === "success" &&
          epoch === epochRef.current
        ) {
          displayedSigRef.current = writeDataCache(fresh.json);
          setHasNewUpdate(false);
        }
        setSyncState("idle");
        return fresh.res;
      } catch (err) {
        setSyncState("offline");
        throw err;
      }
    };

    /* ---- LUỒNG C: POST gửi thay đổi lên mạng rồi vô hiệu hóa cache ---- */
    const invalidateCache = () => {
      epochRef.current += 1;
      inflightEpochRef.current = 0;
      clearDataCache();
    };

    const handleWrite = async (input, init) => {
      if (simulateRef.current) {
        throw new Error("Giả lập lỗi gửi API (từ AuthGate)");
      }

      let res;
      try {
        res = await rawFetch(input, init);
      } catch (err) {
        invalidateCache();
        throw err;
      }
      if (res.ok) {
        const json = await res.clone().json().catch(() => null);
        if (json?.status === "success") invalidateCache();
      }
      return res;
    };

    const wrapped = async (input, init) => {
      if (!authRef.current) return rawFetch(input, init);
      const { method, isData } = describeRequest(input, init);
      if (!isData) return rawFetch(input, init);
      if (method === "GET") return handleRead(input, init);
      if (method === "POST") return handleWrite(input, init);
      return rawFetch(input, init);
    };

    window.fetch = wrapped;
    return () => {
      if (window.fetch === wrapped) window.fetch = original;
      cancelRefresh();
    };
  }, [forceLogout, cancelRefresh, isUserTypingInForm]);

  /* ---- LUỒNG D: kích hoạt tải nền khi người dùng quay lại tab/có mạng ---- */
  useEffect(() => {
    if (!auth) return;

    const triggerIfStale = () => {
      if (!authRef.current) return;
      const cached = readDataCache();
      if (!cached || Date.now() - cached.updatedAt > FRESH_WINDOW_MS) {
        revalidateFnRef.current?.(false);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") triggerIfStale();
    };
    const onOnline = () => triggerIfStale();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [auth]);

  /* ---- LUỒNG A: gửi thông tin đăng nhập, lưu phiên và đồng bộ auth state/ref ---- */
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
      const json = await postToAuthGas(window.fetch.bind(window), {
        action: "login",
        username: u,
        password: p,
      });
      if (!json || json.status !== "success" || !json.auth) {
        throw new Error(json?.message || "Đăng nhập thất bại.");
      }

      const session = {
        username: String(json.auth.username || u).trim(),
        fullName: String(json.auth.fullName || json.auth.username || u).trim(),
        token: String(json.auth.token).trim(),
      };

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      } catch {
        /* bị chặn storage */
      }
      clearDataCache();
      epochRef.current += 1;
      inflightEpochRef.current = 0;
      displayedSigRef.current = "";
      setHasNewUpdate(false);
      setAuthSafe(session);
      setPassword("");
    } catch (err) {
      setError(err?.message || "Không kết nối được GAS Auth.");
    } finally {
      setLoading(false);
    }
  };

  const toggleSimulate = (checked) => {
    simulateRef.current = checked;
    setSimulateError(checked);
  };

  const handleManualRefresh = () => {
    if (syncState === "syncing") return;
    revalidateFnRef.current?.(true);
  };

  if (!ready) return null;

  /* ---- Màn hình đăng nhập ---- */
  if (!auth) {
    return (
      <div className="auth-shell" style={styles.shell}>
        <style>{LOGIN_EFFECTS_CSS}</style>
        <form onSubmit={handleLogin} className="auth-card" style={styles.card}>
          <h2 style={styles.title}>Đăng Nhập Hệ Thống</h2>
          <p style={styles.sub}>
            Tài khoản phải có trạng thái <b>active</b> trên Google Sheets
          </p>

          {error && <div className="auth-login-error" style={styles.errBox} role="alert">{error}</div>}

          <div className="auth-field">
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoFocus
              placeholder=" "
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                if (error) setError("");
              }}
              disabled={loading}
              style={styles.input}
            />
            <label htmlFor="auth-username" className="auth-floating-label">Tên đăng nhập</label>
          </div>

          <div className="auth-field auth-password-field">
            <input
              id="auth-password"
              type={showPass ? "text" : "password"}
              autoComplete="current-password"
              placeholder=" "
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError("");
              }}
              disabled={loading}
              style={styles.input}
            />
            <label htmlFor="auth-password" className="auth-floating-label">Mật khẩu</label>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setShowPass((prev) => !prev)}
              disabled={loading}
              className="auth-eye-btn"
              aria-label={showPass ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
            >
              <svg
                aria-hidden="true"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {showPass ? (
                  <>
                    <path d="M3 3l18 18" />
                    <path d="M10.6 10.6a2 2 0 002.8 2.8" />
                    <path d="M9.9 5.2A10.7 10.7 0 0112 5c5.5 0 9 7 9 7a15.6 15.6 0 01-3.1 3.8" />
                    <path d="M6.2 6.2C3.9 7.7 2 12 2 12s3.5 7 10 7a10.5 10.5 0 004.1-.8" />
                  </>
                ) : (
                  <>
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                    <circle cx="12" cy="12" r="3" />
                  </>
                )}
              </svg>
            </button>
          </div>

          <button type="submit" disabled={loading} className="auth-submit" style={styles.submitBtn}>
            {loading ? "Đang đăng nhập..." : "Đăng nhập"}
          </button>
        </form>
      </div>
    );
  }

  /* ---- Đã đăng nhập: thanh điều khiển gọn + ứng dụng chính ---- */
  return (
    <div ref={rootRef} style={styles.appWrap}>
      <style>{`@keyframes authgateSpin{to{transform:rotate(360deg)}}`}</style>
      <div style={styles.topBar}>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={syncState === "syncing"}
          title="Kiểm tra & cập nhật dữ liệu mới nhất"
          style={styles.iconActionBtn}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={
              syncState === "syncing"
                ? { animation: "authgateSpin 0.85s linear infinite" }
                : undefined
            }
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
          <span>{syncState === "syncing" ? "Đang đồng bộ..." : "Làm mới"}</span>
        </button>

        {SHOW_SIMULATE_ERROR && (
          <label style={styles.simLabel}>
            <input
              type="checkbox"
              checked={simulateError}
              onChange={(e) => toggleSimulate(e.target.checked)}
              style={{ width: 15, height: 15, margin: 0, cursor: "pointer" }}
            />
            <span>Giả lập lỗi gửi API</span>
          </label>
        )}

        {hasNewUpdate && (
          <button
            type="button"
            onClick={() => applyReloadFnRef.current?.()}
            style={styles.updatePillBtn}
            title="Có dữ liệu mới từ Google Sheets, bấm để cập nhật bảng"
          >
            ● Có dữ liệu mới · Cập nhật
          </button>
        )}

        {syncState === "offline" && (
          <span style={{ ...styles.syncText, color: "#b45309" }}>
            Offline · đang dùng dữ liệu đã lưu
          </span>
        )}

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

/* ====================== 4. STYLE ====================== */
const LOGIN_EFFECTS_CSS = `
  @keyframes authgate-card-enter {
    from { opacity: 0; transform: translateY(16px) scale(.985); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  @keyframes authgate-orb-float {
    0%, 100% { transform: translate3d(0, 0, 0); }
    50% { transform: translate3d(10px, -12px, 0); }
  }
  @keyframes authgate-error-shake {
    25% { transform: translateX(-4px); }
    75% { transform: translateX(4px); }
  }
  .auth-shell {
    isolation: isolate;
    overflow: hidden;
    background: radial-gradient(circle at 20% 20%, #d1fae5 0, transparent 34%),
      radial-gradient(circle at 80% 75%, #dbeafe 0, transparent 36%), #f1f5f9 !important;
  }
  .auth-shell::before {
    content: "";
    position: absolute;
    z-index: -1;
    width: 280px;
    height: 280px;
    top: 8%;
    right: 12%;
    border-radius: 50%;
    background: rgba(4, 170, 109, .08);
    filter: blur(2px);
    animation: authgate-orb-float 7s ease-in-out infinite;
  }
  .auth-card {
    position: relative;
    z-index: 0;
    animation: authgate-card-enter .45s cubic-bezier(.2, .75, .25, 1) both;
    transition: transform .22s ease, box-shadow .22s ease;
  }
  .auth-card:hover {
    transform: translateY(-3px);
    box-shadow: 0 18px 38px rgba(15, 23, 42, .12) !important;
  }
  .auth-field {
    position: relative;
    margin: 18px 0 14px;
  }
  .auth-field input {
    width: 100%;
    height: 54px !important;
    margin: 0 !important;
    padding: 18px 12px 6px !important;
    border: 1px solid #cbd5e1 !important;
    border-radius: 9px;
    background: #fff;
    font: inherit;
    transition: border-color .18s ease, box-shadow .18s ease;
  }
  .auth-field input:focus {
    outline: none;
    border-color: #04aa6d !important;
    box-shadow: 0 0 0 3px rgba(4, 170, 109, .15);
  }
  .auth-floating-label {
    position: absolute;
    top: 50%;
    left: 12px;
    transform: translateY(-50%);
    color: #64748b;
    font-size: 14px;
    line-height: 1;
    padding: 0 4px;
    background: #fff;
    pointer-events: none;
    transition: top .16s ease, transform .16s ease, color .16s ease, font-size .16s ease;
  }
  .auth-field input:focus + .auth-floating-label,
  .auth-field input:not(:placeholder-shown) + .auth-floating-label {
    top: 0;
    transform: translateY(-50%);
    color: #047857;
    font-size: 11px;
    font-weight: 600;
  }
  .auth-password-field input {
    padding-right: 64px !important;
  }
  .auth-eye-btn {
    position: absolute;
    top: 10px !important;
    right: 6px;
    height: 32px;
    width: 34px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #475569;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background .16s ease, color .16s ease;
  }
  .auth-eye-btn:hover:not(:disabled) {
    background: #f1f5f9;
    color: #047857;
  }
  .auth-submit {
    transition: transform .16s ease, box-shadow .16s ease, background .16s ease !important;
  }
  .auth-submit:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: 0 6px 14px rgba(4, 170, 109, .22);
    background: #038d5a !important;
  }
  .auth-submit:active:not(:disabled) {
    transform: translateY(0);
    box-shadow: none;
  }
  .auth-login-error {
    animation: authgate-error-shake .25s ease-in-out;
  }
  @media (prefers-reduced-motion: reduce) {
    .auth-shell::before, .auth-card, .auth-field input, .auth-floating-label,
    .auth-eye-btn, .auth-submit, .auth-login-error {
      animation: none !important;
      transition: none !important;
    }
  }
`;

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
  title: {
    margin: "0 0 4px",
    fontSize: 20,
    fontWeight: 700,
    color: "#0f172a",
    textAlign: "center",
  },
  sub: {
    margin: "0 0 18px",
    fontSize: 13,
    color: "#64748b",
    textAlign: "center",
  },
  errBox: {
    padding: "8px 12px",
    marginBottom: 14,
    borderRadius: 8,
    background: "#fef2f2",
    border: "1px solid #fecaca",
    color: "#991b1b",
    fontSize: 13.5,
  },
  input: {
    fontSize: 15,
    boxSizing: "border-box",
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
  iconActionBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 34,
    padding: "0 11px",
    borderRadius: 8,
    border: "1px solid #cbd5e1",
    background: "#fff",
    color: "#1e293b",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    boxSizing: "border-box",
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
  updatePillBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 34,
    padding: "0 12px",
    borderRadius: 999,
    border: "1px solid #04aa6d",
    background: "#ecfdf5",
    color: "#065f46",
    fontSize: 12.5,
    fontWeight: 600,
    cursor: "pointer",
    boxSizing: "border-box",
  },
  syncText: { fontSize: 12.5, color: "#64748b" },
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
