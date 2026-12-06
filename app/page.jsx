"use client";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";

/* ====================== 1. CẤU HÌNH & HẰNG SỐ ====================== */

const GAS_API_URL =
  "https://script.google.com/macros/s/AKfycbyiYjtiysvQGs6D7iCsi8uvZRqut99IdY_WNqQNRa4FPlzAUOnvOgJEMOdSiemkg9Zj/exec";

const ROWS_PER_PAGE = 6;
const REQUEST_TIMEOUT_MS = 15000;
const ID_COL = 0; // Cột ID luôn là cột đầu tiên; đổi chỉ số nếu cấu trúc Sheet thay đổi
const MAP_LABEL_COL = 1; // Chỉ số cột dùng làm tên nhãn hiển thị trên Apple Maps (0 = ID, 1 = cột thứ 2 sau ID...)
const ERROR_CACHE_KEY = "errorRowState";
const SHOW_DEBUG = true; // Đặt false khi chạy thật để ẩn ô "Giả lập lỗi"
const VALID_INPUT_TYPES = ["text", "date", "number", "tel", "email", "time", "url", "datetime-local"];

/* ====================== 2. HÀM TIỆN ÍCH ====================== */
// Xóa dấu "*" ở cuối tên cột nếu dùng làm ký hiệu trường bắt buộc (vd: "Họ tên *")
const stripRequiredMark = (label) => String(label || "").replace(/\*$/, "").trim();
const isRequiredCol = (label) => String(label || "").trim().endsWith("*");

// Chuyển ngày từ Google Sheet / GAS (dd/MM/yyyy, yyyy-MM-dd, hoặc ISO có múi giờ) -> yyyy-MM-dd cho <input type="date">
const formatDateForInput = (raw) => {
  const s = String(raw || "").replace(/^['`]+/, "").trim();
  if (!s) return "";

  // 1. Định dạng Việt Nam: dd/MM/yyyy hoặc dd-MM-yyyy
  const vn = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[\sT].*)?$/);
  if (vn) {
    return `${vn[3]}-${vn[2].padStart(2, "0")}-${vn[1].padStart(2, "0")}`;
  }

  // 2. Chuỗi ISO có thông tin múi giờ (vd: 2026-12-03T17:00:00.000Z) -> đổi sang giờ địa phương để tránh lệch ngày
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    }
  }

  // 3. Định dạng yyyy-MM-dd hoặc yyyy/MM/dd
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }

  return s;
};

// yyyy-MM-dd -> dd/MM/yyyy để lưu đồng nhất lên Google Sheets
const formatDateForSheet = (raw) => {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

// Chuẩn hóa chuỗi tọa độ "lat, lng" từ cặp số hoặc chuỗi tọa độ/URL bản đồ hiện có
const formatLatLng = (lat, lng) => {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return "";
  if (Math.abs(nLat) > 90 || Math.abs(nLng) > 180) return "";
  return `${Number(nLat.toFixed(6))}, ${Number(nLng.toFixed(6))}`;
};

const extractCoords = (raw) => {
  const s = String(raw || "").trim();
  if (!s) return null;

  // 1. Dạng tọa độ thuần: "10.776889, 106.700806" hoặc "10.776889,106.700806"
  const plain = s.match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (plain) {
    const coords = formatLatLng(plain[1], plain[2]);
    return coords ? { lat: Number(plain[1]), lng: Number(plain[2]), coords } : null;
  }

  // 2. Dạng tọa độ có ký hiệu độ & hướng kiểu Apple Maps: "10,77518° B, 106,68169° Đ" hoặc "10.77518° N, 106.68169° E"
  const dirMatch = s.match(
    /^([+-]?\d{1,2}(?:[.,]\d+)?)\s*°?\s*([BNS])\s*[,;\s]+\s*([+-]?\d{1,3}(?:[.,]\d+)?)\s*°?\s*([ĐTEW])$/i
  );
  if (dirMatch) {
    const rawLat = Number(dirMatch[1].replace(",", "."));
    const latDir = dirMatch[2].toUpperCase();
    const rawLng = Number(dirMatch[3].replace(",", "."));
    const lngDir = dirMatch[4].toUpperCase();

    const lat = latDir === "N" || latDir === "S"
      ? (latDir === "S" ? -Math.abs(rawLat) : Math.abs(rawLat))
      : Math.abs(rawLat); // "B" = Bắc (+)
    const lng = lngDir === "T" || lngDir === "W"
      ? -Math.abs(rawLng) // "T" = Tây (-), "W" = West (-)
      : Math.abs(rawLng); // "Đ" = Đông (+), "E" = East (+)

    const coords = formatLatLng(lat, lng);
    return coords ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), coords } : null;
  }

  // 3. Chỉ phân tích URL khi chuỗi bắt đầu bằng http:// hoặc https:// để tránh ném lỗi URL không cần thiết
  if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      const llParam = parsed.searchParams.get("ll") || parsed.searchParams.get("q") || parsed.searchParams.get("query");
      if (llParam) {
        const m = llParam.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
        if (m) {
          const coords = formatLatLng(m[1], m[2]);
          return coords ? { lat: Number(m[1]), lng: Number(m[2]), coords } : null;
        }
      }
      const atMatch = parsed.pathname.match(/@(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
      if (atMatch) {
        const coords = formatLatLng(atMatch[1], atMatch[2]);
        return coords ? { lat: Number(atMatch[1]), lng: Number(atMatch[2]), coords } : null;
      }
    } catch {
      // URL không hợp lệ
    }
  }

  return null;
};

// Tạo cặp liên kết Apple Maps & Google Maps từ tọa độ và tên địa điểm
const buildMapLinks = (raw, placeLabel = "") => {
  const parsedCoords = extractCoords(raw);
  if (!parsedCoords) return null;

  const { lat, lng, coords } = parsedCoords;
  const label = String(placeLabel || "").trim() || coords;
  const encodedLabel = encodeURIComponent(label);

  return {
    coords,
    label,
    appleUrl: `https://maps.apple.com/?ll=${lat},${lng}&q=${encodedLabel}`,
    googleUrl: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
  };
};

// Tra cứu trạng thái quyền geolocation chỉ khi cần soạn thông báo lỗi chi tiết
const queryGeolocationPermission = async () => {
  try {
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: "geolocation" });
      return status?.state || "";
    }
  } catch {
    // Bỏ qua trên các trình duyệt (như Safari cũ) không hỗ trợ permissions.query('geolocation')
  }
  return "";
};

// Lấy tọa độ GPS hiện tại và trả về tọa độ sạch "lat, lng" (kèm thông tin sai số)
const getCurrentCoords = async () => {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    throw new Error("Trình duyệt không hỗ trợ định vị GPS.");
  }

  if (typeof window !== "undefined" && window.isSecureContext === false) {
    throw new Error("Định vị GPS yêu cầu kết nối bảo mật HTTPS.");
  }

  // Gọi getCurrentPosition ngay để không làm chậm luồng lấy vị trí ở trường hợp thành công
  const pos = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: 0,
    });
  }).catch(async (err) => {
    if (err.code === err.PERMISSION_DENIED) {
      let inIframe = false;
      try {
        inIframe = typeof window !== "undefined" && window.self !== window.top;
      } catch {
        inIframe = true;
      }

      // Chỉ tra cứu trạng thái quyền khi thực sự bị từ chối quyền
      const permState = await queryGeolocationPermission();

      if (inIframe) {
        throw new Error(
          "Trình duyệt chặn GPS do ứng dụng đang chạy trong khung nhúng (Preview/iFrame). Hãy mở trang web ở tab riêng để lấy GPS."
        );
      }
      if (permState === "denied") {
        throw new Error(
          "Trang web đang bị chặn quyền Vị trí. Hãy bấm biểu tượng ổ khóa (hoặc AA) trên thanh địa chỉ → Cài đặt trang web → Vị trí → Cho phép, rồi thử lại."
        );
      }
      throw new Error(
        "Hệ điều hành hoặc trình duyệt đã từ chối quyền Vị trí. Hãy kiểm tra Cài đặt → Quyền riêng tư → Dịch vụ định vị → bật cho trình duyệt đang dùng."
      );
    }

    if (err.code === err.POSITION_UNAVAILABLE) {
      throw new Error("Không thể xác định vị trí GPS. Hãy bật GPS/Wi-Fi và thử lại.");
    }
    if (err.code === err.TIMEOUT) {
      throw new Error("Hết thời gian chờ tín hiệu GPS. Vui lòng thử lại ở nơi thoáng hơn.");
    }
    throw new Error("Lỗi khi lấy tọa độ GPS.");
  });

  const lat = Number(pos.coords.latitude.toFixed(6));
  const lng = Number(pos.coords.longitude.toFixed(6));
  const accuracy = Math.round(pos.coords.accuracy || 0);
  const coords = formatLatLng(lat, lng);

  return { lat, lng, coords, accuracy };
};

// Lấy ID từ một mục lỗi (hỗ trợ cả cấu trúc cũ dạng mảng hoặc object lồng nhau)
const getErrId = (e) => String((Array.isArray(e) ? e[0] : (e?.id ?? e?.row?.[0])) ?? "");

// Tách danh sách tùy chọn từ chuỗi cấu hình dạng "select:A,B,C" hoặc "radio:Nam,Nữ"
const parseOptions = (cfg) =>
  cfg
    .slice(cfg.indexOf(":") + 1)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// Phân tích cấu hình kiểu trường nhập liệu của cột (từ mảng inputType của Sheet)
const parseFieldMeta = (rawType, fallbackKind = "text") => {
  const raw = String(rawType ?? "").trim();
  if (!raw) {
    return { kind: fallbackKind, options: [], isChoice: false };
  }

  const low = raw.toLowerCase();

  for (const kind of ["select", "radio", "option"]) {
    if (low.startsWith(`${kind}:`)) {
      return {
        kind,
        options: parseOptions(raw),
        isChoice: true,
      };
    }
  }

  if (low === "textarea") {
    return { kind: "textarea", options: [], isChoice: false };
  }

  if (low === "location") {
    return { kind: "location", options: [], isChoice: false };
  }

  return {
    kind: VALID_INPUT_TYPES.includes(low) ? low : "text",
    options: [],
    isChoice: false,
  };
};

// Helper mỏng dùng chung theo mảng inputType và chỉ số cột i để đồng nhất mọi nơi
const fieldMetaAt = (inputType, index, fallbackKind = "text") =>
  parseFieldMeta(Array.isArray(inputType) ? inputType[index] : undefined, fallbackKind);

// Đảm bảo mọi hàng đều có đủ số cột bằng số header (tránh lệch cột do Sheet cắt ô trống cuối hàng)
const normalizeRows = (rows, colCount) =>
  rows
    .filter(Array.isArray)
    .map((r) => Array.from({ length: colCount }, (_, i) => r[i] ?? ""));

// Chuẩn hóa giá trị hiển thị trên bảng cho từng loại cột (đặc biệt định dạng ngày về dd/MM/yyyy)
const formatCellDisplay = (val, kind) => {
  const s = String(val ?? "");
  if (!s) return "";
  if (kind === "date") {
    const iso = formatDateForInput(s);
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
  }
  return s;
};

// Hàm dùng chung: cập nhật dòng nếu đã có ID trong danh sách, hoặc thêm mới vào cuối
const upsertRowById = (rows, targetId, nextRow) => {
  const exists = rows.some((r) => String(r[ID_COL]) === targetId);
  return exists
    ? rows.map((r) => (String(r[ID_COL]) === targetId ? nextRow : r))
    : [...rows, nextRow];
};

/* ====================== 3. GỌI API (timeout + kiểm tra nghiêm ngặt) ====================== */
async function callGas(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, { redirect: "follow", ...options, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("GAS không trả về JSON (kiểm tra quyền deploy hoặc lỗi script)");
    }
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("Hết thời gian chờ phản hồi từ máy chủ, vui lòng thử lại");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Chỉ coi là thành công khi GAS xác nhận status === "success" (và có id nếu tạo mới)
function assertSuccess(res, needId) {
  if (!res || res.status !== "success") {
    throw new Error(res?.message || "GAS không xác nhận thao tác thành công");
  }
  if (needId && !res.id) {
    throw new Error("GAS không trả về ID cho bản ghi mới");
  }
}

/* ====================== 4. COMPONENT: BẢNG DỮ LIỆU ====================== */
function DataTable({
  headers,
  inputType = [],
  rows,
  total,
  loading,
  filter,
  onFilter,
  colFilters,
  onColFilter,
  onClearFilters,
  page,
  totalPages,
  onPage,
  errorIds,
  currentId,
  onPick,
  locked,
}) {
  const [filterOpen, setFilterOpen] = useState(false);

  const presetFilterCols = useMemo(
    () =>
      headers
        .map((h, i) => {
          if (i === ID_COL) return null;
          const meta = fieldMetaAt(inputType, i);
          if (!meta.isChoice || meta.options.length === 0) return null;

          return {
            idx: i,
            colName: stripRequiredMark(h),
            options: meta.options,
          };
        })
        .filter(Boolean),
    [headers, inputType]
  );

  const activeColCount = useMemo(
    () =>
      presetFilterCols.filter(
        ({ colName }) => String(colFilters?.[colName] || "").trim() !== ""
      ).length,
    [presetFilterCols, colFilters]
  );

  const hasAnyFilter = filter.trim() !== "" || activeColCount > 0;

  // Hiển thị đồng thời cả Apple Maps & Google Maps chỉ cho cột có kiểu "location"
  const renderCellContent = (cellVal, colIdx, row) => {
    const { kind } = fieldMetaAt(inputType, colIdx);
    if (kind === "location") {
      const placeLabel = String(row?.[MAP_LABEL_COL] ?? "").trim();
      const mapLinks = buildMapLinks(cellVal, placeLabel);

      if (mapLinks) {
        return (
          <div
            className="map-links-group"
            title={mapLinks.coords}
            onClick={(e) => e.stopPropagation()}
          > 
            <a
              href={mapLinks.appleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="map-link"
            >
              🍎 Apple Maps
            </a>
            <p></p>
            <a
              href={mapLinks.googleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="map-link"
            >
              🗺️ Google Maps
            </a>
          </div>
        );
      }
    }

    return cellVal;
  };

  return (
    <div className="box" style={{ marginTop: 0 }}>
      <div className="toolbar">
        <div className="search-bar">
          <input
            type="text"
            placeholder="Tìm kiếm nhanh trong bảng..."
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
          />
          {presetFilterCols.length > 0 && (
            <button
              type="button"
              className={"btn-filter-toggle" + (filterOpen || activeColCount > 0 ? " active" : "")}
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((prev) => !prev)}
            >
              {filterOpen ? "Ẩn lọc cột" : "Lọc cột"}
              {activeColCount > 0 && <span className="filter-badge">{activeColCount}</span>}
            </button>
          )}
          {hasAnyFilter && (
            <button
              type="button"
              className="btn-ghost"
              onClick={onClearFilters}
              title="Xóa toàn bộ từ khóa tìm kiếm và lọc cột"
            >
              Xóa lọc
            </button>
          )}
        </div>

        <span className="count">
          {loading ? "Đang tải..." : `Hiển thị ${rows.length} / ${total} bản ghi`}
        </span>
      </div>

      {filterOpen && presetFilterCols.length > 0 && (
        <div className="col-filter-panel">
          <div className="col-filter-grid">
            {presetFilterCols.map(({ idx, colName, options }) => {
              const currentFilterVal = colFilters[colName] ?? "";
              const matchedPreset = options.find(
                (opt) => opt.toLowerCase() === String(currentFilterVal).trim().toLowerCase()
              );

              return (
                <div className="col-filter-item" key={idx}>
                  <label htmlFor={`col-f-${idx}`}>{colName}</label>
                  <select
                    id={`col-f-${idx}`}
                    value={matchedPreset ?? ""}
                    onChange={(e) => onColFilter(colName, e.target.value)}
                  >
                    <option value="">-- Tất cả {colName} --</option>
                    {options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className={"wrap" + (loading ? " busy" : "")}>
        <table>
          <thead>
            <tr>
              {headers.map((h, i) =>
                i === ID_COL ? null : <th key={i}>{stripRequiredMark(h)}</th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={Math.max(headers.length - 1, 1)}
                  style={{ textAlign: "center", color: "#6b7280" }}
                >
                  {loading ? "Đang tải dữ liệu..." : "Không có dữ liệu phù hợp."}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const id = String(row[ID_COL]);
                const cls = [
                  errorIds.has(id) && "err",
                  id === currentId && "selected",
                ]
                  .filter(Boolean)
                  .join(" ");

                const pick = () => !locked && onPick(row);

                return (
                  <tr
                    key={id}
                    tabIndex={0}
                    aria-selected={id === currentId}
                    className={cls || undefined}
                    onClick={pick}
                    onKeyDown={(e) => e.key === "Enter" && pick()}
                  >
                    {row.map((c, i) =>
                      i === ID_COL ? null : (
                        <td key={i}>
                          <div className="cell">{renderCellContent(c, i, row)}</div>
                        </td>
                      )
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="pager">
        <button type="button" onClick={() => onPage(1)} disabled={page === 1}>
          First
        </button>
        <button type="button" onClick={() => onPage(page - 1)} disabled={page === 1}>
          Prev
        </button>
        <strong>
          {page} / {totalPages}
        </strong>
        <button type="button" onClick={() => onPage(page + 1)} disabled={page === totalPages}>
          Next
        </button>
        <button type="button" onClick={() => onPage(totalPages)} disabled={page === totalPages}>
          Last
        </button>
      </div>
    </div>
  );
}

/* ====================== 5. COMPONENT: FORM ĐỘNG ====================== */
function RecordForm({
  headers,
  inputType,
  formData,
  savedRowMap,
  isEditingExisting,
  onChange,
  onQuickSave,
  onNotice,
  formRef,
  currentId,
  onClear,
  disabled,
  locatingCol,
  onPickLocation,
}) {
  if (headers.length === 0) return null;

  const mapLabelColName = headers[MAP_LABEL_COL];
  const currentPlaceLabel = mapLabelColName ? String(formData[mapLabelColName] ?? "").trim() : "";

  // Tính trực tiếp từ bản ghi đã lưu trong `data` để tránh lệch state cũ khi Reload, lưu xong hoặc đưa bản ghi lỗi lên form
  const isFieldDirty = (col) =>
    isEditingExisting &&
    savedRowMap &&
    String(formData[col] ?? "") !== String(savedRowMap[col] ?? "");

  const renderFieldActions = (col, inline = false) => {
    if (!isFieldDirty(col)) return null;
    const isBusy = disabled || Boolean(locatingCol);

    return (
      <span className={"field-quick-actions" + (inline ? " inline" : "")}>
        <button
          type="button"
          className={"btn-quick-save" + (inline ? " inline" : "")}
          disabled={isBusy}
          onClick={() => onQuickSave()}
          title="Lưu thay đổi bản ghi ngay"
        >
          ✓ Lưu
        </button>
        <button
          type="button"
          className={"btn-quick-clear" + (inline ? " inline" : "")}
          disabled={isBusy}
          onClick={() => onChange(col, "")}
          title={`Xóa nội dung trường ${stripRequiredMark(col)}`}
        >
          Clear
        </button>
      </span>
    );
  };

  const toggleOption = (col, opt, checked) => {
    const cur = String(formData[col] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const next = checked
      ? Array.from(new Set([...cur, opt]))
      : cur.filter((x) => x !== opt);
    onChange(col, next.join(", "));
  };

  return (
    <form ref={formRef} className="box" onSubmit={(e) => e.preventDefault()}>
      <div className="form-header-id">
        <span>
          ID: <strong>{currentId || "New"}</strong>
        </span>
      </div>

      {headers.map((col, idx) => {
        if (idx === ID_COL) return null;

        const required = isRequiredCol(col);
        const displayName = stripRequiredMark(col);
        const meta = fieldMetaAt(inputType, idx, "textarea");
        const val = formData[col] ?? "";
        const fid = `f-${idx}`;
        const isRadio = meta.kind === "radio";
        const dirty = isFieldDirty(col);
        const isSingleLineControl =
          meta.kind === "select" ||
          meta.kind === "location" ||
          (meta.kind !== "textarea" && meta.kind !== "option" && !isRadio);
        let control;

        if (meta.kind === "select") {
          control = (
            <div className="field-inline-row">
              <select
                id={fid}
                value={val}
                required={required}
                onChange={(e) => onChange(col, e.target.value)}
              >
                <option value="">-- Chọn {displayName} --</option>
                {meta.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
              {renderFieldActions(col, true)}
            </div>
          );
        } else if (isRadio) {
          control = (
            <fieldset>
              <legend className="legend-row">
                <span>
                  {displayName} {required && <span className="req">*</span>}
                </span>
                {renderFieldActions(col, false)}
              </legend>
              {meta.options.map((o) => (
                <label key={o} className="chip">
                  <input
                    type="radio"
                    name={col}
                    checked={String(val) === o}
                    onChange={() => onChange(col, o)}
                  />
                  {o}
                </label>
              ))}
            </fieldset>
          );
        } else if (meta.kind === "option") {
          const selected = String(val)
            .split(",")
            .map((s) => s.trim());
          control = (
            <>
              <input
                id={fid}
                type="text"
                placeholder={`Chọn hoặc nhập ${displayName}...`}
                value={val}
                required={required}
                onChange={(e) => onChange(col, e.target.value)}
              />
              <div>
                {meta.options.map((o) => (
                  <label key={o} className="chip">
                    <input
                      type="checkbox"
                      checked={selected.includes(o)}
                      onChange={(e) => toggleOption(col, o, e.target.checked)}
                    />
                    {o}
                  </label>
                ))}
              </div>
            </>
          );
        } else if (meta.kind === "textarea") {
          control = (
            <textarea
              id={fid}
              rows={2}
              value={val}
              required={required}
              onChange={(e) => onChange(col, e.target.value)}
            />
          );
        } else if (meta.kind === "location") {
          const isLocatingThis = locatingCol === col;
          const mapLinks = buildMapLinks(val, currentPlaceLabel);

          // Chuẩn hóa tọa độ/link bản đồ khi rời ô; nếu không hợp lệ thì báo lỗi rõ ràng
          const handleLocationBlur = (e) => {
            const rawInput = e.target.value;
            const trimmed = rawInput.trim();
            if (!trimmed) {
              if (rawInput !== "") onChange(col, "");
              return;
            }
            const parsed = extractCoords(trimmed);
            if (parsed) {
              onChange(col, parsed.coords);
            } else {
              onNotice?.(
                `Giá trị "${trimmed}" không phải tọa độ hợp lệ (vd: 10.776889, 106.700806) hoặc link Apple/Google Maps.`,
                "error"
              );
            }
          };

          control = (
            <>
              <div className="field-inline-row">
                <input
                  id={fid}
                  type="text"
                  disabled={disabled || Boolean(locatingCol)}
                  placeholder="Dán tọa độ (lat, lng), link bản đồ hoặc nhấn Lấy vị trí..."
                  value={val}
                  required={required}
                  onChange={(e) => onChange(col, e.target.value)}
                  onBlur={handleLocationBlur}
                />
                {renderFieldActions(col, true)}
              </div>
              <div className="loc-actions">
                <button
                  type="button"
                  className="btn-loc"
                  disabled={disabled || Boolean(locatingCol)}
                  onClick={() => onPickLocation(col)}
                >
                  {isLocatingThis ? "Đang lấy GPS..." : "📍 Lấy vị trí hiện tại"}
                </button>
                {String(val).trim() !== "" && (
                  <button
                    type="button"
                    className="btn-loc-clear"
                    disabled={disabled || Boolean(locatingCol)}
                    onClick={() => onChange(col, "")}
                  >
                    ✕ Xóa vị trí
                  </button>
                )}
                {mapLinks && (
                  <div className="map-links-group" title={mapLinks.coords}>
                    <a
                      href={mapLinks.appleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="map-link"
                    >
                      🍎 Apple Maps
                    </a>
                    
                    <a
                      href={mapLinks.googleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="map-link"
                    >
                      🗺️ Google Maps
                    </a>
                  </div>
                )}
              </div>
            </>
          );
        } else {
          control = (
            <div className="field-inline-row">
              <input
                id={fid}
                type={meta.kind}
                value={val}
                required={required}
                onChange={(e) => onChange(col, e.target.value)}
              />
              {renderFieldActions(col, true)}
            </div>
          );
        }

        return (
          <div className={"field" + (dirty ? " is-dirty" : "")} key={idx}>
            {!isRadio && (
              <div className="label-row">
                <label className="f" htmlFor={fid}>
                  {displayName} {required && <span className="req">*</span>}
                </label>
                {!isSingleLineControl && renderFieldActions(col, false)}
              </div>
            )}
            {control}
          </div>
        );
      })}

      <div className="form-footer-clear">
        <button
          type="button"
          className="link-clear"
          onClick={onClear}
          disabled={disabled}
        >
          [Clear Form]
        </button>
      </div>
    </form>
  );
}
/* ====================== 5B. COMPONENT: BẢN ĐỒ TỔNG QUAN (LEAFLET + OSM) ====================== */
/*
 * LƯU Ý THỰC HÀNH (LEAFLET):
 * Hiện tại OverviewMap đang nạp CSS & JS của Leaflet động qua unpkg.com.
 * Sinh viên có thể chọn cách an toàn và đồng bộ hơn bằng cách:
 *   1. Cài gói vào package.json: npm install leaflet
 *   2. Kiểm tra build: npm run build / next build
 *   3. Chuyển sang nạp theo module chuẩn (import "leaflet/dist/leaflet.css" và import("leaflet"))
 *      thay vì tải script/stylesheet từ unpkg.com.
 */
const LEAFLET_CSS_URL = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const LEAFLET_JS_URL = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";

const escapeHtml = (str) =>
  String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function OverviewMap({
  headers,
  inputType,
  rows,
  allRows,
  currentId,
  onPick,
  locked,
}) {
  const [scope, setScope] = useState("filtered"); // "filtered" | "all"
  const [showPermanentLabels, setShowPermanentLabels] = useState(true);
  const [leafletReady, setLeafletReady] = useState(
    () => typeof window !== "undefined" && Boolean(window.L)
  );
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const layerGroupRef = useRef(null);
  const markerEntriesRef = useRef([]);
  const prevPointsSignatureRef = useRef("");
  const onPickRef = useRef(onPick);
  const lockedRef = useRef(locked);

  useEffect(() => {
    onPickRef.current = onPick;
    lockedRef.current = locked;
  }, [onPick, locked]);

  // Tìm các cột có kiểu "location" trước effect nạp thư viện để tránh dùng biến trước khi khai báo
  const locationColIndices = useMemo(
    () =>
      headers
        .map((_, idx) =>
          idx !== ID_COL && fieldMetaAt(inputType, idx).kind === "location"
            ? idx
            : -1
        )
        .filter((idx) => idx >= 0),
    [headers, inputType]
  );

  const canRenderMap = headers.length > 0 && locationColIndices.length > 0;

  // Nạp động CSS & JS của Leaflet từ CDN chỉ khi bảng có ít nhất một cột location
  useEffect(() => {
    if (!canRenderMap || typeof window === "undefined") return;
    let cancelled = false;

    if (window.L) {
      setLeafletReady(true);
      setMapError("");
      return () => {
        cancelled = true;
      };
    }

    if (!document.querySelector(`link[href="${LEAFLET_CSS_URL}"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = LEAFLET_CSS_URL;
      document.head.appendChild(link);
    }

    const handleLoad = () => {
      if (cancelled) return;
      setLeafletReady(true);
      setMapError("");
    };

    const handleError = () => {
      if (cancelled) return;
      setMapError("Không thể tải thư viện bản đồ Leaflet (kiểm tra kết nối mạng).");
    };

    const existingScript = document.querySelector(`script[src="${LEAFLET_JS_URL}"]`);
    if (existingScript) {
      if (window.L || existingScript.dataset.loaded === "true") {
        handleLoad();
        return () => {
          cancelled = true;
        };
      }
      if (existingScript.dataset.error === "true") {
        handleError();
        return () => {
          cancelled = true;
        };
      }

      existingScript.addEventListener("load", handleLoad);
      existingScript.addEventListener("error", handleError);
      return () => {
        cancelled = true;
        existingScript.removeEventListener("load", handleLoad);
        existingScript.removeEventListener("error", handleError);
      };
    }

    const script = document.createElement("script");
    script.src = LEAFLET_JS_URL;
    script.async = true;

    const onScriptLoad = () => {
      script.dataset.loaded = "true";
      handleLoad();
    };
    const onScriptError = () => {
      script.dataset.error = "true";
      handleError();
    };

    script.addEventListener("load", onScriptLoad);
    script.addEventListener("error", onScriptError);
    document.body.appendChild(script);

    return () => {
      cancelled = true;
      script.removeEventListener("load", onScriptLoad);
      script.removeEventListener("error", onScriptError);
    };
  }, [canRenderMap]);

  // Trích xuất toàn bộ điểm có tọa độ hợp lệ từ tập dữ liệu đang chọn
  const mapPoints = useMemo(() => {
    if (locationColIndices.length === 0) return [];
    const sourceRows = scope === "all" ? allRows : rows;
    const points = [];

    sourceRows.forEach((row) => {
      const id = String(row[ID_COL] ?? "");
      const baseLabel = String(row[MAP_LABEL_COL] ?? "").trim();

      locationColIndices.forEach((colIdx) => {
        const parsed = extractCoords(row[colIdx]);
        if (!parsed) return;

        const colTitle = stripRequiredMark(headers[colIdx]);
        const label =
          baseLabel ||
          (locationColIndices.length > 1 ? `${colTitle} (#${id})` : `ID: ${id}`);
        const links = buildMapLinks(parsed.coords, label);

        points.push({
          key: `${id}-${colIdx}`,
          id,
          row,
          lat: parsed.lat,
          lng: parsed.lng,
          coords: parsed.coords,
          label,
          colTitle,
          appleUrl: links?.appleUrl || "",
          googleUrl: links?.googleUrl || "",
        });
      });
    });

    return points;
  }, [rows, allRows, scope, locationColIndices, headers]);

  // Khởi tạo đối tượng bản đồ Leaflet khi thư viện sẵn sàng VÀ khung bản đồ đã tồn tại trên DOM
  useEffect(() => {
    if (!canRenderMap || !leafletReady || !mapContainerRef.current || mapInstanceRef.current) {
      return;
    }
    const L = window.L;
    if (!L) return;

    const map = L.map(mapContainerRef.current, {
      center: [10.776889, 106.700806], // Mặc định TP.HCM khi chưa có điểm
      zoom: 12,
      scrollWheelZoom: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    layerGroupRef.current = group;
    setMapReady(true);

    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 120);

    return () => {
      clearTimeout(timer);
      map.remove();
      mapInstanceRef.current = null;
      layerGroupRef.current = null;
      markerEntriesRef.current = [];
      prevPointsSignatureRef.current = "";
      setMapReady(false);
    };
  }, [canRenderMap, leafletReady]);

  // Hàm căn lại khung nhìn bao phủ toàn bộ các điểm hiện có
  const fitAllPoints = useCallback(() => {
    const map = mapInstanceRef.current;
    const L = window.L;
    if (!map || !L || mapPoints.length === 0) return;

    if (mapPoints.length === 1) {
      map.setView([mapPoints[0].lat, mapPoints[0].lng], 15);
    } else {
      const bounds = L.latLngBounds(mapPoints.map((p) => [p.lat, p.lng]));
      map.fitBounds(bounds, { padding: [42, 42], maxZoom: 16 });
    }
  }, [mapPoints]);

  // Vẽ lại các marker & popup khi bản đồ sẵn sàng hoặc danh sách điểm / chế độ nhãn thay đổi
  useEffect(() => {
    if (!mapReady) return;
    const map = mapInstanceRef.current;
    const group = layerGroupRef.current;
    const L = window.L;
    if (!map || !group || !L) return;

    group.clearLayers();
    const entries = [];

    mapPoints.forEach((pt) => {
      const isSelected = pt.id === currentId;
      const marker = L.circleMarker([pt.lat, pt.lng], {
        radius: isSelected ? 10 : 8,
        color: isSelected ? "#991b1b" : "#065f46",
        weight: 2.5,
        fillColor: isSelected ? "#ef4444" : "#04aa6d",
        fillOpacity: 0.92,
      });

      marker.bindTooltip(escapeHtml(pt.label), {
        permanent: showPermanentLabels,
        direction: "top",
        offset: [0, -8],
        className: "osm-pin-label" + (isSelected ? " selected" : ""),
      });

      const popupHtml = `
        <div class="osm-popup">
          <div class="osm-popup-title">${escapeHtml(pt.label)}</div>
          <div class="osm-popup-sub">${escapeHtml(pt.colTitle)} · <code>${escapeHtml(pt.coords)}</code></div>
          <div class="osm-popup-links">
            <a href="${escapeHtml(pt.appleUrl)}" target="_blank" rel="noopener noreferrer">🍎 Apple Maps</a>
            <span>·</span>
            <a href="${escapeHtml(pt.googleUrl)}" target="_blank" rel="noopener noreferrer">🗺️ Google Maps</a>
          </div>
          <button type="button" class="osm-popup-pick-btn">Chọn dòng lên form</button>
        </div>
      `;

      marker.bindPopup(popupHtml, { maxWidth: 260 });

      marker.on("popupopen", (e) => {
        const popupEl = e.popup.getElement();
        const pickBtn = popupEl?.querySelector(".osm-popup-pick-btn");
        if (pickBtn) {
          pickBtn.onclick = () => {
            if (!lockedRef.current) {
              onPickRef.current?.(pt.row);
            }
          };
        }
      });

      marker.addTo(group);
      entries.push({ id: pt.id, marker });
    });

    markerEntriesRef.current = entries;

    // Chỉ tự động căn lại khung nhìn khi tập điểm thực sự thay đổi (tránh nhảy khung nhìn khi chọn dòng/bật tắt nhãn)
    const nextSignature = mapPoints
      .map((p) => `${p.key}:${p.lat},${p.lng}:${p.label}`)
      .join("|");
    if (nextSignature !== prevPointsSignatureRef.current) {
      prevPointsSignatureRef.current = nextSignature;
      fitAllPoints();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, mapPoints, showPermanentLabels, fitAllPoints]);

  // Cập nhật riêng màu sắc, kích thước & nhãn tooltip của marker khi dòng đang chọn (currentId) đổi
  useEffect(() => {
    if (!mapReady) return;

    markerEntriesRef.current.forEach(({ id, marker }) => {
      const isSelected = id === currentId;
      marker.setRadius(isSelected ? 10 : 8);
      marker.setStyle({
        color: isSelected ? "#991b1b" : "#065f46",
        weight: 2.5,
        fillColor: isSelected ? "#ef4444" : "#04aa6d",
        fillOpacity: 0.92,
      });

      const tooltip = marker.getTooltip();
      const tooltipEl = tooltip?.getElement();
      if (tooltipEl) {
        tooltipEl.classList.toggle("selected", isSelected);
      }
    });
  }, [mapReady, currentId]);

  if (!canRenderMap) return null;

  return (
    <div className="box" role="region" aria-label="Bản đồ tổng quan">
      <div className="toolbar" style={{ marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 15 }}>🗺️ Bản đồ tổng quan</strong>
          <span className="count">
            ({mapPoints.length} điểm có tọa độ hợp lệ)
          </span>
        </div>

        <div className="map-toolbar-actions">
          <label className="chip" style={{ margin: 0, padding: "4px 10px", fontSize: 13 }}>
            <input
              type="checkbox"
              checked={showPermanentLabels}
              onChange={(e) => setShowPermanentLabels(e.target.checked)}
            />
            Hiện sẵn nhãn
          </label>

          {allRows.length !== rows.length && (
            <select
              aria-label="Phạm vi hiển thị điểm trên bản đồ"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="map-scope-select"
            >
              <option value="filtered">Theo kết quả lọc ({rows.length} dòng)</option>
              <option value="all">Tất cả dữ liệu ({allRows.length} dòng)</option>
            </select>
          )}

          <button
            type="button"
            className="btn-ghost"
            style={{ minHeight: 34, padding: "4px 10px", fontSize: 13 }}
            onClick={fitAllPoints}
            disabled={mapPoints.length === 0}
            title="Thu phóng vừa khung tất cả các điểm"
          >
            Căn toàn bộ điểm
          </button>
        </div>
      </div>

      {mapError ? (
        <div className="msg error" style={{ marginBottom: 0 }}>
          <span>{mapError}</span>
        </div>
      ) : (
        <div className="osm-map-wrapper">
          <div ref={mapContainerRef} className="osm-map-canvas" />
          {leafletReady && mapPoints.length === 0 && (
            <div className="osm-empty-overlay">
              Chưa có bản ghi nào có tọa độ hợp lệ để hiển thị trên bản đồ.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ====================== 6. COMPONENT: DANH SÁCH LỖI CHƯA ĐỒNG BỘ ====================== */
function ErrorList({ items, onPick, onRetry, onClear, disabled }) {
  if (items.length === 0) return null;

  return (
    <div className="box errbox">
      <div className="toolbar" style={{ color: "#991b1b" }}>
        <strong>Chưa đồng bộ ({items.length})</strong>
        <button type="button" onClick={onClear} disabled={disabled}>
          Xóa tất cả
        </button>
      </div>
      <ul>
        {items.map((e, i) => (
          <li key={getErrId(e) + i}>
            <span>
              <strong>ID:</strong> {getErrId(e)} · <strong>Action:</strong>{" "}
              {e?.action || "unknown"} · {e?.createdAt || ""}
            </span>
            <span className="btns">
              <button type="button" onClick={() => onPick(e)} disabled={disabled}>
                Đưa lên form
              </button>
              <button type="button" onClick={() => onRetry(e)} disabled={disabled}>
                Thử lại
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ====================== 7. COMPONENT CHÍNH ====================== */
export default function App() {
  const [data, setData] = useState([]);
  const [headers, setHeaders] = useState([]);
  const [inputType, setInputType] = useState([]);
  const [filter, setFilter] = useState("");
  const [colFilters, setColFilters] = useState({});
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [formData, setFormData] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [locatingCol, setLocatingCol] = useState("");
  const [confirmDelId, setConfirmDelId] = useState("");
  const [notice, setNotice] = useState({ text: "", type: "info" });
  const [simulateError, setSimulateError] = useState(false);

  const busyRef = useRef(false);
  const formRef = useRef(null);
  const errorLoadedRef = useRef(false);

  const [errorRow, setErrorRow] = useState([]);

  // Chỉ đọc localStorage sau khi đã mount trên trình duyệt để tránh lệch hydration SSR/Client
  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem(ERROR_CACHE_KEY) || "[]");
      if (Array.isArray(p) && p.length > 0) {
        setErrorRow(p);
      }
    } catch {
      // Bỏ qua nếu JSON hỏng hoặc trình duyệt chặn localStorage
    } finally {
      errorLoadedRef.current = true;
    }

    return () => {
      errorLoadedRef.current = false;
    };
  }, []);

  // Chỉ lưu lại localStorage sau khi đã nạp xong dữ liệu cũ (tránh ghi đè [] ở lần mount đầu)
  useEffect(() => {
    if (!errorLoadedRef.current) return;
    try {
      localStorage.setItem(ERROR_CACHE_KEY, JSON.stringify(errorRow));
    } catch {
      // Bỏ qua nếu trình duyệt chặn localStorage
    }
  }, [errorRow]);

  const showNotice = useCallback((text, type = "info") => {
    setNotice({ text, type });
  }, []);

  useEffect(() => {
    if (!notice.text || notice.type === "error") return;
    const t = setTimeout(() => setNotice({ text: "", type: "info" }), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const buildEmptyForm = useCallback(
    (cols) => Object.fromEntries(cols.map((c) => [c, ""])),
    []
  );

  // Tính trước metadata của từng cột để tái sử dụng cho chuyển đổi form, tìm kiếm và lọc cột
  const columnSpecs = useMemo(
    () =>
      headers.map((h, i) => ({
        index: i,
        rawHeader: h,
        colName: stripRequiredMark(h),
        meta: fieldMetaAt(inputType, i, "textarea"),
      })),
    [headers, inputType]
  );

  const colSpecByName = useMemo(() => {
    const map = new Map();
    columnSpecs.forEach((spec) => {
      map.set(spec.colName, spec);
    });
    return map;
  }, [columnSpecs]);

  // Chuyển một hàng dữ liệu từ Sheet (mảng theo header) -> object formData
  const rowToForm = useCallback(
    (row) => {
      const safeRow = Array.isArray(row) ? row : [];
      const obj = {};
      columnSpecs.forEach(({ rawHeader, index, meta }) => {
        const rawVal = safeRow[index] ?? "";
        if (meta.kind === "date") {
          obj[rawHeader] = formatDateForInput(rawVal);
        } else if (meta.kind === "location") {
          const parsed = extractCoords(rawVal);
          obj[rawHeader] = parsed ? parsed.coords : String(rawVal);
        } else {
          obj[rawHeader] = String(rawVal);
        }
      });
      return obj;
    },
    [columnSpecs]
  );

  // Chuyển object formData -> mảng hàng chuẩn bị gửi lên GAS / lưu vào bảng
  const formToRow = useCallback(
    (form) =>
      columnSpecs.map(({ rawHeader, meta }) => {
        const rawVal = form?.[rawHeader] ?? "";
        if (meta.kind === "date") {
          return formatDateForSheet(rawVal);
        }
        if (meta.kind === "location") {
          const trimmed = String(rawVal).trim();
          if (!trimmed) return "";
          const parsed = extractCoords(trimmed);
          return parsed ? parsed.coords : trimmed;
        }
        return String(rawVal);
      }),
    [columnSpecs]
  );

  /* ---- Tải dữ liệu từ GAS (GET) ---- */
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const sep = GAS_API_URL.includes("?") ? "&" : "?";
      const json = await callGas(`${GAS_API_URL}${sep}t=${Date.now()}`);
      assertSuccess(json);

      const h = Array.isArray(json.header) ? json.header : [];
      setHeaders(h);
      setInputType(Array.isArray(json.inputType) ? json.inputType : []);
      setData(normalizeRows(Array.isArray(json.data) ? json.data : [], h.length));
      setFormData((prev) => (Object.keys(prev).length === 0 ? buildEmptyForm(h) : prev));
    } catch (err) {
      showNotice(`Lỗi tải dữ liệu: ${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  }, [buildEmptyForm, showNotice]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  /* ---- Trạng thái dẫn xuất ---- */
  const errorIds = useMemo(
    () => new Set(errorRow.map(getErrId).filter(Boolean)),
    [errorRow]
  );
  const idKey = headers[ID_COL];
  const currentId = String(formData[idKey] ?? "").trim();
  const isNewFail = currentId.startsWith("NEW_");
  const selectedDataRow = useMemo(
    () => (currentId ? data.find((r) => String(r[ID_COL]) === currentId) : undefined),
    [data, currentId]
  );
  const hasSelectedRow = Boolean(selectedDataRow);
  const isEditingExisting = hasSelectedRow && !isNewFail;
  const isBusy = submitting || Boolean(locatingCol);
  const isConfirmingDelete = Boolean(currentId) && confirmDelId === currentId;

  /* ---- Lọc & Phân trang dữ liệu ---- */
  const handleFilterChange = useCallback((val) => {
    setFilter(val);
    setPage(1);
  }, []);

  const handleColFilter = useCallback((colName, val) => {
    setColFilters((prev) => ({ ...prev, [colName]: val }));
    setPage(1);
  }, []);

  const clearAllFilters = useCallback(() => {
    setFilter("");
    setColFilters({});
    setPage(1);
  }, []);

  // Chuẩn hóa trước chuỗi hiển thị (lowercase) theo từng ô để tránh định dạng lặp lại trong vòng lặp lọc
  const indexedRows = useMemo(
    () =>
      data.map((row) => {
        const lowerCells = columnSpecs.map(({ index, meta }) =>
          index === ID_COL
            ? ""
            : formatCellDisplay(row[index] ?? "", meta.kind).trim().toLowerCase()
        );
        return { row, lowerCells };
      }),
    [data, columnSpecs]
  );

  const filteredData = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const activeFilters = Object.entries(colFilters)
      .map(([colName, filterVal]) => {
        const target = String(filterVal ?? "").trim().toLowerCase();
        if (!target) return null;
        const spec = colSpecByName.get(colName);
        if (!spec || spec.index === ID_COL) return null;
        return { spec, target };
      })
      .filter(Boolean);

    if (!q && activeFilters.length === 0) return data;

    return indexedRows
      .filter(({ lowerCells }) => {
        for (const { spec, target } of activeFilters) {
          const cellText = lowerCells[spec.index] ?? "";
          if (spec.meta.kind === "option") {
            const selectedTokens = cellText
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            if (!selectedTokens.includes(target)) return false;
          } else if (spec.meta.isChoice) {
            if (cellText !== target) return false;
          } else if (!cellText.includes(target)) {
            return false;
          }
        }

        if (!q) return true;
        return lowerCells.some((cellText, i) => i !== ID_COL && cellText.includes(q));
      })
      .map(({ row }) => row);
  }, [data, indexedRows, filter, colFilters, colSpecByName]);

  const pickRow = useCallback(
    (row) => {
      const nextForm = rowToForm(row);
      setFormData(nextForm);
      setNotice({ text: "", type: "info" });

      const pickedId = String(row?.[ID_COL] ?? "");
      if (pickedId) {
        const idx = filteredData.findIndex((r) => String(r?.[ID_COL] ?? "") === pickedId);
        if (idx >= 0) {
          setPage(Math.floor(idx / ROWS_PER_PAGE) + 1);
        }
      }

      if (typeof window !== "undefined" && window.innerWidth <= 768 && formRef.current) {
        formRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [rowToForm, filteredData]
  );

  // Ánh xạ dòng đã lưu trong `data` sang object theo tên cột để đối chiếu trực tiếp trạng thái chưa lưu
  const savedRowForm = useMemo(
    () => (selectedDataRow ? rowToForm(selectedDataRow) : null),
    [selectedDataRow, rowToForm]
  );

  const totalPages = Math.max(1, Math.ceil(filteredData.length / ROWS_PER_PAGE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageRows = useMemo(() => {
    const start = (safePage - 1) * ROWS_PER_PAGE;
    return filteredData.slice(start, start + ROWS_PER_PAGE);
  }, [filteredData, safePage]);

  // Lấy vị trí GPS hiện tại và điền chuẩn "lat, lng" để lưu lên Sheet
  const handlePickLocation = useCallback(
    async (colName) => {
      setLocatingCol(colName);
      showNotice("Đang xác định vị trí GPS hiện tại...", "info");
      try {
        const { coords, accuracy } = await getCurrentCoords();
        setFormData((prev) => ({ ...prev, [colName]: coords }));
        showNotice(
          accuracy
            ? `Đã lấy tọa độ ${coords} (sai số ~${accuracy}m).`
            : `Đã lấy tọa độ ${coords}.`,
          "success"
        );
      } catch (err) {
        showNotice(err.message, "error");
      } finally {
        setLocatingCol("");
      }
    },
    [showNotice]
  );

  // Chuẩn hóa & kiểm tra các trường có kiểu "location"; trả về form đã chuẩn hóa hoặc null nếu không hợp lệ
  const normalizeLocationFields = useCallback(
    (form) => {
      let nextForm = form;

      for (const { index, rawHeader, colName, meta } of columnSpecs) {
        if (index === ID_COL || meta.kind !== "location") continue;

        const rawVal = nextForm?.[rawHeader] ?? "";
        const trimmed = String(rawVal).trim();
        if (!trimmed) {
          if (rawVal !== "") {
            nextForm = { ...nextForm, [rawHeader]: "" };
          }
          continue;
        }

        const parsed = extractCoords(trimmed);
        if (!parsed) {
          showNotice(
            `Giá trị "${trimmed}" ở cột "${colName}" không phải tọa độ hoặc link bản đồ hợp lệ.`,
            "error"
          );
          return null;
        }

        if (parsed.coords !== rawVal) {
          nextForm = { ...nextForm, [rawHeader]: parsed.coords };
        }
      }

      return nextForm;
    },
    [columnSpecs, showNotice]
  );

  const validateForm = useCallback(
    (form) => {
      const hasContent = headers.some(
        (h, i) => i !== ID_COL && String(form[h] ?? "").trim() !== ""
      );
      if (!hasContent) {
        showNotice("Vui lòng nhập ít nhất một thông tin trước khi lưu.", "error");
        return false;
      }

      for (let i = 0; i < headers.length; i++) {
        if (i === ID_COL) continue;
        const col = headers[i];
        if (isRequiredCol(col) && !String(form[col] ?? "").trim()) {
          showNotice(`Vui lòng nhập trường bắt buộc: "${stripRequiredMark(col)}"`, "error");
          return false;
        }
      }

      return true;
    },
    [headers, showNotice]
  );

  // Hàm dùng chung cho Tạo Mới, Cập Nhật và Thử lại: trả về form hợp lệ đã chuẩn hóa hoặc null
  const prepareFormForSave = useCallback(
    (form) => {
      const cleanForm = normalizeLocationFields(form);
      if (!cleanForm) return null;
      if (!validateForm(cleanForm)) return null;
      return cleanForm;
    },
    [normalizeLocationFields, validateForm]
  );

  /* ---- Gửi dữ liệu lên GAS (POST) ---- */
  const sendData = async (action, form) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setSubmitting(true);

    const row = formToRow(form);
    const recordId = String(row[ID_COL] ?? "");
    const payloadData = Object.fromEntries(headers.map((h, i) => [h, row[i]]));

    try {
      if (simulateError) {
        throw new Error("Giả lập lỗi kết nối API GAS");
      }

      const res = await callGas(GAS_API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action, id: recordId, data: payloadData }),
      });
      assertSuccess(res, action === "create");

      const realId = String(res.id ?? recordId);
      const synced = row.map((v, i) => (i === ID_COL ? realId : v));

      if (action === "create") {
        setData((p) => upsertRowById(p, recordId, synced));
      } else if (action === "update") {
        setData((p) => p.map((r) => (String(r[ID_COL]) === recordId ? synced : r)));
      } else {
        setData((p) => p.filter((r) => String(r[ID_COL]) !== recordId));
      }

      setFormData((p) =>
        String(p[idKey] ?? "") === recordId ? buildEmptyForm(headers) : p
      );

      const label = { create: "tạo mới", update: "cập nhật", delete: "xóa" }[action];
      showNotice(`Đã ${label} bản ghi thành công (ID: ${realId}).`, "success");

      setErrorRow((p) => p.filter((e) => getErrId(e) !== recordId));
    } catch (err) {
      setErrorRow((p) => {
        const item = {
          id: recordId,
          action,
          createdAt: new Date().toLocaleString("vi-VN"),
          row,
        };
        const idx = p.findIndex((e) => getErrId(e) === recordId);
        return idx >= 0 ? p.map((e, k) => (k === idx ? item : e)) : [...p, item];
      });
      showNotice(`Lỗi thao tác (${action}): ${err.message}`, "error");
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  /* ---- Các thao tác CRUD ---- */
  const addRow = () => {
    const cleanForm = prepareFormForSave(formData);
    if (!cleanForm) return;

    const targetId = isNewFail ? currentId : `NEW_${Date.now()}`;
    const nextForm = { ...cleanForm, [idKey]: targetId };
    const optimisticRow = formToRow(nextForm);
    const nextCount = data.some((r) => String(r[ID_COL]) === targetId)
      ? data.length
      : data.length + 1;

    setFormData(nextForm);
    setData((p) => upsertRowById(p, targetId, optimisticRow));
    clearAllFilters();
    setPage(Math.max(1, Math.ceil(nextCount / ROWS_PER_PAGE)));
    sendData("create", nextForm);
  };

  const updateRow = () => {
    if (isNewFail) {
      return showNotice(
        "Bản ghi tạm (NEW_) chưa lưu lên Sheet, chỉ có thể Tạo Mới hoặc Xóa.",
        "error"
      );
    }
    if (!hasSelectedRow) {
      return showNotice("Không tìm thấy ID trùng khớp trong dữ liệu!", "error");
    }

    const cleanForm = prepareFormForSave(formData);
    if (!cleanForm) return;

    if (cleanForm !== formData) {
      setFormData(cleanForm);
    }

    sendData("update", cleanForm);
  };

  const deleteRow = () => {
    if (!hasSelectedRow) {
      return showNotice("Không tìm thấy ID trùng khớp trong dữ liệu!", "error");
    }

    if (isNewFail) {
      setData((p) => p.filter((r) => String(r[ID_COL]) !== currentId));
      setErrorRow((p) => p.filter((e) => getErrId(e) !== currentId));
      setFormData(buildEmptyForm(headers));
      return showNotice(`Đã xóa bản ghi tạm (${currentId}).`, "success");
    }

    if (!isConfirmingDelete) return;

    setConfirmDelId("");
    sendData("delete", formData);
  };

  const clearForm = () => {
    setFormData(buildEmptyForm(headers));
    setConfirmDelId("");
    showNotice("Đã làm mới form.", "info");
  };

  const clearErrors = () => {
    setErrorRow([]);
    showNotice("Đã xóa toàn bộ danh sách lỗi.", "info");
  };

  const retryError = (e) => {
    const action = e.action && e.action !== "unknown" ? e.action : "create";
    const rawForm = rowToForm(e.row || e);

    if (action === "delete") {
      setFormData(rawForm);
      sendData("delete", rawForm);
      return;
    }

    const cleanForm = prepareFormForSave(rawForm);
    if (!cleanForm) {
      setFormData(rawForm);
      return;
    }

    setFormData(cleanForm);
    sendData(action, cleanForm);
  };

  const primaryCreateLabel = submitting
    ? "Đang xử lý..."
    : isNewFail
      ? "Gửi lại Tạo Mới"
      : isEditingExisting
        ? "Tạo Bản Sao"
        : "Tạo Mới";

  return (
    <div className="app">
      <style>{CSS}</style>

      <div className="top">
        <button type="button" onClick={fetchData} disabled={loading || isBusy}>
          {loading ? "Đang tải..." : "Reload dữ liệu"}
        </button>

        {SHOW_DEBUG && (
          <label className="chip" style={{ margin: 0 }}>
            <input
              type="checkbox"
              checked={simulateError}
              onChange={(e) => setSimulateError(e.target.checked)}
            />
            Giả lập lỗi gửi API
          </label>
        )}
      </div>

      <div style={{ marginTop: 12 }}>
        <DataTable
          headers={headers}
          inputType={inputType}
          rows={pageRows}
          total={filteredData.length}
          loading={loading}
          filter={filter}
          onFilter={handleFilterChange}
          colFilters={colFilters}
          onColFilter={handleColFilter}
          onClearFilters={clearAllFilters}
          page={safePage}
          totalPages={totalPages}
          onPage={setPage}
          errorIds={errorIds}
          currentId={currentId}
          onPick={pickRow}
          locked={isBusy}
        />
      </div>

      <RecordForm
        formRef={formRef}
        headers={headers}
        inputType={inputType}
        formData={formData}
        savedRowMap={savedRowForm}
        isEditingExisting={isEditingExisting}
        onChange={(c, v) => setFormData((p) => ({ ...p, [c]: v }))}
        onQuickSave={updateRow}
        onNotice={showNotice}
        currentId={currentId}
        onClear={clearForm}
        disabled={isBusy}
        locatingCol={locatingCol}
        onPickLocation={handlePickLocation}
      />

      <div className="box" role="region" aria-label="Thao tác">
        <div aria-live="polite" className="notice-row">
          {notice.text && (
            <div className={"msg " + notice.type}>
              <span>{notice.text}</span>
              <button
                type="button"
                className="msg-close"
                aria-label="Đóng thông báo"
                onClick={() => setNotice({ text: "", type: "info" })}
              >
                ×
              </button>
            </div>
          )}
        </div>

        <div className="btns">
          {isEditingExisting ? (
            <>
              <button
                type="button"
                className="btn-primary"
                onClick={updateRow}
                disabled={isBusy}
              >
                {submitting ? "Đang cập nhật..." : "Cập Nhật"}
              </button>
              <button type="button" onClick={addRow} disabled={isBusy}>
                {primaryCreateLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-primary"
              onClick={addRow}
              disabled={isBusy}
            >
              {primaryCreateLabel}
            </button>
          )}

          {isConfirmingDelete ? (
            <>
              <button
                type="button"
                className="btn-danger"
                onClick={deleteRow}
                disabled={isBusy}
              >
                Xác nhận xóa?
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelId("")}
                disabled={isBusy}
              >
                Hủy
              </button>
            </>
          ) : (
            hasSelectedRow && (
              <button
                type="button"
                className="btn-danger"
                onClick={() => setConfirmDelId(currentId)}
                disabled={isBusy}
              >
                {isNewFail ? "Xóa bản ghi tạm" : "Xóa"}
              </button>
            )
          )}
        </div>
      </div>

      <ErrorList
        items={errorRow}
        onPick={(e) => {
          pickRow(e.row || e);
          showNotice("Đã đưa bản ghi lỗi lên form.", "info");
        }}
        onRetry={retryError}
        onClear={clearErrors}
        disabled={isBusy}
      />

      <OverviewMap
        headers={headers}
        inputType={inputType}
        rows={filteredData}
        allRows={data}
        currentId={currentId}
        onPick={pickRow}
        locked={isBusy}
      />
    </div>
  );
}

/* ====================== 8. CSS ====================== */
const CSS = `
/* --- Reset & Khung trang --- */
*,
*::before,
*::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  background: #f8fafc;
  color: #1f2937;
  font-family: -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
}

.app {
  max-width: 1100px;
  margin: 0 auto;
  padding: 12px;
}

.box {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  padding: 14px;
  margin-top: 14px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}

/* --- Thanh công cụ & Tìm kiếm --- */
.top,
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.toolbar {
  justify-content: space-between;
  margin-bottom: 10px;
}

.search-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  flex: 1 1 320px;
}

.search-bar input {
  flex: 1 1 200px;
  max-width: 340px;
  margin-bottom: 0 !important;
}

.btn-filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.btn-filter-toggle.active {
  background: #ecfdf5;
  border-color: #04aa6d;
  color: #065f46;
}

.filter-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: #04aa6d;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.btn-ghost {
  background: transparent;
  border-color: transparent;
  color: #6b7280;
}

.btn-ghost:hover:not(:disabled) {
  background: #f1f5f9;
  color: #111827;
}

/* --- Panel lọc theo từng cột (mở rộng) --- */
.col-filter-panel {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px;
  margin-bottom: 12px;
}

.col-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 10px;
}

.col-filter-item label {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: #374151;
  margin-bottom: 4px;
}

.col-filter-item select {
  height: 36px;
  font-size: 14px;
  padding: 6px 32px 6px 10px;
  margin-bottom: 0 !important;
}

.count {
  font-size: 13px;
  color: #6b7280;
}

/* --- Bảng dữ liệu --- */
.wrap {
  overflow-x: auto;
  transition: opacity 0.2s;
}

.wrap.busy {
  opacity: 0.45;
  pointer-events: none;
}

table {
  border-collapse: collapse;
  width: 100%;
}

th,
td {
  border: 1px solid #e5e7eb;
  padding: 8px 10px;
  font-size: 14px;
  text-align: left;
  vertical-align: top;
}

th {
  background: #04aa6d;
  color: #fff;
  white-space: nowrap;
}

tbody tr {
  cursor: pointer;
}

tbody tr:nth-child(even) {
  background: #f9fafb;
}

tbody tr:hover {
  background: #ecfdf5;
}

tbody tr:focus-visible {
  outline: 2px solid #04aa6d;
  outline-offset: -2px;
}

tr.selected {
  background: #d1fae5 !important;
  font-weight: 500;
}

tr.err {
  color: #dc2626;
  background: #fef2f2 !important;
}

.cell {
  width: 100%;
  height: 55px;
  overflow-x: hidden;
  overflow-y: auto;
  word-break: break-word;
  overflow-wrap: anywhere;
}

/* --- Phân trang --- */
.pager {
  display: flex;
  gap: 6px;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 10px;
}

/* --- Form nhập liệu --- */
.form-header-id {
  display: flex;
  justify-content: flex-start;
  font-size: 13px;
  color: #6b7280;
  margin-bottom: 8px;
}

.form-footer-clear {
  display: flex;
  justify-content: flex-end;
  margin-top: 4px;
}

.link-clear {
  min-height: auto;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: #6b7280;
  font-size: 13px;
  font-weight: 500;
}

.link-clear:hover:not(:disabled) {
  background: transparent;
  color: #dc2626;
  text-decoration: underline;
}

label.f {
  display: block;
  font-weight: 600;
  font-size: 14px;
  margin-bottom: 5px;
}

.req {
  color: #dc2626;
}

fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}

legend {
  font-weight: 600;
  font-size: 14px;
  padding: 0;
  margin-bottom: 5px;
}

.field {
  margin-bottom: 12px;
}

.label-row,
.legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 22px;
  margin-bottom: 5px;
}

.label-row label.f,
.legend-row {
  margin-bottom: 0;
}

.field-inline-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.field-inline-row > input,
.field-inline-row > select {
  flex: 1 1 auto;
  margin-bottom: 0 !important;
}

.field-quick-actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.btn-quick-save,
.btn-quick-clear {
  flex: 0 0 auto;
  min-height: 22px;
  height: 22px;
  line-height: 1;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.btn-quick-save {
  border: 1px solid #04aa6d;
  background: #04aa6d;
  color: #fff;
  box-shadow: 0 1px 2px rgba(4, 170, 109, 0.22);
}

.btn-quick-clear {
  border: 1px solid #fca5a5;
  background: #fff;
  color: #dc2626;
}

.btn-quick-save.inline,
.btn-quick-clear.inline {
  min-height: 24px;
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
}

.btn-quick-save:hover:not(:disabled) {
  background: #038d5a;
  border-color: #038d5a;
}

.btn-quick-clear:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #f87171;
}

input,
select,
textarea {
  font: inherit;
  font-size: 16px;
  color: #111827;
  background: #fff;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  max-width: 100%;
}

input[type="text"],
input[type="date"],
input[type="number"],
input[type="tel"],
input[type="email"],
input[type="url"],
input[type="time"],
input[type="datetime-local"],
select,
textarea {
  width: 100%;
  min-width: 0;
  padding: 8px 12px;
  display: block;
  margin-bottom: 6px;
}

input[type="text"],
input[type="date"],
input[type="time"],
input[type="datetime-local"],
select {
  height: 42px;
}

input[type="date"],
input[type="time"],
input[type="datetime-local"] {
  -webkit-appearance: none;
  appearance: none;
}

select {
  -webkit-appearance: none;
  appearance: none;
  padding-right: 36px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23475569' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  background-size: 16px;
}

input:focus,
select:focus,
textarea:focus {
  outline: none;
  border-color: #04aa6d;
  box-shadow: 0 0 0 3px rgba(4, 170, 109, 0.16);
}

input[readonly] {
  background: #f8fafc;
  color: #475569;
  cursor: default;
}

/* --- Nút lấy vị trí & liên kết Apple Maps --- */
.loc-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
}

.btn-loc {
  min-height: 36px;
  padding: 6px 12px;
  font-size: 13.5px;
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
}

.btn-loc:hover:not(:disabled) {
  background: #dbeafe;
  border-color: #60a5fa;
}

.btn-loc-clear {
  min-height: 36px;
  padding: 6px 10px;
  font-size: 13px;
  background: #fff;
  border-color: #fca5a5;
  color: #dc2626;
}

.btn-loc-clear:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #f87171;
}

.map-link {
  color: #0284c7;
  font-weight: 600;
  text-decoration: underline;
  white-space: nowrap;
}

.map-link:hover {
  color: #0369a1;
}

.map-links-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.map-sep {
  color: #94a3b8;
  font-size: 12px;
}

/* --- Thẻ chọn Radio / Checkbox --- */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 400;
  font-size: 14px;
  margin: 0 8px 6px 0;
  padding: 6px 12px;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  cursor: pointer;
}

.chip input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: #04aa6d;
}

/* --- Nút bấm --- */
button {
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  min-height: 40px;
  padding: 8px 14px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #fff;
  color: #1f2937;
  cursor: pointer;
}

button:hover:not(:disabled) {
  background: #f1f5f9;
  border-color: #94a3b8;
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: #04aa6d;
  border-color: #04aa6d;
  color: #fff;
}

.btn-primary:hover:not(:disabled) {
  background: #038d5a;
  border-color: #038d5a;
}

.btn-danger {
  background: #dc2626;
  border-color: #dc2626;
  color: #fff;
}

.btn-danger:hover:not(:disabled) {
  background: #b91c1c;
  border-color: #b91c1c;
}

.btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* --- Thông báo & Danh sách lỗi --- */
.msg {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid;
  font-size: 14px;
}

.msg-close {
  min-height: 24px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
}

.msg-close:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.06);
}

.msg.success,
.msg.info {
  color: #065f46;
  background: #ecfdf5;
  border-color: #a7f3d0;
}

.msg.error {
  color: #991b1b;
  background: #fef2f2;
  border-color: #fecaca;
}

.errbox {
  background: #fef2f2;
  border-color: #fecaca;
}

.errbox ul {
  margin: 0;
  padding: 0;
}

.errbox li {
  list-style: none;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  padding: 8px 10px;
  margin-top: 6px;
  background: #fff;
  border: 1px solid #fecaca;
  border-radius: 8px;
  font-size: 13.5px;
  color: #7f1d1d;
}

.errbox button {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 13px;
}

/* --- Bản đồ tổng quan (Leaflet + OpenStreetMap) --- */
.map-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.map-scope-select {
  width: auto !important;
  height: 34px !important;
  font-size: 13px !important;
  padding: 4px 30px 4px 10px !important;
  margin-bottom: 0 !important;
}

.osm-map-wrapper {
  position: relative;
  width: 100%;
  height: 380px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #cbd5e1;
  background: #f1f5f9;
}

.osm-map-canvas {
  width: 100%;
  height: 100%;
  z-index: 1;
}

.osm-empty-overlay {
  position: absolute;
  inset: 0;
  z-index: 500;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  background: rgba(248, 250, 252, 0.82);
  color: #475569;
  font-size: 14px;
  font-weight: 500;
  pointer-events: none;
}

.osm-pin-label {
  background: rgba(255, 255, 255, 0.95);
  border: 1px solid #04aa6d;
  border-radius: 6px;
  color: #065f46;
  font-weight: 600;
  font-size: 12px;
  padding: 2px 6px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
}

.osm-pin-label.selected {
  border-color: #dc2626;
  color: #991b1b;
  background: #fef2f2;
}

.osm-popup {
  font-family: -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
  line-height: 1.4;
}

.osm-popup-title {
  font-weight: 700;
  font-size: 14px;
  color: #111827;
  margin-bottom: 3px;
}

.osm-popup-sub {
  font-size: 12px;
  color: #6b7280;
  margin-bottom: 8px;
}

.osm-popup-links {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 8px;
}

.osm-popup-links a {
  color: #0284c7;
  text-decoration: underline;
}

.osm-popup-pick-btn {
  width: 100%;
  min-height: 30px;
  padding: 4px 8px;
  font-size: 12.5px;
  border-radius: 6px;
  background: #ecfdf5;
  border: 1px solid #04aa6d;
  color: #065f46;
}

.osm-popup-pick-btn:hover {
  background: #d1fae5;
}

/* --- Responsive trên màn hình nhỏ --- */
@media (max-width: 600px) {
  .app {
    padding: 8px;
  }

  .osm-map-wrapper {
    height: 320px;
  }

  .btns {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
}
`;
