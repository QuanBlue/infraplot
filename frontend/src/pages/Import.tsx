import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, saveFile } from "../api/client";
import { useRefresh } from "../api/queries";
import type { ImportRequest, ImportResult } from "../api/types";
import { Icon } from "../components/Icon";
import { toast } from "../components/toast";
import { Button, ErrorMessage, Panel, Status } from "../components/ui";
import { useMe } from "../me";
import { tx, useT } from "../lib/i18n";
import { checkImportSize, xlsxToCsv } from "../lib/xlsx";

const KINDS = {
  servers: {
    title: ["Nhập server từ CSV / Excel", "Import servers from CSV / Excel"] as const,
    back: "/servers",
    columns: [
      ["name", "Tên server", "Server name", "web-01"],
      ["vmid", "VMID, bắt buộc với server cloud", "VMID, required for cloud servers", "20111"],
      ["source", "Nguồn, đã có trong Danh mục", "Source, must exist in Lists", "Cloud"],
      ["project", "Mã dự án, đã có", "Existing project code", "PORTAL"],
      ["owner", "Tên hoặc email owner", "Owner name or email", "an@example.com"],
      ["bo", "Tên hoặc email BO", "BO name or email", "binh@example.com"],
      ["role", "Chức năng", "Role", "Web server"],
      ["location", "Vị trí", "Location", ""],
      ["environment", "production, staging, development, test hoặc dr", "production, staging, development, test, or dr", "production"],
      ["status", "planned, active, maintenance hoặc retired", "planned, active, maintenance, or retired", "active"],
      ["network", "Vùng mạng, đã có", "Existing network", "Nội bộ"],
      ["ips", "Các IP, cách nhau bằng dấu phẩy; IP đầu là IP chính", "Comma-separated IPs; first IP is primary", "10.0.0.11"],
      ["vip_ip", "IP VIP (Keepalived / HA)", "VIP IP (Keepalived / HA)", "10.0.0.100"],
      ["elastic_ip", "Elastic IP (IP public), không cần VPC", "Elastic (public) IP, no VPC needed", "203.0.113.10"],
      ["elastic_ip_id", "ID của Elastic IP", "Elastic IP ID", ""],
      ["os", "Hệ điều hành", "Operating system", "Ubuntu 24.04"],
      ["services", "Dịch vụ chạy", "Running services", "HAProxy, Keepalived"],
      ["cpu", "Số nhân CPU", "CPU cores", "4"],
      ["ram_gb", "RAM (GB)", "RAM (GB)", "8"],
      ["disk_gb", "Ổ đĩa (GB)", "Disk (GB)", "100"],
      ["bandwidth", "Băng thông (Mbps hoặc Gbps)", "Bandwidth (Mbps or Gbps)", "1 Gbps"],
      ["bandwidth_mbps", "Số nguyên Mbps thay cho bandwidth (tùy chọn)", "Whole Mbps instead of bandwidth (optional)", ""],
      ["zone", "Zone", "Zone", "vn-central-1a"],
      ["gpu", "Số GPU", "GPU count", ""],
      ["gpu_ram_gb", "GPU RAM (GB)", "GPU RAM (GB)", ""],
      ["access", "Cách truy cập, không ghi mật khẩu", "Access method, do not include passwords", "SSH qua VPN"],
      ["note", "Ghi chú", "Notes", ""],
      ["review_months", "Chu kỳ rà soát, số tháng", "Review cycle in months", "3"],
    ],
  },
  assets: {
    title: ["Nhập thiết bị từ CSV / Excel", "Import assets from CSV / Excel"] as const,
    back: "/assets",
    columns: [
      ["tag", "Mã tài sản", "Asset tag", "PC-0001"],
      ["type", "Loại", "Type", "Laptop"],
      ["model", "Model", "Model", "Latitude 5440"],
      ["serial", "Số serial", "Serial number", "SN0001"],
      ["status", "in_stock, in_use, repair, lost hoặc retired", "in_stock, in_use, repair, lost, or retired", ""],
      ["holder", "Tên hoặc email người giữ", "Holder name or email", "an@example.com"],
      ["location", "Vị trí", "Location", "Văn phòng"],
      ["purchased_on", "Ngày mua, dạng 2026-12-31", "Purchase date, format 2026-12-31", "2026-01-15"],
      ["price", "Đơn giá", "Unit price", "20000000"],
      ["currency", "Đơn vị tiền tệ (VND, USD, EUR...)", "Currency (VND, USD, EUR...)", "VND"],
      ["supplier", "Nhà cung cấp", "Supplier", ""],
      ["warranty_until", "Hết bảo hành, dạng 2026-12-31", "Warranty until, format 2026-12-31", "2029-01-15"],
      ["note", "Ghi chú", "Notes", ""],
    ],
  },
} as const;

const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** Excel on Windows saves plain "CSV" in the regional encoding, which would break accents. */
async function readText(file: File) {
  checkImportSize(file);
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      tx(
        'File không phải UTF-8. Trong Excel, hãy lưu dạng "CSV UTF-8 (Comma delimited)".',
        'File is not UTF-8. In Excel, save as "CSV UTF-8 (Comma delimited)".',
      ),
    );
  }
}

export function Import() {
  const t = useT();
  const { kind } = useParams();
  const refresh = useRefresh();
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const { canEditCatalogKind } = useMe();
  const canCreate = canEditCatalogKind(kind === "assets" ? "asset_type" : "server_role");
  const [create, setCreate] = useState(canCreate);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const { title, back, columns } = KINDS[kind === "assets" ? "assets" : "servers"];

  const run = async (csv: string, create_missing: boolean, commit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const request: ImportRequest = { csv, create_missing: canCreate && create_missing, commit };
      const next = await api<ImportResult>("POST", `/import/${kind}`, request);
      setResult(next);
      if (next.saved) {
        await refresh();
        toast(t(`Đã nhập ${next.rows} dòng`, `Imported ${next.rows} ${next.rows === 1 ? "row" : "rows"}`));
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
      const isXlsx = /\.xlsx$/i.test(picked.name);
      const csv = isXlsx ? await xlsxToCsv(picked) : await readText(picked);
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
        <h1 className="flex-1">{t(title[0], title[1])}</h1>
        <a
          className="btn"
          href={`/api/v1/import/${kind === "assets" ? "assets" : "servers"}/template`}
          download={`template-${kind === "assets" ? "assets" : "servers"}.xlsx`}
        >
          <Icon name="download" size={14} />
          {t("Tải mẫu Excel (.xlsx)", "Excel template (.xlsx)")}
        </a>
        <Button
          onClick={() => {
            const rows = [columns.map(([name]) => name), columns.map(([, , , sample]) => cell(sample))];
            saveFile(
              new Blob([`\ufeff${rows.map((row) => row.join(",")).join("\r\n")}\r\n`], { type: "text/csv" }),
              t(`mau-${kind}.csv`, `template-${kind}.csv`),
            );
          }}
        >
          <Icon name="download" size={14} />
          {t("Tải mẫu CSV", "CSV template")}
        </Button>
      </div>
      <p className="max-w-[680px] text-muted">
        {t(
          "Hệ thống kiểm tra cả file trước. Chỉ khi mọi dòng đều đúng thì mới lưu, nên không bao giờ có dữ liệu nhập dở.",
          "The entire file is validated first. Data is only saved when every row is valid, so partial imports never happen.",
        )}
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
        <b>{file ? file.name : t("Kéo file CSV hoặc Excel (.xlsx) vào đây, hoặc bấm để chọn", "Drag a CSV or Excel (.xlsx) file here, or click to select")}</b>
        <span className="text-muted">
          {file ? t("Chọn file khác để kiểm tra lại", "Choose another file to validate again") : t("Hỗ trợ .csv (UTF-8) và .xlsx · Tối đa 5.000 dòng", "Supports .csv (UTF-8) and .xlsx · Up to 5,000 rows")}
        </span>
        <input
          type="file"
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          onChange={(event) => {
            void open(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      {canCreate && <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="checkbox"
          checked={create}
          onChange={(event) => {
            setCreate(event.target.checked);
            if (file && !result?.saved) void run(file.csv, event.target.checked, false);
          }}
        />
        {t("Tự thêm người phụ trách và danh mục chưa có", "Automatically create missing contacts and catalog items")}
      </label>}
      <ErrorMessage error={error} />
      {busy && <p role="status">{t("Đang kiểm tra…", "Validating…")}</p>}
      {result && !busy && (
        <section className="swap flex flex-col gap-3">
          {result.saved ? (
            <div className="notice">
              <Status tone="ok">{t(`Đã nhập ${result.rows} dòng`, `Imported ${result.rows} ${result.rows === 1 ? "row" : "rows"}`)}</Status>
              <Link className="link" to={back}>
                {t("Xem danh sách", "View list")}
              </Link>
            </div>
          ) : result.errors.length ? (
            <>
              <Status tone="error">
                {t(
                  `${result.errors.length} trong ${result.rows} dòng có lỗi, chưa lưu gì`,
                  `${result.errors.length} of ${result.rows} rows have errors; nothing saved`,
                )}
              </Status>
              <table className="table table--wrap">
                <thead>
                  <tr>
                    <th className="w-20">{t("Dòng", "Line")}</th>
                    <th>{t("Lỗi", "Error")}</th>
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
              <Status tone="ok">
                {t(`${result.rows} dòng hợp lệ, chưa lưu`, `${result.rows} valid ${result.rows === 1 ? "row" : "rows"}, not yet saved`)}
              </Status>
              <Button variant="primary" onClick={() => file && run(file.csv, create, true)}>
                {t(`Nhập ${result.rows} dòng`, `Import ${result.rows} ${result.rows === 1 ? "row" : "rows"}`)}
              </Button>
            </div>
          )}
        </section>
      )}
      <details open className="rounded-[9px] border border-border bg-subtle px-4 py-3">
        <summary className="cursor-pointer font-medium">{t("Các cột trong file", "File columns")}</summary>
        <div className="table-scroll scroll-hover !flex-none mt-3 max-h-[340px] rounded-[8px] border border-border bg-surface">
          <table className="table table--wrap">
            <thead>
              <tr>
                <th className="w-[180px]">{t("Cột", "Column")}</th>
                <th>{t("Ý nghĩa", "Description")}</th>
                <th className="w-[240px]">{t("Ví dụ", "Example")}</th>
              </tr>
            </thead>
            <tbody>
              {columns.map(([name, vi, en, sample]) => (
                <tr key={name}>
                  <th className="mono">{name}</th>
                  <td>{t(vi, en)}</td>
                  <td className="mono text-muted">{sample || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  );
}
