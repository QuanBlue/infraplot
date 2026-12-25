import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, saveFile } from "../api/client";
import { useRefresh } from "../api/queries";
import type { ImportRequest, ImportResult } from "../api/types";
import { toast } from "../components/toast";
import { Button, ErrorMessage, Panel, Status } from "../components/ui";

const KINDS = {
  servers: {
    title: "Nhập server từ CSV",
    back: "/servers",
    columns: [
      ["name", "Tên server", "web-01"],
      ["vmid", "VMID, bắt buộc với server cloud", "20111"],
      ["source", "Nguồn, đã có trong Danh mục", "Cloud"],
      ["project", "Mã dự án, đã có", "PORTAL"],
      ["owner", "Tên hoặc email owner", "an@example.com"],
      ["bo", "Tên hoặc email BO", "binh@example.com"],
      ["role", "Chức năng", "Web server"],
      ["location", "Vị trí", ""],
      ["environment", "production, staging, development, test hoặc dr", "production"],
      ["status", "planned, active, maintenance hoặc retired", "active"],
      ["network", "Vùng mạng, đã có", "Nội bộ"],
      ["ips", "Các IP, cách nhau bằng dấu phẩy; IP đầu là IP chính", "10.0.0.11"],
      ["ports", "Các port", "443/tcp, 22"],
      ["os", "Hệ điều hành", "Ubuntu 24.04"],
      ["cpu", "Số nhân CPU", "4"],
      ["ram_gb", "RAM (GB)", "8"],
      ["disk_gb", "Ổ đĩa (GB)", "100"],
      ["access", "Cách truy cập, không ghi mật khẩu", "SSH qua VPN"],
      ["note", "Ghi chú", ""],
      ["review_months", "Chu kỳ rà soát, số tháng", "3"],
    ],
  },
  assets: {
    title: "Nhập thiết bị từ CSV",
    back: "/assets",
    columns: [
      ["tag", "Mã tài sản", "PC-0001"],
      ["type", "Loại", "Laptop"],
      ["model", "Model", "Latitude 5440"],
      ["serial", "Số serial", "SN0001"],
      ["status", "in_stock, in_use, repair, lost hoặc retired", ""],
      ["holder", "Tên hoặc email người giữ", "an@example.com"],
      ["location", "Vị trí", "Văn phòng"],
      ["purchased_on", "Ngày mua, dạng 2026-12-31", "2026-01-15"],
      ["price", "Giá", "20000000"],
      ["supplier", "Nhà cung cấp", ""],
      ["warranty_until", "Hết bảo hành, dạng 2026-12-31", "2029-01-15"],
      ["note", "Ghi chú", ""],
    ],
  },
} as const;

const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** Excel on Windows saves plain "CSV" in the regional encoding, which would break accents. */
async function readText(file: File) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error('File không phải UTF-8. Trong Excel, hãy lưu dạng "CSV UTF-8 (Comma delimited)".');
  }
}

export function Import() {
  const { kind } = useParams();
  const refresh = useRefresh();
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [create, setCreate] = useState(true);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const { title, back, columns } = KINDS[kind === "assets" ? "assets" : "servers"];

  const run = async (csv: string, create_missing: boolean, commit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const request: ImportRequest = { csv, create_missing, commit };
      const next = await api<ImportResult>("POST", `/import/${kind}`, request);
      setResult(next);
      if (next.saved) {
        await refresh();
        toast(`Đã nhập ${next.rows} dòng`);
      }
    } catch (failure) {
      setResult(null);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const open = async (picked: File | undefined) => {
    if (!picked) return;
    setResult(null);
    setError(null);
    try {
      const csv = await readText(picked);
      setFile({ name: picked.name, csv });
      await run(csv, create, false);
    } catch (failure) {
      setFile(null);
      setError(failure);
    }
  };

  return (
    <Panel>
      <div className="cluster">
        <h1 className="flex-1">{title}</h1>
        <Button
          onClick={() => {
            const rows = [columns.map(([name]) => name), columns.map(([, , sample]) => cell(sample))];
            saveFile(new Blob([`\ufeff${rows.map((row) => row.join(",")).join("\r\n")}\r\n`], { type: "text/csv" }), `mau-${kind}.csv`);
          }}
        >
          Tải file mẫu
        </Button>
      </div>
      <p className="max-w-[680px] text-muted">
        Hệ thống kiểm tra cả file trước. Chỉ khi mọi dòng đều đúng thì mới lưu, nên không bao giờ có dữ liệu nhập dở.
      </p>
      <label
        className={`flex min-h-32 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[4px] border border-dashed p-6 text-center transition-colors focus-within:outline-2 focus-within:outline-accent ${
          over ? "border-accent bg-accent-soft" : "border-border-strong"
        }`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void open(event.dataTransfer.files[0]);
        }}
      >
        <b>{file ? file.name : "Kéo file CSV vào đây, hoặc bấm để chọn"}</b>
        <span className="text-muted">{file ? "Chọn file khác để kiểm tra lại" : "Tối đa 5.000 dòng"}</span>
        <input
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(event) => {
            void open(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="checkbox"
          checked={create}
          onChange={(event) => {
            setCreate(event.target.checked);
            if (file && !result?.saved) void run(file.csv, event.target.checked, false);
          }}
        />
        Tự thêm người phụ trách và danh mục chưa có
      </label>
      <ErrorMessage error={error} />
      {busy && <p role="status">Đang kiểm tra…</p>}
      {result && !busy && (
        <section className="swap flex flex-col gap-3">
          {result.saved ? (
            <div className="notice">
              <Status tone="ok">Đã nhập {result.rows} dòng</Status>
              <Link className="link" to={back}>
                Xem danh sách
              </Link>
            </div>
          ) : result.errors.length ? (
            <>
              <Status tone="error">
                {result.errors.length} trong {result.rows} dòng có lỗi, chưa lưu gì
              </Status>
              <table className="table table--wrap">
                <thead>
                  <tr>
                    <th className="w-20">Dòng</th>
                    <th>Lỗi</th>
                  </tr>
                </thead>
                <tbody>
                  {result.errors.slice(0, 200).map((item) => (
                    <tr key={item.line}>
                      <td className="mono">{item.line}</td>
                      <td>{item.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div className="notice">
              <Status tone="ok">{result.rows} dòng hợp lệ, chưa lưu</Status>
              <Button variant="primary" onClick={() => file && run(file.csv, create, true)}>
                Nhập {result.rows} dòng
              </Button>
            </div>
          )}
        </section>
      )}
      <details>
        <summary className="cursor-pointer font-medium">Các cột trong file</summary>
        <table className="table table--wrap mt-2 max-w-[760px]">
          <thead>
            <tr>
              <th className="w-[160px]">Cột</th>
              <th>Ý nghĩa</th>
              <th>Ví dụ</th>
            </tr>
          </thead>
          <tbody>
            {columns.map(([name, meaning, sample]) => (
              <tr key={name}>
                <th className="mono">{name}</th>
                <td>{meaning}</td>
                <td className="mono">{sample}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Panel>
  );
}
