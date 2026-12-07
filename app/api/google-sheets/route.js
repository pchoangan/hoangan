import { NextResponse } from "next/server";

// Tắt cache tầng Next.js và cấu hình trần thời gian thực thi trên Vercel
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Ưu tiên biến môi trường phía server (ẩn hoàn toàn khỏi trình duyệt);
// có fallback về URL mặc định để dễ kiểm thử cục bộ trước khi cấu hình trên Vercel.
const GAS_API_URL =
  process.env.GAS_API_URL ||
  "https://script.google.com/macros/s/AKfycbyiYjtiysvQGs6D7iCsi8uvZRqut99IdY_WNqQNRa4FPlzAUOnvOgJEMOdSiemkg9Zj/exec";

// Timeout phía server (20s) phải ngắn hơn timeout phía trình duyệt (25s)
// để client nhận được thông báo lỗi 504 rõ ràng từ proxy khi GAS chậm/chờ khóa.
const REQUEST_TIMEOUT_MS = 20000;
const ALLOWED_ACTIONS = new Set(["create", "update", "delete"]);
const MAX_COLUMNS = 50;
const MAX_CELL_LENGTH = 5000;
const MAX_ID_LENGTH = 100;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

/**
 * Helper trả về NextResponse.json luôn kèm header chống cache cho dữ liệu cá nhân
 */
function jsonResponse(payload, status = 200) {
  return NextResponse.json(payload, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

/**
 * Hàm dùng chung gọi Google Apps Script với timeout, log server & kiểm tra JSON nghiêm ngặt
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
      console.error("[/api/google-sheets] GAS HTTP error:", res.status, res.statusText);
      return jsonResponse(
        { status: "error", message: `GAS phản hồi lỗi HTTP ${res.status}` },
        502
      );
    }

    const text = await res.text();
    try {
      const json = JSON.parse(text);
      return jsonResponse(json, 200);
    } catch (parseErr) {
      console.error(
        "[/api/google-sheets] GAS non-JSON response:",
        parseErr?.message,
        text.slice(0, 200)
      );
      return jsonResponse(
        {
          status: "error",
          message: "GAS không trả về JSON (kiểm tra quyền deploy hoặc lỗi script).",
        },
        502
      );
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      console.error(`[/api/google-sheets] GAS request timeout after ${REQUEST_TIMEOUT_MS}ms`);
      return jsonResponse(
        {
          status: "error",
          message: "Hết thời gian chờ phản hồi từ Google Apps Script.",
        },
        504
      );
    }
    console.error("[/api/google-sheets] GAS fetch failure:", err);
    return jsonResponse(
      {
        status: "error",
        message: err?.message || "Lỗi kết nối máy chủ trung gian tới Google Apps Script.",
      },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Kiểm tra & làm sạch payload `data` để tránh object/mảng lồng nhau bị GAS ép thành "[object Object]"
 * hoặc payload quá lớn làm quá tải Google Sheets.
 */
function sanitizeRecordData(rawData) {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return { ok: false, message: "Thiếu dữ liệu bản ghi (data) hợp lệ." };
  }

  const entries = Object.entries(rawData);
  if (entries.length === 0) {
    return { ok: false, message: "Dữ liệu bản ghi (data) không được rỗng." };
  }
  if (entries.length > MAX_COLUMNS) {
    return { ok: false, message: `Số lượng cột vượt quá giới hạn cho phép (${MAX_COLUMNS}).` };
  }

  const sanitized = {};
  for (const [key, val] of entries) {
    const colKey = String(key ?? "").trim();
    if (!colKey || colKey.length > 200) {
      return { ok: false, message: "Tên cột trong dữ liệu không hợp lệ." };
    }

    if (val === null || val === undefined) {
      sanitized[colKey] = "";
      continue;
    }

    const valType = typeof val;
    if (valType !== "string" && valType !== "number" && valType !== "boolean") {
      return {
        ok: false,
        message: `Giá trị của cột "${colKey}" phải là chuỗi, số hoặc boolean (không chấp nhận object/mảng).`,
      };
    }

    if (valType === "number" && !Number.isFinite(val)) {
      return { ok: false, message: `Giá trị số ở cột "${colKey}" không hợp lệ.` };
    }

    const strVal = String(val);
    if (strVal.length > MAX_CELL_LENGTH) {
      return {
        ok: false,
        message: `Nội dung cột "${colKey}" vượt quá giới hạn ${MAX_CELL_LENGTH} ký tự.`,
      };
    }

    sanitized[colKey] = val;
  }

  return { ok: true, data: sanitized };
}

/**
 * GET /api/google-sheets
 * Tải cấu trúc cột (header, inputType) và danh sách bản ghi từ Google Sheets.
 * Không chuyển tiếp query params tùy ý từ client lên GAS để tránh injection tham số.
 */
export async function GET() {
  if (!GAS_API_URL) {
    console.error("[/api/google-sheets] Missing GAS_API_URL environment variable.");
    return jsonResponse(
      { status: "error", message: "Thiếu cấu hình GAS_API_URL trên máy chủ." },
      500
    );
  }

  return forwardToGas(GAS_API_URL, { method: "GET" });
}

/**
 * POST /api/google-sheets
 * Thực hiện các thao tác create / update / delete lên Google Sheets
 */
export async function POST(request) {
  if (!GAS_API_URL) {
    console.error("[/api/google-sheets] Missing GAS_API_URL environment variable.");
    return jsonResponse(
      { status: "error", message: "Thiếu cấu hình GAS_API_URL trên máy chủ." },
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

  const action = String(body?.action ?? "").trim();
  const id = String(body?.id ?? "").trim();

  if (!ALLOWED_ACTIONS.has(action)) {
    return jsonResponse(
      { status: "error", message: `Thao tác không hợp lệ: "${action}".` },
      400
    );
  }

  if (id.length > MAX_ID_LENGTH) {
    return jsonResponse(
      { status: "error", message: "Mã ID vượt quá độ dài cho phép." },
      400
    );
  }

  const checked = sanitizeRecordData(body?.data);
  if (!checked.ok) {
    return jsonResponse({ status: "error", message: checked.message }, 400);
  }

  // Giữ Content-Type text/plain;charset=utf-8 khi gọi GAS để tương thích tốt nhất với Apps Script
  return forwardToGas(GAS_API_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action, id, data: checked.data }),
  });
}
