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
import { usePrefixes, useProjects, useServers } from "../api/queries";
import type { MapData, MapEdge, MapNode, MapServer, MapVersion, MapView, NodeKind } from "../api/types";
import { Icon, type IconName } from "../components/Icon";
import { Picker } from "../components/Picker";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, ErrorMessage, IconButton, Loaded, Popover } from "../components/ui";
import { ago } from "../lib/format";
import { exportMap } from "../lib/image";
import { NODE_KINDS } from "../lib/labels";
import { arrange, bounds, freeSpot, inside, labelPoint, newId, newNode, routeBetween, sized, snap, toPath } from "../lib/map";
import { useMe } from "../me";

const ICONS: Record<NodeKind, IconName> = {
  server: "server",
  internet: "globe",
  firewall: "shield",
  load_balancer: "balance",
  vpn: "lock",
  zone: "zone",
  note: "note",
};
const BLOCKS: NodeKind[] = ["internet", "firewall", "load_balancer", "vpn", "zone", "note"];
const UNDO_STEPS = 60;

type BlockData = { node: MapNode; server: MapServer | undefined; edit: boolean; linking: boolean; onResize: (node: MapNode, done: boolean) => void };
type LineData = { edge: MapEdge; from: MapNode; to: MapNode; lively: boolean };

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
  const { can } = useMe();
  const navigate = useNavigate();
  const client = useQueryClient();
  const flow = useReactFlow();
  const canvas = useRef<HTMLDivElement>(null);
  const servers = useServers();
  const prefixes = usePrefixes();
  const project = useProjects().data?.find((item) => item.id === view.map.project_id);
  const mayEdit = can("maps.edit");

  const [data, setData] = useState(view.data);
  const [saved, setSaved] = useState({ data: view.data, version: view.map.version, name: view.map.name, at: view.map.updated_at });
  const [name, setName] = useState(view.map.name);
  const [past, setPast] = useState<MapData[]>([]);
  const [future, setFuture] = useState<MapData[]>([]);
  const [reading, setReading] = useState(!mayEdit);
  const [selected, setSelected] = useState("");
  const [linkFrom, setLinkFrom] = useState("");
  const [history, setHistory] = useState(false);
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
    !node ? "" : node.server_id ? (known.get(node.server_id)?.name ?? "Server khác") : node.label || NODE_KINDS[node.kind];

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
      zIndex: node.kind === "zone" ? 0 : 2,
      selected: node.id === selected,
      draggable: edit && !linkFrom,
      ariaLabel: `${NODE_KINDS[node.kind]} ${titleOf(node)}`,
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
  const edges: Edge<LineData>[] = data.edges.flatMap((edge) => {
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (!from || !to) return [];
    const touched = selected === edge.id || selected === edge.source || selected === edge.target;
    return [
      {
        id: edge.id,
        type: "line",
        source: edge.source,
        target: edge.target,
        zIndex: 1,
        selected: edge.id === selected,
        ariaLabel: `Từ ${titleOf(from)} đến ${titleOf(to)}${edge.label && `, ${edge.label}`}`,
        data: { edge, from, to, lively: !edit || touched },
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
      label: kind === "server" ? "" : kind === "note" ? "Ghi chú mới" : kind === "zone" ? "Vùng mới" : NODE_KINDS[kind],
    });
    commit({ ...data, nodes: kind === "zone" ? [node, ...data.nodes] : [...data.nodes, node] });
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
      if (data.edges.some((edge) => edge.source === linkFrom && edge.target === id)) {
        toast("Hai khối này đã nối rồi");
        setLinkFrom("");
        return;
      }
      const edge: MapEdge = { id: newId(), source: linkFrom, target: id, label: "", both_ways: false };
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
      toast(`Đã lưu phiên bản ${next.map.version}`);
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
  const autoPlace = () => {
    commit(arrange(data, missing, prefixes.data ?? []));
    setTimeout(() => void flow.fitView({ duration: 400, padding: 0.1, maxZoom: 1 }), 50);
  };
  const exportAs = (format: "png" | "pdf") => async () => {
    const viewport = canvas.current?.querySelector<HTMLElement>(".react-flow__viewport");
    if (!viewport || !data.nodes.length) return;
    await exportMap(viewport, bounds(data.nodes), `${project?.name ?? "Sơ đồ"} - ${name}`, format);
    toast(`Đã xuất ${format.toUpperCase()}`);
  };

  return (
    <section className="panel flex min-h-[640px] min-w-0 flex-[1_1_0] flex-col overflow-hidden" onKeyDown={onKeyDown}>
      <header className="cluster relative border-b border-border px-4 py-2">
        <h1 className="!text-sm">Server map</h1>
        <Link to={`/projects/${view.map.project_id}`} className="font-semibold hover:text-accent">
          {project?.name}
        </Link>
        {edit ? (
          <input className="input !h-[30px] !w-44" aria-label="Tên sơ đồ" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        ) : (
          <span>{name}</span>
        )}
        <span className="text-muted" role="status">
          {dirty ? "Có thay đổi chưa lưu" : `Phiên bản ${saved.version}, lưu ${ago(saved.at)}`}
        </span>
        <div className="flex-1" />
        {mayEdit && (
          <Button active={reading} onClick={() => (setReading(!reading), setLinkFrom(""))}>
            Chỉ xem
          </Button>
        )}
        {edit && (
          <>
            <IconButton label="Hoàn tác (Ctrl Z)" disabled={!past.length} onClick={undo}>
              <Icon name="undo" />
            </IconButton>
            <IconButton label="Làm lại (Ctrl Y)" disabled={!future.length} onClick={redo}>
              <Icon name="redo" />
            </IconButton>
          </>
        )}
        <Button aria-expanded={history} onClick={() => setHistory(!history)}>
          Lịch sử
        </Button>
        <ActionButton disabled={!data.nodes.length} action={exportAs("png")}>
          Xuất PNG
        </ActionButton>
        <ActionButton disabled={!data.nodes.length} action={exportAs("pdf")}>
          Xuất PDF
        </ActionButton>
        {edit && (
          <ActionButton variant="primary" disabled={!dirty || !name.trim()} action={save}>
            Lưu
          </ActionButton>
        )}
        <Popover label="Các phiên bản" open={history} onClose={() => setHistory(false)} className="top-[46px] right-4 w-[330px]">
          <Versions
            map={view.map.id}
            onOpen={(old, version) => {
              commit(old);
              setSelected("");
              setHistory(false);
              toast(`Đã mở lại phiên bản ${version}.${edit ? " Bấm Lưu để giữ." : ""}`);
            }}
          />
        </Popover>
      </header>
      {!!error && (
        <div className="border-b border-border p-3">
          <ErrorMessage error={error} />
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {edit && (
          <aside className="hide-mobile flex w-[200px] flex-none flex-col gap-0.5 overflow-auto border-r border-border px-3 py-3.5" aria-label="Khối để kéo vào sơ đồ">
            <h3 className="px-2 pb-1.5">Server của dự án</h3>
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
                  <span className="min-w-0 flex-1 truncate">{server.name}</span>
                  {!on && <span className="text-xs text-accent">Chưa đặt</span>}
                </button>
              );
            })}
            {servers.isSuccess && !own.length && <p className="px-2 text-muted">Dự án chưa có server.</p>}
            {missing.length > 1 && (
              <Button small className="mx-2 mt-1.5" onClick={autoPlace}>
                Tự xếp {missing.length} server
              </Button>
            )}
            <h3 className="px-2 pt-4 pb-1.5">Khối khác</h3>
            {BLOCKS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="map-item"
                draggable
                onDragStart={(event) => event.dataTransfer.setData("application/infraplot", `${kind}:`)}
                onClick={() => place(kind, null)}
              >
                <Icon name={ICONS[kind]} size={16} />
                {NODE_KINDS[kind]}
              </button>
            ))}
            <div className="px-2 pt-4">
              <Picker
                label="Server dự án khác"
                name="other"
                value=""
                onChange={(id) => id && place("server", id)}
                options={(servers.data ?? [])
                  .filter((server) => server.project_id !== view.map.project_id && !placed.has(server.id))
                  .map((server) => ({ id: server.id, name: server.name, detail: server.project }))}
              />
            </div>
            <p className="px-2 pt-3.5 text-muted">Kéo vào vùng vẽ, hoặc bấm để thêm.</p>
          </aside>
        )}
        <div
          ref={canvas}
          className={`map-canvas relative !overflow-hidden ${linkFrom ? "is-linking" : ""}`}
          aria-label="Vùng vẽ"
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
                  zone?.kind === "zone"
                    ? data.nodes.filter((item) => item.id !== zone.id && inside(sized(item), sized(zone))).map((item) => item.id)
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
                <Empty title="Sơ đồ đang trống">
                  {edit && missing.length > 0 ? (
                    <>
                      <span>Bắt đầu từ {missing.length} server của dự án, xếp sẵn theo dải mạng.</span>
                      <Button variant="primary" onClick={autoPlace}>
                        Tự xếp server
                      </Button>
                    </>
                  ) : (
                    edit && "Kéo khối từ cột bên trái vào đây."
                  )}
                </Empty>
              </div>
            </div>
          )}
          {linkFrom && (
            <div className="toast !absolute !bottom-[72px]">
              <span>Bấm vào khối cần nối tới từ {titleOf(byId.get(linkFrom))}</span>
              <button type="button" className="cursor-pointer underline" onClick={() => setLinkFrom("")}>
                Hủy
              </button>
            </div>
          )}
          <Zoom />
        </div>
        <aside className="hide-mobile flex w-[248px] flex-none flex-col gap-3 overflow-auto border-l border-border px-4 py-3.5" aria-label="Thuộc tính">
          <Properties
            key={selected}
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
      </div>
      {blocker.state === "blocked" && (
        <div role="alertdialog" aria-label="Chưa lưu" className="notice !rounded-none !border-x-0 !border-b-0">
          <span className="flex-1">Sơ đồ có thay đổi chưa lưu. Rời trang sẽ mất các thay đổi này.</span>
          <Button autoFocus onClick={() => blocker.reset()}>
            Ở lại
          </Button>
          <Button variant="danger" onClick={() => blocker.proceed()}>
            Bỏ thay đổi
          </Button>
        </div>
      )}
    </section>
  );
}

function Zoom() {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="absolute bottom-4 left-4 z-10 flex rounded-lg border border-border bg-surface p-1">
      <IconButton label="Thu nhỏ" onClick={() => flow.zoomOut({ duration: 150 })}>
        −
      </IconButton>
      <Button variant="quiet" className="!w-14 !p-0 tabular-nums" title="Vừa màn hình" onClick={() => flow.fitView({ duration: 300, padding: 0.1, maxZoom: 1 })}>
        {Math.round(zoom * 100)}%
      </Button>
      <IconButton label="Phóng to" onClick={() => flow.zoomIn({ duration: 150 })}>
        +
      </IconButton>
    </div>
  );
}

function Block({ data: { node, server, edit, linking, onResize }, selected }: NodeProps<Node<BlockData>>) {
  const state = `${selected ? "is-active" : ""} ${linking ? "is-target" : ""}`;
  const resizer = (node.kind === "zone" || node.kind === "note") && edit && selected && (
    <NodeResizer
      minWidth={96}
      minHeight={48}
      handleClassName="screen-only"
      lineClassName="screen-only"
      onResize={(_, box) => onResize({ ...node, x: snap(box.x), y: snap(box.y), width: snap(box.width), height: snap(box.height) }, false)}
      onResizeEnd={(_, box) => onResize({ ...node, x: snap(box.x), y: snap(box.y), width: snap(box.width), height: snap(box.height) }, true)}
    />
  );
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
        {server?.name ? (
          <span className="w-full">
            <span className="flex items-center gap-1.5">
              <b className="min-w-0 flex-1 truncate" title={server.name}>
                {server.name}
              </b>
              {server.status === "maintenance" && <span className="status status--warn"><i /></span>}
            </span>
            <span className="mono block !text-xs">{server.primary_ip}</span>
            <span className="block truncate text-muted">{off ? "Ngừng dùng" : server.role}</span>
          </span>
        ) : (
          <span className="!whitespace-normal text-muted">Server thuộc dự án khác</span>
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
  const { edge, from, to, lively } = data;
  const points = routeBetween(sized(from), sized(to));
  const path = toPath(points);
  const [x, y] = labelPoint(points);
  const color = selected ? "var(--color-accent)" : "var(--color-connector)";
  const marker = `arrow-${id}`;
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
        style={{ stroke: color, strokeWidth: 1.5, fill: "none" }}
      />
      {/* A dot shows which way the connection goes. */}
      {lively && !still && (
        <circle r="3" className="screen-only" style={{ fill: "var(--color-accent)" }}>
          <animateMotion dur="2.4s" repeatCount="indefinite" path={path} />
        </circle>
      )}
      {edge.label && (
        <EdgeLabelRenderer>
          <span
            className={`map-label mono pointer-events-none ${selected ? "is-active" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, zIndex: 3 }}
          >
            {edge.label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { block: Block };
const EDGE_TYPES = { line: Line };

/** Keeps typing local and records one undo step when the field is left. */
function Text({ label, value, readOnly, mono, long, onSave, hint }: { label: string; value: string; readOnly: boolean; mono?: boolean; long?: boolean; onSave: (value: string) => void; hint?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const props = {
    className: `input ${mono ? "mono" : ""}`,
    value: text,
    readOnly,
    maxLength: 500,
    onBlur: () => text !== value && onSave(text),
  };
  return (
    <label className="form-field">
      <span className="text-muted">{label}</span>
      {long ? (
        <textarea {...props} className={`${props.className} !h-28`} onChange={(event) => setText(event.target.value)} />
      ) : (
        <input
          {...props}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        />
      )}
      {hint && !readOnly && <span className="text-muted">{hint}</span>}
    </label>
  );
}

function Properties(props: {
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
  const { node, edge, server, edit, title, byId, onNode, onEdge } = props;
  if (!node && !edge) {
    return (
      <p className="text-muted">
        {edit ? "Bấm vào khối hoặc đường nối để sửa. Ctrl Z để hoàn tác, Delete để xóa, phím mũi tên để dịch." : "Bấm vào khối để xem thông tin. Bấm đúp vào server để mở chi tiết."}
      </p>
    );
  }
  return (
    <div className="swap flex flex-col gap-3">
      <div>
        <h3>{node ? NODE_KINDS[node.kind] : "Đường nối"}</h3>
        <h2 className="[overflow-wrap:anywhere]">
          {node?.kind === "note" ? "Ghi chú" : node ? title(node) : `${title(byId.get(edge?.source ?? ""))} → ${title(byId.get(edge?.target ?? ""))}`}
        </h2>
      </div>
      {node?.kind === "server" &&
        (server?.name ? (
          <>
            {[
              ["IP", server.primary_ip, true],
              ["Chức năng", server.role, false],
              ["Dự án", server.project, false],
            ].map(([label, value, mono]) => (
              <div key={String(label)} className="field-row">
                <span>{label}</span>
                <span className={mono ? "mono" : ""}>{value || "–"}</span>
              </div>
            ))}
            <p className="text-muted">Lấy từ hồ sơ server, tự cập nhật khi hồ sơ đổi.</p>
            <Link className="btn" to={`/servers/${server.id}`}>
              Mở chi tiết
            </Link>
          </>
        ) : (
          <p className="text-muted">Bạn không có quyền xem server này.</p>
        ))}
      {node && node.kind !== "server" && (
        <>
          <Text
            label={node.kind === "note" ? "Nội dung" : "Tên"}
            long={node.kind === "note"}
            value={node.label}
            readOnly={!edit}
            onSave={(label) => onNode({ ...node, label })}
          />
          {node.kind !== "note" && (
            <Text
              label={node.kind === "zone" ? "Dải IP, VLAN" : node.kind === "internet" ? "Nhà mạng, IP public" : "IP quản trị"}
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
          <Text label="Giao thức, port" mono value={edge.label} readOnly={!edit} hint="vd: HTTPS 443" onSave={(label) => onEdge({ ...edge, label })} />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="checkbox"
              disabled={!edit}
              checked={edge.both_ways}
              onChange={() => onEdge({ ...edge, both_ways: !edge.both_ways })}
            />
            Hai chiều
          </label>
          {edit && (
            <Button onClick={() => onEdge({ ...edge, source: edge.target, target: edge.source })}>Đảo chiều</Button>
          )}
        </>
      )}
      {edit && (
        <div className="cluster border-t border-border pt-3">
          {node && node.kind !== "note" && (
            <Button disabled={props.linking} onClick={props.onLink}>
              Nối tới khối khác
            </Button>
          )}
          <Button variant="danger" onClick={props.onRemove}>
            Xóa khỏi sơ đồ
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
