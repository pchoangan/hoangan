import { NextResponse } from "next/server";

// Tắt cache tầng Next.js để dữ liệu Google Sheets luôn cập nhật mới nhất khi Reload
export const dynamic = "force-dynamic";

// Ưu tiên biến môi trường phía server (ẩn hoàn toàn khỏi trình duyệt);
// có fallback về URL mặc định để dễ kiểm thử cục bộ trước khi cấu hình trên Vercel.
const GAS_API_URL =
  process.env.GAS_API_URL ||
  "https://script.google.com/macros/s/AKfycbyiYjtiysvQGs6D7iCsi8uvZRqut99IdY_WNqQNRa4FPlzAUOnvOgJEMOdSiemkg9Zj/exec";

const REQUEST_TIMEOUT_MS = 15000;
const ALLOWED_ACTIONS = new Set(["create", "update", "delete"]);

/**
 * Hàm dùng chung gọi Google Apps Script với timeout & kiểm tra JSON nghiêm ngặt
 */
async function forwardToGas(url, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      redirect: "follow",
      cache: "no-store",
      ...init,
      signal: ctrl.signal,
    });

    if (!res.ok) {
      return NextResponse.json(
        { status: "error", message: `GAS phản hồi lỗi HTTP ${res.status}` },
        { status: 502 }
      );
    }

    const text = await res.text();
    try {
      const json = JSON.parse(text);
      return NextResponse.json(json, { status: 200 });
    } catch {
      return NextResponse.json(
        {
          status: "error",
          message: "GAS không trả về JSON (kiểm tra quyền deploy hoặc lỗi script).",
        },
        { status: 502 }
      );
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      return NextResponse.json(
        {
          status: "error",
          message: "Hết thời gian chờ phản hồi từ Google Apps Script.",
        },
        { status: 504 }
      );
    }
    return NextResponse.json(
      {
        status: "error",
        message: err?.message || "Lỗi kết nối máy chủ trung gian tới Google Apps Script.",
      },
      { status: 502 }
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/google-sheets
 * Tải cấu trúc cột (header, inputType) và danh sách bản ghi từ Google Sheets
 */
export async function GET(request) {
  if (!GAS_API_URL) {
    return NextResponse.json(
      { status: "error", message: "Thiếu cấu hình GAS_API_URL trên máy chủ." },
      { status: 500 }
    );
  }

  const { searchParams } = new URL(request.url);
  const targetUrl = new URL(GAS_API_URL);

  // Chuyển tiếp các tham số truy vấn (ví dụ: ?t=... chống cache)
  searchParams.forEach((value, key) => {
    targetUrl.searchParams.set(key, value);
  });

  return forwardToGas(targetUrl.toString(), { method: "GET" });
}

/**
 * POST /api/google-sheets
 * Thực hiện các thao tác create / update / delete lên Google Sheets
 */
export async function POST(request) {
  if (!GAS_API_URL) {
    return NextResponse.json(
      { status: "error", message: "Thiếu cấu hình GAS_API_URL trên máy chủ." },
      { status: 500 }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { status: "error", message: "Dữ liệu gửi lên không phải JSON hợp lệ." },
      { status: 400 }
    );
  }

  const action = String(body?.action ?? "").trim();
  const id = String(body?.id ?? "").trim();
  const data = body?.data;

  if (!ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json(
      { status: "error", message: `Thao tác không hợp lệ: "${action}".` },
      { status: 400 }
    );
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return NextResponse.json(
      { status: "error", message: "Thiếu dữ liệu bản ghi (data)." },
      { status: 400 }
    );
  }

  // Giữ Content-Type text/plain;charset=utf-8 khi gọi GAS để tương thích tốt nhất với Apps Script
  return forwardToGas(GAS_API_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action, id, data }),
  });
}
