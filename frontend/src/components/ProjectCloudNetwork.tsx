import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useFirewall, useRefresh, useServers } from "../api/queries";
import type {
  FirewallRow,
  PeeringInput,
  ProjectPeering,
  ProjectRow,
  ProjectSecurityGroup,
  ProjectService,
  ProjectSubnet,
  ProjectVpc,
  SecurityGroupInput,
  ServerRow,
  SgRule,
  SubnetInput,
  VpcInput,
} from "../api/types";
import { matches } from "../lib/format";
import { useT } from "../lib/i18n";
import { FirewallDialog } from "../pages/Firewall";
import { Icon, type IconName } from "./Icon";
import { ProjectCloudServices } from "./ProjectCloudServices";
import { serverRoleIcon } from "./ServerPanel";
import { toast } from "./toast";
import {
  ActionButton,
  Button,
  CopyButton,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Form,
  IconButton,
  Pagination,
  SortTh,
  Status,
  Tabs,
  TextField,
  usePagination,
  useSort,
} from "./ui";

const PROVIDERS = [
  { value: "AWS", label: "AWS" },
  { value: "GCP", label: "Google Cloud (GCP)" },
  { value: "Azure", label: "Microsoft Azure" },
  { value: "Viettel Cloud", label: "Viettel Cloud" },
  { value: "VNPT Cloud", label: "VNPT Cloud" },
  { value: "CMC Cloud", label: "CMC Cloud" },
  { value: "FPT Cloud", label: "FPT Cloud" },
  { value: "OpenStack", label: "OpenStack / Private Cloud" },
  { value: "On-Prem", label: "On-Premises" },
];

const PEERING_KINDS: Record<ProjectPeering["kind"], [string, string]> = {
  peering: ["VPC Peering", "VPC Peering"],
  transit_gw: ["Transit Gateway", "Transit Gateway"],
  vpn: ["VPN Site-to-Site", "Site-to-Site VPN"],
  direct_connect: ["Direct Connect / Leased Line", "Direct Connect"],
};

const FW_STATUS: Record<FirewallRow["status"], [string, string, "off" | "warn" | "ok"]> = {
  draft: ["Nháp", "Draft", "off"],
  pending: ["Chờ duyệt", "Pending", "warn"],
  active: ["Đã mở", "Active", "ok"],
  closed: ["Đã đóng", "Closed", "off"],
};

type SectionKey = "vpcs" | "peerings" | "sgs" | "firewall" | ProjectService["kind"];

const NAV: { vi: string; en: string; items: { key: SectionKey; icon: IconName; label: string }[] }[] = [
  {
    vi: "Mạng",
    en: "Network",
    items: [
      { key: "vpcs", icon: "cloud", label: "VPC & Subnets" },
      { key: "peerings", icon: "link", label: "Peering & VPN" },
    ],
  },
  {
    vi: "Bảo mật",
    en: "Security",
    items: [
      { key: "sgs", icon: "shield", label: "Security Groups" },
      { key: "firewall", icon: "lock", label: "Firewall & NAT" },
    ],
  },
  {
    vi: "Dịch vụ",
    en: "Services",
    items: [
      { key: "load_balancer", icon: "balance", label: "Load Balancer" },
      { key: "object_storage", icon: "archive", label: "Object Storage" },
      { key: "file_storage", icon: "storage", label: "File Storage" },
      { key: "nas", icon: "server", label: "NAS" },
    ],
  },
];

export function ProjectCloudNetwork({ project, editable }: { project: ProjectRow; editable: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const refresh = useRefresh();
  const vpcs = useQuery({
    queryKey: ["project-vpcs", project.id],
    queryFn: () => api<ProjectVpc[]>("GET", `/projects/${project.id}/vpcs`),
  });
  const peerings = useQuery({
    queryKey: ["project-peerings", project.id],
    queryFn: () => api<ProjectPeering[]>("GET", `/projects/${project.id}/peerings`),
  });
  const sgs = useQuery({
    queryKey: ["project-sgs", project.id],
    queryFn: () => api<ProjectSecurityGroup[]>("GET", `/projects/${project.id}/security-groups`),
  });
  const subnets = useQuery({
    queryKey: ["project-subnets", project.id],
    queryFn: () => api<ProjectSubnet[]>("GET", `/projects/${project.id}/subnets`),
  });
  const services = useQuery({
    queryKey: ["project-services", project.id],
    queryFn: () => api<ProjectService[]>("GET", `/projects/${project.id}/services`),
  });
  // The open section lives in the address, so reload and back keep it.
  const [params, setParams] = useSearchParams();
  const requested = params.get("section");
  const section = NAV.flatMap((g) => g.items).find((i) => i.key === requested)?.key ?? "vpcs";
  const openSection = (key: SectionKey) =>
    setParams(
      (prev) => {
        prev.set("section", key);
        return prev;
      },
      { replace: true },
    );
  const [subnetVpc, setSubnetVpc] = useState<ProjectVpc | null>(null);
  const firewall = useFirewall();
  const servers = useServers();
  const projectServers = useMemo(
    () => (servers.data ?? []).filter((s) => s.project_id === project.id && s.status !== "retired"),
    [servers.data, project.id],
  );
  const projectRules = (firewall.data ?? []).filter((r) => r.project_id === project.id);

  const [vpcEdit, setVpcEdit] = useState<ProjectVpc | null | "new">(null);
  const [peeringEdit, setPeeringEdit] = useState<ProjectPeering | null | "new">(null);
  const [sgEdit, setSgEdit] = useState<ProjectSecurityGroup | null | "new">(null);
  const [fwEdit, setFwEdit] = useState<FirewallRow | null | "new">(null);
  const [expandedVpcs, setExpandedVpcs] = useState<Set<string>>(() => new Set());
  const [expandedSgs, setExpandedSgs] = useState<Set<string>>(() => new Set());
  const [sgDirTab, setSgDirTab] = useState<Record<string, "inbound" | "outbound">>({});

  const reloadAll = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["project-vpcs", project.id] }),
      client.invalidateQueries({ queryKey: ["project-peerings", project.id] }),
      client.invalidateQueries({ queryKey: ["project-sgs", project.id] }),
      client.invalidateQueries({ queryKey: ["project-subnets", project.id] }),
      refresh(),
    ]);
  };

  const toggleVpc = (id: string) =>
    setExpandedVpcs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleSg = (id: string) =>
    setExpandedSgs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const openSgTab = (id: string, dir: "inbound" | "outbound") => {
    setExpandedSgs((prev) => new Set(prev).add(id));
    setSgDirTab((prev) => ({ ...prev, [id]: dir }));
  };

  const vpcList = vpcs.data ?? [];
  const peeringList = peerings.data ?? [];
  const sgList = sgs.data ?? [];
  const pagedPeerings = usePagination(peeringList, 10);
  const pagedFirewall = usePagination(projectRules, 10);

  const count = (key: SectionKey) => {
    if (key === "vpcs") return vpcList.length;
    if (key === "peerings") return peeringList.length;
    if (key === "sgs") return sgList.length;
    if (key === "firewall") return projectRules.length;
    return (services.data ?? []).filter((s) => s.kind === key).length;
  };

  return (
    <div className="flex flex-col gap-3 md:grid md:grid-cols-[214px_minmax(0,1fr)] md:items-start">
      <nav
        aria-label={t("Mục mạng & cloud", "Cloud & network sections")}
        className="subnav md:sticky md:top-4"
      >
        {NAV.map((group) => (
          <div key={group.en} className="subnav-group">
            <div className="subnav-group__label">{t(group.vi, group.en)}</div>
            {group.items.map((item) => {
              const active = section === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  className={`subnav-item ${active ? "is-active" : ""}`}
                  onClick={() => openSection(item.key)}
                >
                  <Icon name={item.icon} size={15} />
                  <span className="min-w-0 flex-1 truncate whitespace-nowrap">{item.label}</span>
                  <span className="subnav-item__count">{count(item.key)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="min-w-0">
      {/* 1. VPC & Subnets */}
      {section === "vpcs" && (
      <section className="profile-card">
        <div className="profile-card__head flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2>{t("VPC & Subnets", "VPC & Subnets")}</h2>
              <span className="proj-count-pill">{vpcList.length}</span>
            </div>
          </div>
          <div className="cluster">
            <a className="btn btn--small" href={`/api/v1/projects/${project.id}/cloud-network/export?section=vpcs`} download={`vpc-${project.code}.xlsx`}>
              <Icon name="download" size={13} />
              {t("Xuất Excel", "Export Excel")}
            </a>
            {editable && (
              <Button variant="primary" small onClick={() => setVpcEdit("new")}>
                <Icon name="plus" size={13} />
                {t("Thêm VPC", "Add VPC")}
              </Button>
            )}
          </div>
        </div>
        <div className="profile-card__body flex flex-col gap-2.5">
          {vpcList.length > 0 ? (
            vpcList.map((vpc) => {
              const vpcServers = projectServers.filter((s) => s.vpc_id === vpc.id);
              const vpcSubnets = (subnets.data ?? []).filter((s) => s.vpc_id === vpc.id);
              const expanded = expandedVpcs.has(vpc.id);
              const subnetCount = vpcSubnets.length + (vpc.subnets ? 1 : 0);
              return (
                <div
                  key={vpc.id}
                  className={`overflow-hidden rounded-[10px] border transition-colors ${expanded ? "border-border-strong bg-surface" : "border-border bg-surface hover:border-border-strong"}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={expanded}
                    onClick={() => toggleVpc(vpc.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleVpc(vpc.id);
                      }
                    }}
                    className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 cursor-pointer select-none md:grid md:grid-cols-[minmax(0,1fr)_148px_124px_108px_auto] ${expanded ? "border-b border-border bg-subtle/40" : "hover:bg-subtle/35"}`}
                  >
                    {/* Col 1: Identity */}
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <Icon
                        name="right"
                        size={14}
                        className={`mt-1 flex-none text-muted transition-transform ${expanded ? "rotate-90 text-text" : ""}`}
                      />
                      <div className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-md border border-border bg-subtle text-accent">
                        <Icon name="cloud" size={14} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-semibold text-[13.5px] text-text">{vpc.name}</span>
                          {(vpc.provider || vpc.region) && (
                            <span className="text-[12px] text-muted">
                              {[vpc.provider, vpc.region].filter(Boolean).join(" · ")}
                            </span>
                          )}
                        </div>
                        {(vpc.vpc_id || vpc.note) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
                            {vpc.vpc_id && (
                              <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <span className="mono truncate max-w-[260px]" title={vpc.vpc_id}>
                                  {vpc.vpc_id}
                                </span>
                                <CopyButton small value={vpc.vpc_id} />
                              </span>
                            )}
                            {vpc.vpc_id && vpc.note && <span className="opacity-40">·</span>}
                            {vpc.note && <span className="truncate">{vpc.note}</span>}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Col 2: CIDR */}
                    <div className="flex items-center">
                      {vpc.cidr ? (
                        <span className="tag mono font-medium">{vpc.cidr}</span>
                      ) : (
                        <span className="text-[12px] text-muted">—</span>
                      )}
                    </div>

                    {/* Col 3: Attached servers */}
                    <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
                      <SgServersBadge servers={vpcServers} />
                    </div>

                    {/* Col 4: Subnets count */}
                    <div className="flex items-center">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-subtle/60 px-2 py-0.5 text-[12px] text-muted tabular-nums">
                        <span>{t("Subnet", "Subnets")}</span>
                        <b className="mono text-text">{subnetCount}</b>
                      </span>
                    </div>

                    {/* Col 5: Actions */}
                    <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                      {editable && (
                        <>
                          <Button small variant="quiet" onClick={() => setSubnetVpc(vpc)}>
                            <Icon name="plus" size={12} />
                            Subnet
                          </Button>
                          <Button small variant="quiet" onClick={() => setVpcEdit(vpc)} title={t("Sửa", "Edit")}>
                            <Icon name="edit" size={13} />
                          </Button>
                          <ActionButton
                            small
                            variant="quiet"
                            ask={t(`Xóa VPC "${vpc.name}"?`, `Delete VPC "${vpc.name}"?`)}
                            action={async () => {
                              await api("DELETE", `/vpcs/${vpc.id}`);
                              await reloadAll();
                              toast(t(`Đã xóa VPC ${vpc.name}`, `Deleted VPC ${vpc.name}`));
                            }}
                          >
                            <Icon name="trash" size={13} />
                          </ActionButton>
                        </>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="flex flex-col gap-3 p-4">
                      {vpc.subnets && (
                        <div className="rounded-md border border-border bg-subtle/40 px-3 py-2 text-[12px]">
                          <span className="font-medium text-muted">Subnets (note): </span>
                          <span className="mono whitespace-pre-wrap">{vpc.subnets}</span>
                        </div>
                      )}
                      {vpcSubnets.length > 0 ? (
                        <div className="overflow-x-auto">
                          <table className="table table-fixed min-w-[600px]">
                            <thead>
                              <tr>
                                <th className="w-[28%]">{t("Tên Subnet", "Subnet name")}</th>
                                <th className="w-[18%]">CIDR</th>
                                <th>ID</th>
                                {editable && <th className="w-[56px]" />}
                              </tr>
                            </thead>
                            <tbody>
                              {vpcSubnets.map((s) => (
                                <tr key={s.id}>
                                  <th className="!h-auto !py-2.5 font-medium">{s.name}</th>
                                  <td className="!h-auto !py-2.5">
                                    <span className="tag mono">{s.cidr}</span>
                                  </td>
                                  <td className="!h-auto !py-2.5">
                                    {s.external_id ? (
                                      <span className="inline-flex items-center gap-1.5 text-muted">
                                        <span className="mono text-[12px]" title={s.external_id}>
                                          {s.external_id}
                                        </span>
                                        <CopyButton small value={s.external_id} />
                                      </span>
                                    ) : (
                                      <span className="text-muted">—</span>
                                    )}
                                  </td>
                                  {editable && (
                                    <td className="!h-auto !py-2.5 text-right">
                                      <ActionButton
                                        small
                                        variant="quiet"
                                        ask={t(`Xóa Subnet "${s.name}"?`, `Delete subnet "${s.name}"?`)}
                                        action={async () => {
                                          await api("DELETE", `/subnets/${s.id}`);
                                          await reloadAll();
                                        }}
                                      >
                                        <Icon name="trash" size={12} />
                                      </ActionButton>
                                    </td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="text-[12.5px] text-muted">
                          {t("Chưa có subnet nào trong VPC này.", "No subnets declared in this VPC yet.")}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <Empty title={t("Chưa khai báo VPC nào", "No VPCs configured yet")}>
              <span>{t("Thêm VPC / VNet để theo dõi CIDR, Region và các Subnet của hệ thống Cloud.", "Add VPCs or VNets to track Cloud CIDRs, Regions, and Subnets.")}</span>
            </Empty>
          )}
        </div>
      </section>
      )}

      {/* 2. VPC Peering / Transit GW / VPN */}
      {section === "peerings" && (
      <section className="profile-card">
        <div className="profile-card__head flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2>{t("VPC Peering & Kết nối liên mạng", "VPC Peering & Interconnects")}</h2>
              <span className="proj-count-pill">{peeringList.length}</span>
            </div>
          </div>
          <div className="cluster">
            <a className="btn btn--small" href={`/api/v1/projects/${project.id}/cloud-network/export?section=peerings`} download={`peering-${project.code}.xlsx`}>
              <Icon name="download" size={13} />
              {t("Xuất Excel", "Export Excel")}
            </a>
            {editable && (
              <Button
                small
                disabled={vpcList.length === 0}
                title={vpcList.length === 0 ? t("Hãy tạo ít nhất 1 VPC trước", "Create at least 1 VPC first") : undefined}
                onClick={() => setPeeringEdit("new")}
              >
                <Icon name="plus" size={13} />
                {t("Thêm kết nối", "Add connection")}
              </Button>
            )}
          </div>
        </div>
        <div className="profile-card__body flex flex-col gap-3">
          {peeringList.length > 0 ? (
            <>
              <div className="overflow-x-auto">
                <table className="table table-fixed min-w-[740px]">
                  <thead>
                    <tr>
                      <th className="w-[20%]">{t("Tên kết nối", "Name")}</th>
                      <th className="w-[15%]">{t("Loại", "Type")}</th>
                      <th className="w-[18%]">Local VPC</th>
                      <th className="w-[18%]">Remote VPC / Peer</th>
                      <th className="w-[15%]">Remote CIDR</th>
                      <th className="w-[104px]">{t("Trạng thái", "Status")}</th>
                      {editable && <th className="w-[76px]" />}
                    </tr>
                  </thead>
                  <tbody>
                    {pagedPeerings.items.map((p) => (
                      <tr key={p.id}>
                        <th className="!h-auto !py-3 align-middle font-medium !whitespace-normal [overflow-wrap:anywhere]">{p.name}</th>
                        <td className="!h-auto !py-3 align-middle">
                          <span className="tag">{t(PEERING_KINDS[p.kind][0], PEERING_KINDS[p.kind][1])}</span>
                        </td>
                        <td className="!h-auto !py-3 align-middle mono text-[12.5px] !whitespace-normal [overflow-wrap:anywhere]">{p.local_vpc || "—"}</td>
                        <td className="!h-auto !py-3 align-middle mono text-[12.5px] !whitespace-normal [overflow-wrap:anywhere]">{p.remote_vpc || "—"}</td>
                        <td className="!h-auto !py-3 align-middle mono text-[12.5px] !whitespace-normal [overflow-wrap:anywhere]">{p.remote_cidr || "—"}</td>
                        <td className="!h-auto !py-3 align-middle">
                          <Status tone={p.status === "active" ? "ok" : p.status === "pending" ? "warn" : "off"}>
                            {p.status === "active" ? t("Đang chạy", "Active") : p.status === "pending" ? t("Chờ duyệt", "Pending") : t("Tạm dừng", "Inactive")}
                          </Status>
                        </td>
                        {editable && (
                          <td className="!h-auto !py-3 align-middle text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button small variant="quiet" onClick={() => setPeeringEdit(p)}>
                                <Icon name="edit" size={13} />
                              </Button>
                              <ActionButton
                                small
                                variant="quiet"
                                ask={t(`Xóa kết nối "${p.name}"?`, `Delete connection "${p.name}"?`)}
                                action={async () => {
                                  await api("DELETE", `/peerings/${p.id}`);
                                  await reloadAll();
                                  toast(t(`Đã xóa ${p.name}`, `Deleted ${p.name}`));
                                }}
                              >
                                <Icon name="trash" size={13} />
                              </ActionButton>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {peeringList.length > 10 && (
                <Pagination
                  page={pagedPeerings.page}
                  pages={pagedPeerings.pages}
                  pageSize={pagedPeerings.pageSize}
                  total={pagedPeerings.total}
                  start={pagedPeerings.start}
                  end={pagedPeerings.end}
                  onPage={pagedPeerings.setPage}
                  onPageSize={pagedPeerings.setPageSize}
                />
              )}
            </>
          ) : (
            <p className="py-2 text-muted">{t("Chưa có kết nối VPC Peering / VPN nào.", "No VPC Peering or VPN connections yet.")}</p>
          )}
        </div>
      </section>
      )}

      {/* 3. Security Groups (Inbound / Outbound Rules) */}
      {section === "sgs" && (
      <section className="profile-card">
        <div className="profile-card__head flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2>{t("Security Groups (Inbound / Outbound Rules)", "Security Groups (Inbound / Outbound Rules)")}</h2>
              <span className="proj-count-pill">{sgList.length}</span>
            </div>
          </div>
          <div className="cluster">
            <a className="btn btn--small" href={`/api/v1/projects/${project.id}/cloud-network/export?section=sgs`} download={`security-groups-${project.code}.xlsx`}>
              <Icon name="download" size={13} />
              {t("Xuất Excel", "Export Excel")}
            </a>
            {editable && (
              <Button
                small
                onClick={() => setSgEdit("new")}
              >
                <Icon name="plus" size={13} />
                {t("Thêm Security Group", "Add Security Group")}
              </Button>
            )}
          </div>
        </div>
        <div className="profile-card__body flex flex-col gap-2.5">
          {sgList.length > 0 ? (
            sgList.map((sg) => {
              const inbound = (sg.rules ?? []).filter((r) => r.direction === "inbound");
              const outbound = (sg.rules ?? []).filter((r) => r.direction === "outbound");
              const attached = projectServers.filter((s) => (s.security_group_ids ?? []).includes(sg.id));
              const expanded = expandedSgs.has(sg.id);
              return (
                <div
                  key={sg.id}
                  className={`overflow-hidden rounded-[10px] border transition-colors ${expanded ? "border-border-strong bg-surface" : "border-border bg-surface hover:border-border-strong"}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={expanded}
                    onClick={() => toggleSg(sg.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleSg(sg.id);
                      }
                    }}
                    className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 cursor-pointer select-none md:grid md:grid-cols-[minmax(0,1fr)_124px_196px_auto] ${expanded ? "border-b border-border bg-subtle/40" : "hover:bg-subtle/35"}`}
                  >
                    {/* Col 1: Identity (Name, VPC, ID) */}
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <Icon
                        name="right"
                        size={14}
                        className={`mt-1 flex-none text-muted transition-transform ${expanded ? "rotate-90 text-text" : ""}`}
                      />
                      <div className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-md border border-border bg-subtle text-accent">
                        <Icon name="shield" size={14} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-semibold text-[13.5px] text-text">{sg.name}</span>
                          {sg.vpc_name && (
                            <span className="tag !text-[11px] inline-flex items-center gap-1">
                              <Icon name="cloud" size={11} />
                              {sg.vpc_name}
                            </span>
                          )}
                        </div>
                        {(sg.sg_id || sg.description) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
                            {sg.sg_id && (
                              <span
                                className="inline-flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="mono truncate max-w-[260px]" title={sg.sg_id}>
                                  {sg.sg_id}
                                </span>
                                <CopyButton small value={sg.sg_id} />
                              </span>
                            )}
                            {sg.sg_id && sg.description && <span className="opacity-40">·</span>}
                            {sg.description && <span className="truncate">{sg.description}</span>}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Col 2: Attached servers interactive badge (hover & click) */}
                    <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
                      <SgServersBadge servers={attached} />
                    </div>

                    {/* Col 3: Inbound / Outbound aligned counts (click jumps directly to tab) */}
                    <div className="flex items-center gap-1.5 text-[12px] tabular-nums" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => openSgTab(sg.id, "inbound")}
                        className={`inline-flex min-w-[88px] cursor-pointer items-center justify-between gap-1.5 rounded-md border px-2 py-0.5 transition-colors ${
                          expanded && (sgDirTab[sg.id] ?? "inbound") === "inbound"
                            ? "border-accent/50 bg-accent-soft text-accent"
                            : "border-border bg-subtle/60 text-muted hover:border-border-strong hover:text-text"
                        }`}
                      >
                        <span>Inbound</span>
                        <b className="mono">{inbound.length}</b>
                      </button>
                      <button
                        type="button"
                        onClick={() => openSgTab(sg.id, "outbound")}
                        className={`inline-flex min-w-[94px] cursor-pointer items-center justify-between gap-1.5 rounded-md border px-2 py-0.5 transition-colors ${
                          expanded && sgDirTab[sg.id] === "outbound"
                            ? "border-accent/50 bg-accent-soft text-accent"
                            : "border-border bg-subtle/60 text-muted hover:border-border-strong hover:text-text"
                        }`}
                      >
                        <span>Outbound</span>
                        <b className="mono">{outbound.length}</b>
                      </button>
                    </div>

                    {/* Col 4: Actions */}
                    <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                      {editable && (
                        <>
                          <Button small variant="quiet" onClick={() => setSgEdit(sg)}>
                            <Icon name="edit" size={13} />
                            {t("Sửa rules", "Edit rules")}
                          </Button>
                          <ActionButton
                            small
                            variant="quiet"
                            ask={t(`Xóa Security Group "${sg.name}"?`, `Delete Security Group "${sg.name}"?`)}
                            action={async () => {
                              await api("DELETE", `/security-groups/${sg.id}`);
                              await reloadAll();
                              toast(t(`Đã xóa ${sg.name}`, `Deleted ${sg.name}`));
                            }}
                          >
                            <Icon name="trash" size={13} />
                          </ActionButton>
                        </>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="flex flex-col gap-3.5 p-4">
                      {attached.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-subtle/35 px-3 py-2">
                          <span className="mr-1 text-[11.5px] font-medium text-muted">
                            {t("Server đang gắn:", "Attached servers:")}
                          </span>
                          {attached.map((srv) => (
                            <Link
                              key={srv.id}
                              to={`/servers/${srv.id}`}
                              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-0.5 text-[12px] text-text no-underline transition-colors hover:border-accent hover:text-accent"
                            >
                              <Icon name={serverRoleIcon(srv.role)} size={12} className="text-muted" />
                              <span className="font-medium">{srv.name}</span>
                              {srv.primary_ip && <span className="mono text-[11px] text-muted">{srv.primary_ip}</span>}
                            </Link>
                          ))}
                        </div>
                      )}
                      <Tabs<"inbound" | "outbound">
                        label={t("Chiều rule", "Rule direction")}
                        value={sgDirTab[sg.id] ?? "inbound"}
                        onChange={(dir) => setSgDirTab((prev) => ({ ...prev, [sg.id]: dir }))}
                        items={[
                          ["inbound", `Inbound (${inbound.length})`],
                          ["outbound", `Outbound (${outbound.length})`],
                        ]}
                      />
                      {(sgDirTab[sg.id] ?? "inbound") === "inbound" ? (
                        <SecurityGroupRulesTable
                          key={`${sg.id}-in`}
                          title="Inbound Rules"
                          peerLabel="Source (CIDR / SG)"
                          emptyText={t("Không có inbound rule.", "No inbound rules.")}
                          rules={inbound}
                        />
                      ) : (
                        <SecurityGroupRulesTable
                          key={`${sg.id}-out`}
                          title="Outbound Rules"
                          peerLabel="Destination (CIDR / SG)"
                          emptyText={t("Mặc định cho phép tất cả (All 0.0.0.0/0).", "Default allow all (0.0.0.0/0).")}
                          rules={outbound}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <p className="py-2 text-muted">{t("Chưa có Security Group nào cho dự án này.", "No Security Groups configured for this project yet.")}</p>
          )}
        </div>
      </section>
      )}

      {section !== "vpcs" && section !== "peerings" && section !== "sgs" && section !== "firewall" && (
      <ProjectCloudServices
        kind={section}
        projectId={project.id}
        projectCode={project.code}
        editable={editable}
        vpcs={vpcList}
        subnets={subnets.data ?? []}
        servers={projectServers}
      />
      )}

      {/* Project Firewall & NAT Matrix */}
      {section === "firewall" && (
      <section className="profile-card">
        <div className="profile-card__head flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2>{t("Firewall & NAT Matrix của dự án", "Project Firewall & NAT Matrix")}</h2>
              <span className="proj-count-pill">{projectRules.length}</span>
            </div>
          </div>
          <div className="cluster">
            <a className="btn btn--small" href={`/api/v1/firewall/export?project_id=${project.id}`} download={`firewall-${project.code}.xlsx`}>
              <Icon name="download" size={13} />
              {t("Xuất Excel", "Export Excel")}
            </a>
            {editable && (
              <Button small onClick={() => setFwEdit("new")}>
                <Icon name="plus" size={13} />
                {t("Thêm luật NAT/FW", "Add FW/NAT rule")}
              </Button>
            )}
          </div>
        </div>
        <div className="profile-card__body flex flex-col gap-3">
          {projectRules.length > 0 ? (
            <>
              <div className="overflow-x-auto">
                <table className="table table-fixed min-w-[820px]">
                  <thead>
                    <tr>
                      <th className="w-[126px]">{t("Chiều", "Dir")}</th>
                      <th className="w-[17%]">Source</th>
                      <th className="w-[17%]">Destination</th>
                      <th className="w-[116px]">Port / Proto</th>
                      <th>NAT (Public → Private)</th>
                      <th className="w-[100px]">{t("Trạng thái", "Status")}</th>
                      <th className="w-[108px]">Ticket</th>
                      {editable && <th className="w-[76px]" />}
                    </tr>
                  </thead>
                  <tbody>
                    {pagedFirewall.items.map((r) => {
                      const [vi, en, tone] = FW_STATUS[r.status];
                      return (
                        <tr key={r.id}>
                          <td className="!h-auto !py-3 align-middle">
                            <span className="tag">
                              {r.direction} · {r.action.toUpperCase()}
                            </span>
                          </td>
                          <td className="!h-auto !py-3 align-middle mono !whitespace-normal [overflow-wrap:anywhere]">{r.source}</td>
                          <td className="!h-auto !py-3 align-middle mono !whitespace-normal [overflow-wrap:anywhere]">{r.destination}</td>
                          <td className="!h-auto !py-3 align-middle mono !whitespace-normal">
                            <span className="font-medium">{r.port || "any"}</span>{" "}
                            <span className="text-[11.5px] text-muted">{r.protocol.toUpperCase()}</span>
                          </td>
                          <td className="!h-auto !py-3 align-middle mono text-[12px] !whitespace-normal [overflow-wrap:anywhere]">
                            {r.nat_public || r.nat_private ? `${r.nat_public || "—"} → ${r.nat_private || "—"}` : "—"}
                          </td>
                          <td className="!h-auto !py-3 align-middle">
                            <Status tone={tone}>{t(vi, en)}</Status>
                          </td>
                          <td className="!h-auto !py-3 align-middle mono text-[12px] text-muted !whitespace-normal [overflow-wrap:anywhere]">{r.ticket || "—"}</td>
                          {editable && (
                            <td className="!h-auto !py-3 align-middle text-right">
                              <div className="inline-flex items-center gap-1">
                                <Button small variant="quiet" onClick={() => setFwEdit(r)}>
                                  <Icon name="edit" size={13} />
                                </Button>
                                <ActionButton
                                  small
                                  variant="quiet"
                                  ask={t("Xóa luật firewall này?", "Delete this firewall rule?")}
                                  action={async () => {
                                    await api("DELETE", `/firewall/${r.id}`);
                                    await reloadAll();
                                    toast(t("Đã xóa luật firewall", "Deleted firewall rule"));
                                  }}
                                >
                                  <Icon name="trash" size={13} />
                                </ActionButton>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {projectRules.length > 10 && (
                <Pagination
                  page={pagedFirewall.page}
                  pages={pagedFirewall.pages}
                  pageSize={pagedFirewall.pageSize}
                  total={pagedFirewall.total}
                  start={pagedFirewall.start}
                  end={pagedFirewall.end}
                  onPage={pagedFirewall.setPage}
                  onPageSize={pagedFirewall.setPageSize}
                  unit="rules"
                />
              )}
            </>
          ) : (
            <p className="py-2 text-muted">{t("Chưa có luật Firewall / NAT nào cho dự án này.", "No Firewall or NAT rules for this project yet.")}</p>
          )}
        </div>
      </section>
      )}

      </div>

      {vpcEdit && (
        <VpcDialog
          projectId={project.id}
          record={vpcEdit === "new" ? null : vpcEdit}
          onClose={() => setVpcEdit(null)}
          onSaved={reloadAll}
        />
      )}
      {subnetVpc && (
        <SubnetDialog projectId={project.id} vpc={subnetVpc} onClose={() => setSubnetVpc(null)} onSaved={reloadAll} />
      )}
      {peeringEdit && (
        <PeeringDialog
          projectId={project.id}
          vpcs={vpcList}
          record={peeringEdit === "new" ? null : peeringEdit}
          onClose={() => setPeeringEdit(null)}
          onSaved={reloadAll}
        />
      )}
      {sgEdit && (
        <SecurityGroupDialog
          projectId={project.id}
          vpcs={vpcList}
          allSgs={sgList}
          servers={projectServers}
          record={sgEdit === "new" ? null : sgEdit}
          onClose={() => setSgEdit(null)}
          onSaved={reloadAll}
        />
      )}
      {fwEdit && (
        <FirewallDialog
          record={fwEdit === "new" ? null : fwEdit}
          defaultProjectId={project.id}
          onClose={() => setFwEdit(null)}
        />
      )}
    </div>
  );
}

function VpcDialog({
  projectId,
  record,
  onClose,
  onSaved,
}: {
  projectId: string;
  record: ProjectVpc | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const [provider, setProvider] = useState(record?.provider || "AWS");
  return (
    <Dialog title={record ? t(`Sửa VPC ${record.name}`, `Edit VPC ${record.name}`) : t("Thêm VPC / VNet", "Add VPC / VNet")} wide onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: VpcInput = {
            name: text("name"),
            provider,
            region: text("region"),
            vpc_id: text("vpc_id"),
            cidr: text("cidr"),
            subnets: record?.subnets ?? "",
            note: text("note"),
          };
          if (record) await api("PATCH", `/vpcs/${record.id}`, { ...body, version: record.version });
          else await api("POST", `/projects/${projectId}/vpcs`, body);
          await onSaved();
          toast(t(`Đã lưu VPC ${body.name}`, `Saved VPC ${body.name}`));
          onClose();
        }}
      >
        <div className="form-grid">
          <Field label={t("Tên VPC", "VPC Name")} name="name" defaultValue={record?.name} placeholder="prod-vpc-hcm" required autoFocus />
          <div className="form-field">
            <label>Cloud Provider</label>
            <Dropdown value={provider} options={PROVIDERS} onChange={setProvider} />
          </div>
          <Field label="Region / Zone" name="region" className="mono" defaultValue={record?.region} placeholder="ap-southeast-1 / HCM-01" />
          <Field label="VPC ID" name="vpc_id" className="mono" defaultValue={record?.vpc_id} placeholder="vpc-0a1b2c3d4e" />
          <Field label="CIDR Block" name="cidr" className="mono" defaultValue={record?.cidr} placeholder="10.20.0.0/16" />
        </div>
        <TextField label={t("Ghi chú", "Note")} name="note" rows={2} defaultValue={record?.note} />
      </Form>
    </Dialog>
  );
}

function SubnetDialog({
  projectId,
  vpc,
  onClose,
  onSaved,
}: {
  projectId: string;
  vpc: ProjectVpc;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  return (
    <Dialog title={t(`Thêm Subnet vào ${vpc.name}`, `Add subnet to ${vpc.name}`)} onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: SubnetInput = {
            vpc_id: vpc.id,
            name: text("name"),
            external_id: text("external_id"),
            cidr: text("cidr"),
            note: text("note"),
          };
          await api("POST", `/projects/${projectId}/subnets`, body);
          await onSaved();
          toast(t(`Đã lưu Subnet ${body.name}`, `Saved subnet ${body.name}`));
          onClose();
        }}
      >
        <Field label={t("Tên Subnet", "Subnet name")} name="name" required autoFocus />
        <Field label="Subnet ID" name="external_id" className="mono" />
        <Field label="CIDR" name="cidr" className="mono" required placeholder={vpc.cidr || "10.0.0.0/24"} />
        <TextField label={t("Ghi chú", "Note")} name="note" rows={2} />
      </Form>
    </Dialog>
  );
}

function PeeringDialog({
  projectId,
  vpcs,
  record,
  onClose,
  onSaved,
}: {
  projectId: string;
  vpcs: ProjectVpc[];
  record: ProjectPeering | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const [kind, setKind] = useState<ProjectPeering["kind"]>(record?.kind ?? "peering");
  const [status, setStatus] = useState<ProjectPeering["status"]>(record?.status ?? "active");
  const vpcLabel = (v: ProjectVpc) => (v.cidr ? `${v.name} (${v.cidr})` : v.name);
  const [localVpc, setLocalVpc] = useState(record?.local_vpc || (vpcs[0] ? vpcLabel(vpcs[0]) : ""));
  const knownRemote = vpcs.some((v) => vpcLabel(v) === record?.remote_vpc);
  const [remoteChoice, setRemoteChoice] = useState(record?.remote_vpc ? (knownRemote ? record.remote_vpc : "__custom__") : "__custom__");
  const [customRemote, setCustomRemote] = useState(knownRemote ? "" : (record?.remote_vpc ?? ""));
  const [remoteCidr, setRemoteCidr] = useState(record?.remote_cidr ?? "");

  return (
    <Dialog title={record ? t(`Sửa kết nối ${record.name}`, `Edit ${record.name}`) : t("Thêm VPC Peering / Kết nối", "Add VPC Peering / Link")} wide onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: PeeringInput = {
            name: text("name"),
            kind,
            local_vpc: localVpc,
            remote_vpc: remoteChoice === "__custom__" ? customRemote.trim() : remoteChoice,
            remote_cidr: remoteCidr.trim(),
            status,
            note: text("note"),
          };
          if (record) await api("PATCH", `/peerings/${record.id}`, { ...body, version: record.version });
          else await api("POST", `/projects/${projectId}/peerings`, body);
          await onSaved();
          toast(t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div className="form-grid">
          <Field label={t("Tên kết nối", "Connection name")} name="name" defaultValue={record?.name} placeholder="peer-prod-to-shared" required autoFocus />
          <div className="form-field">
            <label>{t("Loại kết nối", "Type")}</label>
            <Dropdown
              value={kind}
              options={[
                { value: "peering", label: "VPC Peering" },
                { value: "transit_gw", label: "Transit Gateway" },
                { value: "vpn", label: "VPN Site-to-Site" },
                { value: "direct_connect", label: "Direct Connect / Leased Line" },
              ]}
              onChange={(v) => setKind(v as ProjectPeering["kind"])}
            />
          </div>
          <div className="form-field">
            <label>Local VPC *</label>
            <Dropdown
              value={localVpc}
              options={vpcs.map((v) => ({ value: vpcLabel(v), label: vpcLabel(v) }))}
              onChange={setLocalVpc}
            />
          </div>
          <div className="form-field">
            <label>Remote VPC / Peer</label>
            <Dropdown
              value={remoteChoice}
              options={[
                ...vpcs.filter((v) => vpcLabel(v) !== localVpc).map((v) => ({ value: vpcLabel(v), label: vpcLabel(v) })),
                { value: "__custom__", label: t("VPC ngoài / On-Prem (nhập tay)…", "External VPC / On-Prem (custom)…") },
              ]}
              onChange={(next) => {
                setRemoteChoice(next);
                const found = vpcs.find((v) => vpcLabel(v) === next);
                if (found?.cidr) setRemoteCidr(found.cidr);
              }}
            />
            {remoteChoice === "__custom__" && (
              <input
                className="input mono mt-1.5"
                value={customRemote}
                onChange={(e) => setCustomRemote(e.target.value)}
                placeholder="shared-vpc / onprem-fw"
              />
            )}
          </div>
          <div className="form-field">
            <label htmlFor="peer-cidr">Remote CIDR</label>
            <input
              id="peer-cidr"
              className="input mono"
              value={remoteCidr}
              onChange={(e) => setRemoteCidr(e.target.value)}
              placeholder="10.30.0.0/16"
            />
          </div>
          <div className="form-field">
            <label>{t("Trạng thái", "Status")}</label>
            <Dropdown
              value={status}
              options={[
                { value: "active", label: t("Đang chạy", "Active") },
                { value: "pending", label: t("Chờ duyệt", "Pending") },
                { value: "inactive", label: t("Tạm dừng", "Inactive") },
              ]}
              onChange={(v) => setStatus(v as ProjectPeering["status"])}
            />
          </div>
        </div>
        <TextField label={t("Ghi chú", "Note")} name="note" rows={2} defaultValue={record?.note} />
      </Form>
    </Dialog>
  );
}

const blankRule = (direction: "inbound" | "outbound"): SgRule => ({
  direction,
  protocol: "tcp",
  port: direction === "inbound" ? "443" : "All",
  cidr_or_sg: "0.0.0.0/0",
  note: "",
  rule_id: "",
});

function SecurityGroupDialog({
  projectId,
  vpcs,
  allSgs,
  servers,
  record,
  onClose,
  onSaved,
}: {
  projectId: string;
  vpcs: ProjectVpc[];
  allSgs: ProjectSecurityGroup[];
  servers: ServerRow[];
  record: ProjectSecurityGroup | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const vpcLabel = (v: ProjectVpc) => (v.cidr ? `${v.name} (${v.cidr})` : v.name);
  const [vpcName, setVpcName] = useState(record?.vpc_name ?? "");
  const [rules, setRules] = useState<SgRule[]>(() => (record?.rules?.length ? record.rules : [blankRule("inbound")]));
  const [dirTab, setDirTab] = useState<"inbound" | "outbound">("inbound");
  const [ruleQuery, setRuleQuery] = useState("");
  const editRule = (index: number, part: Partial<SgRule>) =>
    setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...part } : r)));

  const targetOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [{ value: "0.0.0.0/0", label: "0.0.0.0/0 (Any)" }];
    for (const v of vpcs) {
      if (v.cidr) opts.push({ value: v.cidr, label: `VPC: ${v.name} (${v.cidr})` });
    }
    for (const s of allSgs) {
      const ref = s.sg_id ? `${s.name} (${s.sg_id})` : s.name;
      opts.push({ value: ref, label: `SG: ${ref}` });
    }
    for (const srv of servers) {
      if (srv.primary_ip) {
        opts.push({ value: `${srv.primary_ip}/32`, label: `Server: ${srv.name} (${srv.primary_ip})` });
      }
    }
    opts.push({ value: "__custom__", label: t("Nhập CIDR tùy chỉnh…", "Custom CIDR…") });
    return opts;
  }, [vpcs, allSgs, servers, t]);

  const knownValues = useMemo(() => new Set(targetOptions.filter((o) => o.value !== "__custom__").map((o) => o.value)), [targetOptions]);

  const inboundCount = rules.filter((r) => r.direction === "inbound").length;
  const outboundCount = rules.filter((r) => r.direction === "outbound").length;
  const indexedVisible = useMemo(
    () =>
      rules
        .map((rule, index) => ({ rule, index }))
        .filter(({ rule }) => rule.direction === dirTab)
        .filter(({ rule }) =>
          !ruleQuery.trim()
            ? true
            : matches(ruleQuery, rule.protocol, rule.port, rule.cidr_or_sg, rule.note, rule.rule_id),
        ),
    [rules, dirTab, ruleQuery],
  );
  const paged = usePagination(indexedVisible, 10);

  const addRule = (dir: "inbound" | "outbound") => {
    setDirTab(dir);
    setRuleQuery("");
    setRules((prev) => [blankRule(dir), ...prev]);
    paged.setPage(0);
  };

  return (
    <Dialog
      title={record ? t(`Sửa Security Group ${record.name}`, `Edit SG ${record.name}`) : t("Thêm Security Group", "Add Security Group")}
      wide
      className="!w-[min(1040px,95vw)] !max-w-[1040px]"
      onClose={onClose}
    >
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const text = (k: string) => values[k]?.trim() ?? "";
          const body: SecurityGroupInput = {
            name: text("name"),
            sg_id: text("sg_id"),
            vpc_name: vpcName,
            description: text("description"),
            rules,
          };
          if (record) await api("PATCH", `/security-groups/${record.id}`, { ...body, version: record.version });
          else await api("POST", `/projects/${projectId}/security-groups`, body);
          await onSaved();
          toast(t(`Đã lưu ${body.name}`, `Saved ${body.name}`));
          onClose();
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t("Tên Security Group", "Security Group Name")} name="name" className="mono" defaultValue={record?.name} placeholder="sg-web-public" required autoFocus />
          <Field label="SG ID" name="sg_id" className="mono" defaultValue={record?.sg_id} placeholder="sg-08f12ab3c4" />
          <div className="form-field">
            <label>VPC</label>
            <Dropdown
              value={vpcName}
              options={[{ value: "", label: t("Không gắn VPC", "Not bound to a VPC") }, ...vpcs.map((v) => ({ value: vpcLabel(v), label: vpcLabel(v) }))]}
              onChange={setVpcName}
            />
          </div>
          <Field label={t("Mô tả", "Description")} name="description" defaultValue={record?.description} placeholder={t("vd: Tầng Web / ALB", "e.g. Web / ALB tier")} />
        </div>

        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs<"inbound" | "outbound">
              label={t("Chiều rule", "Rule direction")}
              value={dirTab}
              onChange={(next) => {
                setDirTab(next);
                paged.setPage(0);
              }}
              items={[
                ["inbound", `Inbound (${inboundCount})`],
                ["outbound", `Outbound (${outboundCount})`],
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className="input !h-[30px] !w-[220px] !text-[12.5px]"
                placeholder={t("Lọc port, CIDR, ghi chú…", "Filter port, CIDR, note…")}
                value={ruleQuery}
                onChange={(e) => {
                  setRuleQuery(e.target.value);
                  paged.setPage(0);
                }}
              />
              <Button small variant="primary" onClick={() => addRule(dirTab)}>
                <Icon name="plus" size={12} />
                {dirTab === "inbound" ? t("Thêm Inbound", "Add Inbound") : t("Thêm Outbound", "Add Outbound")}
              </Button>
            </div>
          </div>

          {paged.items.length > 0 ? (
            <div className="flex flex-col gap-2">
              {paged.items.map(({ rule: r, index: idx }) => {
                const isCustom = !knownValues.has(r.cidr_or_sg);
                return (
                  <div
                    key={idx}
                    className="flex flex-col gap-2 rounded-lg border border-border bg-subtle/30 p-2.5"
                  >
                    <div className="grid grid-cols-[90px_110px_210px_minmax(0,1fr)_30px] items-center gap-2 max-md:grid-cols-[1fr_1fr_30px]">
                      <Dropdown
                        compact
                        aria-label="Protocol"
                        value={r.protocol}
                        options={[
                          { value: "tcp", label: "TCP" },
                          { value: "udp", label: "UDP" },
                          { value: "icmp", label: "ICMP" },
                          { value: "all", label: "ALL" },
                        ]}
                        onChange={(v) => editRule(idx, { protocol: v as SgRule["protocol"] })}
                      />
                      <input
                        className="input mono !h-[30px] !text-[12.5px]"
                        aria-label="Port"
                        placeholder="443 / All"
                        value={r.port}
                        onChange={(e) => editRule(idx, { port: e.target.value })}
                      />
                      <Dropdown
                        compact
                        aria-label={dirTab === "inbound" ? "Source preset" : "Destination preset"}
                        value={isCustom ? "__custom__" : r.cidr_or_sg}
                        options={targetOptions}
                        onChange={(v) => editRule(idx, { cidr_or_sg: v === "__custom__" ? "" : v })}
                      />
                      <input
                        className="input mono !h-[30px] !text-[12.5px] max-md:col-span-2"
                        aria-label={dirTab === "inbound" ? "Source CIDR or SG" : "Destination CIDR or SG"}
                        placeholder="0.0.0.0/0 or 10.20.10.0/24"
                        value={r.cidr_or_sg}
                        onChange={(e) => editRule(idx, { cidr_or_sg: e.target.value })}
                      />
                      <IconButton small label={t("Xóa rule", "Remove rule")} onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}>
                        <Icon name="trash" size={13} />
                      </IconButton>
                    </div>
                    <div className="grid grid-cols-[minmax(0,1fr)_250px] items-center gap-2 max-md:grid-cols-1">
                      <input
                        className="input !h-[30px] !text-[12.5px]"
                        aria-label={t("Ghi chú", "Note")}
                        placeholder={t("Ghi chú / SR ticket / mục đích mở port…", "Note / SR ticket / purpose…")}
                        value={r.note}
                        onChange={(e) => editRule(idx, { note: e.target.value })}
                      />
                      <input
                        className="input mono !h-[30px] !text-[12px] text-muted"
                        placeholder="Rule ID (optional)"
                        aria-label="Rule ID"
                        value={r.rule_id ?? ""}
                        onChange={(e) => editRule(idx, { rule_id: e.target.value })}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="py-4 text-center text-[13px] text-muted">
              {ruleQuery.trim()
                ? t("Không tìm thấy rule nào khớp bộ lọc.", "No rules match your filter.")
                : dirTab === "inbound"
                  ? t("Chưa có Inbound rule nào. Bấm Thêm Inbound để tạo.", "No inbound rules yet. Click Add Inbound to create one.")
                  : t("Chưa có Outbound rule nào. Bấm Thêm Outbound để tạo.", "No outbound rules yet. Click Add Outbound to create one.")}
            </p>
          )}

          {indexedVisible.length > 10 && (
            <Pagination
              page={paged.page}
              pages={paged.pages}
              pageSize={paged.pageSize}
              total={paged.total}
              start={paged.start}
              end={paged.end}
              onPage={paged.setPage}
              onPageSize={paged.setPageSize}
              unit="rules"
            />
          )}
        </div>
      </Form>
    </Dialog>
  );
}

function SecurityGroupRulesTable({
  title,
  peerLabel,
  emptyText,
  rules,
}: {
  title: string;
  peerLabel: string;
  emptyText: string;
  rules: SgRule[];
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    if (!query.trim()) return rules;
    return rules.filter((r) => matches(query, r.protocol, r.port || "All", r.cidr_or_sg || "0.0.0.0/0", r.note, r.rule_id));
  }, [rules, query]);

  const { sorted, sort, toggle: toggleSort } = useSort(
    filtered,
    (rule, key: "protocol" | "port" | "cidr" | "note" | "rule_id") => {
      switch (key) {
        case "protocol":
          return rule.protocol;
        case "port": {
          const num = parseInt(rule.port, 10);
          return Number.isNaN(num) ? rule.port || "All" : num;
        }
        case "cidr":
          return rule.cidr_or_sg || "0.0.0.0/0";
        case "note":
          return rule.note;
        case "rule_id":
          return rule.rule_id ?? "";
      }
    },
  );

  const paged = usePagination(sorted, 10);
  const [boxHeight, setBoxHeight] = useState(380);
  const [draggingHeight, setDraggingHeight] = useState(false);

  const startResize = (event: React.MouseEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startH = boxHeight;
    setDraggingHeight(true);
    const onMove = (moveEvent: MouseEvent) => {
      const next = Math.min(780, Math.max(180, startH + (moveEvent.clientY - startY)));
      setBoxHeight(next);
    };
    const onUp = () => {
      setDraggingHeight(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const scrollable = paged.items.length > 6;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-muted">
            {title}
          </span>
          <span className="proj-count-pill">{rules.length}</span>
        </div>
        {rules.length > 5 && (
          <input
            type="search"
            className="input !h-[28px] !w-[230px] !text-[12px]"
            placeholder={t("Lọc port, CIDR, ghi chú, ID…", "Filter port, CIDR, note, ID…")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              paged.setPage(0);
            }}
          />
        )}
      </div>
      {rules.length === 0 ? (
        <p className="text-[12px] text-muted">{emptyText}</p>
      ) : filtered.length === 0 ? (
        <p className="py-2 text-[12.5px] text-muted">
          {t("Không có rule nào khớp bộ lọc.", "No rules match the filter.")}
        </p>
      ) : (
        <>
          <div className="flex flex-col overflow-hidden rounded-lg border border-border">
            <div
              className="table-scroll scroll-hover"
              style={scrollable ? { height: boxHeight, maxHeight: boxHeight, flex: "none" } : undefined}
            >
              <table className="table table-fixed min-w-[760px]">
                <thead>
                  <tr>
                    <SortTh col="protocol" sort={sort} onSort={toggleSort} className="w-[74px]">Proto</SortTh>
                    <SortTh col="port" sort={sort} onSort={toggleSort} className="w-[96px]">Port</SortTh>
                    <SortTh col="cidr" sort={sort} onSort={toggleSort} className="w-[180px]">{peerLabel}</SortTh>
                    <SortTh col="note" sort={sort} onSort={toggleSort}>{t("Ghi chú", "Note")}</SortTh>
                    <SortTh col="rule_id" sort={sort} onSort={toggleSort} className="w-[168px]">Rule ID</SortTh>
                  </tr>
                </thead>
                <tbody>
                  {paged.items.map((r, i) => (
                    <tr key={r.rule_id ? `${r.rule_id}-${i}` : `${r.protocol}-${r.port}-${r.cidr_or_sg}-${i}`}>
                      <td>
                        <span className="tag mono">{r.protocol.toUpperCase()}</span>
                      </td>
                      <td className="mono font-medium">{r.port || "All"}</td>
                      <td className="mono !whitespace-normal [overflow-wrap:anywhere]">{r.cidr_or_sg || "0.0.0.0/0"}</td>
                      <td className="!py-2.5 !whitespace-normal leading-relaxed [overflow-wrap:anywhere]">
                        {r.note || <span className="text-muted">—</span>}
                      </td>
                      <td>
                        {r.rule_id ? (
                          <div className="flex items-center gap-1">
                            <span className="mono min-w-0 flex-1 truncate text-[11.5px] text-muted" title={r.rule_id}>
                              {r.rule_id}
                            </span>
                            <CopyButton small value={r.rule_id} />
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {scrollable && (
              <div
                role="separator"
                aria-orientation="horizontal"
                title={t("Kéo lên/xuống để chỉnh chiều cao bảng (bấm đúp để đặt lại)", "Drag to resize table height (double-click to reset)")}
                onMouseDown={startResize}
                onDoubleClick={() => setBoxHeight(380)}
                className={`group flex h-3.5 cursor-ns-resize select-none items-center justify-center border-t border-border transition-colors ${
                  draggingHeight ? "bg-accent-soft" : "bg-subtle/50 hover:bg-hover"
                }`}
              >
                <span
                  className={`h-1 w-10 rounded-full transition-colors ${
                    draggingHeight ? "bg-accent" : "bg-border-strong group-hover:bg-accent/70"
                  }`}
                />
              </div>
            )}
          </div>
          {rules.length > 10 && (
            <Pagination
              page={paged.page}
              pages={paged.pages}
              pageSize={paged.pageSize}
              total={paged.total}
              start={paged.start}
              end={paged.end}
              onPage={paged.setPage}
              onPageSize={paged.setPageSize}
              unit="rules"
            />
          )}
        </>
      )}
    </div>
  );
}

function SgServersBadge({ servers }: { servers: ServerRow[] }) {
  const t = useT();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; openUp: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | null>(null);

  const open = hoverOpen || pinned;

  const updatePos = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const popWidth = 280;
    const popMaxH = 260;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const openUp = spaceBelow < Math.min(popMaxH, servers.length * 42 + 48) && rect.top > spaceBelow;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - popWidth - 8);
    const top = openUp ? rect.top - 6 : rect.bottom + 6;
    setPos({ left, top, openUp });
  };

  const clearTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = () => {
    clearTimer();
    closeTimer.current = window.setTimeout(() => setHoverOpen(false), 140);
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setPinned(false);
      setHoverOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHoverOpen(false);
      }
    };
    const onScroll = () => updatePos();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, servers.length]);

  useEffect(() => () => clearTimer(), []);

  if (servers.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-[12px] text-muted tabular-nums">
        <Icon name="server" size={12} className="opacity-55" />
        0 server
      </span>
    );
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-expanded={open}
        onMouseEnter={() => {
          clearTimer();
          updatePos();
          setHoverOpen(true);
        }}
        onMouseLeave={() => {
          if (!pinned) scheduleClose();
        }}
        onClick={() => {
          clearTimer();
          updatePos();
          setPinned((prev) => !prev);
          setHoverOpen(false);
        }}
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors ${
          open
            ? "border-accent/50 bg-accent-soft text-accent"
            : "border-border bg-subtle/60 text-text hover:border-accent/40 hover:text-accent"
        }`}
      >
        <Icon name="server" size={12} />
        <span>
          {servers.length} {servers.length === 1 ? "server" : "servers"}
        </span>
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            onMouseEnter={clearTimer}
            onMouseLeave={() => {
              if (!pinned) scheduleClose();
            }}
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              transform: pos.openUp ? "translateY(-100%)" : undefined,
              width: 280,
              zIndex: 80,
            }}
            className="overflow-hidden rounded-[10px] border border-border-strong bg-surface shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-border bg-subtle/60 px-3 py-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                {t("Server đang gắn", "Attached servers")} ({servers.length})
              </span>
              {pinned && (
                <button
                  type="button"
                  className="cursor-pointer border-0 bg-transparent p-0.5 text-muted hover:text-text"
                  aria-label={t("Đóng", "Close")}
                  onClick={() => {
                    setPinned(false);
                    setHoverOpen(false);
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
            <div className="max-h-[240px] overflow-y-auto p-1.5">
              {servers.map((srv) => (
                <Link
                  key={srv.id}
                  to={`/servers/${srv.id}`}
                  onClick={() => {
                    setPinned(false);
                    setHoverOpen(false);
                  }}
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] text-text no-underline transition-colors hover:bg-hover"
                >
                  <Icon name={serverRoleIcon(srv.role)} size={13} className="flex-none text-muted" />
                  <span className="min-w-0 flex-1 truncate font-medium">{srv.name}</span>
                  {srv.primary_ip && <span className="mono flex-none text-[11.5px] text-muted">{srv.primary_ip}</span>}
                </Link>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
