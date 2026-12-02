"use client"
import { useState, useEffect, useMemo, useCallback } from "react";

const GAS_API_URL =
  "https://script.google.com/macros/s/AKfycbyiYjtiysvQGs6D7iCsi8uvZRqut99IdY_WNqQNRa4FPlzAUOnvOgJEMOdSiemkg9Zj/exec";

const ERROR_CACHE_KEY = "errorRowState";

// Chuẩn hóa ngày dd/MM/yyyy -> yyyy-MM-dd cho input[type="date"]
const formatDateForInput = (rawVal) => {
  const cleaned = String(rawVal || "").replace(/^['`]+/, "").trim();
  if (!cleaned) return "";
  const matchDmy = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[\sT].*)?$/);
  if (matchDmy) {
    const [, d, m, y] = matchDmy;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  const matchYmd = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (matchYmd) {
    const [, y, m, d] = matchYmd;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return cleaned;
};

// Chuẩn hóa ngày yyyy-MM-dd -> dd/MM/yyyy để lưu lên Sheet
const formatDateForSheet = (rawVal) => {
  const cleaned = String(rawVal ?? "").trim();
  const matchYmd = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (matchYmd) {
    const [, y, m, d] = matchYmd;
    return `${d}/${m}/${y}`;
  }
  return cleaned;
};

export default function Table() {
  //--------------State dữ liệu & giao diện---------------//
  const [data, setData] = useState([]);
  const [headers, setHeaders] = useState([]);
  const [inputType, setInputType] = useState([]);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [formData, setFormData] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [statusNotice, setStatusNotice] = useState({ text: "", type: "info" });
  const [simulateError, setSimulateError] = useState(false);

  // Khôi phục danh sách lỗi từ localStorage ngay khi khởi tạo
  const [errorRow, setErrorRow] = useState(() => {
    try {
      const saved = localStorage.getItem(ERROR_CACHE_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(ERROR_CACHE_KEY, JSON.stringify(errorRow));
    } catch {
      // Bỏ qua nếu trình duyệt chặn storage
    }
  }, [errorRow]);

  const showNotice = useCallback((text, type = "info") => {
    setStatusNotice({ text, type });
  }, []);

  const buildEmptyForm = useCallback((cols) => {
    const empty = {};
    cols.forEach((col) => {
      empty[col] = "";
    });
    return empty;
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const url = `${GAS_API_URL}${GAS_API_URL.includes("?") ? "&" : "?"}t=${Date.now()}`;
      const response = await fetch(url, { method: "GET", redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (json.status === "error") throw new Error(json.message || "Lỗi tải dữ liệu");

      const fetchedHeaders = Array.isArray(json.header) ? json.header : [];
      const fetchedInputType = Array.isArray(json.inputType) ? json.inputType : [];
      const fetchedData = Array.isArray(json.data) ? json.data : [];

      setHeaders(fetchedHeaders);
      setInputType(fetchedInputType);
      setData(fetchedData);
      setFormData((prev) =>
        Object.keys(prev).length === 0 ? buildEmptyForm(fetchedHeaders) : prev
      );
    } catch (err) {
      showNotice(`Lỗi tải dữ liệu: ${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  }, [buildEmptyForm, showNotice]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Tập hợp ID lỗi để tra cứu O(1) khi render bảng
  const errorIdSet = useMemo(() => {
    const ids = new Set();
    errorRow.forEach((err) => {
      const idVal = Array.isArray(err) ? err[0] : (err?.id ?? err?.row?.[0]);
      if (idVal !== undefined && idVal !== null && idVal !== "") {
        ids.add(String(idVal));
      }
    });
    return ids;
  }, [errorRow]);

  // Xác định trạng thái bản ghi đang chọn trực tiếp từ formData.ID (loại bỏ state indexRow dư thừa)
  const currentId = String(formData.ID ?? "").trim();
  const isNewFailRecord = currentId.startsWith("NEW_");
  const hasSelectedRow = useMemo(() => {
    if (!currentId) return false;
    return data.some((row) => String(row?.[0] ?? "") === currentId);
  }, [data, currentId]);

  //--------------Lọc dữ liệu & Phân trang---------------//
  const filteredData = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return data;
    return data.filter(
      (row) =>
        Array.isArray(row) &&
        row.some((cell) => String(cell ?? "").toLowerCase().includes(keyword))
    );
  }, [data, filter]);

  const rowPerPage = 6;
  const totalPages = Math.max(1, Math.ceil(filteredData.length / rowPerPage));

  useEffect(() => {
    setPage(totalPages);
  }, [totalPages]);

  const pagination = useMemo(() => {
    const end = filteredData.length - (totalPages - page) * rowPerPage;
    const start = end - rowPerPage;
    return start <= 0
      ? filteredData.slice(0, rowPerPage)
      : filteredData.slice(start, end);
  }, [filteredData, totalPages, page]);

  //--------------Hàm findRow() đổ dữ liệu từ bảng xuống Form------------------//
  const findRow = useCallback(
    (rowData) => {
      if (!Array.isArray(rowData) || headers.length === 0) return;

      const nextForm = {};
      headers.forEach((colName, idx) => {
        const colType = String(inputType[idx] || "").trim().toLowerCase();
        nextForm[colName] =
          colType === "date" ? formatDateForInput(rowData[idx]) : (rowData[idx] ?? "");
      });
      setFormData(nextForm);
      setStatusNotice({ text: "", type: "info" });
    },
    [headers, inputType]
  );

  //--------------Hàm xây bảng động (renderDynamicTable)------------------//
  const renderDynamicTable = () => {
    if (loading) {
      return <p>Đang tải dữ liệu bảng...</p>;
    }

    return (
      <>
        <div id="table-container">
          <div className="table-toolbar">
            <input
              type="text"
              placeholder="Tìm kiếm nhanh trong bảng..."
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(1);
              }}
            />
            <span className="table-count">
              Hiển thị {pagination.length} / {filteredData.length} bản ghi
            </span>
          </div>
          <table id="myTable">
            <thead>
              <tr>
                {headers.map((colTitle, index) => (
                  <th key={index}>{colTitle}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pagination.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(headers.length, 1)} style={{ textAlign: "center", color: "#6b7280" }}>
                    Không có dữ liệu phù hợp.
                  </td>
                </tr>
              ) : (
                pagination.map((rowData, rowIdx) => {
                  const rowId = String(rowData?.[0] ?? "");
                  const isError = errorIdSet.has(rowId);
                  const isSelected = currentId !== "" && rowId === currentId;
                  const rowClasses = [
                    isError ? "error-row" : "",
                    isSelected ? "selected-row" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <tr
                      key={`${rowId}-${rowIdx}`}
                      id={rowId}
                      onClick={() => findRow(rowData)}
                      className={rowClasses || undefined}
                    >
                      {rowData.map((cellData, cellIndex) => (
                        <td key={cellIndex}>
                          <div className="cell">{cellData}</div>
                        </td>
                      ))}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="pagination-bar">
          <button type="button" onClick={() => setPage(1)} disabled={page === 1}>
            First
          </button>
          <button type="button" onClick={() => setPage(page - 1)} disabled={page === 1}>
            Prev
          </button>
          <span>
            {page} / {totalPages}
          </span>
          <button type="button" onClick={() => setPage(page + 1)} disabled={page === totalPages}>
            Next
          </button>
          <button type="button" onClick={() => setPage(totalPages)} disabled={page === totalPages}>
            Last
          </button>
        </div>
      </>
    );
  };

  //--------------Hàm xây form động từ headers và inputType------------------//
  const renderDynamicForm = () => {
    if (loading || headers.length === 0) return null;

    const handleInputChange = (colName, value) => {
      setFormData((prev) => ({
        ...prev,
        [colName]: value,
      }));
    };

    const handleCheckboxOptionChange = (colName, optionVal, checked) => {
      const currentRaw = String(formData[colName] || "");
      const currentItems = currentRaw
        ? currentRaw.split(",").map((item) => item.trim()).filter(Boolean)
        : [];

      const updatedItems = checked
        ? Array.from(new Set([...currentItems, optionVal]))
        : currentItems.filter((item) => item !== optionVal);

      handleInputChange(colName, updatedItems.join(", "));
    };

    const validInputTypes = [
      "text",
      "date",
      "number",
      "tel",
      "email",
      "time",
      "url",
      "datetime-local",
    ];

    return (
      <form id="myForm" onSubmit={(e) => e.preventDefault()}>
        {headers.map((colName, idx) => {
          const rawConfig = inputType[idx] ? String(inputType[idx]).trim() : "textarea";
          const lowerConfig = rawConfig.toLowerCase();
          const currentValue = formData[colName] ?? "";
          const fieldId = `field-${idx}-${colName}`;

          if (lowerConfig.startsWith("select:")) {
            const options = rawConfig
              .slice(rawConfig.indexOf(":") + 1)
              .split(",")
              .map((opt) => opt.trim())
              .filter(Boolean);

            return (
              <div key={idx}>
                <label htmlFor={fieldId}>{colName}</label>
                <select
                  id={fieldId}
                  name={colName}
                  value={currentValue}
                  onChange={(e) => handleInputChange(colName, e.target.value)}
                >
                  <option value="">-- Chọn {colName} --</option>
                  {options.map((opt, optIdx) => (
                    <option key={optIdx} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            );
          }

          if (lowerConfig.startsWith("radio:")) {
            const options = rawConfig
              .slice(rawConfig.indexOf(":") + 1)
              .split(",")
              .map((opt) => opt.trim())
              .filter(Boolean);

            return (
              <div key={idx}>
                <label>{colName}</label>
                <div>
                  {options.map((opt, optIdx) => (
                    <label key={optIdx}>
                      <input
                        type="radio"
                        name={colName}
                        value={opt}
                        checked={String(currentValue) === opt}
                        onChange={(e) => handleInputChange(colName, e.target.value)}
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          }

          if (lowerConfig.startsWith("option:")) {
            const options = rawConfig
              .slice(rawConfig.indexOf(":") + 1)
              .split(",")
              .map((opt) => opt.trim())
              .filter(Boolean);

            const selectedList = String(currentValue)
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean);

            return (
              <div key={idx}>
                <label htmlFor={fieldId}>{colName}</label>
                <input
                  id={fieldId}
                  type="text"
                  name={colName}
                  placeholder={`Chọn hoặc nhập ${colName}...`}
                  value={currentValue}
                  onChange={(e) => handleInputChange(colName, e.target.value)}
                />
                <div>
                  {options.map((opt, optIdx) => (
                    <label key={optIdx}>
                      <input
                        type="checkbox"
                        checked={selectedList.includes(opt)}
                        onChange={(e) =>
                          handleCheckboxOptionChange(colName, opt, e.target.checked)
                        }
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          }

          if (lowerConfig === "textarea") {
            return (
              <div key={idx}>
                <label htmlFor={fieldId}>{colName}</label>
                <textarea
                  id={fieldId}
                  name={colName}
                  rows="2"
                  value={currentValue}
                  onChange={(e) => handleInputChange(colName, e.target.value)}
                />
              </div>
            );
          }

          const normalType = validInputTypes.includes(lowerConfig) ? lowerConfig : "text";

          return (
            <div key={idx}>
              <label htmlFor={fieldId}>{colName}</label>
              <input
                id={fieldId}
                type={normalType}
                name={colName}
                value={currentValue}
                readOnly={idx === 0}
                onChange={(e) => handleInputChange(colName, e.target.value)}
              />
            </div>
          );
        })}
      </form>
    );
  };

  //--------------Khối xử lý & hiển thị các nút chức năng CRUD------------------//
  const sendData = async (action, targetFormData) => {
    const cleanedForm = {};
    const cleanedRow = [];
    headers.forEach((header, index) => {
      const type = String(inputType[index] || "").trim().toLowerCase();
      cleanedForm[header] =
        type === "date"
          ? formatDateForSheet(targetFormData[header])
          : (targetFormData[header] ?? "");
      cleanedRow[index] = cleanedForm[header];
    });

    const recordId = String(cleanedRow[0] ?? "");

    setSubmitting(true);
    try {
      if (simulateError) {
        throw new Error("Giả lập lỗi kết nối API GAS");
      }

      const response = await fetch(GAS_API_URL, {
        method: "POST",
        redirect: "follow",
        headers: {
          "Content-Type": "text/plain;charset=utf-8",
        },
        body: JSON.stringify({
          action,
          id: recordId,
          data: cleanedForm,
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const rawText = await response.text();
      let res = {};
      if (rawText) {
        try {
          res = JSON.parse(rawText);
        } catch {
          res = { status: "success", message: rawText };
        }
      }

      if (res && res.status === "error") {
        throw new Error(res.message || "Lỗi xử lý từ GAS");
      }

      const realId = String(res.id ?? recordId);
      const syncedRow = headers.map((h, idx) =>
        idx === 0 ? realId : (cleanedForm[h] ?? "")
      );

      if (action === "create") {
        // Cập nhật lại dòng tạm NEW_ trên bảng thành ID thật từ GAS (hoặc thêm mới nếu chưa có)
        setData((prev) => {
          const existsTemp = prev.some((row) => String(row[0]) === recordId);
          return existsTemp
            ? prev.map((row) => (String(row[0]) === recordId ? syncedRow : row))
            : [...prev, syncedRow];
        });
        //setFormData((prev) => ({ ...prev, [headers[0]]: realId }));
        setFormData(buildEmptyForm(headers));
        showNotice(`Đã tạo mới bản ghi thành công (ID: ${realId}).`, "success");
      } else if (action === "update") {
        setData((prev) =>
          prev.map((row) => (String(row[0]) === recordId ? syncedRow : row))
        );
        setFormData(buildEmptyForm(headers));
        showNotice(`Đã cập nhật bản ghi (ID: ${recordId}).`, "success");
      } else if (action === "delete") {
        setData((prev) => prev.filter((row) => String(row[0]) !== recordId));
        setFormData(buildEmptyForm(headers));
        showNotice(`Đã xóa bản ghi (ID: ${recordId}).`, "success");
      }

      // Gỡ khỏi danh sách lỗi nếu đồng bộ thành công
      setErrorRow((prev) =>
        prev.filter((err) => {
          const errId = Array.isArray(err) ? err[0] : (err?.id ?? err?.row?.[0]);
          return String(errId) !== recordId;
        })
      );
    } catch (err) {
      // Cập nhật hoặc thêm mới vào errorRow (không tạo trùng ID)
      setErrorRow((prev) => {
        const nextItem = {
          id: recordId,
          action,
          createdAt: new Date().toLocaleString("vi-VN"),
          row: cleanedRow,
        };
        const existsIdx = prev.findIndex((item) => {
          const itemId = Array.isArray(item) ? item[0] : (item?.id ?? item?.row?.[0]);
          return String(itemId) === recordId;
        });
        if (existsIdx >= 0) {
          const cloned = [...prev];
          cloned[existsIdx] = nextItem;
          return cloned;
        }
        return [...prev, nextItem];
      });
      showNotice(`Lỗi thao tác (${action}): ${err.message}`, "error");
    } finally {
      setSubmitting(false);
    }
  };

  const addRow = () => {
    const idCol = headers[0] || "ID";
    const existingId = String(formData[idCol] ?? "").trim();
    // Nếu đang gửi lại bản ghi NEW_ bị lỗi thì giữ nguyên ID tạm; ngược lại luôn tạo mã NEW_ mới
    const targetId = existingId.startsWith("NEW_") ? existingId : `NEW_${Date.now()}`;

    const updatedFormData = {
      ...formData,
      [idCol]: targetId,
    };

    const optimisticRow = headers.map((h, idx) => {
      if (idx === 0) return targetId;
      const type = String(inputType[idx] || "").trim().toLowerCase();
      return type === "date"
        ? formatDateForSheet(updatedFormData[h])
        : (updatedFormData[h] ?? "");
    });

    setFormData(updatedFormData);
    setData((prev) => {
      const existsIdx = prev.findIndex((r) => String(r[0]) === targetId);
      if (existsIdx >= 0) {
        const cloned = [...prev];
        cloned[existsIdx] = optimisticRow;
        return cloned;
      }
      return [...prev, optimisticRow];
    });

    sendData("create", updatedFormData);
  };

  const updateRow = () => {
    if (isNewFailRecord) {
      showNotice("Bản ghi tạm (NEW_) chưa lưu lên Sheet, chỉ có thể Tạo Mới hoặc Xóa.", "error");
      return;
    }
    if (!currentId || !hasSelectedRow) {
      showNotice("Lỗi cập nhật: Không tìm thấy ID trùng khớp trong dữ liệu!", "error");
      return;
    }
    sendData("update", formData);
  };

  const deleteRow = () => {
    if (!currentId || !hasSelectedRow) {
      showNotice("Lỗi xóa: Không tìm thấy ID trùng khớp trong dữ liệu!", "error");
      return;
    }

    // Nếu ID bắt đầu bằng NEW_, xóa trực tiếp trên bảng & errorRow mà không gửi lên GAS
    if (isNewFailRecord) {
      setData((prev) => prev.filter((row) => String(row[0]) !== currentId));
      setErrorRow((prev) =>
        prev.filter((err) => {
          const errId = Array.isArray(err) ? err[0] : (err?.id ?? err?.row?.[0]);
          return String(errId) !== currentId;
        })
      );
      setFormData(buildEmptyForm(headers));
      showNotice(`Đã xóa bản ghi tạm (${currentId}) khỏi giao diện.`, "success");
      return;
    }

    sendData("delete", formData);
  };

  const clearForm = () => {
    setFormData(buildEmptyForm(headers));
    showNotice("Đã làm mới form.", "info");
  };

  const clearErrorCache = () => {
    setErrorRow([]);
    localStorage.removeItem(ERROR_CACHE_KEY);
    showNotice("Đã xóa toàn bộ cache lỗi.", "info");
  };

  const renderButtons = () => {
    const createButtonLabel = submitting
      ? "Đang xử lý..."
      : isNewFailRecord
      ? "Gửi lại Tạo Mới"
      : !hasSelectedRow
      ? "Tạo Mới"
      : "Tạo Bản Sao";

    return (
      <div className="crud-panel">
        {statusNotice.text && (
          <p className={`status-msg status-${statusNotice.type}`}>{statusNotice.text}</p>
        )}
        <div className="crud-buttons">
          <button type="button" onClick={addRow} disabled={submitting}>
            {createButtonLabel}
          </button>
          <button
            type="button"
            onClick={updateRow}
            disabled={submitting || !hasSelectedRow || isNewFailRecord}
            title={isNewFailRecord ? "Bản ghi NEW_ chỉ được Tạo Mới, không thể Cập Nhật" : ""}
          >
            Cập Nhật
          </button>
          <button
            type="button"
            onClick={deleteRow}
            disabled={submitting || !hasSelectedRow}
          >
            Xóa
          </button>
          <button type="button" onClick={clearForm} disabled={submitting}>
            Clear Form
          </button>
          {errorRow.length > 0 && (
            <button type="button" onClick={clearErrorCache} disabled={submitting}>
              Clear Cache Lỗi ({errorRow.length})
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderErrorList = () => {
    if (!errorRow || errorRow.length === 0) return null;

    return (
      <div id="error-cache-box">
        <div>
          <strong>Danh sách lỗi chưa đồng bộ ({errorRow.length})</strong>
          <button type="button" onClick={clearErrorCache} disabled={submitting}>
            Xóa tất cả
          </button>
        </div>
        <ul>
          {errorRow.map((errItem, idx) => {
            const rowData = Array.isArray(errItem) ? errItem : errItem?.row || [];
            const errId = Array.isArray(errItem) ? errItem[0] : (errItem?.id ?? rowData[0]);
            const errAction = Array.isArray(errItem) ? "unknown" : (errItem?.action || "unknown");
            const errTime = Array.isArray(errItem) ? "" : (errItem?.createdAt || "");

            return (
              <li
                key={`${errId}-${idx}`}
                onClick={() => findRow(rowData)}
                title="Bấm để đưa dữ liệu dòng lỗi này lên Form"
              >
                <strong>ID:</strong> {errId} | <strong>Action:</strong> {errAction} |{" "}
                <strong>Thời gian tạo:</strong> {errTime}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <>
      <style>{`
        * {
          box-sizing: border-box;
        }
        html,
        body {
          max-width: 100%;
          overflow-x: hidden;
        }
        body {
          font-family: -apple-system, BlinkMacSystemFont, "Roboto", Arial, Helvetica, sans-serif;
          color: #1f2937;
          background-color: #f8fafc;
          margin: 0;
          padding: 12px;
        }
        .top-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
          margin-bottom: 12px;
        }
        .simulate-toggle {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          font-size: 14px;
          user-select: none;
        }
        #table-container {
          width: 100%;
          overflow-x: auto;
          background-color: #ffffff;
          border: 1px solid #e5e7eb;
          border-radius: 10px;
          padding: 12px;
        }
        .table-toolbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 12px;
        }
        .table-toolbar input {
          max-width: 360px;
          margin-bottom: 0;
        }
        .table-count {
          font-size: 13px;
          color: #6b7280;
          font-weight: 500;
        }
        .pagination-bar {
          display: flex;
          justify-content: center;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 12px;
        }
        .pagination-bar span {
          margin: 0 6px;
          font-weight: 600;
          font-size: 14px;
        }
        #myTable {
          font-family: inherit;
          border-collapse: collapse;
          width: max-content;
          min-width: 100%;
          table-layout: auto;
          height: auto;
        }
        #myTable td,
        #myTable th {
          border: 1px solid #e5e7eb;
          padding: 9px 10px;
          font-size: 14px;
        }
        #myTable tr {
          cursor: pointer;
          transition: background-color 0.15s ease;
        }
        #myTable tr:nth-child(even) {
          background-color: #f9fafb;
        }
        #myTable tr:hover {
          background-color: #ecfdf5;
        }
        #myTable tr.selected-row {
          background-color: #d1fae5 !important;
          font-weight: 500;
        }
        #myTable th {
          padding-top: 11px;
          padding-bottom: 11px;
          text-align: left;
          background-color: #04aa6d;
          color: white;
          white-space: nowrap;
          width: 1%;
        }
        #myTable td {
          max-width: 0;
          vertical-align: top;
        }
        #myTable tr th:first-child,
        #myTable tr td:first-child {
          display: none;
        }
        .error-row {
          color: #dc2626;
          background-color: #fef2f2 !important;
        }
        .cell {
          width: 100%;
          height: 55px;
          overflow-x: hidden;
          overflow-y: auto;
          word-break: break-word;
          overflow-wrap: anywhere;
        }
        form#myForm {
          width: 100%;
          max-width: 100%;
          margin-top: 18px;
          padding: 16px;
          border: 1px solid #e5e7eb;
          border-radius: 12px;
          background-color: #ffffff;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }
        form#myForm > div {
          width: 100%;
          max-width: 100%;
          margin-bottom: 14px;
        }
        form#myForm > div:last-child {
          margin-bottom: 0;
        }
        form#myForm label {
          display: block;
          font-weight: 600;
          font-size: 14px;
          color: #111827;
          margin-bottom: 6px;
        }
        form#myForm div label:has(input[type="radio"]),
        form#myForm div label:has(input[type="checkbox"]) {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          font-weight: 400;
          font-size: 14px;
          margin-right: 10px;
          margin-bottom: 6px;
          cursor: pointer;
          padding: 7px 12px;
          border: 1px solid #d1d5db;
          border-radius: 8px;
          background-color: #ffffff;
          transition: background-color 0.2s ease, border-color 0.2s ease;
        }
        form#myForm div label:has(input[type="radio"]):hover,
        form#myForm div label:has(input[type="checkbox"]):hover {
          border-color: #04aa6d;
          background-color: #f0fdf4;
        }
        form#myForm div > div {
          margin-top: 4px;
        }
        .crud-panel {
          width: 100%;
          max-width: 100%;
          margin-top: 14px;
          padding: 14px 16px;
          border: 1px solid #e5e7eb;
          border-radius: 12px;
          background-color: #ffffff;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }
        .status-msg {
          margin: 0 0 12px 0;
          font-size: 14px;
          line-height: 1.45;
          padding: 8px 12px;
          border-radius: 8px;
          border: 1px solid transparent;
        }
        .status-success,
        .status-info {
          color: #065f46;
          background-color: #ecfdf5;
          border-color: #a7f3d0;
        }
        .status-error {
          color: #991b1b;
          background-color: #fef2f2;
          border-color: #fecaca;
        }
        .crud-buttons {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        input,
        select,
        textarea {
          font-family: inherit;
          font-size: 16px;
          line-height: 1.4;
          color: #111827;
          background-color: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          max-width: 100%;
          transition: border-color 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease;
        }
        input:focus,
        select:focus,
        textarea:focus {
          outline: none;
          border-color: #04aa6d;
          box-shadow: 0 0 0 3px rgba(4, 170, 109, 0.16);
        }
        input[type="text"],
        input[type="number"],
        input[type="date"],
        input[type="datetime-local"],
        input[type="tel"],
        input[type="email"],
        input[type="url"],
        input[type="time"],
        select {
          display: block;
          width: 100%;
          min-width: 0;
          height: 42px;
          padding: 8px 12px;
          margin-bottom: 6px;
        }
        input[type="date"],
        input[type="datetime-local"],
        input[type="time"] {
          -webkit-appearance: none;
          appearance: none;
          text-align: left;
        }
        input[type="date"]::-webkit-date-and-time-value,
        input[type="datetime-local"]::-webkit-date-and-time-value,
        input[type="time"]::-webkit-date-and-time-value {
          text-align: left;
        }
        input[readonly] {
          background-color: #f3f4f6;
          color: #6b7280;
          cursor: not-allowed;
        }
        input[type="checkbox"],
        input[type="radio"] {
          width: 16px;
          height: 16px;
          margin: 0;
          accent-color: #04aa6d;
          cursor: pointer;
          flex-shrink: 0;
        }
        textarea {
          display: block;
          width: 100%;
          min-width: 0;
          padding: 9px 12px;
          min-height: 72px;
          resize: vertical;
        }
        button {
          font-family: inherit;
          font-size: 14px;
          font-weight: 600;
          min-height: 40px;
          margin: 0;
          padding: 9px 14px;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          background-color: #ffffff;
          color: #1f2937;
          cursor: pointer;
          transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, transform 0.1s ease;
        }
        button:hover:not(:disabled) {
          background-color: #f1f5f9;
          border-color: #94a3b8;
        }
        button:active:not(:disabled) {
          transform: translateY(1px);
        }
        button:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .crud-buttons button:first-of-type {
          background-color: #04aa6d;
          border-color: #04aa6d;
          color: #ffffff;
        }
        .crud-buttons button:first-of-type:hover:not(:disabled) {
          background-color: #038d5a;
          border-color: #038d5a;
        }
        .crud-buttons button:nth-of-type(3) {
          background-color: #dc2626;
          border-color: #dc2626;
          color: #ffffff;
        }
        .crud-buttons button:nth-of-type(3):hover:not(:disabled) {
          background-color: #b91c1c;
          border-color: #b91c1c;
        }
        #myForm div:first-child {
          display: none;
        }

        /* Khối danh sách lỗi lưu cache */
        #error-cache-box {
          width: 100%;
          margin-top: 14px;
          padding: 14px 16px;
          border: 1px solid #fecaca;
          border-radius: 12px;
          background-color: #fef2f2;
        }
        #error-cache-box > div:first-child {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 10px;
          color: #991b1b;
          font-size: 14px;
        }
        #error-cache-box > div:first-child button {
          min-height: 34px;
          padding: 6px 12px;
          font-size: 13px;
          background-color: #ffffff;
          border-color: #fca5a5;
          color: #b91c1c;
        }
        #error-cache-box > div:first-child button:hover:not(:disabled) {
          background-color: #fee2e2;
        }
        #error-cache-box ul {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        #error-cache-box li {
          cursor: pointer;
          padding: 8px 12px;
          background-color: #ffffff;
          border: 1px solid #fecaca;
          border-radius: 8px;
          color: #7f1d1d;
          font-size: 13.5px;
          transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        #error-cache-box li:hover {
          background-color: #fee2e2;
          border-color: #f87171;
        }

        @media (max-width: 600px) {
          body {
            padding: 8px;
          }
          #table-container {
            padding: 8px;
          }
          .table-toolbar input {
            max-width: 100%;
          }
          form#myForm {
            padding: 14px 12px;
          }
          .crud-panel {
            padding: 12px;
          }
          .crud-buttons {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
          }
          .crud-buttons button {
            width: 100%;
            padding: 10px 8px;
            font-size: 13.5px;
          }
        }
      `}</style>

      <div className="top-bar">
        <button type="button" onClick={fetchData} disabled={loading || submitting}>
          {loading ? "Đang tải..." : "Reload GAS Data"}
        </button>
        <label className="simulate-toggle">
          <input
            type="checkbox"
            checked={simulateError}
            onChange={(e) => setSimulateError(e.target.checked)}
          />
          <span>Giả lập lỗi gửi API (Test Error)</span>
        </label>
      </div>

      {renderDynamicTable()}
      {renderDynamicForm()}
      {renderButtons()}
      {renderErrorList()}
    </>
  );
}
