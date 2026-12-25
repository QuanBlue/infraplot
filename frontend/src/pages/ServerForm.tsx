import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api } from "../api/client";
import {
  type Saved,
  useCatalog,
  useContacts,
  useIps,
  useNetworks,
  usePrefixes,
  useProjects,
  useRefresh,
  useServers,
} from "../api/queries";
import type { AssignedIp, CatalogItem, CatalogKind, Contact, Port, ServerDetail, ServerInput } from "../api/types";
import { Icon } from "../components/Icon";
import { Picker } from "../components/Picker";
import { useServer } from "../components/ServerPanel";
import { toast } from "../components/toast";
import { Button, ErrorMessage, Field, FormError, IconButton, Loaded, Panel, SelectField, TextField, order } from "../components/ui";
import { contains, range } from "../lib/ip";
import { ENVIRONMENTS, SERVER_STATUS } from "../lib/labels";
import { useProjectScope } from "../lib/store";

type Draft = Omit<ServerInput, "cpu" | "ram_gb" | "disk_gb"> & { cpu: string; ram_gb: string; disk_gb: string };

const EMPTY: Draft = {
  name: "",
  vmid: "",
  source_id: "",
  project_id: "",
  owner_id: "",
  bo_id: "",
  role_id: "",
  location_id: null,
  environment: "production",
  status: "active",
  os: "",
  cpu: "",
  ram_gb: "",
  disk_gb: "",
  access: "",
  note: "",
  review_months: 3,
  ips: [],
  ports: [],
  depends_on: [],
};

const toDraft = ({ server, ips, ports, depends_on }: ServerDetail): Draft => ({
  ...server,
  cpu: String(server.cpu ?? ""),
  ram_gb: String(server.ram_gb ?? ""),
  disk_gb: String(server.disk_gb ?? ""),
  ips,
  ports,
  depends_on: depends_on.map(({ server_id, note }) => ({ server_id, note })),
});

export function ServerForm() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const [scope] = useProjectScope();
  const copied = params.get("copy") ?? undefined;
  const source = useServer(id ?? copied);
  const networks = useNetworks();

  if (id ?? copied) {
    return (
      <Loaded query={source}>
        {(detail) => {
          const draft = toDraft(detail);
          return id ? (
            <Editor key={id} id={id} version={detail.server.version} initial={draft} />
          ) : (
            <Editor initial={{ ...draft, name: "", vmid: "", ips: [blankIp(draft.ips[0]?.network_id)] }} />
          );
        }}
      </Loaded>
    );
  }
  return (
    <Loaded query={networks}>
      {(list) => (
        <Editor
          initial={{
            ...EMPTY,
            project_id: params.get("project") ?? scope,
            ips: [{ ...blankIp(params.get("network") ?? list[0]?.id), address: params.get("ip") ?? "" }],
          }}
        />
      )}
    </Loaded>
  );
}

const blankIp = (network = ""): AssignedIp => ({ network_id: network, address: "", is_primary: true, note: "" });

const toNumber = (value: string) => (value.trim() ? Number(value) : null);

function Editor({ id, version, initial }: { id?: string; version?: number; initial: Draft }) {
  const navigate = useNavigate();
  const refresh = useRefresh();
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [prefix, setPrefix] = useState("");

  const projects = useProjects();
  const contacts = useContacts();
  const roles = useCatalog("server_role");
  const sources = useCatalog("source");
  const locations = useCatalog("location");
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const servers = useServers();

  const change = (part: Partial<Draft>) => {
    setDraft((now) => ({ ...now, ...part }));
    setDirty(true);
  };
  const text = (key: "name" | "vmid" | "os" | "access" | "note" | "cpu" | "ram_gb" | "disk_gb") => ({
    name: key,
    value: draft[key],
    onChange: (event: { target: { value: string } }) => change({ [key]: event.target.value }),
  });

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const cloud = !!sources.data?.find((item) => item.id === draft.source_id)?.cloud;
  const missing = {
    "Thông tin chung": [draft.name, draft.project_id, draft.role_id, draft.source_id, cloud ? draft.vmid : "-"],
    Mạng: [draft.ips.some((ip) => ip.address.trim())],
    "Phụ trách": [draft.owner_id, draft.bo_id],
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const again = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "again";
    setBusy(true);
    setError(null);
    try {
      const body = {
        ...draft,
        cpu: toNumber(draft.cpu),
        ram_gb: toNumber(draft.ram_gb),
        disk_gb: toNumber(draft.disk_gb),
        ips: draft.ips.filter((ip) => ip.address.trim()),
      };
      const saved = id
        ? await api<ServerDetail>("PATCH", `/servers/${id}`, { ...body, version })
        : await api<ServerDetail>("POST", "/servers", body);
      setDirty(false);
      await refresh();
      toast(`Đã lưu ${saved.server.name}`);
      if (again) {
        // The next server usually shares everything except its name and addresses.
        setDraft({ ...draft, name: "", vmid: "", note: "", depends_on: [], ips: [blankIp(draft.ips[0]?.network_id)] });
        form.current?.querySelector<HTMLInputElement>("[name=name]")?.focus();
      } else {
        void navigate(`/servers/${saved.server.id}`);
      }
    } catch (failure) {
      setError(failure);
      const field = failure instanceof ApiError && failure.field;
      const target = field && form.current?.querySelector(`[name="${field}"], [data-field="${field}"]`);
      (target || form.current)?.scrollIntoView({ block: "center", behavior: "smooth" });
    } finally {
      setBusy(false);
    }
  };

  const fieldError = error instanceof ApiError ? error : null;
  const inForm = !!fieldError?.field && !["definition", "contact"].includes(fieldError.field);
  const people = (contacts.data ?? [])
    .filter((item) => item.active || item.id === draft.owner_id || item.id === draft.bo_id)
    .map((item) => ({ id: item.id, name: item.name, detail: item.email || item.department }));
  const addPerson = async (name: string) => {
    const contact: Contact = { kind: "person", name, email: "", phone: "", department: "", active: true };
    const saved = await api<Saved<Contact>>("POST", "/contacts", contact);
    await contacts.refetch();
    return saved.id;
  };
  const addItem = (kind: CatalogKind, reload: () => Promise<unknown>) => async (name: string) => {
    const item: CatalogItem = { kind, name, cloud: false, active: true };
    const saved = await api<Saved<CatalogItem>>("POST", "/catalog", item);
    await reload();
    return saved.id;
  };
  const items = (list: Saved<CatalogItem>[] | undefined, current: string | null) =>
    (list ?? []).filter((item) => item.active || item.id === current).map(({ id: key, name }) => ({ id: key, name }));

  const setIp = (index: number, part: Partial<AssignedIp>) =>
    change({
      ips: draft.ips.map((ip, at) => ({
        ...ip,
        ...(at === index ? part : {}),
        // Exactly one address is the main one.
        ...(part.is_primary ? { is_primary: at === index } : {}),
      })),
    });
  const setPort = (index: number, part: Partial<Port>) =>
    change({ ports: draft.ports.map((port, at) => (at === index ? { ...port, ...part } : port)) });

  /** Fills the first empty row, or adds one. */
  const fillAddress = (address: string, network: string) => {
    const empty = draft.ips.findIndex((ip) => !ip.address.trim());
    if (empty >= 0) setIp(empty, { address, network_id: network });
    else change({ ips: [...draft.ips, { ...blankIp(network), address, is_primary: false }] });
  };

  return (
    <>
      <section className="panel hide-mobile flex w-[200px] flex-none flex-col gap-3.5 self-start p-4">
        <h2>{id ? "Sửa server" : "Thêm server"}</h2>
        <div>
          {Object.entries(missing).map(([name, values]) => {
            const left = values.filter((value) => !value).length;
            return (
              <div key={name} className="field-row">
                <span>{name}</span>
                <span key={left} className={`swap ${left ? "" : "text-ok"}`}>
                  {left ? `Còn ${left}` : "Đủ"}
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-muted">Các mục bắt buộc phải có đủ mới lưu được.</p>
      </section>
      <Panel>
        <form ref={form} onSubmit={save} className="flex flex-col gap-6">
          <h1 className="sm:hidden">{id ? "Sửa server" : "Thêm server"}</h1>
          {!inForm && <ErrorMessage error={error} />}
          <FormError value={inForm ? fieldError : null}>
            <Section title="Thông tin chung">
              <div className="form-grid">
                <Field label="Tên" {...text("name")} required maxLength={200} placeholder="vd: app-02" autoComplete="off" autoFocus={!id} />
                <Picker
                  label="Dự án"
                  name="project_id"
                  required
                  value={draft.project_id}
                  onChange={(value) => change({ project_id: value })}
                  options={(projects.data ?? [])
                    .filter((project) => !project.archived || project.id === draft.project_id)
                    .map((project) => ({ id: project.id, name: project.name, detail: project.code }))}
                />
                <Picker
                  label="Chức năng"
                  name="role_id"
                  required
                  value={draft.role_id}
                  onChange={(value) => change({ role_id: value })}
                  options={items(roles.data, draft.role_id)}
                  onCreate={addItem("server_role", roles.refetch)}
                />
                <SelectField
                  label="Môi trường"
                  name="environment"
                  value={draft.environment}
                  onChange={(event) => change({ environment: event.target.value as Draft["environment"] })}
                >
                  {Object.entries(ENVIRONMENTS).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label="Trạng thái"
                  name="status"
                  value={draft.status}
                  onChange={(event) => change({ status: event.target.value as Draft["status"] })}
                >
                  {Object.entries(SERVER_STATUS).map(([key, [name]]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label="Nguồn"
                  name="source_id"
                  required
                  value={draft.source_id}
                  onChange={(event) => change({ source_id: event.target.value })}
                  hint={sources.data?.length === 0 ? <Link className="link" to="/lists">Tạo nguồn đầu tiên trong Danh mục</Link> : undefined}
                >
                  <option value="">Chọn</option>
                  {items(sources.data, draft.source_id).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </SelectField>
                <Field
                  label="VMID"
                  {...text("vmid")}
                  required={cloud}
                  className="mono"
                  maxLength={100}
                  autoComplete="off"
                  hint={cloud ? "Server cloud cần có VMID." : undefined}
                />
                <Picker
                  label="Vị trí"
                  name="location_id"
                  value={draft.location_id ?? ""}
                  onChange={(value) => change({ location_id: value || null })}
                  options={items(locations.data, draft.location_id)}
                  onCreate={addItem("location", locations.refetch)}
                />
              </div>
            </Section>
            <Section title="Mạng">
              <div className="flex flex-col gap-3.5">
                <SelectField
                  label="Dải mạng để gợi ý IP trống"
                  name="prefix"
                  value={prefix}
                  onChange={(event) => setPrefix(event.target.value)}
                >
                  <option value="">Chọn</option>
                  {prefixes.data?.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.cidr} {item.note}
                    </option>
                  ))}
                </SelectField>
                <Rows
                  title="Địa chỉ IP"
                  field="ips"
                  error={fieldError}
                  add="Thêm IP"
                  onAdd={() => change({ ips: [...draft.ips, { ...blankIp(draft.ips[0]?.network_id), is_primary: draft.ips.length === 0 }] })}
                >
                  {draft.ips.map((ip, index) => (
                    <div key={index} style={order(index)} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2 sm:grid-cols-[1.1fr_1fr_1fr_84px_34px]">
                      <select
                        className="input"
                        aria-label="Vùng mạng"
                        required
                        value={ip.network_id}
                        onChange={(event) => setIp(index, { network_id: event.target.value })}
                      >
                        <option value="">Vùng mạng</option>
                        {networks.data?.map((network) => (
                          <option key={network.id} value={network.id}>
                            {network.name}
                          </option>
                        ))}
                      </select>
                      <input
                        className="input mono"
                        aria-label="Địa chỉ IP"
                        placeholder="10.20.20.48"
                        autoComplete="off"
                        value={ip.address}
                        onChange={(event) => setIp(index, { address: event.target.value })}
                      />
                      <input
                        className="input hide-mobile"
                        aria-label="Ghi chú IP"
                        placeholder="Ghi chú"
                        value={ip.note}
                        onChange={(event) => setIp(index, { note: event.target.value })}
                      />
                      <label className="flex items-center gap-2 max-sm:order-last">
                        <input
                          type="radio"
                          name="primary"
                          className="accent-accent"
                          checked={ip.is_primary}
                          onChange={() => setIp(index, { is_primary: true })}
                        />
                        IP chính
                      </label>
                      <IconButton
                        label="Xóa IP"
                        onClick={() => {
                          const rest = draft.ips.filter((_, at) => at !== index);
                          if (ip.is_primary && rest[0]) rest[0] = { ...rest[0], is_primary: true };
                          change({ ips: rest });
                        }}
                      >
                        <Icon name="close" />
                      </IconButton>
                    </div>
                  ))}
                  {networks.data?.length === 0 && (
                    <p className="text-muted">
                      Chưa có vùng mạng nào.{" "}
                      <Link className="link" to="/ip">
                        Tạo trong trang IP
                      </Link>
                    </p>
                  )}
                </Rows>
                <Rows
                  title="Port"
                  field="ports"
                  error={fieldError}
                  add="Thêm port"
                  onAdd={() => change({ ports: [...draft.ports, { port: 0, protocol: "tcp", service: "", allowed_from: "" }] })}
                >
                  {draft.ports.map((port, index) => (
                    <div key={index} style={order(index)} className="swap grid grid-cols-[84px_84px_1fr_34px] gap-2 sm:grid-cols-[90px_90px_1fr_1fr_34px]">
                      <input
                        className="input mono"
                        aria-label="Port"
                        inputMode="numeric"
                        placeholder="443"
                        required
                        value={port.port || ""}
                        onChange={(event) => setPort(index, { port: Number(event.target.value.replace(/\D/g, "")) })}
                      />
                      <select
                        className="input"
                        aria-label="Giao thức"
                        value={port.protocol}
                        onChange={(event) => setPort(index, { protocol: event.target.value as Port["protocol"] })}
                      >
                        <option value="tcp">TCP</option>
                        <option value="udp">UDP</option>
                      </select>
                      <input
                        className="input"
                        aria-label="Dịch vụ"
                        placeholder="Dịch vụ, vd: HTTPS"
                        value={port.service}
                        onChange={(event) => setPort(index, { service: event.target.value })}
                      />
                      <input
                        className="input max-sm:order-last max-sm:col-span-4"
                        aria-label="Cho phép từ"
                        placeholder="Cho phép từ, vd: Internet"
                        value={port.allowed_from}
                        onChange={(event) => setPort(index, { allowed_from: event.target.value })}
                      />
                      <IconButton label="Xóa port" onClick={() => change({ ports: draft.ports.filter((_, at) => at !== index) })}>
                        <Icon name="close" />
                      </IconButton>
                    </div>
                  ))}
                </Rows>
              </div>
            </Section>
            <Section title="Phụ trách">
              <div className="form-grid">
                <Picker
                  label="Owner"
                  name="owner_id"
                  required
                  value={draft.owner_id}
                  onChange={(value) => change({ owner_id: value })}
                  options={people}
                  onCreate={addPerson}
                />
                <Picker
                  label="BO"
                  name="bo_id"
                  required
                  value={draft.bo_id}
                  onChange={(value) => change({ bo_id: value })}
                  options={people}
                  onCreate={addPerson}
                />
                <SelectField
                  label="Chu kỳ rà soát"
                  name="review_months"
                  value={draft.review_months}
                  onChange={(event) => change({ review_months: Number(event.target.value) })}
                >
                  {[...new Set([1, 3, 6, 12, draft.review_months ?? 3])].sort((a, b) => a - b).map((months) => (
                    <option key={months} value={months}>
                      {months} tháng
                    </option>
                  ))}
                </SelectField>
              </div>
            </Section>
            <Section title="Cấu hình và truy cập">
              <div className="form-grid">
                <Field label="Hệ điều hành" {...text("os")} maxLength={200} placeholder="vd: Ubuntu 24.04" />
                <Field label="CPU (nhân)" {...text("cpu")} type="number" min={1} />
                <Field label="RAM (GB)" {...text("ram_gb")} type="number" min={1} />
                <Field label="Ổ đĩa (GB)" {...text("disk_gb")} type="number" min={1} />
              </div>
              <div className="form-grid pt-3.5">
                <TextField
                  label="Cách truy cập"
                  {...text("access")}
                  placeholder="vd: SSH qua VPN công ty"
                  hint="Không ghi mật khẩu ở đây. Mật khẩu lưu riêng, có mã hóa, ở tab Đăng nhập của server."
                />
                <TextField label="Ghi chú" {...text("note")} />
              </div>
            </Section>
            <Section title="Server này gọi tới">
              <Rows title="" field="depends_on" error={fieldError}>
                {draft.depends_on.map((link, index) => (
                  <div key={link.server_id} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2">
                    <span className="truncate font-medium">
                      {servers.data?.find((server) => server.id === link.server_id)?.name ?? "Server khác"}
                    </span>
                    <input
                      className="input"
                      aria-label="Kết nối"
                      placeholder="Kết nối, vd: TCP 5432"
                      value={link.note}
                      onChange={(event) =>
                        change({
                          depends_on: draft.depends_on.map((item, at) => (at === index ? { ...item, note: event.target.value } : item)),
                        })
                      }
                    />
                    <IconButton label="Bỏ" onClick={() => change({ depends_on: draft.depends_on.filter((_, at) => at !== index) })}>
                      <Icon name="close" />
                    </IconButton>
                  </div>
                ))}
                <Picker
                  label="Thêm server"
                  name="dependency"
                  value=""
                  onChange={(value) => value && change({ depends_on: [...draft.depends_on, { server_id: value, note: "" }] })}
                  options={(servers.data ?? [])
                    .filter((server) => server.id !== id && !draft.depends_on.some((link) => link.server_id === server.id))
                    .map((server) => ({ id: server.id, name: server.name, detail: server.primary_ip ?? "" }))}
                />
              </Rows>
            </Section>
          </FormError>
          <div className="cluster sticky bottom-0 -mx-4 -mb-4 border-t border-border bg-surface px-4 py-3">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Đang lưu…" : "Lưu"}
            </Button>
            {!id && (
              <Button type="submit" value="again" disabled={busy}>
                Lưu và thêm tiếp
              </Button>
            )}
            <Link className="btn btn--quiet" to={id ? `/servers/${id}` : "/servers"}>
              Hủy
            </Link>
          </div>
        </form>
      </Panel>
      <FreeAddresses prefix={prefix} onPick={fillAddress} />
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="pb-3">{title}</h2>
      {children}
    </section>
  );
}

function Rows(props: {
  title: string;
  field: string;
  error: ApiError | null;
  add?: string;
  onAdd?: () => void;
  children: ReactNode;
}) {
  const failed = props.error?.field === props.field;
  return (
    <div className="form-field !gap-2" data-field={props.field}>
      {props.title && <span className="form-label">{props.title}</span>}
      {props.children}
      {failed && (
        <span role="alert" className="field-error">
          <Icon name="warning" size={12} />
          {props.error?.message}
        </span>
      )}
      {props.add && (
        <div>
          <Button small onClick={props.onAdd}>
            <Icon name="plus" size={12} />
            {props.add}
          </Button>
        </div>
      )}
    </div>
  );
}

function FreeAddresses({ prefix, onPick }: { prefix: string; onPick: (address: string, network: string) => void }) {
  const chosen = usePrefixes().data?.find((item) => item.id === prefix);
  const ips = useIps();
  const free = useQuery({
    queryKey: ["free", prefix],
    queryFn: () => api<string[]>("GET", `/prefixes/${prefix}/free`),
    enabled: !!prefix,
  });
  if (!chosen) return null;
  const size = range(chosen.cidr);
  const used = (ips.data ?? []).filter((ip) => ip.network_id === chosen.network_id && contains(chosen.cidr, ip.address)).length;
  return (
    <section className="panel quick-panel flex w-[272px] flex-none flex-col gap-3.5 self-start p-4" aria-label="IP trống">
      <div>
        <h3>Dải mạng đang chọn</h3>
        <div className="mono !text-base leading-[26px]">{chosen.cidr}</div>
        <p className="text-muted">
          {[chosen.note, chosen.vlan && `VLAN ${chosen.vlan}`, chosen.gateway && `gateway ${chosen.gateway}`].filter(Boolean).join(", ")}
        </p>
        {size && (
          <p>
            {used} đã dùng, {size.usable - used} trống
          </p>
        )}
      </div>
      <div>
        <h3 className="pb-1.5">IP trống, bấm để điền</h3>
        <div className="list-in">
          {free.data?.map((address, index) => (
            <button
              key={address}
              type="button"
              style={order(index)}
              className="list-item mono -mx-2.5 !w-[calc(100%+20px)]"
              onClick={() => onPick(address, chosen.network_id)}
            >
              {address}
            </button>
          ))}
        </div>
        {free.data?.length === 0 && <p>Dải này đã hết IP trống.</p>}
        <ErrorMessage error={free.error} />
      </div>
    </section>
  );
}
