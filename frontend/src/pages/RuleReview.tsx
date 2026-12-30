import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useFirewall, useProjects, useRefresh } from "../api/queries";
import type { RuleFinding } from "../api/types";
import { Dropdown } from "../components/Dropdown";
import { useFindings } from "../components/RuleSummary";
import { ActionButton, Button, Dialog, Empty, Field, Form, Loaded, Pagination, Panel, TextField, usePagination } from "../components/ui";
import { useT } from "../lib/i18n";
import { useTableQuery } from "../lib/tableQuery";
import { FirewallDialog } from "./Firewall";

const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const KINDS = ["sensitive", "wide", "missing", "duplicate", "covered", "unused", "unknown"];
const SHOWN_SERVERS = 10;

function SharedFirewall({ id, close }: { id: string; close: () => void }) {
  const rows = useFirewall();
  const record = rows.data?.find(f => !f.project_id && f.id === id);
  return record ? <FirewallDialog record={record} onClose={close} /> : null;
}

function tomorrow() {
  return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
}

/** Why a rule is listed, in plain words. */
function useReason() {
  const t = useT();
  return (f: RuleFinding) => {
    const d = f.detail;
    switch (f.kind) {
      case "sensitive":
        return f.severity === "medium"
          ? t(`Mọi địa chỉ đều vào được ${d}. Cổng này thường là trang quản trị, nhưng cũng có thể là ứng dụng web bình thường nên chỉ xếp mức trung bình.`, `Any address can reach ${d}. This is often an admin page, but it may be an ordinary web app, so it is rated medium.`)
          : t(`Mọi địa chỉ đều vào được ${d}.`, `Any address can reach ${d}.`);
      case "wide":
        return t(`Mọi địa chỉ đều vào được ${d} cổng.`, `Any address can reach ${d} ports.`);
      case "duplicate":
        return t(`Trùng hoàn toàn với luật: ${d}`, `Exactly the same as: ${d}`);
      case "covered":
        return t(`Đã nằm trong luật rộng hơn: ${d}`, `Already covered by a broader rule: ${d}`);
      case "missing":
        return f.project_id
          ? t(`Dự án chưa ghi nhận Security Group ${d}. Có thể nó thuộc dự án đã peering hoặc nằm ngoài InfraPlot.`, `Security Group ${d} is not recorded in this project. It may belong to a peered project or be outside InfraPlot.`)
          : t(`Luật dùng chung nên không đối chiếu được Security Group ${d} với dự án nào.`, `This rule is shared, so Security Group ${d} can't be looked up in a project.`);
      case "unused":
        return t("Không server nào đang dùng gắn với Security Group này. Load balancer hoặc dịch vụ cloud vẫn có thể đang dùng nó.", "No server in use is attached to this Security Group. A load balancer or cloud service may still use it.");
      default:
        return t(`Không đọc được: ${d}. Phần này chưa được kiểm tra, hãy xem thủ công.`, `Could not read: ${d}. This part was not checked, so review it by hand.`);
    }
  };
}

export function RuleReview() {
  const t = useT();
  const query = useFindings();
  const projects = useProjects();
  const refresh = useRefresh();
  const reason = useReason();
  const [params, setParams] = useSearchParams();
  const [accept, setAccept] = useState<RuleFinding>();
  const table = useTableQuery("", { q: null, status: ["accepted"], severity: SEVERITIES, kind: KINDS, project: null }, []);
  const { q, status, severity, kind, project } = table.values;
  const levels: Record<string, string> = {
    critical: t("Nghiêm trọng", "Critical"), high: t("Cao", "High"), medium: t("Trung bình", "Medium"),
    low: t("Thấp", "Low"), info: t("Thông tin", "Info"),
  };
  const kinds: Record<string, string> = {
    sensitive: t("Mở cổng nhạy cảm", "Sensitive port open"), wide: t("Mở dải cổng rộng", "Wide port range open"),
    missing: t("SG chưa ghi nhận", "SG not recorded"), duplicate: t("Luật trùng", "Duplicate rule"),
    covered: t("Luật thừa", "Redundant rule"), unused: t("SG chưa gắn server", "SG without servers"),
    unknown: t("Không đọc được", "Unreadable value"),
  };
  const shared = t("Dùng chung", "Shared");
  const search = q.trim().toLowerCase();
  const results = (query.data ?? []).filter(f =>
    !!f.accepted === (status === "accepted") &&
    (!project || project === (f.project_id ?? "shared")) &&
    (!kind || kind === f.kind) &&
    [f.project, f.record, f.rule, f.detail, f.servers.join(", ")].some(v => v.toLowerCase().includes(search)));
  const filtered = results.filter(f => !severity || severity === f.severity);
  const page = usePagination(filtered, 25, table.pagination);
  const active = Object.entries(table.values).filter(([, value]) => value);
  const setEdit = (id: string) => setParams(prev => {
    if (id) prev.set("edit", id); else prev.delete("edit");
    return prev;
  }, { replace: true });
  const select = (name: string, value: string, title: string, options: [string, string][]) =>
    <Dropdown aria-label={title} className="min-w-0" value={value} onChange={next => table.update({ [name]: next })}
      options={[{ value: "", label: title }, ...options.map(([value, label]) => ({ value, label }))]} />;
  const edit = params.get("edit");
  return <Panel className="panel--fill">
    <div className="cluster">
      <h1 className="flex-1">{t("Rà soát luật mạng", "Network rule review")}</h1>
      <a className="btn" download="rule-review.xlsx" href={`/api/v1/rule-review/export?${new URLSearchParams(active)}`}>{t("Xuất Excel", "Export Excel")}</a>
    </div>
    <p className="text-muted">{t("Chỉ kiểm tra dữ liệu Security Group và Firewall đã ghi nhận. Không kết nối máy chủ hay cloud, không tự sửa luật.", "Checks recorded Security Group and Firewall data only. It does not connect to servers or the cloud, and never changes a rule.")}</p>
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
      {select("status", status, t("Cần xem", "Open"), [["accepted", t("Đã chấp nhận", "Accepted")]])}
      {select("severity", severity, t("Mọi mức độ", "All severities"), Object.entries(levels))}
      {select("kind", kind, t("Mọi loại", "All types"), KINDS.map(key => [key, kinds[key]!]))}
      {select("project", project, t("Mọi dự án", "All projects"), [["shared", shared], ...(projects.data ?? []).map((p): [string, string] => [p.id, `${p.code} · ${p.name}`])])}
      <input type="search" className="input" aria-label={t("Tìm kiếm", "Search")} placeholder={t("Tìm luật, máy chủ…", "Search rules, servers…")} value={q} onChange={e => table.update({ q: e.target.value })} />
    </div>
    <Loaded query={query} skeleton="cards">{() => <>
      <div className="cluster" role="group" aria-label={t("Số phát hiện theo mức độ", "Findings by severity")}>
        {SEVERITIES.map(key => <button key={key} type="button" className="btn btn--small" aria-pressed={key === severity} onClick={() => table.update({ severity: key === severity ? "" : key })}>
          {levels[key]} · {results.filter(f => f.severity === key).length}
        </button>)}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
        {!filtered.length && <Empty title={active.length ? t("Không có phát hiện khớp bộ lọc", "No findings match the filters") : t("Không có phát hiện nào cần xem", "No open findings")}>
          <p>{t("Đã kiểm tra trên dữ liệu ghi nhận: cổng nhạy cảm và dải cổng rộng mở cho mọi địa chỉ, luật trùng hoặc thừa, Security Group chưa ghi nhận hoặc chưa gắn server, giá trị không đọc được. Cấu hình thực tế trên cloud có thể khác.", "Checked in the recorded data: sensitive ports and wide port ranges open to any address, duplicate or redundant rules, Security Groups that are not recorded or have no servers, and unreadable values. The real cloud setup may differ.")}</p>
          {!!active.length && <Button small onClick={() => table.update({ q: "", status: "", severity: "", kind: "", project: "" })}>{t("Xóa bộ lọc", "Clear filters")}</Button>}
        </Empty>}
        {page.items.map(f => <article key={f.key} className="rounded-xl border border-border bg-surface p-4 [overflow-wrap:anywhere]">
          <div className="cluster">
            <strong className="tag">{levels[f.severity]}</strong>
            <strong>{kinds[f.kind]}</strong>
            <span className="text-muted">{f.project || shared}</span>
            {(f.status === "draft" || f.status === "pending") && <span className="tag">{f.status === "draft" ? t("Nháp, chưa áp dụng", "Draft, not yet active") : t("Chờ duyệt, chưa áp dụng", "Pending, not yet active")}</span>}
          </div>
          <p className="my-2">{reason(f)}</p>
          <p className="mono text-xs">{f.sg && "SG "}{f.record}{f.rule && ` · ${f.rule}`}</p>
          {f.kind !== "unused" && <p className="my-2 text-muted">{f.servers.length
            ? <>{t("Máy chủ liên quan", "Affected servers")} ({f.servers.length}): {f.servers.slice(0, SHOWN_SERVERS).join(", ")}{f.servers.length > SHOWN_SERVERS && ` +${f.servers.length - SHOWN_SERVERS}`}</>
            : t("Không khớp với máy chủ nào đã ghi nhận.", "No recorded server matches.")}</p>}
          {f.accepted && <p className="mb-2">{t("Lý do", "Reason")}: {f.accepted.reason} · {f.accepted.accepted_by} · {new Date(f.accepted.accepted_at).toLocaleString()}
            {f.accepted.expires && <> · {t("hiện lại ngày", "returns on")} {f.accepted.expires}</>}</p>}
          <div className="cluster">
            {!f.project_id && f.editable
              ? <Button small onClick={() => setEdit(f.record_id)}>{t("Sửa", "Edit")}</Button>
              : <Link className="btn btn--small" to={f.project_id ? `/projects/${f.project_id}?tab=network&section=${f.sg ? "sgs" : "firewall"}${f.editable ? `&edit=${f.record_id}` : ""}` : "/firewall"}>
                {f.editable ? t("Sửa", "Edit") : t("Xem", "View")}
              </Link>}
            {f.editable && (f.accepted ?
              <ActionButton small ask={t("Hoàn tác chấp nhận?", "Undo acceptance?")} action={async () => { await api("DELETE", `/rule-review/${f.key}`); await refresh(); }}>{t("Hoàn tác", "Undo")}</ActionButton> :
              <Button small onClick={() => setAccept(f)}>{t("Chấp nhận", "Accept")}</Button>)}
          </div>
        </article>)}
      </div>
      <Pagination {...page} onPage={page.setPage} onPageSize={page.setPageSize} unit={t("phát hiện", "findings")} />
    </>}</Loaded>
    {edit && <SharedFirewall id={edit} close={() => setEdit("")} />}
    {accept && <Dialog title={t("Chấp nhận phát hiện", "Accept finding")} onClose={() => setAccept(undefined)}>
      <Form submit={t("Chấp nhận", "Accept")} onSubmit={async values => {
        const note = values.reason?.trim();
        if (!note) throw new Error(t("Cần có lý do.", "A reason is required."));
        await api("POST", `/rule-review/${accept.key}`, { reason: note, expires: values.expires || null });
        setAccept(undefined);
        await refresh();
      }}>
        <p>{reason(accept)}</p>
        <p className="mono text-xs [overflow-wrap:anywhere]">{accept.record}{accept.rule && ` · ${accept.rule}`}</p>
        <TextField label={t("Lý do", "Reason")} name="reason" required maxLength={1000} />
        <Field type="date" name="expires" min={tomorrow()} label={t("Ngày hết hạn (tùy chọn)", "Expiry date (optional)")}
          hint={t("Phát hiện hiện lại từ ngày này (giờ UTC), hoặc sớm hơn nếu luật thay đổi.", "The finding returns on this date (UTC), or sooner if the rule changes.")} />
      </Form>
    </Dialog>}
  </Panel>;
}
