import { NextResponse } from "next/server";

// Tắt cache tầng Next.js và thiết lập trần thời gian thực thi trên Vercel
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Ưu tiên biến môi trường GAS_AUTH_URL trên Vercel; fallback về URL GAS Auth mặc định
const GAS_AUTH_URL =
  process.env.GAS_AUTH_URL ||
  "https://script.google.com/macros/s/AKfycbwWgP0kwNZ8WBxR8MJLBNAIMcVnXsWnj77u5Q2bhpFsGh_GhQ83z2MwwWc0fOjVzqw/exec";

const REQUEST_TIMEOUT_MS = 20000;
const ALLOWED_ACTIONS = new Set(["login", "check", "verify", "logout"]);

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

function jsonResponse(payload, status = 200) {
  return NextResponse.json(payload, { status, headers: NO_STORE_HEADERS });
}

/**
 * POST /api/auth/login
 * Hỗ trợ đầy đủ:
 *  - action: "login"            -> { username, password }
 *  - action: "check" | "verify" -> { username, token }
 *  - action: "logout"           -> { username, token }
 */
export async function POST(request) {
  if (!GAS_AUTH_URL) {
    console.error("[/api/auth/login] Missing GAS_AUTH_URL configuration.");
    return jsonResponse(
      { status: "error", message: "Thiếu cấu hình GAS_AUTH_URL trên máy chủ." },
      500
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { status: "error", message: "Dữ liệu gửi lên không phải JSON hợp lệ." },
      400
    );
  }

  const action = String(body?.action || "login").trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) {
    return jsonResponse(
      { status: "error", message: `Thao tác xác thực không hợp lệ: "${action}".` },
      400
    );
  }

  const username = String(body?.username ?? "").trim();
  const password = String(body?.password ?? "").trim();
  const token = String(body?.token ?? "").trim();

  if (action === "login") {
    if (!username || !password) {
      return jsonResponse(
        { status: "error", message: "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu." },
        400
      );
    }
    if (username.length > 100 || password.length > 200) {
      return jsonResponse(
        { status: "error", message: "Thông tin đăng nhập vượt quá độ dài cho phép." },
        400
      );
    }
  } else {
    if (!username || !token) {
      return jsonResponse(
        { status: "error", message: "Thiếu username hoặc token xác thực." },
        400
      );
    }
    if (username.length > 100 || token.length > 300) {
      return jsonResponse(
        { status: "error", message: "Thông tin token vượt quá độ dài cho phép." },
        400
      );
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  try {
    const gasPayload =
      action === "login"
        ? { action: "login", username, password }
        : { action, username, token };

    const res = await fetch(GAS_AUTH_URL, {
      method: "POST",
      redirect: "follow",
      cache: "no-store",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(gasPayload),
      signal: ctrl.signal,
    });

    if (!res.ok) {
      console.error("[/api/auth/login] GAS HTTP error:", res.status, res.statusText);
      return jsonResponse(
        { status: "error", message: `GAS Auth phản hồi lỗi HTTP ${res.status}` },
        502
      );
    }

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (parseErr) {
      console.error(
        "[/api/auth/login] GAS non-JSON response:",
        parseErr?.message,
        text.slice(0, 200)
      );
      return jsonResponse(
        {
          status: "error",
          message: "GAS Auth không trả về JSON hợp lệ (kiểm tra quyền deploy Web App).",
        },
        502
      );
    }

    if (json.status !== "success") {
      return jsonResponse(
        {
          status: "error",
          active: false,
          message: json.message || "Xác thực thất bại.",
        },
        401
      );
    }

    // Đồng bộ trường active: true cho action "check" / "verify"
    if (action === "check" || action === "verify") {
      return jsonResponse({ ...json, active: true }, 200);
    }

    return jsonResponse(json, 200);
  } catch (err) {
    if (err?.name === "AbortError") {
      console.error(`[/api/auth/login] Timeout after ${REQUEST_TIMEOUT_MS}ms`);
      return jsonResponse(
        {
          status: "error",
          message: "Hết thời gian chờ phản hồi từ máy chủ xác thực Google Apps Script.",
        },
        504
      );
    }
    console.error("[/api/auth/login] Unexpected error:", err);
    return jsonResponse(
      { status: "error", message: err?.message || "Lỗi kết nối máy chủ đăng nhập." },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}
