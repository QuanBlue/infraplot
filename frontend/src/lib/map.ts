import type { MapData, MapNode, NodeKind, Prefix, ServerRow } from "../api/types";
import { contains } from "./ip";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Point = [number, number];

export const GRID = 8;
export const snap = (value: number) => Math.round(value / GRID) * GRID;

const SIZES: Record<NodeKind, [number, number]> = {
  server: [152, 84],
  internet: [128, 64],
  firewall: [128, 64],
  load_balancer: [152, 64],
  vpn: [128, 64],
  zone: [184, 192],
  note: [224, 72],
};

export function sized(node: MapNode): Box {
  const [width, height] = SIZES[node.kind];
  return { x: node.x, y: node.y, width: node.width ?? width, height: node.height ?? height };
}

export function bounds(nodes: MapNode[]): Box {
  const boxes = nodes.map(sized);
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

export const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** The closest place to a point where a new block covers no other block. Zones may hold blocks. */
export function freeSpot(size: Box, near: { x: number; y: number }, nodes: MapNode[]) {
  const gap = 16;
  const taken = nodes.filter((node) => node.kind !== "zone").map(sized);
  const step = 40;
  let best = { x: snap(near.x - size.width / 2), y: snap(near.y - size.height / 2) };
  let distance = Number.POSITIVE_INFINITY;
  for (let row = -20; row <= 20; row++) {
    for (let column = -20; column <= 20; column++) {
      const far = Math.hypot(row, column);
      const [x, y] = [snap(near.x - size.width / 2 + column * step), snap(near.y - size.height / 2 + row * step)];
      const clear = taken.every(
        (box) => x >= box.x + box.width + gap || y >= box.y + box.height + gap || x + size.width + gap <= box.x || y + size.height + gap <= box.y,
      );
      if (clear && far < distance) {
        distance = far;
        best = { x, y };
      }
    }
  }
  return best;
}

/** A line with right angles between two boxes, leaving from the sides that face each other. */
export function routeBetween(a: Box, b: Box): Point[] {
  const gap = 24;
  const [ax, ay] = [a.x + a.width / 2, a.y + a.height / 2];
  const [bx, by] = [b.x + b.width / 2, b.y + b.height / 2];
  const across = (from: number, to: number): Point[] => {
    const middle = (from + to) / 2;
    return [[from, ay], [middle, ay], [middle, by], [to, by]];
  };
  const down = (from: number, to: number): Point[] => {
    const middle = (from + to) / 2;
    return [[ax, from], [ax, middle], [bx, middle], [bx, to]];
  };
  if (b.x >= a.x + a.width + gap) return across(a.x + a.width, b.x);
  if (a.x >= b.x + b.width + gap) return across(a.x, b.x + b.width);
  if (b.y >= a.y + a.height + gap) return down(a.y + a.height, b.y);
  if (a.y >= b.y + b.height + gap) return down(a.y, b.y + b.height);
  return [[ax, ay], [bx, by]];
}

export const toPath = (points: Point[]) => `M${points.map((point) => point.join(" ")).join("L")}`;

/** The middle of the longest straight part, where a label fits best. */
export function labelPoint(points: Point[]): Point {
  let best = -1;
  let at: Point = points[0] ?? [0, 0];
  points.forEach((point, index) => {
    const from = points[index - 1];
    if (!from) return;
    const length = Math.abs(point[0] - from[0]) + Math.abs(point[1] - from[1]);
    if (length > best) {
      best = length;
      at = [(point[0] + from[0]) / 2, (point[1] + from[1]) / 2];
    }
  });
  return at;
}

let counter = 0;
export const newId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export const newNode = (kind: NodeKind, x: number, y: number, part: Partial<MapNode> = {}): MapNode => ({
  id: newId(),
  kind,
  server_id: null,
  label: "",
  note: "",
  x: snap(x),
  y: snap(y),
  width: null,
  height: null,
  ...part,
});

/** Places servers that are not on the map yet, one zone per address range. */
export function arrange(data: MapData, servers: ServerRow[], prefixes: Prefix[]): MapData {
  const placed = new Set(data.nodes.map((node) => node.server_id));
  const groups = new Map<string, { prefix: Prefix | undefined; servers: ServerRow[] }>();
  for (const server of servers.filter((item) => !placed.has(item.id))) {
    const prefix = prefixes.find((item) => server.primary_ip && contains(item.cidr, server.primary_ip));
    const key = prefix?.cidr ?? "";
    const group = groups.get(key) ?? { prefix, servers: [] };
    group.servers.push(server);
    groups.set(key, group);
  }
  const start = data.nodes.length ? bounds(data.nodes) : { x: 0, y: 0, width: -96, height: 0 };
  let x = start.x + start.width + 96;
  const nodes = [...data.nodes];
  for (const [cidr, group] of [...groups].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }))) {
    const columns = Math.ceil(group.servers.length / 6);
    const rows = Math.min(group.servers.length, 6);
    const width = columns * 168 + 16;
    if (cidr) {
      nodes.push(
        newNode("zone", x, start.y, {
          label: group.prefix?.note || cidr,
          note: [cidr, group.prefix?.vlan && `VLAN ${group.prefix.vlan}`].filter(Boolean).join(" · "),
          width,
          height: 64 + rows * 104,
        }),
      );
    }
    group.servers.forEach((server, index) => {
      nodes.push(
        newNode("server", x + 16 + Math.floor(index / 6) * 168, start.y + 56 + (index % 6) * 104, { server_id: server.id }),
      );
    });
    x += width + 96;
  }
  return { ...data, nodes };
}
