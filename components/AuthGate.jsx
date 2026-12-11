"use client";
import { useState, useEffect, useCallback, useRef } from "react";

/* =====================================================================================
 * AuthGate + Stale-While-Revalidate (SWR) qua localStorage
 * Bọc ngoài {children} trong layout.js. KHÔNG sửa một dòng nào của page.jsx.
 *
 * Cách hoạt động: AuthGate vá window.fetch MỘT LẦN khi nó khởi động (trước khi page được hiển thị),
 * và CHỈ xử lý các request tới DATA_PATH ("/api/google-sheets"). Mọi request khác đi thẳng, không đụng tới.
 *
 * ── LUỒNG A: GET dữ liệu (mở trang, bấm "Reload dữ liệu") ─────────────────────────────
 *   Có cache trong localStorage:
 *     NHỊP 1 (0ms)  : trả NGAY bản cache cho page -> bảng hiện tức thì, không chờ mạng.
 *     NHỊP 2 (nền)  : (nếu cache đã cũ hơn FRESH_WINDOW_MS) chạy SONG SONG hai việc:
 *                       (a) hỏi GAS Auth xem username + token còn "active" không,
 *                       (b) tải dữ liệu mới từ API.
 *                     - Mất "active"           -> xóa cache + localStorage, hiện form đăng nhập.
 *                     - Dữ liệu mới khác cũ    -> lưu cache mới, rồi LUỒNG B áp dụng lên giao diện.
 *                     - Mạng lỗi/offline       -> giữ nguyên dữ liệu cache, hiện dòng cảnh báo nhỏ.
 *   Chưa có cache (lần đầu / sau khi POST / sau đăng xuất):
 *     chạy (a) và (b) SONG SONG, chờ cả hai xong; hợp lệ thì lưu cache và trả dữ liệu cho page.
 *
 * ── LUỒNG B: áp dụng dữ liệu mới KHÔNG làm mất nội dung đang gõ dở ────────────────────
 *   Không remount {children} (remount sẽ xóa sạch form đang soạn, dòng đang chọn, bộ lọc, trang đang xem...).
 *   Thay vào đó AuthGate bấm đúng nút "Reload dữ liệu" của page: page tự gọi lại fetchData, mà fetchData
 *   giữ nguyên formData/bộ lọc/trang hiện tại, chỉ thay data. Lần GET đó được phục vụ từ cache vừa cập nhật.
 *   Nút đang bị khóa (page đang gửi/đang lấy GPS/đang tải) -> thử lại mỗi giây, tối đa REFRESH_MAX_TRIES lần.
 *   Đang có dòng lỗi chưa đồng bộ -> không tự làm mới, vì Reload sẽ làm biến mất các dòng tạm NEW_ khỏi bảng.
 *
 * ── LUỒNG C: POST (tạo / sửa / xóa) ───────────────────────────────────────────────────
 *   Đi thẳng tới API, không chặn thêm vòng kiểm tra nào. Khi ghi thành công (hoặc không rõ kết quả do lỗi mạng)
 *   -> dọn cache và tăng "epoch" để mọi lượt tải nền đang chạy dở không ghi bản cũ trở lại cache.
 *
 * ── LUỒNG D: Đăng xuất / bị thu hồi quyền ─────────────────────────────────────────────
 *   Xóa phiên + cache dữ liệu + hủy lịch làm mới, tăng epoch. Đăng xuất ở một tab cũng đăng xuất các tab khác.
 * ===================================================================================== */

/* ====================== 1. CẤU HÌNH ====================== */
const AUTH_GAS_URL =
  "https://script.google.com/macros/s/AKfycbwWgP0kwNZ8WBxR8MJLBNAIMcVnXsWnj77u5Q2bhpFsGh_GhQ83z2MwwWc0fOjVzqw/exec";
const DATA_PATH = "/api/google-sheets"; // chỉ xử lý đúng endpoint dữ liệu của page.jsx
const STORAGE_KEY = "auth_gate"; // phiên đăng nhập
const DATA_CACHE_KEY = "sheets_data_cache_v1"; // cache dữ liệu bảng
const ERROR_CACHE_KEY = "errorRowState"; // khóa hàng đợi lỗi của page.jsx (AuthGate chỉ ĐỌC)
const RELOAD_BUTTON_TEXT = "Reload dữ liệu"; // chữ trên nút Reload của page.jsx
const FRESH_WINDOW_MS = 3000; // cache mới hơn mức này thì coi là còn tươi, không cần tải nền lại
const BG_TIMEOUT_MS = 25000; // giới hạn thời gian cho lượt tải nền
const REFRESH_RETRY_MS = 1000;
const REFRESH_MAX_TRIES = 15;
const SHOW_SIMULATE_ERROR = true; // false khi chạy thật để ẩn ô "Giả lập lỗi gửi API"
const MSG_REVOKED = "Tài khoản đã bị khóa hoặc mất trạng thái active.";

/* ====================== 2. HÀM TIỆN ÍCH (ngoài component) ====================== */

// Băm chuỗi nhanh (FNV-1a) để làm "chữ ký" dữ liệu. Không lưu nguyên JSON vào chữ ký:
// làm vậy sẽ nhân đôi dung lượng localStorage (hạn mức khoảng 5MB).
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ":" + str.length;
}

// Chữ ký chỉ gồm phần dữ liệu thật (bỏ qua các trường phụ) để biết dữ liệu có thực sự đổi hay không
function buildDataSignature(payload) {
  if (!payload || typeof payload !== "object") return "";
  return hashString(
    JSON.stringify({ header: payload.header || [], inputType: payload.inputType || [], data: payload.data || [] })
  );
}

function readDataCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || "null");
    if (parsed?.payload?.status === "success" && parsed.signature) return parsed;
  } catch {
    /* cache hỏng hoặc bị chặn storage -> coi như không có cache */
  }
  return null;
}

// Trả về chữ ký của payload vừa lưu (hoặc chữ ký tính được nếu không lưu được vì hết dung lượng)
function writeDataCache(payload) {
  const signature = buildDataSignature(payload);
  try {
    localStorage.setItem(DATA_CACHE_KEY, JSON.stringify({ signature, updatedAt: Date.now(), payload }));
  } catch {
    /* vượt hạn mức hoặc bị chặn storage: bỏ qua, lần sau sẽ tải mới */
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
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Phân loại một lời gọi fetch: có đúng là request tới endpoint dữ liệu hay không, và phương thức là gì
function describeRequest(input, init) {
  let raw = "";
  if (typeof input === "string") raw = input;
  else if (typeof URL !== "undefined" && input instanceof URL) raw = input.href;
  else raw = input?.url || "";
  const method = String(init?.method || (input && typeof input === "object" && input.method) || "GET").toUpperCase();
  let isData = false;
  try {
    const u = new URL(raw, window.location.origin);
    isData = u.origin === window.location.origin && u.pathname === DATA_PATH;
  } catch {
    /* URL không phân tích được -> không phải request dữ liệu */
  }
  return { method, isData };
}

// Gọi GAS Auth bằng POST text/plain (tránh preflight CORS)
async function postToAuthGas(fetchFn, payload) {
  const res = await fetchFn(AUTH_GAS_URL, {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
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
}

/* ====================== 3. COMPONENT ====================== */
export default function AuthGate({ children }) {
  /* ---- State giao diện ---- */
  const [auth, setAuth] = useState(null);
  const [ready, setReady] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [simulateError, setSimulateError] = useState(false);
  const [syncState, setSyncState] = useState("idle"); // idle | syncing | offline

  /* ---- Ref: để trình vá fetch (cài một lần) luôn đọc được giá trị mới nhất ---- */
  const authRef = useRef(null); // phiên hiện tại; đặt ĐỒNG BỘ, không chờ effect
  const simulateRef = useRef(false);
  const epochRef = useRef(0); // tăng mỗi khi cache bị dọn -> lượt tải nền cũ không được ghi đè cache
  const displayedSigRef = useRef(""); // chữ ký của dữ liệu page đang hiển thị
  const inflightRef = useRef(false); // đang có một lượt tải nền (gộp các lần gọi trùng)
  const refreshTimerRef = useRef(null);
  const rootRef = useRef(null); // khung bọc {children}, dùng để tìm nút Reload

  // Đặt ref TRƯỚC khi setState: effect của page (con) chạy trước effect của AuthGate (cha),
  // nên nếu chỉ cập nhật ref trong effect thì lần GET đầu tiên của page sẽ lọt qua không bị chặn.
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

  /* ---- LUỒNG D: đăng xuất / mất quyền active ---- */
  const forceLogout = useCallback(
    (reason = "") => {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* bỏ qua */
      }
      clearDataCache(); // dọn cache để không còn dữ liệu trên máy dùng chung
      epochRef.current += 1; // vô hiệu hóa mọi lượt tải nền đang chạy dở
      displayedSigRef.current = "";
      cancelRefresh();
      setAuthSafe(null);
      setSyncState("idle");
      if (reason) setError(reason);
    },
    [cancelRefresh, setAuthSafe]
  );

  /* ---- LUỒNG 0a: khôi phục phiên khi mở trang ---- */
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
      if (e.key === STORAGE_KEY && !e.newValue && authRef.current) forceLogout();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [forceLogout]);

  /* ---- LUỒNG 0b: vá window.fetch MỘT LẦN, trước khi page được hiển thị ---- */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const original = window.fetch;
    const rawFetch = original.bind(window);

    // (a) Hỏi GAS Auth: còn active không? Lỗi mạng tạm thời => coi như còn active để không đá văng oan.
    const verifyActive = async (a) => {
      try {
        const json = await postToAuthGas(rawFetch, { action: "verify", username: a.username, token: a.token });
        if (json && (json.status === "error" || json.active === false)) {
          return { ok: false, message: json.message };
        }
      } catch {
        /* mạng chập chờn: bỏ qua */
      }
      return { ok: true };
    };

    // (b1) Tải dữ liệu đúng theo request của page (giữ nguyên signal/timeout của page)
    const fetchForPage = async (input, init) => {
      const res = await rawFetch(input, init);
      const json = await res.clone().json().catch(() => null);
      return { res, json };
    };

    // (b2) Tải dữ liệu ở nền: request riêng, timeout riêng, không dùng chung signal của page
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

    /* ---- LUỒNG B: áp dụng dữ liệu mới bằng cách bấm nút Reload của page (không remount) ---- */
    const findReloadButton = () =>
      Array.from(rootRef.current?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent.trim() === RELOAD_BUTTON_TEXT
      );

    const scheduleRefresh = () => {
      if (refreshTimerRef.current) return; // đã có lịch
      let tries = 0;
      const attempt = () => {
        refreshTimerRef.current = null;
        if (!authRef.current) return; // đã đăng xuất
        if (hasPendingErrors()) return; // tránh làm biến mất dòng tạm NEW_ khỏi bảng
        const btn = findReloadButton();
        if (btn && !btn.disabled) {
          btn.click(); // page gọi fetchData -> GET được phục vụ từ cache vừa cập nhật
          return;
        }
        // nút đang khóa (page đang tải/gửi/lấy GPS) hoặc chưa thấy nút: thử lại
        if (++tries < REFRESH_MAX_TRIES) refreshTimerRef.current = setTimeout(attempt, REFRESH_RETRY_MS);
        else console.warn("[AuthGate] Không tự làm mới được: không thấy nút \"" + RELOAD_BUTTON_TEXT + "\" khả dụng.");
      };
      refreshTimerRef.current = setTimeout(attempt, 0);
    };

    /* ---- LUỒNG A, NHỊP 2: tải nền + xác thực active ---- */
    const backgroundRevalidate = () => {
      if (inflightRef.current) return; // gộp các lần gọi trùng (StrictMode, bấm nhanh)
      inflightRef.current = true;
      const a = authRef.current;
      const epoch = epochRef.current;
      setSyncState("syncing");

      (async () => {
        let next = "idle";
        try {
          const [verify, fresh] = await Promise.all([verifyActive(a), fetchInBackground()]);
          if (!verify.ok) {
            forceLogout(verify.message || MSG_REVOKED);
            return;
          }
          if (epoch !== epochRef.current) return; // trong lúc tải đã có POST/đăng xuất: bỏ kết quả cũ
          if (!fresh.res.ok || fresh.json?.status !== "success") return;

          const sig = writeDataCache(fresh.json);
          if (sig !== displayedSigRef.current) scheduleRefresh(); // khác dữ liệu page đang hiển thị
        } catch {
          next = "offline"; // mạng yếu/offline: giữ nguyên dữ liệu cache đang hiển thị
        } finally {
          inflightRef.current = false;
          setSyncState(next);
        }
      })();
    };

    /* ---- LUỒNG A: xử lý GET dữ liệu ---- */
    const handleRead = async (input, init) => {
      const cached = readDataCache();

      if (cached) {
        // NHỊP 1 (0ms): trả ngay bản cache cho page
        displayedSigRef.current = cached.signature;
        // NHỊP 2 (nền): chỉ chạy khi cache đã cũ; cache vừa cập nhật (vd. ngay sau LUỒNG B) thì bỏ qua
        if (Date.now() - cached.updatedAt > FRESH_WINDOW_MS) backgroundRevalidate();
        return jsonResponse(cached.payload);
      }

      // Chưa có cache: chờ mạng, nhưng xác thực và tải dữ liệu chạy SONG SONG (không nối tiếp)
      const a = authRef.current;
      const epoch = epochRef.current;
      const [verify, fresh] = await Promise.all([verifyActive(a), fetchForPage(input, init)]);

      if (!verify.ok) {
        forceLogout(verify.message || MSG_REVOKED);
        return jsonResponse({ status: "error", message: "Unauthorized" }, 401);
      }
      if (fresh.res.ok && fresh.json?.status === "success" && epoch === epochRef.current) {
        displayedSigRef.current = writeDataCache(fresh.json);
      }
      return fresh.res;
    };

    /* ---- LUỒNG C: xử lý POST (tạo / sửa / xóa) ---- */
    const invalidateCache = () => {
      epochRef.current += 1;
      clearDataCache();
    };

    const handleWrite = async (input, init) => {
      if (simulateRef.current) throw new Error("Giả lập lỗi gửi API (từ AuthGate)");

      let res;
      try {
        res = await rawFetch(input, init);
      } catch (err) {
        invalidateCache(); // lỗi mạng: không rõ máy chủ đã ghi chưa -> dọn cache cho chắc
        throw err;
      }
      if (res.ok) {
        const json = await res.clone().json().catch(() => null);
        if (json?.status === "success") invalidateCache();
      }
      return res;
    };

    const wrapped = async (input, init) => {
      if (!authRef.current) return rawFetch(input, init); // chưa đăng nhập: đi thẳng
      const { method, isData } = describeRequest(input, init);
      if (!isData) return rawFetch(input, init); // request khác (Next.js, thư viện...): không đụng tới
      if (method === "GET") return handleRead(input, init);
      if (method === "POST") return handleWrite(input, init);
      return rawFetch(input, init);
    };

    window.fetch = wrapped;
    return () => {
      // Chỉ trả lại nếu chưa ai vá chồng lên; trả đúng hàm gốc (không phải bản đã bind)
      if (window.fetch === wrapped) window.fetch = original;
      cancelRefresh();
    };
  }, [forceLogout, cancelRefresh]);

  /* ---- Đăng nhập trực tiếp với GAS Auth ---- */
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
      const json = await postToAuthGas(window.fetch.bind(window), { action: "login", username: u, password: p });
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
        /* bị chặn storage: vẫn cho dùng trong phiên này */
      }
      clearDataCache(); // không để lộ cache của phiên/tài khoản trước
      epochRef.current += 1;
      displayedSigRef.current = "";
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

  if (!ready) return null;

  /* ---- Màn hình đăng nhập ---- */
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
              onClick={() => setShowPass((prev) => !prev)}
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

  /* ---- Đã đăng nhập: thanh điều khiển + ứng dụng chính (không dùng key => không bao giờ remount) ---- */
  return (
    <div ref={rootRef} style={styles.appWrap}>
      <div style={styles.topBar}>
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

        {syncState === "syncing" && <span style={styles.syncText}>Đang cập nhật nền...</span>}
        {syncState === "offline" && (
          <span style={{ ...styles.syncText, color: "#b45309" }}>Không cập nhật được, đang dùng dữ liệu đã lưu</span>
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
