import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Eye, RefreshCw, TriangleAlert, X } from "lucide-react";
import { api } from "../api/client";
import type { MailLog } from "../api/types";
import { dateTime, matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { Select } from "../pages/Servers";
import { Button, Dialog, Empty, Loaded, Pagination, Panel, SortTh, Status, usePagination, useSort } from "./ui";

export function useMailLogs(enabled = true) {
  return useQuery({
    queryKey: ["mail-logs"],
    queryFn: () => api<MailLog[]>("GET", "/mail/logs"),
    enabled,
    refetchInterval: 15_000,
  });
}

export type MailDeliveryStatus = "sent" | "partial" | "failed";

export interface MailLogRecipient {
  id: string;
  recipient: string;
  sender_email: string;
  error: string | null;
  created_at: string;
}

export interface GroupedMailLog {
  id: string;
  created_at: string;
  kind: string;
  subject: string;
  actor_name: string;
  status: MailDeliveryStatus;
  sentCount: number;
  failedCount: number;
  recipients: MailLogRecipient[];
  primaryRecipient: string;
  primarySender: string;
  primaryError: string | null;
}

export function groupMailLogs(entries: MailLog[]): GroupedMailLog[] {
  const groups = new Map<string, MailLog[]>();
  for (const entry of entries) {
    const key = entry.batch_id ? `batch:${entry.batch_id}:${entry.kind}` : `row:${entry.id}`;
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  const result: GroupedMailLog[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    if (!first) continue;
    let sentCount = 0;
    let failedCount = 0;
    let primaryError: string | null = null;
    const recipients: MailLogRecipient[] = list.map((item) => {
      if (item.error) {
        failedCount += 1;
        if (!primaryError) primaryError = item.error;
      } else {
        sentCount += 1;
      }
      return {
        id: item.id,
        recipient: item.recipient,
        sender_email: item.sender_email,
        error: item.error,
        created_at: item.created_at,
      };
    });
    const status: MailDeliveryStatus =
      failedCount === 0 ? "sent" : sentCount === 0 ? "failed" : "partial";
    result.push({
      id: first.id,
      created_at: first.created_at,
      kind: first.kind,
      subject: list.find((r) => r.subject)?.subject ?? "",
      actor_name: list.find((r) => r.actor_name)?.actor_name ?? "",
      status,
      sentCount,
      failedCount,
      recipients,
      primaryRecipient: first.recipient,
      primarySender: list.find((r) => r.sender_email)?.sender_email ?? "",
      primaryError,
    });
  }
  return result;
}

function useKindLabels(): Record<string, string> {
  const t = useT();
  return {
    account_created: t("Cấp tài khoản", "Account created"),
    password_reset: t("Mật khẩu tạm", "Temporary password"),
    request: t("Yêu cầu tài khoản", "Account request"),
    test: t("Thư thử", "Test message"),
    otp: "OTP",
    project_role: t("Vai trò dự án", "Project role"),
    project_removed: t("Gỡ thành viên", "Member removed"),
    handover: t("Bàn giao thiết bị", "Device handover"),
    returned: t("Thu hồi thiết bị", "Device return"),
    vulnerability: t("Lỗ hổng ATTT", "Vulnerability"),
    comment: t("Bình luận lỗ hổng", "Vulnerability comment"),
    domain_due: t("Hết hạn tên miền / SSL", "Domain / SSL expiry"),
    domain_soon: t("Nhắc hạn tên miền / SSL", "Domain / SSL reminder"),
    cert_due: t("Hết hạn chứng chỉ TLS", "TLS certificate expiry"),
    cert_soon: t("Nhắc hạn chứng chỉ TLS", "TLS certificate reminder"),
    tls_down: t("Tên miền gặp sự cố", "Domain down"),
    tls_recovered: t("Tên miền hoạt động lại", "Domain recovered"),
    sla_due: t("Đến hạn SLA", "SLA due"),
    sla_soon: t("Nhắc hạn SLA", "SLA reminder"),
    warranty_due: t("Hết bảo hành", "Warranty expired"),
    warranty_soon: t("Nhắc hạn bảo hành", "Warranty reminder"),
  };
}

function DeliveryStatusBadge({ row }: { row: GroupedMailLog }) {
  const t = useT();
  if (row.status === "sent") {
    return (
      <Status tone="ok">
        {t("Đã gửi", "Sent")}
      </Status>
    );
  }
  if (row.status === "partial") {
    return (
      <Status tone="warn">
        {t(`Một phần (${row.sentCount}/${row.recipients.length})`, `Partial (${row.sentCount}/${row.recipients.length})`)}
      </Status>
    );
  }
  return (
    <Status tone="error">
      {t("Thất bại", "Failed")}
    </Status>
  );
}

export function MailLogsView({ senderOptions }: { senderOptions?: string[] }) {
  const t = useT();
  const kinds = useKindLabels();
  const logs = useMailLogs(true);
  const [statusFilter, setStatusFilter] = useState<"all" | "sent" | "failed">("all");
  const [kindFilter, setKindFilter] = useState("");
  const [senderFilter, setSenderFilter] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<GroupedMailLog | null>(null);

  const grouped = useMemo(() => groupMailLogs(logs.data ?? []), [logs.data]);

  const senders = useMemo(() => {
    const set = new Set<string>(senderOptions ?? []);
    for (const entry of logs.data ?? []) {
      if (entry.sender_email) set.add(entry.sender_email);
    }
    return [...set].sort();
  }, [logs.data, senderOptions]);

  const availableKinds = useMemo(() => {
    const set = new Set<string>(Object.keys(kinds));
    for (const g of grouped) set.add(g.kind);
    return [...set];
  }, [grouped, kinds]);

  const baseFiltered = useMemo(
    () =>
      grouped.filter((row) => {
        if (kindFilter && row.kind !== kindFilter) return false;
        if (senderFilter && !row.recipients.some((r) => r.sender_email === senderFilter)) return false;
        if (query) {
          const allRecipients = row.recipients.map((r) => r.recipient).join(" ");
          const allSenders = row.recipients.map((r) => r.sender_email).join(" ");
          const allErrors = row.recipients.map((r) => r.error ?? "").join(" ");
          if (
            !matches(
              query,
              allRecipients,
              allSenders,
              row.subject,
              row.actor_name,
              kinds[row.kind] ?? row.kind,
              allErrors,
            )
          ) {
            return false;
          }
        }
        return true;
      }),
    [grouped, kindFilter, senderFilter, query, kinds],
  );

  const counts = useMemo(() => {
    let sent = 0;
    let failed = 0;
    for (const row of baseFiltered) {
      if (row.status === "sent") sent += 1;
      else failed += 1;
    }
    return { all: baseFiltered.length, sent, failed };
  }, [baseFiltered]);

  const filtered = useMemo(
    () =>
      baseFiltered.filter((row) => {
        if (statusFilter === "sent") return row.status === "sent";
        if (statusFilter === "failed") return row.status !== "sent";
        return true;
      }),
    [baseFiltered, statusFilter],
  );

  const { sorted, sort, toggle: toggleSort } = useSort<GroupedMailLog, "created_at" | "status" | "kind" | "recipient" | "subject">(
    filtered,
    (row, key) => {
      switch (key) {
        case "created_at":
          return row.created_at;
        case "status":
          return row.status === "failed" ? 0 : row.status === "partial" ? 1 : 2;
        case "kind":
          return kinds[row.kind] ?? row.kind;
        case "recipient":
          return row.primaryRecipient;
        case "subject":
          return row.subject;
      }
    },
    { key: "created_at", dir: "desc" },
  );

  const paged = usePagination(sorted, 25);
  const hasFilters = statusFilter !== "all" || !!kindFilter || !!senderFilter || !!query;

  const clearFilters = () => {
    setStatusFilter("all");
    setKindFilter("");
    setSenderFilter("");
    setQuery("");
    paged.setPage(0);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="cluster">
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={t("Lọc trạng thái gửi", "Filter delivery status")}>
          {(
            [
              ["all", t("Tất cả", "All"), counts.all],
              ["sent", t("Đã gửi", "Sent"), counts.sent],
              ["failed", t("Thất bại", "Failed"), counts.failed],
            ] as const
          ).map(([key, label, count]) => (
            <Button
              key={key}
              active={statusFilter === key}
              onClick={() => {
                setStatusFilter(key);
                paged.setPage(0);
              }}
            >
              <span>{label}</span>
              <span className={`tab-count ${key === "failed" && count > 0 ? "!bg-danger/15 !text-danger" : ""}`}>
                {count}
              </span>
            </Button>
          ))}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <input
            className="input !w-[240px] max-w-full"
            type="search"
            aria-label={t("Tìm email đã gửi", "Search sent emails")}
            placeholder={t("Người nhận, hộp thư, tiêu đề, lỗi…", "Recipient, sender, subject, error…")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              paged.setPage(0);
            }}
          />
          <Select
            label={t("Mọi loại thư", "All types")}
            value={kindFilter}
            onChange={(v) => {
              setKindFilter(v);
              paged.setPage(0);
            }}
            options={availableKinds.map((k) => [k, kinds[k] ?? k] as const)}
          />
          {senders.length > 0 && (
            <Select
              label={t("Mọi hộp thư gửi", "All mailboxes")}
              value={senderFilter}
              onChange={(v) => {
                setSenderFilter(v);
                paged.setPage(0);
              }}
              options={senders.map((s) => [s, s] as const)}
            />
          )}
          {hasFilters && (
            <Button variant="quiet" onClick={clearFilters}>
              <X size={14} />
              {t("Xóa lọc", "Clear")}
            </Button>
          )}
          <Button onClick={() => void logs.refetch()} disabled={logs.isFetching}>
            <RefreshCw size={14} className={logs.isFetching ? "animate-spin" : ""} />
            {t("Làm mới", "Refresh")}
          </Button>
        </div>
      </div>

      <Loaded query={logs} skeleton="table">
        {() =>
          filtered.length ? (
            <>
              <div className="table-scroll scroll-hover">
                <table className="table min-w-[920px]">
                  <thead>
                    <tr>
                      <SortTh col="created_at" sort={sort} onSort={toggleSort} className="w-[140px]">
                        {t("Thời gian", "Time")}
                      </SortTh>
                      <SortTh col="status" sort={sort} onSort={toggleSort} className="w-[125px]">
                        {t("Trạng thái", "Status")}
                      </SortTh>
                      <SortTh col="kind" sort={sort} onSort={toggleSort} className="w-[145px]">
                        {t("Loại thư", "Type")}
                      </SortTh>
                      <SortTh col="recipient" sort={sort} onSort={toggleSort} className="w-[26%]">
                        {t("Nơi nhận / Hộp thư gửi", "Recipients / Sender")}
                      </SortTh>
                      <SortTh col="subject" sort={sort} onSort={toggleSort} className="w-[22%]">
                        {t("Tiêu đề / Thao tác", "Subject / Actor")}
                      </SortTh>
                      <th>{t("Ghi chú / Lỗi", "Reason / Error")}</th>
                      <th className="w-[96px] text-right">{t("Chi tiết", "Details")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.items.map((row) => {
                      const isGroup = row.recipients.length > 1;
                      return (
                        <tr
                          key={row.id}
                          data-href=""
                          onClick={() => setSelected(row)}
                        >
                          <td className="whitespace-nowrap text-muted">{dateTime(row.created_at)}</td>
                          <td>
                            <DeliveryStatusBadge row={row} />
                          </td>
                          <td>
                            <span className="tag">{kinds[row.kind] ?? row.kind}</span>
                          </td>
                          <td>
                            {isGroup ? (
                              <div className="flex flex-col gap-1">
                                <div className="text-[12.5px] font-medium text-text">
                                  {t(`${row.recipients.length} người nhận`, `${row.recipients.length} recipients`)}
                                  {row.failedCount > 0 && (
                                    <span className="ml-1.5 font-normal text-muted">
                                      ({t(`${row.sentCount} thành công, ${row.failedCount} lỗi`, `${row.sentCount} sent, ${row.failedCount} failed`)})
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {row.recipients.slice(0, 3).map((r) => (
                                    <span
                                      key={r.id}
                                      className={`inline-flex max-w-[190px] items-center gap-1 truncate rounded border px-1.5 py-0.5 text-[11px] ${
                                        r.error
                                          ? "border-danger/30 bg-danger/10 text-danger"
                                          : "border-border bg-subtle text-text"
                                      }`}
                                      title={r.error ? `${r.recipient}: ${r.error}` : r.recipient}
                                    >
                                      {r.error ? (
                                        <AlertCircle size={11} className="shrink-0 text-danger" />
                                      ) : (
                                        <CheckCircle2 size={11} className="shrink-0 text-ok" />
                                      )}
                                      <span className="truncate">{r.recipient}</span>
                                    </span>
                                  ))}
                                  {row.recipients.length > 3 && (
                                    <span className="self-center text-[11px] text-muted">
                                      +{row.recipients.length - 3}
                                    </span>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="min-w-0">
                                <div className="truncate font-medium text-text" title={row.primaryRecipient}>
                                  {row.primaryRecipient}
                                </div>
                                <div className="truncate text-[12px] text-muted" title={row.primarySender || undefined}>
                                  {row.primarySender
                                    ? t(`Từ: ${row.primarySender}`, `From: ${row.primarySender}`)
                                    : t("Không rõ hộp thư gửi", "Unknown mailbox")}
                                </div>
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="min-w-0">
                              <div className="truncate font-medium text-text" title={row.subject || undefined}>
                                {row.subject || kinds[row.kind] || row.kind}
                              </div>
                              <div className="truncate text-[12px] text-muted">
                                {row.actor_name ? `@${row.actor_name}` : t("Hệ thống tự động", "System")}
                              </div>
                            </div>
                          </td>
                          <td>
                            {row.primaryError ? (
                              <span className="block truncate text-danger" title={row.primaryError}>
                                {row.primaryError}
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="text-right">
                            <Button
                              small
                              variant="quiet"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelected(row);
                              }}
                            >
                              <Eye size={13} />
                              {t("Xem", "View")}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={paged.page}
                pages={paged.pages}
                pageSize={paged.pageSize}
                total={paged.total}
                start={paged.start}
                end={paged.end}
                onPage={paged.setPage}
                onPageSize={paged.setPageSize}
                unit={t("lượt gửi", "deliveries")}
              />
            </>
          ) : (
            <Empty
              title={hasFilters ? t("Không có email khớp bộ lọc", "No emails match filters") : t("Chưa có email nào được gửi", "No sent emails yet")}
            >
              <span>
                {hasFilters
                  ? t("Thử xóa bộ lọc hoặc đổi từ khóa tìm kiếm.", "Try clearing filters or changing your search.")
                  : t(
                      "Mọi email cấp tài khoản, đặt lại mật khẩu, OTP và thông báo yêu cầu sẽ được ghi nhận tại đây.",
                      "Account creations, password resets, login OTPs, and account request notifications appear here.",
                    )}
              </span>
            </Empty>
          )
        }
      </Loaded>

      {selected && (
        <Dialog
          title={t("Chi tiết gửi email", "Email delivery details")}
          wide
          onClose={() => setSelected(null)}
        >
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-subtle/60 p-3.5 text-[13px] sm:grid-cols-3">
              <div>
                <dt className="text-[12px] text-muted">{t("Trạng thái", "Status")}</dt>
                <dd className="mt-1">
                  <DeliveryStatusBadge row={selected} />
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-muted">{t("Loại thư", "Type")}</dt>
                <dd className="mt-1 font-medium">{kinds[selected.kind] ?? selected.kind}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-muted">{t("Thời gian", "Time")}</dt>
                <dd className="mt-1 font-medium">{dateTime(selected.created_at)}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[12px] text-muted">{t("Tiêu đề", "Subject")}</dt>
                <dd className="mt-0.5 break-words font-medium">
                  {selected.subject || kinds[selected.kind] || selected.kind}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-muted">{t("Người kích hoạt", "Triggered by")}</dt>
                <dd className="mt-0.5 font-medium">
                  {selected.actor_name ? `@${selected.actor_name}` : t("Hệ thống tự động", "System")}
                </dd>
              </div>
            </dl>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold">
                  {t(`Danh sách nơi nhận (${selected.recipients.length})`, `Recipients (${selected.recipients.length})`)}
                </h3>
                {selected.failedCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-[12px] text-danger">
                    <TriangleAlert size={13} />
                    {t(`${selected.failedCount} địa chỉ gửi thất bại`, `${selected.failedCount} failed`)}
                  </span>
                )}
              </div>
              <div className="scroll-hover max-h-72 overflow-auto rounded-lg border border-border">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t("Người nhận", "Recipient")}</th>
                      <th>{t("Hộp thư gửi", "From mailbox")}</th>
                      <th>{t("Kết quả", "Result")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.recipients.map((rec) => (
                      <tr key={rec.id}>
                        <td className="break-all font-medium">{rec.recipient}</td>
                        <td className="break-all text-muted">{rec.sender_email || "—"}</td>
                        <td>
                          {rec.error ? (
                            <div className="flex flex-col gap-1">
                              <Status tone="error">{t("Thất bại", "Failed")}</Status>
                              <span className="break-words text-[12px] text-danger">{rec.error}</span>
                            </div>
                          ) : (
                            <Status tone="ok">{t("Đã gửi", "Sent")}</Status>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-end">
              <Button variant="primary" onClick={() => setSelected(null)}>
                {t("Đóng", "Close")}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function SentMailPanel({ tabs }: { tabs: ReactNode }) {
  const t = useT();
  return (
    <Panel className="panel--fill">
      <div className="cluster">
        <div className="flex-1">
          <h1>{t("Email đã gửi", "Sent emails")}</h1>
          <p className="text-muted">
            {t(
              "Theo dõi trạng thái gửi thư khi cấp/đặt lại tài khoản, mã OTP và danh sách quản trị viên nhận thông báo yêu cầu.",
              "Track delivery status for generated accounts, password resets, login OTPs, and every recipient notified on requests.",
            )}
          </p>
        </div>
      </div>
      {tabs}
      <MailLogsView />
    </Panel>
  );
}
