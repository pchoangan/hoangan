"use client"
import { useState, useEffect, useMemo } from "react";

const GAS_API_URL =
  "https://script.google.com/macros/s/AKfycbyiYjtiysvQGs6D7iCsi8uvZRqut99IdY_WNqQNRa4FPlzAUOnvOgJEMOdSiemkg9Zj/exec";

export default function Table() {
  //--------------State dữ liệu & giao diện---------------//
  const [data, setData] = useState([]);
  const [header, setHeader] = useState([]);
  const [inputType, setInputType] = useState([]);
  const [loading, setLoading] = useState(true);
  const [formData, setFormData] = useState({});
  const [errorRow, setErrorRow] = useState([]);

  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [crudMessage, setCrudMessage] = useState("");

  // Tên cột ID dùng chung cho toàn bộ component (tránh lặp lại ở nhiều hàm)
  const idColName = header[0] || "ID";
  const selectedId = String(formData[idColName] || "").trim();

  // Lưu & khôi phục trạng thái errorRow trong localStorage
  useEffect(() => {
    localStorage.setItem("errorRowState", JSON.stringify(errorRow));
  }, [errorRow]);

  useEffect(() => {
    const savedErrorRow = localStorage.getItem("errorRowState");
    if (savedErrorRow) {
      try {
        setErrorRow(JSON.parse(savedErrorRow));
      } catch {
        setErrorRow([]);
      }
    }

    const fetchData = async () => {
      try {
        const url = `${GAS_API_URL}${GAS_API_URL.includes("?") ? "&" : "?"}t=${Date.now()}`;
        const response = await fetch(url, { method: "GET", redirect: "follow" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        if (json.status === "error") throw new Error(json.message || "Lỗi tải dữ liệu");

        setData(Array.isArray(json.data) ? json.data : []);
        setHeader(Array.isArray(json.header) ? json.header : []);
        setInputType(Array.isArray(json.inputType) ? json.inputType : []);
      } catch (err) {
        setCrudMessage(`Lỗi tải dữ liệu: ${err.message}`);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, []);

  //--------------Lọc dữ liệu & Phân trang---------------//
  const filteredData = useMemo(() => {
    const keyword = filter.toLowerCase();
    return data.filter((row) =>
      row.some((cell) => String(cell).toLowerCase().includes(keyword))
    );
  }, [data, filter]);

  const rowsPerPage = 6;
  const totalPages = Math.ceil(filteredData.length / rowsPerPage) || 1;

  // Hiển thị mặc định là trang cuối cùng khi tổng số trang thay đổi
  useEffect(() => {
    setPage(totalPages);
  }, [totalPages]);

  const pagination = useMemo(() => {
    const endIndex = filteredData.length - (totalPages - page) * rowsPerPage;
    const startIndex = endIndex - rowsPerPage;
    return startIndex <= 0
      ? filteredData.slice(0, rowsPerPage)
      : filteredData.slice(startIndex, endIndex);
  }, [filteredData, page, totalPages]);

  //--------------Hàm findRow() đổ dữ liệu từ bảng xuống Form------------------//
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

  const findRow = (rowData) => {
    if (!Array.isArray(rowData) || header.length === 0) return;

    const nextFormData = {};
    header.forEach((colName, idx) => {
      const rawType = inputType[idx] ? String(inputType[idx]).trim().toLowerCase() : "";
      const rawCell = rowData[idx] !== undefined ? String(rowData[idx]) : "";
      const cleanedCell = rawCell.replace(/^['`]+/, "").trim();

      nextFormData[colName] =
        rawType === "date" ? formatDateForInput(cleanedCell) : cleanedCell;
    });

    setFormData(nextFormData);
  };

  //--------------Hàm xây bảng động (renderDynamicTable)------------------//
  const renderDynamicTable = () => {
    if (loading) {
      return <p>Đang tải dữ liệu bảng...</p>;
    }

    return (
      <>
        <div id="table-container">
          <div>
            <input
              type="text"
              placeholder="Filter Table"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <table id="myTable">
            <thead>
              <tr>
                {header.map((colTitle, index) => (
                  <th key={index}>{colTitle}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pagination.map((rowData) => (
                <tr
                  key={rowData[0]}
                  id={rowData[0]}
                  onClick={() => findRow(rowData)}
                  className={
                    errorRow.some(
                      (err) => err && err.length > 0 && err[0] === rowData[0]
                    )
                      ? "error-row"
                      : ""
                  }
                >
                  {rowData.map((cellData, cellIndex) => (
                    <td key={cellIndex}>
                      <div className="cell">{cellData}</div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div>
          <button onClick={() => setPage(1)} disabled={page === 1}>
            First
          </button>
          <button onClick={() => setPage(page - 1)} disabled={page === 1}>
            Prev
          </button>
          <span>
            {page} / {totalPages}
          </span>
          <button onClick={() => setPage(page + 1)} disabled={page === totalPages}>
            Next
          </button>
          <button onClick={() => setPage(totalPages)} disabled={page === totalPages}>
            Last
          </button>
        </div>
      </>
    );
  };

  //--------------Hàm xây form động từ header và inputType------------------//
  const parseOptions = (rawType, prefix) =>
    rawType
      .slice(prefix.length)
      .split(",")
      .map((opt) => opt.trim().replace(/^["']+|["']+$/g, ""))
      .filter(Boolean);

  const handleFieldChange = (colName, value) => {
    setFormData((prev) => ({
      ...prev,
      [colName]: value,
    }));
  };

  const handleMultiOptionToggle = (colName, opt) => {
    const current = String(formData[colName] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = current.includes(opt)
      ? current.filter((item) => item !== opt)
      : [...current, opt];
    handleFieldChange(colName, updated.join(", "));
  };

  const renderDynamicForm = () => {
    if (loading || header.length === 0) return null;

    return (
      <form id="myForm">
        {header.map((colName, index) => {
          const rawType = inputType[index] ? String(inputType[index]).trim() : "";
          const lower = rawType.toLowerCase();
          const val = formData[colName] || "";

          // Cột ID (#) giữ div đầu tiên để khớp quy tắc CSS #myForm div:first-child { display: none; }
          if (rawType === "#" || index === 0) {
            return (
              <div key={index}>
                <label>{colName}</label>
                <input type="text" name={colName} value={val} readOnly />
              </div>
            );
          }

          if (lower.startsWith("select:")) {
            const options = parseOptions(rawType, "select:");
            return (
              <div key={index}>
                <label>{colName}</label>
                <select
                  name={colName}
                  value={val}
                  onChange={(e) => handleFieldChange(colName, e.target.value)}
                >
                  <option value="">-- Chọn {colName} --</option>
                  {options.map((opt, i) => (
                    <option key={i} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            );
          }

          if (lower.startsWith("radio:")) {
            const options = parseOptions(rawType, "radio:");
            return (
              <div key={index}>
                <label>{colName}</label>
                {options.map((opt, i) => (
                  <label key={i}>
                    <input
                      type="radio"
                      name={colName}
                      value={opt}
                      checked={String(val) === opt}
                      onChange={(e) => handleFieldChange(colName, e.target.value)}
                    />{" "}
                    {opt}
                  </label>
                ))}
              </div>
            );
          }

          if (lower.startsWith("option:")) {
            const options = parseOptions(rawType, "option:");
            const selectedItems = String(val)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);

            return (
              <div key={index}>
                <label>{colName}</label>
                <input
                  type="text"
                  name={colName}
                  value={val}
                  onChange={(e) => handleFieldChange(colName, e.target.value)}
                  placeholder={`Chọn hoặc nhập ${colName}...`}
                />
                <div>
                  {options.map((opt, i) => (
                    <label key={i}>
                      <input
                        type="checkbox"
                        checked={selectedItems.includes(opt)}
                        onChange={() => handleMultiOptionToggle(colName, opt)}
                      />{" "}
                      {opt}
                    </label>
                  ))}
                </div>
              </div>
            );
          }

          if (
            ["text", "date", "number", "tel", "email", "time", "url", "datetime-local"].includes(
              lower
            )
          ) {
            return (
              <div key={index}>
                <label>{colName}</label>
                <input
                  type={lower}
                  name={colName}
                  value={val}
                  onChange={(e) => handleFieldChange(colName, e.target.value)}
                />
              </div>
            );
          }

          return (
            <div key={index}>
              <label>{colName}</label>
              <textarea
                name={colName}
                rows="2"
                value={val}
                onChange={(e) => handleFieldChange(colName, e.target.value)}
              />
            </div>
          );
        })}
      </form>
    );
  };

  //--------------Các chức năng CRUD của form------------------//
  const formatDateForSheet = (rawVal) => {
    const cleaned = String(rawVal || "").trim();
    const matchYmd = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (matchYmd) {
      const [, y, m, d] = matchYmd;
      return `${d.padStart(2, "0")}/${m.padStart(2, "0")}/${y}`;
    }
    return cleaned;
  };

  const buildCleanRecord = () => {
    const record = {};
    header.forEach((colName, idx) => {
      if (idx === 0 || colName === idColName) return;
      const rawType = inputType[idx] ? String(inputType[idx]).trim().toLowerCase() : "";
      const val = formData[colName] ?? "";
      record[colName] = rawType === "date" ? formatDateForSheet(val) : String(val).trim();
    });
    return record;
  };

  const mapRecordToRowArray = (idVal, record) =>
    header.map((colName, idx) => {
      if (idx === 0 || colName === idColName) return String(idVal);
      return record[colName] !== undefined ? String(record[colName]) : "";
    });

  const sendCrudRequest = async (payload) => {
    const response = await fetch(GAS_API_URL, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (json.status === "error") throw new Error(json.message || "Thao tác thất bại");
    return json;
  };

  const handleResetForm = () => {
    setFormData({});
    setCrudMessage("Đã làm trống Form.");
  };

  // 1. CREATE: Thêm mới hoặc tạo 1 bản sao mới (gắn Timestamp mà không sửa header)
  const handleCreate = async (isCopy = false) => {
    if (submitting) return;
    setSubmitting(true);
    setCrudMessage(isCopy ? "Đang tạo bản sao mới..." : "Đang thêm bản ghi mới...");

    try {
      const record = buildCleanRecord();
      record["Timestamp"] = new Date().toLocaleString("vi-VN");

      const res = await sendCrudRequest({
        action: "create",
        data: record,
      });

      const createdId = String(res.id || Date.now());
      const newRow = mapRecordToRowArray(createdId, record);

      setData((prev) => [...prev, newRow]);
      setFormData((prev) => ({
        ...prev,
        [idColName]: createdId,
      }));
      setErrorRow((prev) => prev.filter((r) => r[0] !== createdId));
      setCrudMessage(
        isCopy
          ? `Đã tạo bản sao thành công (ID = ${createdId}).`
          : `Đã thêm mới thành công (ID = ${createdId}).`
      );
    } catch (err) {
      setCrudMessage(`Lỗi khi thêm mới: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  // 2. UPDATE: Lưu cập nhật theo ID đang chọn (truyền ID trong data["ID"])
  const handleUpdate = async () => {
    if (!selectedId) {
      await handleCreate(false);
      return;
    }

    if (submitting) return;
    setSubmitting(true);
    setCrudMessage(`Đang cập nhật bản ghi ID = ${selectedId}...`);

    const record = buildCleanRecord();
    const updatedRow = mapRecordToRowArray(selectedId, record);

    setErrorRow((prev) =>
      prev.some((r) => r[0] === selectedId) ? prev : [...prev, updatedRow]
    );

    try {
      await sendCrudRequest({
        action: "update",
        data: { ID: selectedId, ...record },
      });

      setData((prev) =>
        prev.map((row) => (String(row[0]).trim() === selectedId ? updatedRow : row))
      );
      setErrorRow((prev) => prev.filter((r) => String(r[0]).trim() !== selectedId));
      setCrudMessage(`Đã cập nhật thành công bản ghi ID = ${selectedId}.`);
    } catch (err) {
      setCrudMessage(`Lỗi cập nhật ID = ${selectedId}: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  // 3. DELETE: Xóa bản ghi đang chọn (truyền ID trong data["ID"])
  const handleDelete = async () => {
    if (!selectedId || submitting) return;

    setSubmitting(true);
    setCrudMessage(`Đang xóa bản ghi ID = ${selectedId}...`);

    const targetRow = data.find((r) => String(r[0]).trim() === selectedId) || [selectedId];
    setErrorRow((prev) =>
      prev.some((r) => String(r[0]).trim() === selectedId) ? prev : [...prev, targetRow]
    );

    try {
      await sendCrudRequest({
        action: "delete",
        data: { ID: selectedId },
      });

      setData((prev) => prev.filter((row) => String(row[0]).trim() !== selectedId));
      setErrorRow((prev) => prev.filter((r) => String(r[0]).trim() !== selectedId));
      setFormData({});
      setCrudMessage(`Đã xóa bản ghi ID = ${selectedId}.`);
    } catch (err) {
      setCrudMessage(`Lỗi khi xóa ID = ${selectedId}: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const renderCrudButtons = () => {
    if (loading || header.length === 0) return null;

    return (
      <div>
        {crudMessage && (
          <p>
            <strong>Trạng thái:</strong> {crudMessage}
          </p>
        )}

        {selectedId ? (
          <>
            <button type="button" onClick={handleUpdate} disabled={submitting}>
              Lưu sửa (ID: {selectedId})
            </button>
            <button type="button" onClick={() => handleCreate(true)} disabled={submitting}>
              Tạo 1 bản sao mới
            </button>
            <button type="button" onClick={handleDelete} disabled={submitting}>
              Xóa bản ghi
            </button>
            <button type="button" onClick={handleResetForm} disabled={submitting}>
              Hủy chọn (Làm trống Form)
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => handleCreate(false)} disabled={submitting}>
              Thêm mới
            </button>
            <button type="button" onClick={handleResetForm} disabled={submitting}>
              Làm trống Form
            </button>
          </>
        )}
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
        #table-container {
          width: 100%;
          overflow-x: auto;
          background-color: #ffffff;
          border: 1px solid #e5e7eb;
          border-radius: 10px;
          padding: 12px;
        }
        #table-container > div:first-child {
          margin-bottom: 12px;
        }
        #table-container > div:first-child input {
          max-width: 360px;
          margin-bottom: 0;
        }
        #table-container + div {
          display: flex;
          justify-content: center;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 12px;
        }
        #table-container + div span {
          margin: 0 6px;
          font-weight: 600;
          font-size: 14px;
        }
        #myTable {
          font-family: inherit;
          border-collapse: collapse;
          width: 100%;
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
        #myTable th {
          padding-top: 11px;
          padding-bottom: 11px;
          text-align: left;
          background-color: #04aa6d;
          color: white;
          white-space: nowrap;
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
          max-height: 55px;
          overflow-y: auto;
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
        form#myForm + div {
          width: 100%;
          max-width: 100%;
          margin-top: 14px;
          padding: 14px 16px;
          border: 1px solid #e5e7eb;
          border-radius: 12px;
          background-color: #ffffff;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }
        form#myForm + div p {
          margin: 0 0 12px 0;
          font-size: 14px;
          line-height: 1.45;
          color: #065f46;
          background-color: #ecfdf5;
          padding: 8px 12px;
          border-radius: 8px;
          border: 1px solid #a7f3d0;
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
        /* Khắc phục lỗi iOS Safari làm tràn khung và căn giữa chữ ở input date / time / select */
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
          margin: 4px 6px 4px 0;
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
        form#myForm + div button:first-of-type {
          background-color: #04aa6d;
          border-color: #04aa6d;
          color: #ffffff;
        }
        form#myForm + div button:first-of-type:hover:not(:disabled) {
          background-color: #038d5a;
          border-color: #038d5a;
        }
        form#myForm + div button:nth-of-type(3) {
          background-color: #dc2626;
          border-color: #dc2626;
          color: #ffffff;
        }
        form#myForm + div button:nth-of-type(3):hover:not(:disabled) {
          background-color: #b91c1c;
          border-color: #b91c1c;
        }
        #myForm div:first-child {
          display: none;
        }

        /* Khối danh sách lỗi lưu cache (renderErrorRows) */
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
          margin: 0;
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
        #error-cache-box table {
          width: 100%;
          border-collapse: collapse;
          background-color: #ffffff;
          border-radius: 8px;
          overflow: hidden;
        }
        #error-cache-box th,
        #error-cache-box td {
          border: 1px solid #fecaca;
          padding: 8px 10px;
          font-size: 13.5px;
          text-align: left;
        }
        #error-cache-box th {
          background-color: #fee2e2;
          color: #991b1b;
          font-weight: 600;
        }
        #error-cache-box tbody tr {
          cursor: pointer;
          color: #7f1d1d;
          transition: background-color 0.15s ease;
        }
        #error-cache-box tbody tr:hover {
          background-color: #fef2f2;
        }

        /* Tối ưu bố cục nút thao tác và khoảng cách trên màn hình điện thoại */
        @media (max-width: 600px) {
          body {
            padding: 8px;
          }
          #table-container {
            padding: 8px;
          }
          #table-container > div:first-child input {
            max-width: 100%;
          }
          form#myForm {
            padding: 14px 12px;
          }
          form#myForm + div {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
            padding: 12px;
          }
          form#myForm + div p {
            grid-column: 1 / -1;
            margin-bottom: 4px;
          }
          form#myForm + div button {
            width: 100%;
            margin: 0;
            padding: 10px 8px;
            font-size: 13.5px;
          }
        }
      `}</style>

      {renderDynamicTable()}
      {renderDynamicForm()}
      {renderCrudButtons()}
    </>
  );
}
