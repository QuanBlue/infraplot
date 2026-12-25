import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useIssues, useNetworks, usePrefixes, useProjects, useRefresh, useServers } from "../api/queries";
import type { AuditEntry, LinkedServer, RevealedSecret, SecretAccess, SecretInfo, SecretKind, ServerDetail as Detail } from "../api/types";
import { Attachments } from "../components/Attachments";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ReviewButton, ServerStatusLabel, useServer } from "../components/ServerPanel";
import { toast } from "../components/toast";
import {
  ActionButton,
  Button,
  CopyButton,
  Dialog,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loaded,
  Panel,
  Row,
  SelectField,
  Status,
  Tabs,
  TextField,
} from "../components/ui";
import { ago, date, dateTime, number } from "../lib/format";
import { contains } from "../lib/ip";
import { ENVIRONMENTS, ISSUES, SECRET_KINDS } from "../lib/labels";
import { useMe } from "../me";

type Tab = "overview" | "network" | "links" | "secrets" | "history";

export function ServerDetail() {
  const { id } = useParams();
  const { can } = useMe();
  const query = useServer(id);
  const servers = useServers();
  const project = useProjects().data?.find((item) => item.id === query.data?.server.project_id);
  const issues = (useIssues().data ?? []).filter((issue) => issue.id === id);
  const refresh = useRefresh();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab | null) ?? "overview";
  const siblings = (servers.data ?? []).filter((server) => server.project_id === query.data?.server.project_id && server.status !== "retired");
  const secrets = can("secrets.view") || can("secrets.edit");

  if (!query.data) {
    return (
      <Panel>
        <Loaded query={query}>{() => null}</Loaded>
      </Panel>
    );
  }
  const { server, ips } = query.data;
  const editable = can("servers.edit");
  return (
    <>
      <section className="panel hide-mobile flex w-[216px] flex-none flex-col gap-3.5 self-start p-4 max-[1180px]:!hidden">
        <div>
          <h3>Cùng dự án</h3>
          <Link to={`/projects/${server.project_id}`} className="font-semibold">
            {server.project_name}
          </Link>
        </div>
        <div className="-mx-2.5 max-h-[60vh] overflow-auto">
          {siblings.map((item) => (
            <Link key={item.id} to={`/servers/${item.id}`} className={`list-item ${item.id === id ? "is-active" : ""}`}>
              <span className="min-w-0 flex-1 truncate">
                {item.name}
                <br />
                <span className="mono text-muted">{item.primary_ip}</span>
              </span>
            </Link>
          ))}
        </div>
      </section>
      <Panel>
        <Tabs<Tab>
          label="Thông tin server"
          value={tab}
          onChange={(value) => setParams({ tab: value }, { replace: true })}
          items={[
            ["overview", "Tổng quan"],
            ["network", "Mạng & port"],
            ["links", "Phụ thuộc"],
            ...(secrets ? ([["secrets", "Đăng nhập"]] as [Tab, string][]) : []),
            ...(editable ? ([["history", "Lịch sử"]] as [Tab, string][]) : []),
          ]}
        />
        <div key={tab} className="swap pt-1">
          {tab === "overview" && <OverviewTab detail={query.data} editable={editable} />}
          {tab === "network" && <NetworkTab detail={query.data} />}
          {tab === "links" && <LinksTab detail={query.data} />}
          {tab === "secrets" && secrets && <SecretsTab server={server.id} />}
          {tab === "history" && editable && <HistoryTab server={server.id} />}
        </div>
      </Panel>
      <section className="panel first-mobile flex w-[272px] flex-none flex-col gap-3.5 self-start p-4 max-[1180px]:!w-full">
        <div>
          <h1 className="[overflow-wrap:anywhere] !whitespace-normal">{server.name}</h1>
          <ServerStatusLabel server={server} live />
        </div>
        <div className="cluster">
          <span className="mono !text-lg font-medium">{server.primary_ip ?? "Chưa có IP"}</span>
          {server.primary_ip && <CopyButton value={server.primary_ip} />}
        </div>
        {issues.length > 0 && (
          <div className="notice !flex-col !items-start">
            {issues.map((issue) => (
              <Status key={issue.issue} tone="warn">
                {ISSUES[issue.issue]}
              </Status>
            ))}
            {editable && issues.some((issue) => issue.issue === "not_reviewed") && <ReviewButton small server={server} />}
          </div>
        )}
        <div>
          <Row label="Dự án">
            <Link to={`/projects/${server.project_id}`}>{server.project_name}</Link>
          </Row>
          <Row label="Owner">{server.owner}</Row>
          <Row label="BO">{server.bo}</Row>
          <Row label="Môi trường">{ENVIRONMENTS[server.environment]}</Row>
        </div>
        <div className="cluster">
          {editable && (
            <Link className="btn btn--primary flex-1" to={`/servers/${server.id}/edit`}>
              Sửa
            </Link>
          )}
          {!!project?.maps && (
            <Link className="btn" to={`/projects/${server.project_id}`}>
              Server map
            </Link>
          )}
          {editable && (
            <Link className="btn" to={`/servers/new?copy=${server.id}`}>
              Nhân bản
            </Link>
          )}
        </div>
        {editable && server.status === "retired" && ips.length > 0 && (
          <ActionButton
            variant="danger"
            ask={`Thu hồi ${ips.length} IP? Các IP này sẽ trống để dùng cho server khác.`}
            action={async () => {
              await api("POST", `/servers/${server.id}/release-ips`);
              await refresh();
              toast("Đã thu hồi IP");
            }}
          >
            Thu hồi IP
          </ActionButton>
        )}
      </section>
    </>
  );
}

function OverviewTab({ detail: { server }, editable }: { detail: Detail; editable: boolean }) {
  const unit = (value: number | null, name: string) => (value ? `${number(value)} ${name}` : "");
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-12 gap-y-6">
        <section>
          <h3>Cấu hình</h3>
          <Row label="Nguồn">{server.source}</Row>
          <Row label="VMID" mono>
            {server.vmid}
          </Row>
          <Row label="Hệ điều hành">{server.os}</Row>
          <Row label="CPU, RAM">{[unit(server.cpu, "nhân"), unit(server.ram_gb, "GB")].filter(Boolean).join(", ")}</Row>
          <Row label="Ổ đĩa">{unit(server.disk_gb, "GB")}</Row>
          <Row label="Vị trí">{server.location}</Row>
        </section>
        <section>
          <h3>Quản lý</h3>
          <Row label="Chức năng">{server.role}</Row>
          <Row label="Ngày thêm">{date(server.created_at)}</Row>
          <Row label="Rà soát gần nhất">{date(server.reviewed_at)}</Row>
          <Row label="Hạn rà soát tới">
            {new Date(server.review_due) < new Date() ? <Status tone="warn">{date(server.review_due)}</Status> : date(server.review_due)}
          </Row>
          <Row label="Cập nhật">{dateTime(server.updated_at)}</Row>
          <div className="pt-3">{editable && <ReviewButton small server={server} />}</div>
        </section>
      </div>
      {(server.access || server.note) && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-12 gap-y-5">
          {server.access && (
            <section>
              <h3>Cách truy cập</h3>
              <p className="pt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{server.access}</p>
            </section>
          )}
          {server.note && (
            <section>
              <h3>Ghi chú</h3>
              <p className="pt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{server.note}</p>
            </section>
          )}
        </div>
      )}
      <Attachments parent={`server_id=${server.id}`} editable={editable} />
    </div>
  );
}

function NetworkTab({ detail: { ips, ports } }: { detail: Detail }) {
  const { can } = useMe();
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const mapped = can("networks.view");
  return (
    <div className="flex flex-col gap-6">
      <section className="overflow-x-auto">
        <h3>Địa chỉ IP</h3>
        <table className="table min-w-[560px]">
          <thead>
            <tr>
              <th className="w-[24%]">IP</th>
              <th className="w-[14%]">Loại</th>
              {mapped && (
                <>
                  <th>Vùng, dải mạng</th>
                  <th className="w-[10%]">VLAN</th>
                  <th className="w-[16%]">Gateway</th>
                </>
              )}
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            {ips.map((ip) => {
              const prefix = prefixes.data?.find((item) => item.network_id === ip.network_id && contains(item.cidr, ip.address));
              return (
                <tr key={ip.network_id + ip.address}>
                  <th className="mono">{ip.address}</th>
                  <td>{ip.is_primary ? "IP chính" : "IP phụ"}</td>
                  {mapped && (
                    <>
                      <td>
                        {networks.data?.find((item) => item.id === ip.network_id)?.name} <span className="mono">{prefix?.cidr}</span>
                      </td>
                      <td className="mono">{prefix?.vlan}</td>
                      <td className="mono">{prefix?.gateway}</td>
                    </>
                  )}
                  <td title={ip.note}>{ip.note}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {ips.length === 0 && <p className="py-2.5 text-muted">Server này không còn giữ IP nào.</p>}
      </section>
      <section className="overflow-x-auto">
        <h3>Port đang mở</h3>
        <table className="table min-w-[560px]">
          <thead>
            <tr>
              <th className="w-[14%]">Port</th>
              <th className="w-[14%]">Giao thức</th>
              <th>Dịch vụ</th>
              <th>Cho phép từ</th>
            </tr>
          </thead>
          <tbody>
            {ports.map((port) => (
              <tr key={`${port.port}${port.protocol}`}>
                <th className="mono">{port.port}</th>
                <td>{port.protocol.toUpperCase()}</td>
                <td>{port.service}</td>
                <td>{port.allowed_from}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {ports.length === 0 && <p className="py-2.5 text-muted">Chưa khai báo port.</p>}
      </section>
    </div>
  );
}

function LinksTab({ detail: { server, depends_on, used_by } }: { detail: Detail }) {
  return (
    <div className="flex flex-col gap-6">
      <p className="text-muted">
        {used_by.length
          ? `Nếu ${server.name} dừng, ${used_by.length} server gọi tới nó sẽ bị ảnh hưởng.`
          : `Chưa ghi nhận server nào gọi tới ${server.name}.`}
      </p>
      <Links title={`Server gọi tới ${server.name}`} links={used_by} />
      <Links title={`${server.name} gọi tới`} links={depends_on} />
    </div>
  );
}

function Links({ title, links }: { title: string; links: LinkedServer[] }) {
  return (
    <section>
      <h3>{title}</h3>
      {links.length === 0 && <p className="py-2.5 text-muted">Không có server nào.</p>}
      {links.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Server</th>
              <th>IP</th>
              <th>Kết nối</th>
            </tr>
          </thead>
          <tbody>
            {links.map((link) => (
              <tr key={link.server_id}>
                <th>
                  {link.name ? (
                    <Link className="link" to={`/servers/${link.server_id}`}>
                      {link.name}
                    </Link>
                  ) : (
                    <span className="font-normal text-muted">Server thuộc dự án khác</span>
                  )}
                </th>
                <td className="mono">{link.primary_ip}</td>
                <td className="mono">{link.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function HistoryTab({ server }: { server: string }) {
  const changes = useQuery({
    queryKey: ["changes", server],
    queryFn: () => api<AuditEntry[]>("GET", `/changes?server_id=${server}`),
  });
  return <Loaded query={changes}>{(entries) => <History entries={entries} />}</Loaded>;
}

/** Seconds a revealed value stays on screen. */
const VISIBLE_FOR = 30;

function SecretsTab({ server }: { server: string }) {
  const { can, user } = useMe();
  const client = useQueryClient();
  const path = `/servers/${server}/secrets`;
  const list = useQuery({ queryKey: ["secrets", server], queryFn: () => api<SecretInfo[]>("GET", path) });
  const log = useQuery({
    queryKey: ["secret-log", server],
    queryFn: () => api<SecretAccess[]>("GET", `/servers/${server}/secret-log`),
    enabled: can("secrets.view"),
  });
  const [editing, setEditing] = useState<SecretInfo | "new" | null>(null);
  const [revealing, setRevealing] = useState<SecretInfo | null>(null);
  const [shown, setShown] = useState<{ id: string; value: string; left: number } | null>(null);
  const reload = () =>
    Promise.all([client.invalidateQueries({ queryKey: ["secrets", server] }), client.invalidateQueries({ queryKey: ["secret-log", server] })]);

  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(shown.left > 1 ? { ...shown, left: shown.left - 1 } : null), 1000);
    return () => clearTimeout(timer);
  }, [shown]);

  if (!user.two_factor) {
    return (
      <Empty title="Cần bật xác thực hai lớp">
        Mật khẩu server chỉ mở được khi tài khoản của bạn có xác thực hai lớp.
        <Link className="btn btn--primary" to="/profile">
          Mở hồ sơ để bật
        </Link>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="notice">
        <Icon name="lock" size={16} />
        <span className="flex-1">Mỗi lần hiện mật khẩu đều cần mã hai lớp và được ghi lại, kèm tên bạn và thời gian.</span>
        {can("secrets.edit") && (
          <Button small onClick={() => setEditing("new")}>
            Thêm
          </Button>
        )}
      </div>
      <Loaded query={list}>
        {(secrets) =>
          secrets.length ? (
            <div className="overflow-x-auto">
              <table className="table table--wrap min-w-[600px]">
                <thead>
                  <tr>
                    <th className="w-[20%]">Tên</th>
                    <th className="w-[18%]">Tài khoản</th>
                    <th>Giá trị</th>
                    <th className="w-[14%]">Đổi lần cuối</th>
                    <th className="w-[150px]">
                      <span className="sr-only">Thao tác</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {secrets.map((secret) => (
                    <tr key={secret.id}>
                      <th>
                        {secret.label}
                        <br />
                        <span className="font-normal text-muted">{SECRET_KINDS[secret.kind]}</span>
                      </th>
                      <td className="mono">{secret.username}</td>
                      <td className="mono">
                        {shown?.id === secret.id ? (
                          <div className="swap flex flex-col gap-1.5">
                            <span className="break-all whitespace-pre-wrap select-all">{shown.value}</span>
                            <span className="meter" role="timer" aria-label={`Ẩn sau ${shown.left} giây`}>
                              <i style={{ width: `${(shown.left / VISIBLE_FOR) * 100}%` }} />
                            </span>
                          </div>
                        ) : (
                          "••••••••••"
                        )}
                      </td>
                      <td>{date(secret.updated_at)}</td>
                      <td>
                        <div className="cluster justify-end">
                          {shown?.id === secret.id ? (
                            <>
                              <CopyButton small value={shown.value} />
                              <Button small onClick={() => setShown(null)}>
                                Ẩn
                              </Button>
                            </>
                          ) : (
                            can("secrets.view") && (
                              <Button small onClick={() => setRevealing(secret)}>
                                Hiện
                              </Button>
                            )
                          )}
                          {can("secrets.edit") && shown?.id !== secret.id && (
                            <Button small onClick={() => setEditing(secret)}>
                              Sửa
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="Chưa lưu thông tin đăng nhập nào">Mật khẩu và khóa SSH được mã hóa trước khi lưu.</Empty>
          )
        }
      </Loaded>
      {!!log.data?.length && (
        <section>
          <h3>Lượt xem gần đây</h3>
          <div className="timeline">
            {log.data.slice(0, 20).map((entry) => [
              <time key={`${entry.id}t`} className="text-muted" title={dateTime(entry.at)}>
                {ago(entry.at)}
              </time>,
              <span key={entry.id}>
                <b>{entry.user_email}</b> đã xem {entry.label} <span className="mono text-muted">{entry.ip}</span>
              </span>,
            ])}
          </div>
        </section>
      )}
      <ErrorMessage error={log.error} />
      {revealing && (
        <Dialog title={`Hiện ${revealing.label}`} onClose={() => setRevealing(null)}>
          <Form
            submit="Hiện"
            actions={<Button onClick={() => setRevealing(null)}>Hủy</Button>}
            onSubmit={async (values) => {
              const { value } = await api<RevealedSecret>("POST", `/secrets/${revealing.id}/reveal`, values);
              setShown({ id: revealing.id, value, left: VISIBLE_FOR });
              setRevealing(null);
              await reload();
            }}
          >
            <Field
              label="Mã 6 số trong ứng dụng xác thực"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              className="otp-input"
              maxLength={7}
              required
              autoFocus
              hint={`Giá trị sẽ tự ẩn sau ${VISIBLE_FOR} giây.`}
            />
          </Form>
        </Dialog>
      )}
      {editing && (
        <SecretDialog
          path={path}
          secret={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </div>
  );
}

function SecretDialog(props: { path: string; secret: SecretInfo | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const { secret, onDone } = props;
  const [kind, setKind] = useState<SecretKind>(secret?.kind ?? "password");
  const value = {
    label: SECRET_KINDS[kind] === "Khác" ? "Giá trị" : SECRET_KINDS[kind],
    name: "value",
    required: !secret,
    hint: secret ? "Để trống nếu không đổi." : undefined,
  };
  return (
    <Dialog title={secret ? `Sửa ${secret.label}` : "Thêm thông tin đăng nhập"} onClose={props.onClose}>
      <Form
        submit="Lưu"
        actions={<Button onClick={props.onClose}>Hủy</Button>}
        onSubmit={async (values) => {
          if (secret) {
            await api("PATCH", `/secrets/${secret.id}`, { ...values, value: values.value || null, version: secret.version });
          } else await api("POST", props.path, values);
          toast("Đã lưu");
          await onDone();
        }}
      >
        {!secret && (
          <SelectField label="Loại" name="kind" value={kind} onChange={(event) => setKind(event.target.value as SecretKind)}>
            {Object.entries(SECRET_KINDS).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </SelectField>
        )}
        <Field label="Tên" name="label" defaultValue={secret?.label} placeholder="vd: SSH quản trị" required maxLength={100} />
        <Field label="Tài khoản" name="username" defaultValue={secret?.username} className="mono" autoComplete="off" maxLength={200} />
        {kind === "password" ? <Field {...value} type="password" autoComplete="new-password" /> : <TextField {...value} autoComplete="off" spellCheck={false} />}
      </Form>
      {secret && (
        <div className="border-t border-border pt-3.5">
          <ActionButton
            variant="danger"
            ask={`Xóa ${secret.label}? Không lấy lại được, trừ khi khôi phục từ bản sao lưu.`}
            action={async () => {
              await api("DELETE", `/secrets/${secret.id}?version=${secret.version}`);
              await onDone();
            }}
          >
            Xóa
          </ActionButton>
        </div>
      )}
    </Dialog>
  );
}

