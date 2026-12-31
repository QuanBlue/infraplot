import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api } from "../api/client";
import {
  type Saved,
  useCatalog,
  useIps,
  useNetworks,
  usePrefixes,
  useProjects,
  useRefresh,
  useServers,
} from "../api/queries";
import type { AssignedIp, CatalogItem, CatalogKind, DiskKind, ProjectSecurityGroup, ProjectServerGroup, ProjectVpc, ServerDetail, ServerDisk, ServerInput, ServerService, ServerServiceKind, ServerServiceStatus } from "../api/types";
import { Icon, type IconName } from "../components/Icon";
import { Picker } from "../components/Picker";
import { serverRoleIcon, useServer } from "../components/ServerPanel";
import { ServiceTagsInput } from "../components/ServiceTagsInput";
import { toast } from "../components/toast";
import { Breadcrumb, Button, Dropdown, ErrorMessage, Field, FormError, IconButton, Loaded, Panel, SelectField, Status, TextField, useField, useUnsavedGuard } from "../components/ui";
import { useKept } from "../components/undoDelete";
import { MAX_BANDWIDTH_MBPS, formatBandwidthMbps, parseBandwidthToMbps } from "../lib/bandwidth";
import { useI18n, useT } from "../lib/i18n";
import { contains, range } from "../lib/ip";
import { ENVIRONMENTS, serverStatuses } from "../lib/labels";
import { useMe } from "../me";
import { useProjectScope } from "../lib/store";

type Draft = Omit<ServerInput, "zone" | "gpu" | "gpu_ram_gb" | "cpu" | "ram_gb" | "disk_gb" | "disks" | "bandwidth" | "vip_ip" | "elastic_ip" | "elastic_ip_id" | "vpc_id" | "security_group_ids" | "server_group_id"> & {
  zone: string;
  gpu: string;
  gpu_ram_gb: string;
  cpu: string;
  ram_gb: string;
  disk_gb: string;
  bandwidth: string;
  vip_ip: string;
  elastic_ip: string;
  elastic_ip_id: string;
  vpc_id: string | null;
  security_group_ids: string[];
  server_group_id: string | null;
  disks: ServerDisk[];
  running_services: ServerService[];
};

const SERVICE_KINDS: { value: ServerServiceKind; label: string }[] = [
  { value: "systemd", label: "Systemd" },
  { value: "docker", label: "Docker" },
  { value: "k8s", label: "Kubernetes" },
  { value: "pm2", label: "PM2" },
  { value: "supervisor", label: "Supervisor" },
  { value: "web", label: "Web / Proxy" },
  { value: "database", label: "Database" },
  { value: "queue", label: "Queue / MQ" },
  { value: "cache", label: "Cache" },
  { value: "monitoring", label: "Monitoring" },
  { value: "binary", label: "Binary / App" },
  { value: "other", label: "Other" },
];

const blankService = (): ServerService => ({
  name: "",
  kind: "systemd",
  version: "",
  port: "",
  status: "running",
  config_path: "",
  note: "",
});

const DISK_KINDS: { value: DiskKind; label: string }[] = [
  { value: "hdd", label: "HDD" },
  { value: "ssd", label: "SSD" },
  { value: "san", label: "SAN" },
  { value: "ceph", label: "Ceph" },
  { value: "local", label: "Local" },
  { value: "nvme", label: "NVMe" },
  { value: "nas", label: "NAS / NFS" },
  { value: "other", label: "Khác" },
];

const EMPTY: Draft = {
  name: "",
  vmid: "",
  source_id: "",
  project_id: "",
  owner_id: null,
  bo_id: null,
  role_id: "",
  location_id: null,
  environment: "production",
  status: "active",
  os: "",
  services: "",
  zone: "",
  gpu: "",
  gpu_ram_gb: "",
  cpu: "",
  ram_gb: "",
  disk_gb: "",
  bandwidth: "",
  bandwidth_mbps: null,
  vip_ip: "",
  elastic_ip: "",
  elastic_ip_id: "",
  vpc_id: null,
  security_group_ids: [],
  server_group_id: null,
  access: "",
  note: "",
  review_months: 3,
  ips: [],
  ports: [],
  disks: [],
  running_services: [],
  depends_on: [],
};

const toDraft = ({ server, ips, ports, disks, running_services, depends_on }: ServerDetail): Draft => ({
  ...server,
  services: server.services ?? "",
  zone: server.zone ?? "",
  gpu: String(server.gpu ?? ""),
  gpu_ram_gb: String(server.gpu_ram_gb ?? ""),
  cpu: String(server.cpu ?? ""),
  ram_gb: String(server.ram_gb ?? ""),
  disk_gb: String(server.disk_gb ?? ""),
  bandwidth: server.bandwidth ?? "",
  bandwidth_mbps: server.bandwidth_mbps ?? parseBandwidthToMbps(server.bandwidth),
  vip_ip: server.vip_ip ?? "",
  elastic_ip: server.elastic_ip ?? "",
  elastic_ip_id: server.elastic_ip_id ?? "",
  vpc_id: server.vpc_id ?? null,
  security_group_ids: server.security_group_ids ?? [],
  server_group_id: server.server_group_id ?? null,
  ips: ips.map((ip) => ({ ...ip, mac: ip.mac ?? "" })),
  ports,
  disks: disks ?? [],
  running_services: running_services ?? [],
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
            <Editor key={id} id={id} source={source} initial={draft} />
          ) : (
            <Editor initial={{ ...draft, name: "", vmid: "", elastic_ip: "", elastic_ip_id: "", ips: [blankIp(draft.ips[0]?.network_id)] }} />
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

const blankIp = (network = ""): AssignedIp => ({ network_id: network, address: "", mac: "", is_primary: true, note: "", external_id: "" });
const blankDisk = (): ServerDisk => ({ disk_id: "", partition: "", size_gb: null, kind: "san", note: "" });

const toNumber = (value: string) => (value.trim() ? Number(value) : null);

type BandwidthDraft = { unit: "Mbps" | "Gbps" | "text"; amount: string; custom: string; invalid?: boolean };

function initialBandwidth({ bandwidth, bandwidth_mbps: mbps }: Draft): BandwidthDraft {
  if (mbps == null) return { unit: bandwidth ? "text" : "Mbps", amount: "", custom: bandwidth };
  return mbps >= 1000
    ? { unit: "Gbps", amount: String(mbps / 1000), custom: "" }
    : { unit: "Mbps", amount: String(mbps), custom: "" };
}

function BandwidthField({ value, onChange, error, allowText }: {
  value: BandwidthDraft;
  onChange: (value: BandwidthDraft) => void;
  error: string;
  allowText: boolean;
}) {
  const t = useT();
  const custom = value.unit === "text";
  const field = useField(custom ? "bandwidth" : "bandwidth_mbps");
  const gbps = value.unit === "Gbps";
  return (
    <div className="form-field">
      <label htmlFor={field.id}>{t("Băng thông", "Bandwidth")}</label>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
        {custom ? (
          <input
            {...field.props}
            className="input"
            maxLength={100}
            value={value.custom}
            onChange={(event) => onChange({ ...value, custom: event.target.value })}
          />
        ) : (
          <input
            {...field.props}
            className="input mono"
            type="number"
            min={0}
            max={MAX_BANDWIDTH_MBPS / (gbps ? 1000 : 1)}
            step={gbps ? 0.001 : 1}
            value={value.amount}
            aria-invalid={!!error || field.props["aria-invalid"]}
            onChange={(event) => onChange({ ...value, amount: event.target.value, invalid: event.target.validity.badInput })}
          />
        )}
        <Dropdown
          aria-label={t("Đơn vị băng thông", "Bandwidth unit")}
          value={value.unit}
          options={[
            { value: "Mbps", label: "Mbps" },
            { value: "Gbps", label: "Gbps" },
            ...(allowText ? [{ value: "text", label: t("Văn bản", "Text") }] : []),
          ]}
          onChange={(unit) => onChange({ ...value, unit: unit as BandwidthDraft["unit"] })}
        />
      </div>
      {error ? <span role="alert" className="field-error">{error}</span> : field.note}
    </div>
  );
}

function Editor({ id, source, initial }: { id?: string; source?: ReturnType<typeof useServer>; initial: Draft }) {
  const { lang, t } = useI18n();
  const statuses = serverStatuses(lang);
  const navigate = useNavigate();
  const refresh = useRefresh();
  const form = useRef<HTMLFormElement>(null);
  const { canEditCatalogKind, canEditServers, canEditSecrets } = useMe();
  // Keep the version and source project of this draft across background detail refreshes.
  const [{ projectId, version }] = useState(() => ({ projectId: initial.project_id, version: source?.data?.server.version }));
  const canReadSource = canEditSecrets(projectId);
  // A blank response may predate a grant. Undefined means we still need an authorized read.
  const [draft, setDraft] = useState(() => {
    const access = canReadSource ? initial.access : "";
    return { ...initial, access: id && !access ? undefined : access };
  });
  const [baseline, setBaseline] = useState(draft);
  // The API decides whether the server can move. Never expose a restricted source via the destination.
  const showAccess = (!id || canReadSource) && canEditSecrets(draft.project_id);
  const sourceChanged = source?.data && source.data.server.project_id !== projectId;
  const needsAccess = !!id && canReadSource && draft.access === undefined;
  const refetch = source?.refetch;
  const [accessFailed, setAccessFailed] = useState(false);
  useEffect(() => {
    if (!id) return;
    if (!canReadSource) {
      setAccessFailed(false);
      setBaseline((now) => now.access === undefined ? now : { ...now, access: undefined });
      setDraft((now) => now.access === undefined ? now : { ...now, access: undefined });
      return;
    }
    if (!needsAccess || !refetch || accessFailed || sourceChanged) return;
    let cancelled = false;
    void refetch({ throwOnError: true }).then(({ data }) => {
      if (cancelled || data?.server.project_id !== projectId) return;
      setBaseline((now) => ({ ...now, access: data.server.access }));
      setDraft((now) => ({ ...now, access: data.server.access }));
    }).catch(() => {
      if (!cancelled) setAccessFailed(true);
    });
    return () => { cancelled = true; };
  }, [id, projectId, canReadSource, needsAccess, refetch, accessFailed, sourceChanged]);
  const [bandwidth, setBandwidth] = useState(() => initialBandwidth(initial));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [savedBandwidth, setSavedBandwidth] = useState(bandwidth);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline) || JSON.stringify(bandwidth) !== JSON.stringify(savedBandwidth);
  const [prefix, setPrefix] = useState("");
  const [params] = useSearchParams();
  const [section, setSection] = useState<"general" | "network" | "specs" | "deps">(
    () => (["network", "specs", "deps"] as const).find((key) => key === params.get("section")) ?? "general",
  );

  const projects = useProjects();
  const roles = useCatalog("server_role");
  const sources = useCatalog("source");
  const locations = useCatalog("location");
  const networks = useNetworks();
  const prefixes = usePrefixes();
  const servers = useServers();
  const projectVpcs = useKept(useQuery({
    queryKey: ["project-vpcs", draft.project_id],
    queryFn: () => api<ProjectVpc[]>("GET", `/projects/${draft.project_id}/vpcs`),
    enabled: !!draft.project_id,
  }));
  const projectSgs = useKept(useQuery({
    queryKey: ["project-sgs", draft.project_id],
    queryFn: () => api<ProjectSecurityGroup[]>("GET", `/projects/${draft.project_id}/security-groups`),
    enabled: !!draft.project_id,
  }));
  const projectServerGroups = useKept(useQuery({
    queryKey: ["project-server-groups", draft.project_id],
    queryFn: () => api<ProjectServerGroup[]>("GET", `/projects/${draft.project_id}/server-groups`),
    enabled: !!draft.project_id,
  }));

  const change = (part: Partial<Draft>) => {
    setDraft((now) => ({ ...now, ...part }));
  };
  const changeBandwidth = (next: BandwidthDraft) => {
    setBandwidth(next);
    if (next.unit === "text") {
      change({ bandwidth: next.custom, bandwidth_mbps: parseBandwidthToMbps(next.custom) });
      return;
    }
    const mbps = parseBandwidthToMbps(`${next.amount} ${next.unit}`);
    // Keep the saved label exact even when the summary rounds to two decimals.
    const label = mbps == null ? "" : mbps >= 1000 && mbps % 10 ? `${mbps / 1000} Gbps` : formatBandwidthMbps(mbps);
    change({ bandwidth: label, bandwidth_mbps: mbps });
  };
  let bandwidthError = "";
  if (bandwidth.unit !== "text" && draft.bandwidth_mbps == null) {
    if (bandwidth.amount || bandwidth.invalid) {
      bandwidthError = t("Nhập băng thông tương đương số nguyên từ 0 đến 10.000.000 Mbps.", "Enter a rate equivalent to 0–10,000,000 whole Mbps.");
    } else if (bandwidth.custom) {
      bandwidthError = t("Nhập băng thông hoặc chọn Văn bản để giữ giá trị cũ.", "Enter a rate or select Text to keep the previous label.");
    }
  }
  const text = (key: "name" | "vmid" | "os" | "vip_ip" | "elastic_ip" | "elastic_ip_id" | "access" | "note" | "cpu" | "ram_gb" | "disk_gb" | "zone" | "gpu" | "gpu_ram_gb") => ({
    name: key,
    value: draft[key] ?? "",
    onChange: (event: { target: { value: string } }) => change({ [key]: event.target.value }),
  });

  const { modal, release } = useUnsavedGuard({ dirty });

  const cloud = !!sources.data?.find((item) => item.id === draft.source_id)?.cloud;
  const missingBySection = {
    general: [draft.name, draft.project_id, draft.role_id, draft.source_id, cloud ? draft.vmid : "-"].filter((v) => !v).length,
    network: [draft.ips.some((ip) => ip.address.trim())].filter((v) => !v).length,
  };

  const sectionForField = (field: string): typeof section => {
    if (["ips", "vpc_id", "security_group_ids", "vip_ip", "elastic_ip", "elastic_ip_id", "ports"].includes(field)) return "network";
    if (["os", "services", "cpu", "ram_gb", "disk_gb", "bandwidth", "bandwidth_mbps", "zone", "gpu", "gpu_ram_gb", "disks", "access", "note"].includes(field)) return "specs";
    if (field === "depends_on") return "deps";
    return "general";
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (needsAccess || sourceChanged) return;
    if (missingBySection.general > 0 && section !== "general") {
      setSection("general");
      toast(t("Vui lòng điền đủ các trường bắt buộc trong Thông tin chung.", "Please fill in required fields in General."));
      return;
    }
    if (missingBySection.network > 0 && section !== "network") {
      setSection("network");
      toast(t("Vui lòng khai báo ít nhất 1 địa chỉ IP trong Mạng.", "Please add at least 1 IP address in Network."));
      return;
    }
    if (bandwidthError) {
      setSection("specs");
      toast(bandwidthError);
      return;
    }
    const again = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "again";
    setBusy(true);
    setError(null);
    try {
      const diskSum = draft.disks.reduce((sum, d) => sum + (d.size_gb ?? 0), 0);
      const { access: draftAccess, ...restDraft } = draft;
      const body: ServerInput = {
        ...restDraft,
        // Omit access on restricted edits so a mid-session server-side role upgrade cannot wipe it.
        ...(showAccess ? { access: draftAccess ?? "" } : {}),
        cpu: toNumber(draft.cpu),
        gpu: toNumber(draft.gpu),
        gpu_ram_gb: toNumber(draft.gpu_ram_gb),
        ram_gb: toNumber(draft.ram_gb),
        disk_gb: draft.disks.length > 0 ? (diskSum > 0 ? diskSum : null) : toNumber(draft.disk_gb),
        ips: draft.ips.filter((ip) => ip.address.trim()),
      };
      const saved = id
        ? await api<ServerDetail>("PATCH", `/servers/${id}`, { ...body, version })
        : await api<ServerDetail>("POST", "/servers", body);
      release();
      setBaseline(draft);
      setSavedBandwidth(bandwidth);
      await refresh();
      toast(t(`Đã lưu ${saved.server.name}`, `Saved ${saved.server.name}`));
      if (again) {
        // The next server usually shares everything except its name and addresses.
        const next = { ...draft, name: "", vmid: "", elastic_ip: "", elastic_ip_id: "", note: "", depends_on: [], ips: [blankIp(draft.ips[0]?.network_id)] };
        setDraft(next);
        setBaseline(next);
        setSection("general");
        form.current?.querySelector<HTMLInputElement>("[name=name]")?.focus();
      } else {
        void navigate(`/servers/${saved.server.id}`);
      }
    } catch (failure) {
      setError(failure);
      const field = failure instanceof ApiError && failure.field;
      if (field) setSection(sectionForField(field));
      const target = field && form.current?.querySelector(`[name="${field}"], [data-field="${field}"]`);
      (target || form.current)?.scrollIntoView({ block: "center", behavior: "smooth" });
    } finally {
      setBusy(false);
    }
  };

  const fieldError = error instanceof ApiError ? error : null;
  const inForm = !!fieldError?.field && !["definition", "contact"].includes(fieldError.field);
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
  const setDisk = (index: number, part: Partial<ServerDisk>) =>
    change({ disks: draft.disks.map((disk, at) => (at === index ? { ...disk, ...part } : disk)) });
  const setService = (index: number, part: Partial<ServerService>) =>
    change({ running_services: draft.running_services.map((svc, at) => (at === index ? { ...svc, ...part } : svc)) });

  /** Fills the first empty row, or adds one. */
  const fillAddress = (address: string, network: string) => {
    const empty = draft.ips.findIndex((ip) => !ip.address.trim());
    if (empty >= 0) setIp(empty, { address, network_id: network });
    else change({ ips: [...draft.ips, { ...blankIp(network), address, is_primary: false }] });
  };

  const currentProject = projects.data?.find((item) => item.id === draft.project_id);
  const navItems: {
    key: typeof section;
    icon: IconName;
    label: string;
    badge?: ReactNode;
  }[] = [
    {
      key: "general",
      icon: "server",
      label: t("Thông tin chung", "General"),
      badge: missingBySection.general ? (
        <span className="text-[11px] font-medium text-warn">{missingBySection.general}</span>
      ) : (
        <Icon name="check" size={13} className="text-ok" />
      ),
    },
    {
      key: "network",
      icon: "globe",
      label: t("Mạng & IP", "Network & IP"),
      badge: missingBySection.network ? (
        <span className="text-[11px] font-medium text-warn">{missingBySection.network}</span>
      ) : (
        <Icon name="check" size={13} className="text-ok" />
      ),
    },
    {
      key: "specs",
      icon: "cpu",
      label: t("Cấu hình & Ổ đĩa", "Specs & Storage"),
      badge: draft.disks.length > 0 ? <span className="subnav-item__count">{draft.disks.length}</span> : undefined,
    },
    {
      key: "deps",
      icon: "link",
      label: t("Phụ thuộc", "Dependencies"),
      badge: draft.depends_on.length > 0 ? <span className="subnav-item__count">{draft.depends_on.length}</span> : undefined,
    },
  ];

  const currentRoleName = roles.data?.find((item) => item.id === draft.role_id)?.name ?? "";
  const roleIcon = serverRoleIcon(currentRoleName);
  const primaryIp =
    draft.ips.find((ip) => ip.is_primary && ip.address.trim())?.address.trim() ||
    draft.ips.find((ip) => ip.address.trim())?.address.trim() ||
    "";
  const [statusLabel, statusTone] = statuses[draft.status];
  const cpuVal = toNumber(draft.cpu);
  const ramVal = toNumber(draft.ram_gb);
  const specsSummary = [cpuVal ? `${cpuVal} vCPU` : "", ramVal ? `${ramVal} GB RAM` : ""].filter(Boolean).join(" · ");

  return (
    <div className="proj-shell">
      {modal}
      <Breadcrumb
        items={[
          ...(currentProject
            ? [
                { label: t("Dự án", "Projects"), to: "/projects" },
                { label: currentProject.name, to: `/projects/${currentProject.id}` },
                { label: "Servers", to: `/projects/${currentProject.id}?tab=servers` },
              ]
            : [{ label: t("Dự án", "Projects"), to: "/projects" }]),
          ...(id && draft.name ? [{ label: draft.name, to: `/servers/${id}` }] : []),
          { label: id ? t("Chỉnh sửa", "Edit") : t("Thêm server", "Add server") },
        ]}
      />

      {/* Server context hero header */}
      <header className="proj-head-card">
        <div className="proj-head-card__top items-center">
          <div className="proj-hero-icon flex h-12 w-12 flex-none items-center justify-center rounded-[11px] border">
            <Icon name={roleIcon} size={22} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="!text-[20px] !leading-7 !whitespace-normal [overflow-wrap:anywhere]">
                {draft.name.trim() || (id ? t("Chỉnh sửa server", "Edit server") : t("Thêm server mới", "New server"))}
              </h1>
              <Status tone={statusTone}>{statusLabel}</Status>
              <span className="tag">{ENVIRONMENTS[draft.environment]}</span>
              {currentRoleName && <span className="tag">{currentRoleName}</span>}
              {id && <span className="tag">{t("Chỉnh sửa", "Editing")}</span>}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">IP</span>
                <span className="mono font-medium text-text">{primaryIp || t("Chưa có IP", "No IP")}</span>
              </span>
              {draft.vmid.trim() && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4 text-muted">
                  <span className="text-[11px] font-semibold uppercase tracking-wide">VMID</span>
                  <span className="mono text-text">{draft.vmid.trim()}</span>
                </span>
              )}
              {currentProject && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4 text-muted">
                  <span>{t("Dự án", "Project")}:</span>
                  <Link className="link font-medium" to={`/projects/${currentProject.id}`}>
                    {currentProject.name}
                  </Link>
                </span>
              )}
              {specsSummary && (
                <span className="inline-flex items-center gap-1.5 border-l border-border pl-4 text-muted">
                  <span className="mono text-text">{specsSummary}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {id ? (
              <Link className="btn" to={`/servers/${id}`}>
                <Icon name="right" size={14} className="rotate-180" />
                {t("Xem chi tiết", "View server")}
              </Link>
            ) : currentProject ? (
              <Link className="btn" to={`/projects/${currentProject.id}?tab=servers`}>
                <Icon name="right" size={14} className="rotate-180" />
                {t("Về dự án", "Back to project")}
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-[224px_minmax(0,1fr)] md:items-start">
      <nav aria-label={t("Mục chỉnh sửa server", "Server editor sections")} className="subnav md:sticky md:top-0">
        <div className="subnav-group">
          <div className="subnav-group__label">{id ? t("Sửa server", "Edit server") : t("Thêm server", "New server")}</div>
          {navItems.map((item) => {
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? "page" : undefined}
                className={`subnav-item ${active ? "is-active" : ""}`}
                onClick={() => setSection(item.key)}
              >
                <Icon name={item.icon} size={15} />
                <span className="min-w-0 flex-1 truncate whitespace-nowrap">{item.label}</span>
                {item.badge && <span className="ml-auto flex items-center">{item.badge}</span>}
              </button>
            );
          })}
        </div>
      </nav>
      <div className="flex min-w-0 items-start gap-4">
      <Panel className="flex min-h-[228px] min-w-0 flex-1 flex-col">
        <form ref={form} noValidate onSubmit={save} className="flex flex-1 flex-col gap-6">
          <div className="flex flex-1 flex-col gap-6">
          {!inForm && <ErrorMessage error={error} />}
          <FormError value={inForm ? fieldError : null}>
            {section === "general" && (
            <Section title={t("Thông tin chung", "General")}>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-3">
                <Field label={t("Tên", "Name")} {...text("name")} required maxLength={200} placeholder={t("vd: app-02", "e.g. app-02")} autoComplete="off" autoFocus={!id} />
                <Picker
                  label={t("Dự án", "Project")}
                  name="project_id"
                  required
                  value={draft.project_id}
                  onChange={(value) => change({ project_id: value, vpc_id: null, security_group_ids: [], server_group_id: null })}
                  options={(projects.data ?? [])
                    .filter((project) => canEditServers(project.id) && (!project.archived || project.id === draft.project_id))
                    .map((project) => ({ id: project.id, name: project.name, detail: project.code }))}
                />
                <Picker
                  label={t("Chức năng", "Role")}
                  name="role_id"
                  required
                  value={draft.role_id}
                  onChange={(value) => change({ role_id: value })}
                  options={items(roles.data, draft.role_id)}
                  onCreate={canEditCatalogKind("server_role") ? addItem("server_role", roles.refetch) : undefined}
                />
                <div className="form-field">
                  <label>{t("Nhóm server", "Server group")}</label>
                  <Dropdown
                    value={draft.server_group_id ?? ""}
                    options={[
                      { value: "", label: t("Tự động theo chức năng (Role)", "Auto by Role") },
                      ...(projectServerGroups.data ?? []).map((g) => ({ value: g.id, label: g.name })),
                    ]}
                    onChange={(next) => change({ server_group_id: next || null })}
                  />
                </div>
                <SelectField
                  label={t("Môi trường", "Environment")}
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
                  label={t("Trạng thái", "Status")}
                  name="status"
                  value={draft.status}
                  onChange={(event) => change({ status: event.target.value as Draft["status"] })}
                >
                  {Object.entries(statuses)
                    .filter(([key]) => key !== "maintenance")
                    .map(([key, [name]]) => (
                      <option key={key} value={key}>
                        {name}
                      </option>
                    ))}
                </SelectField>
                <SelectField
                  label={t("Nguồn", "Source")}
                  name="source_id"
                  required
                  value={draft.source_id}
                  onChange={(event) => change({ source_id: event.target.value })}
                  hint={
                    sources.data?.length === 0 ? (
                      <Link className="link" to="/lists">
                        {t("Tạo nguồn đầu tiên trong Danh mục", "Create the first source in Lists")}
                      </Link>
                    ) : undefined
                  }
                >
                  <option value="">{t("Chọn", "Select")}</option>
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
                  hint={cloud ? t("Server cloud cần có VMID.", "Cloud servers require a VMID.") : undefined}
                />
                <Picker
                  label={t("Vị trí", "Location")}
                  name="location_id"
                  value={draft.location_id ?? ""}
                  onChange={(value) => change({ location_id: value || null })}
                  options={items(locations.data, draft.location_id)}
                  onCreate={canEditCatalogKind("location") ? addItem("location", locations.refetch) : undefined}
                />
                <SelectField
                  label={t("Chu kỳ rà soát", "Review cycle")}
                  name="review_months"
                  value={draft.review_months}
                  onChange={(event) => change({ review_months: Number(event.target.value) })}
                >
                  {[...new Set([1, 3, 6, 12, draft.review_months ?? 3])].sort((a, b) => a - b).map((months) => (
                    <option key={months} value={months}>
                      {t(`${months} tháng`, `${months} ${months === 1 ? "month" : "months"}`)}
                    </option>
                  ))}
                </SelectField>
              </div>
            </Section>
            )}
            {section === "network" && (
            <Section title={t("Mạng", "Network")}>
              <div className="flex flex-col gap-3.5">
                <div className="form-grid">
                  <div className="form-field">
                    <label>VPC</label>
                    <Dropdown
                      value={draft.vpc_id ?? ""}
                      options={[
                        { value: "", label: t("Không chọn / On-Prem", "None / On-Prem") },
                        ...(projectVpcs.data ?? []).map((v) => ({
                          value: v.id,
                          label: `${v.name}${v.cidr ? ` (${v.cidr})` : ""}${v.provider ? ` · ${v.provider}` : ""}`,
                        })),
                      ]}
                      onChange={(next) => change({ vpc_id: next || null })}
                    />
                    {draft.project_id && (projectVpcs.data?.length ?? 0) === 0 && (
                      <span className="text-[11.5px] text-muted">
                        <Link className="link" to={`/projects/${draft.project_id}?tab=network`}>
                          {t("Cấu hình VPC trong Mạng & Cloud của dự án", "Configure VPCs in project Cloud & Network")}
                        </Link>
                      </span>
                    )}
                  </div>
                  <div className="form-field">
                    <label>Security Groups</label>
                    {(projectSgs.data?.length ?? 0) > 0 ? (
                      <MultiSelectDropdown
                        placeholder={t("Chọn Security Groups…", "Select Security Groups…")}
                        selected={draft.security_group_ids}
                        options={(projectSgs.data ?? []).map((sg) => ({
                          value: sg.id,
                          label: sg.name,
                          detail: sg.vpc_name || sg.sg_id || undefined,
                        }))}
                        onChange={(next) => change({ security_group_ids: next })}
                      />
                    ) : (
                      <span className="pt-1 text-[12px] text-muted">
                        {draft.project_id ? (
                          <Link className="link" to={`/projects/${draft.project_id}?tab=network&section=sgs`}>
                            {t("Chưa có Security Group — tạo trong Mạng & Cloud", "No Security Groups — create in Cloud & Network")}
                          </Link>
                        ) : (
                          t("Chọn dự án trước để chọn Security Group.", "Select a project first to pick Security Groups.")
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <div className="form-grid">
                  <SelectField
                    label={t("Dải mạng để gợi ý IP trống", "Prefix for free IP suggestions")}
                    name="prefix"
                    value={prefix}
                    onChange={(event) => setPrefix(event.target.value)}
                  >
                    <option value="">{t("Chọn", "Select")}</option>
                    {[...(prefixes.data ?? [])]
                      .sort((a, b) => Number(b.project_id === draft.project_id) - Number(a.project_id === draft.project_id))
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.cidr} {item.note}
                        </option>
                      ))}
                  </SelectField>
                  <Field
                    label="IP VIP"
                    {...text("vip_ip")}
                    className="mono"
                    maxLength={200}
                    placeholder={t("vd: 10.20.20.100 (Keepalived / HA)", "e.g. 10.20.20.100 (Keepalived / HA)")}
                  />
                </div>
                <div className="form-grid">
                  <Field
                    label="Elastic IP"
                    {...text("elastic_ip")}
                    className="mono"
                    maxLength={200}
                    autoComplete="off"
                    placeholder={t("vd: 203.0.113.10", "e.g. 203.0.113.10")}
                    hint={t("IP public, không cần thuộc VPC nào. Nhiều IP cách nhau bằng dấu phẩy.", "Public IP, no VPC needed. Separate several with commas.")}
                  />
                  <Field
                    label={t("ID của Elastic IP", "Elastic IP ID")}
                    {...text("elastic_ip_id")}
                    className="mono"
                    maxLength={300}
                    autoComplete="off"
                  />
                </div>
                <Rows
                  title={t("Địa chỉ IP & MAC", "IP & MAC addresses")}
                  field="ips"
                  error={fieldError}
                  add={t("Thêm IP", "Add IP")}
                  onAdd={() => change({ ips: [...draft.ips, { ...blankIp(draft.ips[0]?.network_id), is_primary: draft.ips.length === 0 }] })}
                >
                  {draft.ips.map((ip, index) => (
                    <div key={index} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2 sm:grid-cols-[1fr_1fr_1.05fr_1fr_0.8fr_84px_34px]">
                      <Dropdown
                        aria-label={t("Vùng mạng", "Network")}
                        required
                        value={ip.network_id}
                        options={[
                          { value: "", label: t("Vùng mạng", "Network") },
                          ...(networks.data ?? []).map((network) => ({ value: network.id, label: network.name })),
                        ]}
                        onChange={(next) => setIp(index, { network_id: next })}
                      />
                      <input
                        className="input mono"
                        aria-label={t("Địa chỉ IP", "IP address")}
                        placeholder="10.20.20.48"
                        autoComplete="off"
                        value={ip.address}
                        onChange={(event) => setIp(index, { address: event.target.value })}
                      />
                      <input
                        className="input mono max-sm:col-span-2"
                        aria-label={t("Địa chỉ MAC", "MAC address")}
                        placeholder="MAC: 00:50:56:xx:xx:xx"
                        autoComplete="off"
                        value={ip.mac ?? ""}
                        onChange={(event) => setIp(index, { mac: event.target.value })}
                      />
                      <input
                        className="input mono max-sm:col-span-2"
                        aria-label={t("ID của IP / NIC", "IP / NIC ID")}
                        placeholder="IP / NIC ID"
                        value={ip.external_id ?? ""}
                        onChange={(event) => setIp(index, { external_id: event.target.value })}
                      />
                      <input
                        className="input hide-mobile"
                        aria-label={t("Ghi chú IP", "IP note")}
                        placeholder={t("Ghi chú", "Note")}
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
                        {t("IP chính", "Primary")}
                      </label>
                      <IconButton
                        label={t("Xóa IP", "Remove IP")}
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
                      {t("Chưa có vùng mạng nào.", "No networks yet.")}{" "}
                      <Link className="link" to="/ip">
                        {t("Tạo trong trang IP", "Create in IPAM")}
                      </Link>
                    </p>
                  )}
                </Rows>
              </div>
            </Section>
            )}
            {section === "specs" && (
            <Section title={showAccess ? t("Cấu hình và truy cập", "Specs & access") : t("Cấu hình", "Specs")}>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-4">
                <div className="col-span-full">
                  <ServiceTagsInput value={draft.services} onChange={(services) => change({ services })} />
                </div>
                <div className="col-span-full">
                  <Rows
                    title={t("Khai báo dịch vụ chi tiết", "Declared running services")}
                    field="running_services"
                    error={fieldError}
                    add={t("Thêm dịch vụ", "Add service")}
                    onAdd={() => change({ running_services: [...draft.running_services, blankService()] })}
                  >
                    {draft.running_services.map((svc, index) => (
                      <div key={svc.id ?? index} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2 sm:grid-cols-[1.1fr_112px_84px_86px_102px_1.2fr_1fr_34px]">
                        <input
                          className="input"
                          aria-label={t("Tên dịch vụ", "Service name")}
                          placeholder={t("Tên (vd: nginx, postgres)", "Name (e.g. nginx)")}
                          value={svc.name}
                          onChange={(e) => setService(index, { name: e.target.value })}
                        />
                        <Dropdown
                          aria-label={t("Loại dịch vụ", "Service type")}
                          value={svc.kind}
                          options={SERVICE_KINDS}
                          onChange={(next) => setService(index, { kind: next as ServerServiceKind })}
                        />
                        <input
                          className="input mono"
                          aria-label={t("Phiên bản", "Version")}
                          placeholder={t("Phiên bản", "Version")}
                          value={svc.version}
                          onChange={(e) => setService(index, { version: e.target.value })}
                        />
                        <input
                          className="input mono"
                          aria-label="Port"
                          placeholder="Port"
                          value={svc.port}
                          onChange={(e) => setService(index, { port: e.target.value })}
                        />
                        <Dropdown
                          aria-label={t("Trạng thái", "Status")}
                          value={svc.status}
                          options={[
                            { value: "running", label: t("Đang chạy", "Running") },
                            { value: "degraded", label: t("Cảnh báo", "Degraded") },
                            { value: "stopped", label: t("Đã dừng", "Stopped") },
                          ]}
                          onChange={(next) => setService(index, { status: next as ServerServiceStatus })}
                        />
                        <input
                          className="input mono max-sm:col-span-2"
                          aria-label={t("Đường dẫn cấu hình", "Config path")}
                          placeholder={t("Config / Unit path", "Config / Unit path")}
                          value={svc.config_path}
                          onChange={(e) => setService(index, { config_path: e.target.value })}
                        />
                        <input
                          className="input max-sm:col-span-2"
                          aria-label={t("Ghi chú", "Note")}
                          placeholder={t("Ghi chú", "Note")}
                          value={svc.note}
                          onChange={(e) => setService(index, { note: e.target.value })}
                        />
                        <IconButton label={t("Xóa dịch vụ", "Remove service")} onClick={() => change({ running_services: draft.running_services.filter((_, at) => at !== index) })}>
                          <Icon name="close" />
                        </IconButton>
                      </div>
                    ))}
                  </Rows>
                </div>
                <Field label={t("Hệ điều hành", "Operating system")} {...text("os")} maxLength={200} placeholder={t("vd: Ubuntu 24.04", "e.g. Ubuntu 24.04")} />
                <Field label={t("CPU (nhân)", "CPU (cores)")} {...text("cpu")} type="number" min={1} />
                <Field label="RAM (GB)" {...text("ram_gb")} type="number" min={1} />
                <Field
                  label={t("Tổng ổ đĩa (GB)", "Total disk (GB)")}
                  name="disk_gb"
                  className="mono"
                  value={
                    draft.disks.length > 0
                      ? String(draft.disks.reduce((sum, d) => sum + (d.size_gb ?? 0), 0))
                      : draft.disk_gb
                  }
                  readOnly={draft.disks.length > 0}
                  type={draft.disks.length > 0 ? "text" : "number"}
                  min={1}
                  onChange={(event) => {
                    if (draft.disks.length === 0) change({ disk_gb: event.target.value });
                  }}
                  hint={
                    draft.disks.length > 0
                      ? t("Tự tính từ ổ đĩa bên dưới.", "Auto from Disks below.")
                      : undefined
                  }
                />
                <BandwidthField
                  value={bandwidth}
                  onChange={changeBandwidth}
                  error={bandwidthError}
                  allowText={initial.bandwidth_mbps == null && !!initial.bandwidth}
                />
                <Field label="Zone" {...text("zone")} maxLength={100} placeholder={t("vd: vn-central-1a", "e.g. vn-central-1a")} />
                <Field label="GPU" {...text("gpu")} type="number" min={1} placeholder="0" />
                <Field label="GPU RAM (GB)" {...text("gpu_ram_gb")} type="number" min={1} placeholder="0" />
              </div>
              <div className="pt-4">
                <Rows
                  title={t("Ổ đĩa & Partition", "Disks & Partitions")}
                  field="disks"
                  error={fieldError}
                  add={t("Thêm ổ đĩa", "Add disk")}
                  onAdd={() => change({ disks: [...draft.disks, blankDisk()] })}
                >
                  {draft.disks.map((disk, index) => (
                    <div key={index} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2 sm:grid-cols-[0.9fr_1.1fr_104px_112px_1fr_34px]">
                      <input
                        className="input mono"
                        aria-label={t("ID ổ đĩa", "Disk ID")}
                        placeholder={t("ID (vd: scsi0, lun-01)", "ID (e.g. scsi0)")}
                        value={disk.disk_id}
                        onChange={(event) => setDisk(index, { disk_id: event.target.value })}
                      />
                      <input
                        className="input mono"
                        aria-label="Partition"
                        placeholder={t("Partition (vd: /data, /dev/sdb1)", "Partition (e.g. /data)")}
                        value={disk.partition}
                        onChange={(event) => setDisk(index, { partition: event.target.value })}
                      />
                      <input
                        className="input mono"
                        aria-label={t("Dung lượng (GB)", "Size (GB)")}
                        inputMode="numeric"
                        placeholder="GB"
                        value={disk.size_gb ?? ""}
                        onChange={(event) => {
                          const digits = event.target.value.replace(/\D/g, "");
                          setDisk(index, { size_gb: digits ? Number(digits) : null });
                        }}
                      />
                      <Dropdown
                        aria-label={t("Loại lưu trữ", "Storage type")}
                        value={disk.kind}
                        options={DISK_KINDS}
                        onChange={(next) => setDisk(index, { kind: next as DiskKind })}
                      />
                      <input
                        className="input max-sm:col-span-2"
                        aria-label={t("Ghi chú ổ đĩa", "Disk note")}
                        placeholder={t("Ghi chú (Pool / RAID…)", "Note (Pool / RAID…)")}
                        value={disk.note}
                        onChange={(event) => setDisk(index, { note: event.target.value })}
                      />
                      <IconButton label={t("Xóa ổ đĩa", "Remove disk")} onClick={() => change({ disks: draft.disks.filter((_, at) => at !== index) })}>
                        <Icon name="close" />
                      </IconButton>
                    </div>
                  ))}
                </Rows>
              </div>
              <div className={showAccess ? "form-grid pt-3.5" : "pt-3.5"}>
                {showAccess && (
                  <TextField
                    label={t("Cách truy cập", "Access")}
                    {...text("access")}
                    disabled={needsAccess}
                    placeholder={t("vd: SSH qua VPN công ty", "e.g. SSH via company VPN")}
                    hint={t(
                      "Không ghi mật khẩu ở đây. Mật khẩu lưu riêng, có mã hóa, ở tab Đăng nhập của server.",
                      "Do not put passwords here. Store them encrypted in the server's Credentials tab.",
                    )}
                  />
                )}
                <TextField label={t("Ghi chú", "Notes")} {...text("note")} />
              </div>
            </Section>
            )}
            {section === "deps" && (
            <Section title={t("Server này gọi tới", "Dependencies")}>
              <Rows title="" field="depends_on" error={fieldError}>
                {draft.depends_on.map((link, index) => (
                  <div key={link.server_id} className="swap grid grid-cols-[1fr_1fr_34px] items-center gap-2">
                    <span className="truncate font-medium">
                      {servers.data?.find((server) => server.id === link.server_id)?.name ?? t("Server khác", "Other server")}
                    </span>
                    <input
                      className="input"
                      aria-label={t("Kết nối", "Connection")}
                      placeholder={t("Kết nối, vd: TCP 5432", "Connection, e.g. TCP 5432")}
                      value={link.note}
                      onChange={(event) =>
                        change({
                          depends_on: draft.depends_on.map((item, at) => (at === index ? { ...item, note: event.target.value } : item)),
                        })
                      }
                    />
                    <IconButton label={t("Bỏ", "Remove")} onClick={() => change({ depends_on: draft.depends_on.filter((_, at) => at !== index) })}>
                      <Icon name="close" />
                    </IconButton>
                  </div>
                ))}
                <Picker
                  label={t("Thêm server", "Add server")}
                  name="dependency"
                  value=""
                  onChange={(value) => value && change({ depends_on: [...draft.depends_on, { server_id: value, note: "" }] })}
                  options={(servers.data ?? [])
                    .filter((server) => server.id !== id && !draft.depends_on.some((link) => link.server_id === server.id))
                    .map((server) => ({ id: server.id, name: server.name, detail: server.primary_ip ?? "" }))}
                />
              </Rows>
            </Section>
            )}
          </FormError>
          </div>
          <div className="cluster sticky bottom-0 -mx-4 -mb-4 mt-auto rounded-b-[11px] border-t border-border bg-surface px-4 py-3">
            {sourceChanged && <span role="alert">{t("Server đã chuyển dự án. Hãy tải lại trang.", "This server changed projects. Reload the page.")}</span>}
            {needsAccess && !sourceChanged && (accessFailed ? (
              <Button onClick={() => setAccessFailed(false)}>{t("Tải lại cách truy cập", "Retry loading access instructions")}</Button>
            ) : (
              <span role="status">{t("Đang tải cách truy cập…", "Loading access instructions…")}</span>
            ))}
            <Button type="submit" variant="primary" disabled={busy || needsAccess || sourceChanged}>
              {busy ? t("Đang lưu…", "Saving…") : t("Lưu", "Save")}
            </Button>
            {!id && (
              <Button type="submit" value="again" disabled={busy}>
                {t("Lưu và thêm tiếp", "Save & add another")}
              </Button>
            )}
            <Link className="btn btn--quiet" to={id ? `/servers/${id}` : currentProject ? `/projects/${currentProject.id}?tab=servers` : "/projects"}>
              {t("Hủy", "Cancel")}
            </Link>
          </div>
        </form>
      </Panel>
      {section === "network" && <FreeAddresses prefix={prefix} onPick={fillAddress} />}
      </div>
      </div>
    </div>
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
  const t = useT();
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
    <section className="panel quick-panel flex w-[272px] flex-none flex-col self-start" aria-label={t("IP trống", "Free IPs")}>
      <div className="quick-panel__head">
        <h3>{t("Dải mạng đang chọn", "Selected prefix")}</h3>
        <div className="mono !text-base leading-[26px]">{chosen.cidr}</div>
        <p className="text-muted">
          {[chosen.note, chosen.vlan && `VLAN ${chosen.vlan}`, chosen.gateway && `gateway ${chosen.gateway}`].filter(Boolean).join(", ")}
        </p>
        {size && <p>{t(`${used} đã dùng, ${size.usable - used} trống`, `${used} used, ${size.usable - used} free`)}</p>}
      </div>
      <div className="quick-panel__body">
        <h3 className="pb-1.5">{t("IP trống, bấm để điền", "Free IPs, click to fill")}</h3>
        <div>
          {free.data?.map((address) => (
            <button
              key={address}
              type="button"
              className="list-item mono -mx-2.5 !w-[calc(100%+20px)]"
              onClick={() => onPick(address, chosen.network_id)}
            >
              {address}
            </button>
          ))}
        </div>
        {free.data?.length === 0 && <p>{t("Dải này đã hết IP trống.", "No free IPs left in this prefix.")}</p>}
        <ErrorMessage error={free.error} />
      </div>
    </section>
  );
}

/** Multi-select portal dropdown matching the app's shared <Dropdown /> aesthetic. */
function MultiSelectDropdown({
  placeholder,
  selected,
  options,
  onChange,
}: {
  placeholder: string;
  selected: string[];
  options: { value: string; label: string; detail?: string }[];
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; maxHeight: number; openUp: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const measure = () => {
    const box = triggerRef.current?.getBoundingClientRect();
    if (!box) return;
    const spaceBelow = window.innerHeight - box.bottom - 12;
    const spaceAbove = box.top - 12;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(280, openUp ? spaceAbove : spaceBelow));
    setRect({ left: box.left, top: openUp ? box.top - 4 : box.bottom + 4, width: Math.max(box.width, 220), maxHeight, openUp });
  };

  useLayoutEffect(() => {
    if (open) measure();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [open]);

  const selectedItems = options.filter((o) => selected.includes(o.value));
  const toggleItem = (val: string) => {
    onChange(selected.includes(val) ? selected.filter((x) => x !== val) : [...selected, val]);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`dd-trigger w-full ${open ? "is-open" : ""}`}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {selectedItems.length === 0 ? (
            <span className="text-muted">{placeholder}</span>
          ) : selectedItems.length <= 2 ? (
            selectedItems.map((item) => item.label).join(", ")
          ) : (
            `${selectedItems[0]?.label}, ${selectedItems[1]?.label} (+${selectedItems.length - 2})`
          )}
        </span>
        {selectedItems.length > 0 && (
          <span className="proj-count-pill !h-[18px] !min-w-[18px] !px-1.5 !text-[11px]">
            {selectedItems.length}
          </span>
        )}
        <Icon name="down" size={14} className={`dd-caret ${open ? "rotate-180" : ""}`} />
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            className="dd-menu"
            style={{
              position: "fixed",
              left: rect.left,
              top: rect.top,
              width: rect.width,
              maxHeight: rect.maxHeight,
              transform: rect.openUp ? "translateY(-100%)" : undefined,
              zIndex: 90,
            }}
          >
            {options.map((opt) => {
              const checked = selected.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => toggleItem(opt.value)}
                  className={`dd-option ${checked ? "is-selected" : ""}`}
                >
                  <input type="checkbox" readOnly tabIndex={-1} checked={checked} className="checkbox pointer-events-none" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <span className="font-medium">{opt.label}</span>
                    {opt.detail && <span className="ml-1.5 text-[11px] text-muted">{opt.detail}</span>}
                  </span>
                </button>
              );
            })}
            {selected.length > 0 && (
              <div className="border-t border-border p-1">
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="w-full cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-left text-[12px] text-muted hover:bg-hover hover:text-text"
                >
                  {t("Bỏ chọn tất cả", "Clear selection")}
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
