import {
  Background,
  BackgroundVariant,
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  type Node,
  type NodeProps,
  type OnNodesChange,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { api } from "../api/client";
import { useDomains, useFirewall, usePrefixes, useProjects, useServers } from "../api/queries";
import type { MapData, MapEdge, MapNode, MapServer, MapVersion, MapView, NodeKind, ProjectPeering, ProjectSecurityGroup, ProjectVpc } from "../api/types";
import { Icon, type IconName } from "../components/Icon";
import { Picker } from "../components/Picker";
import { serverRoleIcon } from "../components/ServerPanel";
import { toast } from "../components/toast";
import { ActionButton, Breadcrumb, Button, Dialog, Dropdown, Empty, ErrorMessage, IconButton, Loaded, Popover } from "../components/ui";
import { ago } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { exportMap } from "../lib/image";
import { nodeKinds } from "../lib/labels";
import { arrange, bounds, edgeText, freeSpot, inside, labelPoint, newId, newNode, portPoint, routeBetween, sized, snap, toPath } from "../lib/map";
import { generateCloudMap, type ProjectDependency } from "../lib/mapGen";
import { useMe } from "../me";

const ICONS: Record<NodeKind, IconName> = {
  server: "server",
  internet: "globe",
  firewall: "firewall",
  load_balancer: "balance",
  vpn: "lock",
  database: "database",
  cache: "cache",
  queue: "queue",
  object_storage: "storage",
  cluster: "cluster",
  switch: "router",
  cdn: "cloud",
  cloudflare: "cloudflare",
  domain: "domain",
  monitoring: "monitor",
  zone: "zone",
  note: "note",
};
const BLOCKS: NodeKind[] = [
  "internet",
  "domain",
  "cloudflare",
  "firewall",
  "load_balancer",
  "vpn",
  "database",
  "cache",
  "queue",
  "object_storage",
  "cluster",
  "switch",
  "cdn",
  "monitoring",
  "zone",
  "note",
];
const UNDO_STEPS = 60;

type BlockData = { node: MapNode; server: MapServer | undefined; edit: boolean; linking: boolean; onResize: (node: MapNode, done: boolean) => void };
type LineData = { edge: MapEdge; from: MapNode; to: MapNode; emphasized: boolean; delay: number };

export function ServerMap() {
  const { map: id } = useParams();
  const view = useQuery({ queryKey: ["map", id], queryFn: () => api<MapView>("GET", `/maps/${id}`), staleTime: 0, refetchOnWindowFocus: false });
  if (!view.data) {
    return (
      <section className="panel flex-1 p-4">
        <Loaded query={view}>{() => null}</Loaded>
      </section>
    );
  }
  return (
    <ReactFlowProvider key={id}>
      <Editor view={view.data} />
    </ReactFlowProvider>
  );
}

function Editor({ view }: { view: MapView }) {
  const { lang, t } = useI18n();
  const kinds = nodeKinds(lang);
  const { canEditMaps } = useMe();
  const navigate = useNavigate();
  const client = useQueryClient();
  const flow = useReactFlow();
  const canvas = useRef<HTMLDivElement>(null);
  const servers = useServers();
  const prefixes = usePrefixes();
  const domains = useDomains();
  const firewall = useFirewall();
  const project = useProjects().data?.find((item) => item.id === view.map.project_id);
  const projectPeerings = useQuery({
    queryKey: ["project-peerings", view.map.project_id],
    queryFn: () => api<ProjectPeering[]>("GET", `/projects/${view.map.project_id}/peerings`),
    enabled: !!view.map.project_id,
  });
  const mayEdit = canEditMaps(project?.id);

  const [data, setData] = useState(view.data);
  const [saved, setSaved] = useState({ data: view.data, version: view.map.version, name: view.map.name, at: view.map.updated_at });
  const [name, setName] = useState(view.map.name);
  const [past, setPast] = useState<MapData[]>([]);
  const [future, setFuture] = useState<MapData[]>([]);
  const [reading, setReading] = useState(!mayEdit);
  const [selected, setSelected] = useState("");
  const [linkFrom, setLinkFrom] = useState("");
  const [history, setHistory] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [rightOpen, setRightOpen] = useState(true);
  const [openServers, setOpenServers] = useState(true);
  const [openBlocks, setOpenBlocks] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const drag = useRef<{ start: MapData; id: string; inside: string[] } | null>(null);
  const edit = mayEdit && !reading;
  const dirty = data !== saved.data || name !== saved.name;

  /** Records one step that can be undone. */
  const commit = (next: MapData, from = data) => {
    setPast([...past.slice(-UNDO_STEPS), from]);
    setFuture([]);
    setData(next);
  };
  const undo = () => {
    const last = past.at(-1);
    if (!last) return;
    setPast(past.slice(0, -1));
    setFuture([data, ...future]);
    setData(last);
  };
  const redo = () => {
    const [next, ...rest] = future;
    if (!next) return;
    setFuture(rest);
    setPast([...past, data]);
    setData(next);
  };

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const known = useMemo(() => {
    const map = new Map<string, MapServer>(view.servers.map((server) => [server.id, server]));
    for (const server of servers.data ?? []) {
      map.set(server.id, {
        id: server.id,
        name: server.name,
        primary_ip: server.primary_ip,
        role: server.role,
        status: server.status,
        project: server.project,
      });
    }
    return map;
  }, [view.servers, servers.data]);
  const titleOf = (node: MapNode | undefined) =>
    !node ? "" : node.server_id ? (known.get(node.server_id)?.name ?? t("Server khác", "Other server")) : node.label || kinds[node.kind];

  const update = (node: MapNode) => ({ ...data, nodes: data.nodes.map((item) => (item.id === node.id ? node : item)) });
  const onResize = (node: MapNode, done: boolean) => {
    drag.current ??= { start: data, id: node.id, inside: [] };
    setData(update(node));
    if (done) {
      setPast([...past.slice(-UNDO_STEPS), drag.current.start]);
      setFuture([]);
      drag.current = null;
    }
  };

  const nodes: Node<BlockData>[] = data.nodes.map((node) => {
    const { x, y, width, height } = sized(node);
    const handle = { x: width / 2, y: height / 2, width: 1, height: 1, position: Position.Right };
    return {
      id: node.id,
      type: "block",
      position: { x, y },
      width,
      height,
      handles: [
        { ...handle, type: "source" },
        { ...handle, type: "target" },
      ],
      zIndex: node.kind === "zone" ? -2 : node.kind === "cluster" ? -1 : 2,
      selected: node.id === selected,
      draggable: edit && !linkFrom,
      ariaLabel: `${kinds[node.kind]} ${titleOf(node)}`,
      data: {
        node,
        server: node.server_id ? known.get(node.server_id) : undefined,
        edit,
        linking: !!linkFrom && linkFrom !== node.id && node.kind !== "note",
        onResize,
      },
    };
  });
  const byId = new Map(data.nodes.map((node) => [node.id, node]));
  const edges: Edge<LineData>[] = data.edges.flatMap((edge, index) => {
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (!from || !to) return [];
    const touched = selected === edge.id || selected === edge.source || selected === edge.target;
    const summary = edgeText(edge);
    return [
      {
        id: edge.id,
        type: "line",
        source: edge.source,
        target: edge.target,
        zIndex: 1,
        selected: edge.id === selected,
        ariaLabel: t(
          `Từ ${titleOf(from)} đến ${titleOf(to)}${summary && `, ${summary}`}`,
          `From ${titleOf(from)} to ${titleOf(to)}${summary && `, ${summary}`}`,
        ),
        data: { edge, from, to, emphasized: touched, delay: (index % 6) * 0.35 },
      },
    ];
  });

  const place = (kind: NodeKind, server: string | null, at?: { x: number; y: number }) => {
    const box = canvas.current?.getBoundingClientRect();
    const center = box ? flow.screenToFlowPosition({ x: box.x + box.width / 2, y: box.y + box.height / 2 }) : { x: 0, y: 0 };
    const draft = newNode(kind, 0, 0);
    const { x, y } = at ?? freeSpot(sized(draft), center, data.nodes);
    const node = newNode(kind, x, y, {
      server_id: server,
      label:
        kind === "server"
          ? ""
          : kind === "note"
            ? t("Ghi chú mới", "New note")
            : kind === "zone"
              ? t("Vùng mới", "New zone")
              : kinds[kind],
    });
    commit({ ...data, nodes: kind === "zone" || kind === "cluster" ? [node, ...data.nodes] : [...data.nodes, node] });
    setSelected(node.id);
  };
  const remove = () => {
    if (!selected || !edit) return;
    commit({
      nodes: data.nodes.filter((node) => node.id !== selected),
      edges: data.edges.filter((edge) => ![edge.id, edge.source, edge.target].includes(selected)),
    });
    setSelected("");
  };
  const pick = (id: string) => {
    const target = byId.get(id);
    if (linkFrom && target && id !== linkFrom) {
      if (target.kind === "note") return;
      const source = byId.get(linkFrom);
      if (!source) return;
      if (data.edges.some((edge) => (edge.source === linkFrom && edge.target === id) || (edge.source === id && edge.target === linkFrom && source.kind === "zone" && target.kind === "zone"))) {
        toast(t("Hai khối này đã nối rồi", "These two blocks are already connected"));
        setLinkFrom("");
        return;
      }
      // Zones can only connect to other Zones via a verified VPC Peering declared in the project.
      if (source.kind === "zone" || target.kind === "zone") {
        if (source.kind !== "zone" || target.kind !== "zone") {
          toast(
            t(
              "Vùng mạng chỉ được nối với Vùng mạng khác (VPC Peering), không thể nối chéo tới server hoặc khối khác.",
              "Zones can only connect to other Zones (VPC Peering), not directly to servers or other blocks.",
            ),
          );
          setLinkFrom("");
          return;
        }
        const norm = (s: string) => s.replace(/\s*\([^)]*\)\s*/g, "").trim().toLowerCase();
        const a = norm(source.label);
        const b = norm(target.label);
        const peering = (projectPeerings.data ?? []).find((p) => {
          const l = norm(p.local_vpc);
          const r = norm(p.remote_vpc);
          return p.status !== "inactive" && ((l === a && r === b) || (l === b && r === a));
        });
        if (!peering) {
          toast(
            t(
              `Chưa có kết nối Peering giữa "${source.label}" và "${target.label}" trong Mạng & Cloud của dự án. Hãy khai báo VPC Peering trước khi nối.`,
              `No active VPC Peering between "${source.label}" and "${target.label}" in Project Cloud & Network. Declare it first.`,
            ),
          );
          setLinkFrom("");
          return;
        }
        const edge: MapEdge = {
          id: newId(),
          source: linkFrom,
          target: id,
          label: "Peering",
          source_port: "",
          target_port: "",
          protocol: "",
          style: "dashed",
          both_ways: true,
        };
        commit({ ...data, edges: [...data.edges, edge] });
        setSelected(edge.id);
        setLinkFrom("");
        toast(t(`Đã xác thực & nối Peering: ${peering.name}`, `Verified & connected Peering: ${peering.name}`));
        return;
      }
      const edge: MapEdge = {
        id: newId(),
        source: linkFrom,
        target: id,
        label: "",
        source_port: "",
        target_port: "",
        protocol: "",
        both_ways: false,
      };
      commit({ ...data, edges: [...data.edges, edge] });
      setSelected(edge.id);
      setLinkFrom("");
      return;
    }
    setSelected(id);
    setLinkFrom("");
  };

  const onNodesChange: OnNodesChange<Node<BlockData>> = (changes) => {
    const current = drag.current;
    if (!current) return;
    const move = changes.getByType("position").find((change) => change.id === current.id);
    if (!move?.position) return;
    const start = current.start.nodes.find((node) => node.id === current.id);
    if (!start) return;
    const [dx, dy] = [snap(move.position.x) - start.x, snap(move.position.y) - start.y];
    const moving = [current.id, ...current.inside];
    setData({
      ...current.start,
      nodes: current.start.nodes.map((node) => (moving.includes(node.id) ? { ...node, x: node.x + dx, y: node.y + dy } : node)),
    });
  };

  const save = async () => {
    setError(null);
    try {
      const next = await api<MapView>("PUT", `/maps/${view.map.id}`, { name, version: saved.version, data });
      setSaved({ data, version: next.map.version, name, at: next.map.updated_at });
      client.setQueryData(["map", view.map.id], { ...next, data });
      await client.invalidateQueries({ queryKey: ["maps"] });
      await client.invalidateQueries({ queryKey: ["map-versions"] });
      toast(t(`Đã lưu phiên bản ${next.map.version}`, `Saved version ${next.map.version}`));
    } catch (failure) {
      setError(failure);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const typing = (event.target as HTMLElement).closest("input, textarea, select");
    if (event.key === "Escape") {
      if (linkFrom) setLinkFrom("");
      else setSelected("");
    }
    if (!edit || typing) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (command && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
    } else if (command && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (dirty) void save();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove();
    } else {
      const step = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[event.key];
      const node = byId.get(selected);
      if (!step || !node) return;
      event.preventDefault();
      commit(update({ ...node, x: node.x + (step[0] ?? 0), y: node.y + (step[1] ?? 0) }));
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const [kind, server] = event.dataTransfer.getData("application/infraplot").split(":");
    if (!edit || !kind) return;
    const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    place(kind as NodeKind, server || null, { x: at.x - 60, y: at.y - 32 });
  };

  const own = (servers.data ?? []).filter((server) => server.project_id === view.map.project_id && server.status !== "retired");
  const placed = new Set(data.nodes.map((node) => node.server_id));
  const missing = own.filter((server) => !placed.has(server.id));
  const syncCloud = async (mode: "merge" | "reset") => {
    setSyncOpen(false);
    setSyncing(true);
    try {
      const pid = view.map.project_id;
      const [vpcs, peerings, securityGroups, dependencies] = await Promise.all([
        api<ProjectVpc[]>("GET", `/projects/${pid}/vpcs`).catch(() => []),
        api<ProjectPeering[]>("GET", `/projects/${pid}/peerings`).catch(() => []),
        api<ProjectSecurityGroup[]>("GET", `/projects/${pid}/security-groups`).catch(() => []),
        api<ProjectDependency[]>("GET", `/projects/${pid}/dependencies`).catch(() => []),
      ]);
      const result = generateCloudMap({
        existing: data,
        mode,
        servers: own,
        vpcs,
        peerings,
        securityGroups,
        firewallRules: (firewall.data ?? []).filter((f) => f.project_id === pid),
        domains: (domains.data ?? []).filter((d) => d.project_id === pid),
        prefixes: prefixes.data ?? [],
        dependencies,
      });
      commit(result.data);
      setSelected("");
      setTimeout(() => void flow.fitView({ duration: 400, padding: 0.12, maxZoom: 1 }), 60);
      toast(
        mode === "reset"
          ? t(
              `Đã tự sinh lại ${result.data.nodes.length} khối & ${result.data.edges.length} đường nối (Ctrl+Z để hoàn tác)`,
              `Regenerated ${result.data.nodes.length} blocks & ${result.data.edges.length} links (Ctrl+Z to undo)`,
            )
          : result.addedNodes === 0 && result.addedEdges === 0
            ? t("Sơ đồ đã đầy đủ theo Cloud & Network hiện tại", "Map is already up to date with Cloud & Network")
            : t(`Đã bổ sung ${result.addedNodes} khối & ${result.addedEdges} đường nối`, `Added ${result.addedNodes} blocks & ${result.addedEdges} links`),
      );
    } finally {
      setSyncing(false);
    }
  };
  const autoPlace = () => {
    commit(arrange(data, missing, prefixes.data ?? []));
    setTimeout(() => void flow.fitView({ duration: 400, padding: 0.1, maxZoom: 1 }), 50);
  };
  const exportAs = (format: "png" | "pdf") => async () => {
    const viewport = canvas.current?.querySelector<HTMLElement>(".react-flow__viewport");
    if (!viewport || !data.nodes.length) return;
    await exportMap(viewport, bounds(data.nodes), `${project?.name ?? t("Sơ đồ", "Map")} - ${name}`, format);
    toast(t(`Đã xuất ${format.toUpperCase()}`, `Exported ${format.toUpperCase()}`));
  };

  return (
    <section className="panel flex h-[calc(100vh-76px)] min-h-[520px] min-w-0 flex-[1_1_0] flex-col overflow-hidden" onKeyDown={onKeyDown}>
      <Breadcrumb
        items={[
          { label: t("Dự án", "Projects"), to: "/projects" },
          ...(project ? [{ label: project.name, to: `/projects/${view.map.project_id}` }] : []),
          { label: name || "Server map" },
        ]}
      />
      <header className="cluster relative border-b border-border px-4 py-2">
        <h1 className="!text-sm">Server map</h1>
        <Link to={`/projects/${view.map.project_id}`} className="font-semibold hover:text-accent">
          {project?.name}
        </Link>
        {edit ? (
          <input className="input !h-[30px] !w-44" aria-label={t("Tên sơ đồ", "Map name")} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        ) : (
          <span>{name}</span>
        )}
        <span className="text-muted" role="status">
          {dirty
            ? t("Có thay đổi chưa lưu", "Unsaved changes")
            : t(`Phiên bản ${saved.version}, lưu ${ago(saved.at)}`, `Version ${saved.version}, saved ${ago(saved.at)}`)}
        </span>
        <div className="flex-1" />
        {mayEdit && (
          <Button active={reading} onClick={() => (setReading(!reading), setLinkFrom(""))}>
            {t("Chỉ xem", "Read-only")}
          </Button>
        )}
        {edit && (
          <>
            <div className="relative">
              <Button disabled={syncing} aria-expanded={syncOpen} onClick={() => setSyncOpen((v) => !v)}>
                <Icon name="cloud" size={14} />
                <span>{syncing ? t("Đang sinh…", "Generating…") : t("Đồng bộ Cloud", "Sync Cloud")}</span>
                <Icon name="down" size={13} />
              </Button>
              <Popover label={t("Tự sinh từ Cloud & Network", "Sync from Cloud & Network")} open={syncOpen} onClose={() => setSyncOpen(false)} className="top-[calc(100%+6px)] right-0 w-[264px]">
                <div className="popover-head">{t("Tự sinh từ Cloud & Network", "Auto-gen from Cloud & Network")}</div>
                <button type="button" className="list-item !items-start !py-2" onClick={() => void syncCloud("merge")}>
                  <Icon name="plus" size={14} className="mt-0.5 flex-none text-accent" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium">{t("Bổ sung phần mới", "Merge new items")}</div>
                    <div className="text-[11.5px] text-muted">{t("Giữ vị trí cũ, chỉ thêm VPC/Server/dây mới.", "Keep existing positions, add missing items.")}</div>
                  </div>
                </button>
                <button type="button" className="list-item !items-start !py-2" onClick={() => void syncCloud("reset")}>
                  <Icon name="restore" size={14} className="mt-0.5 flex-none text-warn" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium">{t("Xếp lại từ đầu", "Reset & regenerate")}</div>
                    <div className="text-[11.5px] text-muted">{t("Dựng lại toàn bộ sơ đồ sạch (Ctrl+Z để hoàn tác).", "Rebuild full layout from scratch (undoable).")}</div>
                  </div>
                </button>
              </Popover>
            </div>
            <IconButton label={t("Hoàn tác (Ctrl Z)", "Undo (Ctrl+Z)")} disabled={!past.length} onClick={undo}>
              <Icon name="undo" />
            </IconButton>
            <IconButton label={t("Làm lại (Ctrl Y)", "Redo (Ctrl+Y)")} disabled={!future.length} onClick={redo}>
              <Icon name="redo" />
            </IconButton>
          </>
        )}
        <Button aria-expanded={history} onClick={() => setHistory(!history)}>
          {t("Lịch sử", "History")}
        </Button>
        <ActionButton disabled={!data.nodes.length} action={exportAs("png")}>
          {t("Xuất PNG", "Export PNG")}
        </ActionButton>
        <ActionButton disabled={!data.nodes.length} action={exportAs("pdf")}>
          {t("Xuất PDF", "Export PDF")}
        </ActionButton>
        {edit && (
          <ActionButton variant="primary" disabled={!dirty || !name.trim()} action={save}>
            {t("Lưu", "Save")}
          </ActionButton>
        )}
        <IconButton
          label={rightOpen ? t("Ẩn bảng thuộc tính", "Hide properties panel") : t("Hiện bảng thuộc tính", "Show properties panel")}
          active={rightOpen}
          onClick={() => setRightOpen(!rightOpen)}
        >
          <Icon name="panelRight" size={15} />
        </IconButton>
        <Popover label={t("Các phiên bản", "Versions")} open={history} onClose={() => setHistory(false)} className="top-[46px] right-4 w-[330px]">
          <Versions
            map={view.map.id}
            onOpen={(old, version) => {
              commit(old);
              setSelected("");
              setHistory(false);
              toast(
                t(
                  `Đã mở lại phiên bản ${version}.${edit ? " Bấm Lưu để giữ." : ""}`,
                  `Loaded version ${version}.${edit ? " Click Save to keep it." : ""}`,
                ),
              );
            }}
          />
        </Popover>
      </header>
      {!!error && (
        <div className="border-b border-border p-3">
          <ErrorMessage error={error} />
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {edit && (
          <aside className="hide-mobile flex w-[252px] min-h-0 flex-none flex-col overflow-y-auto border-r border-border px-2.5 py-2.5" aria-label={t("Khối để kéo vào sơ đồ", "Blocks to drag onto the map")}>
            <section className="flex-none">
              <button
                type="button"
                className="sticky -top-2.5 z-10 flex w-full bg-surface items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[11.5px] font-semibold text-muted hover:bg-hover hover:text-text"
                aria-expanded={openServers}
                onClick={() => setOpenServers(!openServers)}
              >
                <Icon name={openServers ? "down" : "right"} size={13} />
                <span className="flex-1 truncate">{t("Server của dự án", "Project servers")}</span>
                <span className="tabular-nums text-[11px] opacity-75">{own.length}</span>
              </button>
              {openServers && (
                <div className="mt-0.5 flex flex-col gap-0.5 pb-2">
                  {own.map((server) => {
                    const on = placed.has(server.id);
                    return (
                      <button
                        key={server.id}
                        type="button"
                        className={`map-item ${on ? "text-muted" : ""}`}
                        draggable={!on}
                        title={`${server.name} ${server.primary_ip ?? ""}`}
                        onDragStart={(event) => event.dataTransfer.setData("application/infraplot", `server:${server.id}`)}
                        onClick={() => {
                          if (!on) return place("server", server.id);
                          const node = data.nodes.find((item) => item.server_id === server.id);
                          if (!node) return;
                          setSelected(node.id);
                          void flow.fitView({ nodes: [{ id: node.id }], duration: 400, maxZoom: 1 });
                        }}
                      >
                        <Icon name="server" size={14} className="text-muted" />
                        <span className="min-w-0 flex-1 truncate">{server.name}</span>
                        {!on && <span className="text-[11px] font-medium text-accent">{t("Mới", "New")}</span>}
                      </button>
                    );
                  })}
                  {servers.isSuccess && !own.length && <p className="px-2 py-1 text-muted">{t("Dự án chưa có server.", "No servers in this project.")}</p>}
                  {missing.length > 1 && (
                    <Button small className="mx-1 mt-1.5" onClick={autoPlace}>
                      {t(`Tự xếp ${missing.length} server`, `Auto-place ${missing.length} servers`)}
                    </Button>
                  )}
                </div>
              )}
            </section>

            <div className="my-1 border-t border-border" />

            <section className="flex-none">
              <button
                type="button"
                className="sticky -top-2.5 z-10 flex w-full bg-surface items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[11.5px] font-semibold text-muted hover:bg-hover hover:text-text"
                aria-expanded={openBlocks}
                onClick={() => setOpenBlocks(!openBlocks)}
              >
                <Icon name={openBlocks ? "down" : "right"} size={13} />
                <span className="flex-1 truncate">{t("Khối kiến trúc", "Architecture blocks")}</span>
                <span className="tabular-nums text-[11px] opacity-75">{BLOCKS.length}</span>
              </button>
              {openBlocks && (
                <div className="mt-0.5 flex flex-col gap-0.5 pb-2">
                  {BLOCKS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="map-item"
                      title={kinds[kind]}
                      draggable
                      onDragStart={(event) => event.dataTransfer.setData("application/infraplot", `${kind}:`)}
                      onClick={() => place(kind, null)}
                    >
                      <Icon name={ICONS[kind]} size={15} className="text-muted" />
                      <span className="min-w-0 flex-1 truncate">{kinds[kind]}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div className="mt-1 border-t border-border px-1 pt-3">
              <Picker
                label={t("Server dự án khác", "Other project servers")}
                name="other"
                value=""
                onChange={(id) => id && place("server", id)}
                options={(servers.data ?? [])
                  .filter((server) => server.project_id !== view.map.project_id && !placed.has(server.id))
                  .map((server) => ({ id: server.id, name: server.name, detail: server.project }))}
              />
            </div>
            <p className="px-2 pt-3 pb-1 text-[11.5px] text-muted">{t("Kéo vào vùng vẽ, hoặc bấm để thêm.", "Drag onto the canvas, or click to add.")}</p>
          </aside>
        )}
        <div
          ref={canvas}
          className={`map-canvas relative !overflow-hidden ${linkFrom ? "is-linking" : ""}`}
          aria-label={t("Vùng vẽ", "Canvas")}
          role="application"
          onDragOver={(event) => event.preventDefault()}
          onDrop={onDrop}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={(_, node) => pick(node.id)}
            onEdgeClick={(_, edge) => pick(edge.id)}
            onPaneClick={() => pick("")}
            onNodeDragStart={(_, node) => {
              const zone = byId.get(node.id);
              drag.current = {
                start: data,
                id: node.id,
                inside:
                  zone?.kind === "zone" || zone?.kind === "cluster"
                    ? data.nodes
                        .filter((item) => item.id !== zone.id && item.kind !== "zone" && (zone.kind === "zone" || item.kind !== "cluster") && inside(sized(item), sized(zone)))
                        .map((item) => item.id)
                    : [],
              };
            }}
            onNodeDragStop={() => {
              const start = drag.current?.start;
              drag.current = null;
              if (start && start !== data) {
                setPast([...past.slice(-UNDO_STEPS), start]);
                setFuture([]);
              }
            }}
            onNodeDoubleClick={(_, node) => {
              const server = byId.get(node.id)?.server_id;
              if (!edit && server && known.get(server)?.name) void navigate(`/servers/${server}`);
            }}
            nodesConnectable={false}
            nodesDraggable={edit}
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            disableKeyboardA11y
            minZoom={0.15}
            maxZoom={2}
            fitView
            fitViewOptions={{ padding: "32px", maxZoom: 1 }}
            proOptions={{ hideAttribution: false }}
          >
            <Background variant={BackgroundVariant.Dots} gap={16} size={1.5} color="var(--color-canvas-dot)" bgColor="var(--color-canvas)" />
          </ReactFlow>
          {data.nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="pointer-events-auto">
                <Empty title={t("Sơ đồ đang trống", "Map is empty")}>
                  {edit && missing.length > 0 ? (
                    <>
                      <span>
                        {t(
                          `Bắt đầu từ ${missing.length} server của dự án, xếp sẵn theo dải mạng.`,
                          `Start with ${missing.length} project ${missing.length === 1 ? "server" : "servers"}, auto-grouped by prefix.`,
                        )}
                      </span>
                      <div className="cluster justify-center">
                        <Button variant="primary" disabled={syncing} onClick={() => void syncCloud("reset")}>
                          <Icon name="cloud" size={14} />
                          {t("Tự sinh từ Cloud & Network", "Auto-gen from Cloud & Network")}
                        </Button>
                        <Button onClick={autoPlace}>{t("Chỉ xếp server", "Servers only")}</Button>
                      </div>
                    </>
                  ) : (
                    edit && t("Kéo khối từ cột bên trái vào đây.", "Drag blocks from the left panel here.")
                  )}
                </Empty>
              </div>
            </div>
          )}
          {linkFrom && (
            <div className="toast !absolute !bottom-[72px]">
              <span>
                {t(
                  `Bấm vào khối cần nối tới từ ${titleOf(byId.get(linkFrom))}`,
                  `Click a block to connect from ${titleOf(byId.get(linkFrom))}`,
                )}
              </span>
              <button type="button" className="cursor-pointer underline" onClick={() => setLinkFrom("")}>
                {t("Hủy", "Cancel")}
              </button>
            </div>
          )}
          <Zoom />
        </div>
        {rightOpen && (
          <aside className="hide-mobile flex w-[256px] min-h-0 flex-none flex-col gap-3 overflow-y-auto border-l border-border px-4 py-3.5" aria-label={t("Thuộc tính", "Properties")}>
            <Properties
              key={selected}
              projectId={view.map.project_id}
              node={byId.get(selected)}
              edge={data.edges.find((edge) => edge.id === selected)}
              server={known.get(byId.get(selected)?.server_id ?? "")}
              edit={edit}
              title={titleOf}
              byId={byId}
              linking={!!linkFrom}
              onNode={(node) => commit(update(node))}
              onEdge={(edge) => commit({ ...data, edges: data.edges.map((item) => (item.id === edge.id ? edge : item)) })}
              onLink={() => setLinkFrom(selected)}
              onRemove={remove}
            />
          </aside>
        )}
      </div>
      {blocker.state === "blocked" && (
        <Dialog title={t("Sơ đồ có thay đổi chưa lưu", "Unsaved changes")} onClose={() => blocker.reset()}>
          <p className="text-muted">
            {t(
              "Bạn vừa chỉnh sửa sơ đồ này nhưng chưa lưu. Bạn muốn lưu trước khi rời trang hay bỏ các thay đổi?",
              "You have unsaved edits on this map. Would you like to save before leaving or discard them?",
            )}
          </p>
          <div className="cluster justify-end pt-1">
            <Button autoFocus onClick={() => blocker.reset()}>
              {t("Ở lại", "Stay")}
            </Button>
            <Button variant="danger" onClick={() => blocker.proceed()}>
              {t("Bỏ thay đổi", "Discard changes")}
            </Button>
            {edit && (
              <ActionButton
                variant="primary"
                disabled={!name.trim()}
                action={async () => {
                  await save();
                  blocker.proceed();
                }}
              >
                {t("Lưu & rời trang", "Save & leave")}
              </ActionButton>
            )}
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Zoom() {
  const t = useT();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="absolute bottom-4 left-4 z-10 flex rounded-lg border border-border bg-surface p-1">
      <IconButton label={t("Thu nhỏ", "Zoom out")} onClick={() => flow.zoomOut({ duration: 150 })}>
        −
      </IconButton>
      <Button variant="quiet" className="!w-14 !p-0 tabular-nums" title={t("Vừa màn hình", "Fit to view")} onClick={() => flow.fitView({ duration: 300, padding: 0.1, maxZoom: 1 })}>
        {Math.round(zoom * 100)}%
      </Button>
      <IconButton label={t("Phóng to", "Zoom in")} onClick={() => flow.zoomIn({ duration: 150 })}>
        +
      </IconButton>
    </div>
  );
}

function Block({ data: { node, server, edit, linking, onResize }, selected }: NodeProps<Node<BlockData>>) {
  const t = useT();
  const state = `${selected ? "is-active" : ""} ${linking ? "is-target" : ""}`;
  const resizer = (node.kind === "zone" || node.kind === "cluster" || node.kind === "note") && edit && selected && (
    <NodeResizer
      minWidth={node.kind === "cluster" ? 240 : 96}
      minHeight={node.kind === "cluster" ? 140 : 48}
      handleClassName="screen-only"
      lineClassName="screen-only"
      onResize={(_, box) => onResize({ ...node, x: snap(box.x), y: snap(box.y), width: snap(box.width), height: snap(box.height) }, false)}
      onResizeEnd={(_, box) => onResize({ ...node, x: snap(box.x), y: snap(box.y), width: snap(box.width), height: snap(box.height) }, true)}
    />
  );
  if (node.kind === "cluster") {
    const roleIcon = serverRoleIcon(node.label);
    return (
      <div className={`map-cluster !relative block size-full ${state}`}>
        {resizer}
        <div className="map-cluster__head">
          <Icon name={roleIcon === "server" ? "cluster" : roleIcon} size={15} className="text-accent" />
          <b className="truncate">{node.label}</b>
          {node.note && <span className="mono truncate text-[11.5px] text-muted">{node.note}</span>}
        </div>
      </div>
    );
  }
  if (node.kind === "zone") {
    return (
      <div className={`map-zone !relative block size-full ${state}`}>
        {resizer}
        <span className="absolute inset-x-3 top-2 truncate">
          <b>{node.label}</b>
          <br />
          <span className="mono !text-xs text-muted">{node.note}</span>
        </span>
      </div>
    );
  }
  if (node.kind === "note") {
    return (
      <div className={`map-node map-node--note !relative size-full overflow-hidden ${state}`}>
        {resizer}
        <span>{node.label}</span>
      </div>
    );
  }
  if (node.kind === "server") {
    const off = server?.status === "retired";
    return (
      <div className={`map-node !relative size-full ${state} ${off ? "opacity-60" : ""}`}>
        <Icon name={server?.role ? serverRoleIcon(server.role) : "server"} size={18} className="mt-0.5 self-start text-muted" />
        {server?.name ? (
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <b className="min-w-0 flex-1 truncate" title={server.name}>
                {server.name}
              </b>
              {server.status === "maintenance" && <span className="status status--warn"><i /></span>}
            </span>
            <span className="mono block !text-xs">{server.primary_ip}</span>
            <span className="block truncate text-muted">{off ? t("Ngừng dùng", "Retired") : server.role}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 !whitespace-normal text-muted">{t("Server thuộc dự án khác", "Server in another project")}</span>
        )}
      </div>
    );
  }
  return (
    <div className={`map-node !relative size-full ${state}`}>
      <Icon name={ICONS[node.kind]} size={18} />
      <span className="min-w-0">
        <b className="block truncate">{node.label}</b>
        {node.note && <span className="mono block truncate !text-xs text-muted">{node.note}</span>}
      </span>
    </div>
  );
}

const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Line({ id, data, selected }: EdgeProps<Edge<LineData>>) {
  if (!data) return null;
  const { edge, from, to, emphasized, delay } = data;
  const points = routeBetween(sized(from), sized(to));
  const path = toPath(points);
  const [x, y] = labelPoint(points);
  const active = selected || emphasized;
  const color = active ? "var(--color-accent)" : "var(--color-connector)";
  const marker = `arrow-${id}`;
  const proto = (edge.protocol ?? "").trim();
  const rawSource = (edge.source_port ?? "").trim();
  const rawTarget = (edge.target_port ?? "").trim();
  const rawNote = (edge.label ?? "").trim();
  const noteIsPort = !rawSource && !rawTarget && /^\d{1,5}(?:\/[a-z]+)?$/i.test(rawNote);
  const srcPort = rawSource ? (proto && !rawTarget ? `${rawSource}/${proto.toLowerCase()}` : rawSource) : "";
  const dstPort = rawTarget
    ? proto
      ? `${rawTarget}/${proto.toLowerCase()}`
      : rawTarget
    : noteIsPort
      ? proto && !rawNote.includes("/")
        ? `${rawNote}/${proto.toLowerCase()}`
        : rawNote
      : "";
  const midLabel = noteIsPort ? "" : rawNote || (!srcPort && !dstPort ? edgeText(edge) : "");
  const [sx, sy] = srcPort ? portPoint(points, "source") : [0, 0];
  const [tx, ty] = dstPort ? portPoint(points, "target") : [0, 0];
  const edgeStyle = edge.style ?? "solid";
  const strokeDasharray = edgeStyle === "dashed" ? "6 5" : edgeStyle === "dotted" ? "2 5" : undefined;
  const strokeWidth = edgeStyle === "bold" ? (active ? 3.2 : 2.6) : edgeStyle === "dotted" ? (active ? 2.4 : 1.8) : active ? 2 : 1.5;
  return (
    <>
      <defs>
        <marker id={marker} viewBox="0 0 8 9" refX="7.5" refY="4.5" markerWidth="8" markerHeight="9" orient="auto-start-reverse">
          <path d="M0 0L8 4.5L0 9Z" style={{ fill: color }} />
        </marker>
      </defs>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={16}
        markerEnd={`url(#${marker})`}
        markerStart={edge.both_ways ? `url(#${marker})` : undefined}
        style={{
          stroke: color,
          strokeWidth,
          strokeDasharray,
          strokeLinecap: edgeStyle === "dotted" ? "round" : undefined,
          fill: "none",
        }}
      />
      {/* Animated signal flow along every connection. */}
      {!still && (
        <>
          <path
            d={path}
            className={`map-flow screen-only ${active ? "is-active" : ""}`}
            style={{ animationDelay: `${-delay}s` }}
          />
          <circle
            r={active ? 3.4 : 2.6}
            className="screen-only"
            style={{ fill: "var(--color-accent)", opacity: active ? 1 : 0.85 }}
          >
            <animateMotion dur="2.4s" begin={`${-delay}s`} repeatCount="indefinite" path={path} />
          </circle>
          {edge.both_ways && (
            <circle
              r={active ? 3 : 2.4}
              className="screen-only"
              style={{ fill: "var(--color-accent)", opacity: active ? 0.85 : 0.65 }}
            >
              <animateMotion
                dur="2.4s"
                begin={`${-(delay + 1.2)}s`}
                repeatCount="indefinite"
                keyPoints="1;0"
                keyTimes="0;1"
                calcMode="linear"
                path={path}
              />
            </circle>
          )}
        </>
      )}
      {(srcPort || dstPort || midLabel) && (
        <EdgeLabelRenderer>
          {srcPort && (
            <span
              className={`map-port mono pointer-events-none ${active ? "is-active" : ""}`}
              style={{ transform: `translate(-50%, -50%) translate(${sx}px, ${sy}px)`, zIndex: 11 }}
            >
              :{srcPort}
            </span>
          )}
          {dstPort && (
            <span
              className={`map-port mono pointer-events-none ${active ? "is-active" : ""}`}
              style={{ transform: `translate(-50%, -50%) translate(${tx}px, ${ty}px)`, zIndex: 11 }}
            >
              :{dstPort}
            </span>
          )}
          {midLabel && (
            <span
              className={`map-label mono pointer-events-none ${active ? "is-active" : ""}`}
              style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, zIndex: 10 }}
            >
              {midLabel}
            </span>
          )}
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { block: Block };
const EDGE_TYPES = { line: Line };

/** Keeps typing local and records one undo step when the field is left. */
function Text({
  label,
  value,
  readOnly,
  mono,
  long,
  onSave,
  hint,
  placeholder,
  list,
}: {
  label: string;
  value: string;
  readOnly: boolean;
  mono?: boolean;
  long?: boolean;
  onSave: (value: string) => void;
  hint?: string;
  placeholder?: string;
  list?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const props = {
    className: `input ${mono ? "mono" : ""}`,
    value: text,
    readOnly,
    placeholder: readOnly ? undefined : placeholder,
    maxLength: 500,
    onBlur: () => text !== value && onSave(text),
  };
  return (
    <label className="form-field">
      <span className="text-muted">{label}</span>
      {long ? (
        <textarea {...props} className={`${props.className} h-28 min-h-[72px]`} onChange={(event) => setText(event.target.value)} />
      ) : (
        <input
          {...props}
          list={list}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        />
      )}
      {hint && !readOnly && <span className="text-muted">{hint}</span>}
    </label>
  );
}

const PROTOCOLS = ["TCP", "UDP", "HTTP", "HTTPS", "gRPC", "SSH", "TLS", "WS", "WSS", "SQL"];

function Properties(props: {
  projectId: string;
  node: MapNode | undefined;
  edge: MapEdge | undefined;
  server: MapServer | undefined;
  edit: boolean;
  linking: boolean;
  title: (node: MapNode | undefined) => string;
  byId: Map<string, MapNode>;
  onNode: (node: MapNode) => void;
  onEdge: (edge: MapEdge) => void;
  onLink: () => void;
  onRemove: () => void;
}) {
  const { lang, t } = useI18n();
  const kinds = nodeKinds(lang);
  const { projectId, node, edge, server, edit, title, byId, onNode, onEdge } = props;
  const projectVpcs = useQuery({
    queryKey: ["project-vpcs", projectId],
    queryFn: () => api<ProjectVpc[]>("GET", `/projects/${projectId}/vpcs`),
    enabled: !!projectId && node?.kind === "zone",
  });
  const projectPeerings = useQuery({
    queryKey: ["project-peerings", projectId],
    queryFn: () => api<ProjectPeering[]>("GET", `/projects/${projectId}/peerings`),
    enabled: !!projectId && node?.kind === "zone",
  });
  const prefixes = usePrefixes();
  const domains = useDomains();

  const zoneChoices = useMemo(() => {
    const list: { value: string; label: string; nodeLabel: string; nodeNote: string }[] = [];
    const knownVpcs = new Set<string>();
    for (const v of projectVpcs.data ?? []) {
      knownVpcs.add(v.name.trim().toLowerCase());
      const note = [v.cidr, v.provider, v.region].filter(Boolean).join(" · ");
      list.push({ value: `vpc:${v.id}`, label: `VPC: ${v.name}${v.cidr ? ` (${v.cidr})` : ""}`, nodeLabel: v.name, nodeNote: note });
      if (v.subnets) {
        const parts = v.subnets
          .split(/[|\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        parts.forEach((sub, idx) => {
          const [subName, subCidr] = sub.includes(":") ? sub.split(":").map((x) => x.trim()) : [sub, ""];
          list.push({
            value: `sub:${v.id}:${idx}`,
            label: `Subnet: ${sub} (${v.name})`,
            nodeLabel: subName || sub,
            nodeNote: [subCidr, v.name].filter(Boolean).join(" · "),
          });
        });
      }
    }
    for (const p of projectPeerings.data ?? []) {
      const cleanRemote = p.remote_vpc.replace(/\s*\([^)]*\)\s*/g, "").trim();
      if (!cleanRemote || knownVpcs.has(cleanRemote.toLowerCase())) continue;
      knownVpcs.add(cleanRemote.toLowerCase());
      list.push({
        value: `peer:${p.id}`,
        label: `Remote Peer: ${cleanRemote}${p.remote_cidr ? ` (${p.remote_cidr})` : ""}`,
        nodeLabel: cleanRemote,
        nodeNote: [p.remote_cidr, "Peering"].filter(Boolean).join(" · "),
      });
    }
    for (const p of (prefixes.data ?? []).filter((x) => x.project_id === projectId)) {
      list.push({
        value: `prefix:${p.id}`,
        label: `Prefix: ${p.note || p.cidr} (${p.cidr})`,
        nodeLabel: p.note || p.cidr,
        nodeNote: [p.cidr, p.vlan ? `VLAN ${p.vlan}` : ""].filter(Boolean).join(" · "),
      });
    }
    return list;
  }, [projectVpcs.data, projectPeerings.data, prefixes.data, projectId]);

  const projectDomains = useMemo(
    () => (domains.data ?? []).filter((d) => d.project_id === projectId && d.kind !== "license"),
    [domains.data, projectId],
  );
  if (!node && !edge) {
    return (
      <p className="text-muted">
        {edit
          ? t(
              "Bấm vào khối hoặc đường nối để sửa. Ctrl Z để hoàn tác, Delete để xóa, phím mũi tên để dịch.",
              "Click a block or connection to edit. Ctrl+Z to undo, Delete to remove, arrow keys to nudge.",
            )
          : t("Bấm vào khối để xem thông tin. Bấm đúp vào server để mở chi tiết.", "Click a block to inspect. Double-click a server to open its details.")}
      </p>
    );
  }
  return (
    <div className="swap flex flex-col gap-3">
      <div className="sticky -top-3.5 z-10 bg-surface pb-1">
        <h3>{node ? kinds[node.kind] : t("Đường nối", "Connection")}</h3>
        <h2 className="[overflow-wrap:anywhere]">
          {node?.kind === "note" ? t("Ghi chú", "Note") : node ? title(node) : `${title(byId.get(edge?.source ?? ""))} → ${title(byId.get(edge?.target ?? ""))}`}
        </h2>
      </div>
      {node?.kind === "server" &&
        (server?.name ? (
          <>
            {[
              ["IP", server.primary_ip, true],
              [t("Chức năng", "Role"), server.role, false],
              [t("Dự án", "Project"), server.project, false],
            ].map(([label, value, mono]) => (
              <div key={String(label)} className="field-row">
                <span>{label}</span>
                <span className={mono ? "mono" : ""}>{value || "–"}</span>
              </div>
            ))}
            <p className="text-muted">{t("Lấy từ hồ sơ server, tự cập nhật khi hồ sơ đổi.", "Synced from the server record; updates automatically.")}</p>
            <Link className="btn" to={`/servers/${server.id}`}>
              {t("Mở chi tiết", "Open details")}
            </Link>
          </>
        ) : (
          <p className="text-muted">{t("Bạn không có quyền xem server này.", "You do not have permission to view this server.")}</p>
        ))}
      {node && node.kind !== "server" && (
        <>
          {node.kind === "zone" && edit && (
            <div className="form-field">
              <label>{t("Chọn từ VPC / Subnet / Dải mạng", "Pick from VPC / Subnet / Prefix")}</label>
              {zoneChoices.length > 0 ? (
                <Dropdown
                  value=""
                  options={[
                    { value: "", label: t("Chọn VPC hoặc Subnet…", "Select VPC or Subnet…") },
                    ...zoneChoices.map((c) => ({ value: c.value, label: c.label })),
                  ]}
                  onChange={(val) => {
                    const hit = zoneChoices.find((c) => c.value === val);
                    if (hit) onNode({ ...node, label: hit.nodeLabel, note: hit.nodeNote });
                  }}
                />
              ) : (
                <span className="text-[11.5px] text-muted">
                  <Link className="link" to={`/projects/${projectId}?tab=network`}>
                    {t("Khai báo VPC / Subnet trong Mạng & Cloud của dự án", "Configure VPC / Subnets in project Cloud & Network")}
                  </Link>
                </span>
              )}
            </div>
          )}
          {node.kind === "domain" && edit && (
            <div className="form-field">
              <label>{t("Chọn từ Domain dự án", "Pick from project Domains")}</label>
              {projectDomains.length > 0 ? (
                <Dropdown
                  value=""
                  options={[
                    { value: "", label: t("Chọn tên miền đã khai báo…", "Select declared domain…") },
                    ...projectDomains.map((d) => ({ value: d.id, label: `${d.name}${d.target ? ` (${d.target})` : ""}` })),
                  ]}
                  onChange={(val) => {
                    const hit = projectDomains.find((d) => d.id === val);
                    if (hit) {
                      onNode({
                        ...node,
                        label: hit.name,
                        note: [hit.target, hit.provider].filter(Boolean).join(" · "),
                      });
                    }
                  }}
                />
              ) : (
                <span className="text-[11.5px] text-muted">
                  <Link className="link" to={`/projects/${projectId}`}>
                    {t("Khai báo Domain trong tổng quan dự án", "Add domains in project overview")}
                  </Link>
                </span>
              )}
            </div>
          )}
          <Text
            label={node.kind === "note" ? t("Nội dung", "Content") : t("Tên", "Name")}
            long={node.kind === "note"}
            value={node.label}
            readOnly={!edit}
            onSave={(label) => onNode({ ...node, label })}
          />
          {node.kind !== "note" && (
            <Text
              label={
                node.kind === "zone"
                  ? t("Dải IP, VLAN", "CIDR, VLAN")
                  : node.kind === "cluster"
                    ? t("Phiên bản / ghi chú cụm (vd: K8s v1.31)", "Version / cluster note (e.g. K8s v1.31)")
                    : node.kind === "internet"
                      ? t("Nhà mạng, IP public", "ISP, public IP")
                      : t("IP quản trị", "Management IP")
              }
              mono
              value={node.note}
              readOnly={!edit}
              onSave={(note) => onNode({ ...node, note })}
            />
          )}
        </>
      )}
      {edge && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Text
              label={t("Port ra", "Source port")}
              mono
              placeholder={t("vd: 443", "e.g. 443")}
              value={edge.source_port ?? ""}
              readOnly={!edit}
              onSave={(source_port) => onEdge({ ...edge, source_port })}
            />
            <Text
              label={t("Port đến", "Target port")}
              mono
              placeholder={t("vd: 8080", "e.g. 8080")}
              value={edge.target_port ?? ""}
              readOnly={!edit}
              onSave={(target_port) => onEdge({ ...edge, target_port })}
            />
          </div>
          <Text
            label={t("Giao thức (tùy chọn)", "Protocol (optional)")}
            mono
            placeholder="TCP, HTTPS, gRPC…"
            list="map-edge-protocols"
            value={edge.protocol ?? ""}
            readOnly={!edit}
            onSave={(protocol) => onEdge({ ...edge, protocol })}
          />
          <datalist id="map-edge-protocols">
            {PROTOCOLS.map((protocol) => (
              <option key={protocol} value={protocol} />
            ))}
          </datalist>
          <Text
            label={t("Ghi chú (tùy chọn)", "Label (optional)")}
            placeholder={t("vd: reverse proxy", "e.g. reverse proxy")}
            value={edge.label}
            readOnly={!edit}
            onSave={(label) => onEdge({ ...edge, label })}
          />
          <div className="form-field">
            <div className="flex items-center gap-1.5">
              <label>{t("Kiểu đường nối", "Line style")}</label>
              <span
                className="inline-flex cursor-help items-center text-muted hover:text-text"
                title={t(
                  "• Nét liền: Luồng chính / Đồng bộ (HTTP, API, DB)\n• Gạch đứt: Bất đồng bộ / Dự phòng / Replication\n• Chấm chấm: Giám sát / Log / DNS / Phụ thuộc nhẹ\n• Nét đậm: Luồng băng thông cao / Trục chính",
                  "• Solid: Primary / Sync traffic (HTTP, API, DB)\n• Dashed: Async / Failover / Replication\n• Dotted: Monitoring / Logs / DNS / Soft link\n• Bold: High-bandwidth / Backbone link",
                )}
              >
                <Icon name="info" size={13} />
              </span>
            </div>
            <Dropdown
              disabled={!edit}
              value={edge.style ?? "solid"}
              options={[
                { value: "solid", label: t("Nét liền", "Solid") },
                { value: "dashed", label: t("Gạch đứt", "Dashed") },
                { value: "dotted", label: t("Chấm chấm", "Dotted") },
                { value: "bold", label: t("Nét đậm", "Bold") },
              ]}
              onChange={(next) => onEdge({ ...edge, style: next })}
            />
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="checkbox"
              disabled={!edit}
              checked={edge.both_ways}
              onChange={() => onEdge({ ...edge, both_ways: !edge.both_ways })}
            />
            {t("Hai chiều", "Bidirectional")}
          </label>
          {edit && (
            <Button
              onClick={() =>
                onEdge({
                  ...edge,
                  source: edge.target,
                  target: edge.source,
                  source_port: edge.target_port ?? "",
                  target_port: edge.source_port ?? "",
                })
              }
            >
              {t("Đảo chiều", "Reverse direction")}
            </Button>
          )}
        </>
      )}
      {edit && (
        <div className="flex items-center gap-2 border-t border-border pt-3">
          {node && node.kind !== "note" && (
            <Button
              className="!h-8 !w-8 !px-0"
              aria-label={t("Nối tới khối khác", "Connect to block")}
              title={t("Nối tới khối khác", "Connect to block")}
              disabled={props.linking}
              onClick={props.onLink}
            >
              <Icon name="link" size={15} />
            </Button>
          )}
          <Button
            variant="danger"
            className="!h-8 !w-8 !px-0"
            aria-label={t("Xóa khỏi sơ đồ", "Remove from map")}
            title={t("Xóa khỏi sơ đồ", "Remove from map")}
            onClick={props.onRemove}
          >
            <Icon name="trash" size={15} />
          </Button>
        </div>
      )}
    </div>
  );
}

function Versions({ map, onOpen }: { map: string; onOpen: (data: MapData, version: number) => void }) {
  const versions = useQuery({ queryKey: ["map-versions", map], queryFn: () => api<MapVersion[]>("GET", `/maps/${map}/versions`) });
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="max-h-80 overflow-auto">
      <ErrorMessage error={error ?? versions.error} />
      {versions.data?.map((version) => (
        <button
          key={version.version}
          type="button"
          className="list-item"
          onClick={() =>
            api<MapView>("GET", `/maps/${map}?version=${version.version}`).then((old) => onOpen(old.data, version.version), setError)
          }
        >
          <b className="w-6">{version.version}</b>
          <span className="min-w-0 flex-1 truncate">{version.saved_by}</span>
          <span className="text-muted">{ago(version.saved_at)}</span>
        </button>
      ))}
    </div>
  );
}
