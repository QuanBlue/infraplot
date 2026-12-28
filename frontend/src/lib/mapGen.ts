import type {
  DomainRow,
  Environment,
  FirewallRow,
  MapData,
  MapEdge,
  MapNode,
  Prefix,
  ProjectPeering,
  ProjectSecurityGroup,
  ProjectVpc,
  ServerRow,
} from "../api/types";
import { contains } from "./ip";
import { bounds, newId, newNode, snap } from "./map";

export interface ProjectDependency {
  server_id: string;
  depends_on_id: string;
  note: string;
}

export interface GenerateMapInput {
  existing: MapData;
  mode: "merge" | "reset";
  environment?: Environment | "";
  servers: ServerRow[];
  vpcs: ProjectVpc[];
  peerings: ProjectPeering[];
  securityGroups: ProjectSecurityGroup[];
  firewallRules: FirewallRow[];
  domains: DomainRow[];
  prefixes: Prefix[];
  dependencies: ProjectDependency[];
}

export interface GenerateMapStats {
  data: MapData;
  addedNodes: number;
  addedEdges: number;
}

const norm = (s: string) => s.replace(/\s*\([^)]*\)\s*/g, "").trim().toLowerCase();

/** Classifies a server role into left-to-right architecture tier inside a VPC. */
function roleTier(role: string): 0 | 1 | 2 {
  const r = role.toLowerCase();
  if (/haproxy|nginx|lb|load\s*balanc|proxy|gateway|ingress|web|frontend|edge|dmz|waf|cdn/.test(r)) return 0;
  if (/db|database|sql|postgres|mysql|mongo|mariadb|oracle|redis|cache|memcache|kafka|rabbit|queue|mq|storage|minio|s3|nas|san|ceph|backup|monitor|log|elastic/.test(r)) {
    return 2;
  }
  return 1;
}

function isClusterRole(role: string): boolean {
  return /k8s|kube|cluster|master|worker|control.?plane|swarm|nomad/i.test(role);
}

function serverGroupName(server: ServerRow): string {
  if (server.server_group_name?.trim()) return server.server_group_name.trim();
  if (isClusterRole(server.role)) return "Kubernetes";
  return server.role.trim() || "Servers";
}

function peeringLabel(kind: ProjectPeering["kind"]): string {
  switch (kind) {
    case "vpn":
      return "VPN";
    case "transit_gw":
      return "Transit GW";
    case "direct_connect":
      return "Direct Connect";
    default:
      return "Peering";
  }
}

/**
 * Generates or incrementally syncs a Left → Right Server Map from a project's
 * Cloud & Network configuration (VPCs, Peerings, Security Groups, Firewall/NAT,
 * Domains, Servers, and Server Dependencies).
 */
export function generateCloudMap(input: GenerateMapInput): GenerateMapStats {
  const activeServers = input.servers.filter(
    (s) => s.status !== "retired" && (!input.environment || s.environment === input.environment),
  );
  const projectDomains = input.domains.filter((d) => d.kind !== "license");
  const activePeerings = input.peerings.filter((p) => p.status !== "inactive");
  const activeFw = input.firewallRules.filter((f) => f.status !== "closed" && f.action === "allow");

  const baseNodes: MapNode[] = input.mode === "reset" ? [] : [...input.existing.nodes];
  const baseEdges: MapEdge[] = input.mode === "reset" ? [] : [...input.existing.edges];
  const initialNodes = baseNodes.length;
  const initialEdges = baseEdges.length;

  // Lookup existing nodes so merge mode preserves manual positions
  const findNodeByKind = (kind: MapNode["kind"], label?: string) =>
    baseNodes.find((n) => n.kind === kind && (!label || norm(n.label) === norm(label)));
  const serverNodeById = new Map<string, MapNode>();
  const zoneByKey = new Map<string, MapNode>();
  const domainNodeById = new Map<string, MapNode>();
  const serverToClusterId = new Map<string, string>();

  for (const n of baseNodes) {
    if (n.kind === "server" && n.server_id) serverNodeById.set(n.server_id, n);
    if (n.kind === "zone") zoneByKey.set(norm(n.label), n);
    if (n.kind === "domain") {
      const match = projectDomains.find((d) => norm(d.name) === norm(n.label));
      if (match) domainNodeById.set(match.id, n);
    }
  }

  // Decide starting X/Y cursor
  const existingBounds = baseNodes.length ? bounds(baseNodes) : null;
  const originX = existingBounds && input.mode === "merge" ? snap(existingBounds.x + existingBounds.width + 120) : 40;
  const originY = existingBounds && input.mode === "merge" ? snap(existingBounds.y) : 40;

  // --- 1. External Entry Column (Internet -> Domain -> Cloudflare -> Firewall) ---
  const hasCloudflare = projectDomains.some((d) => /cloudflare/i.test(d.provider));
  const hasPublicSgInbound = input.securityGroups.some((sg) =>
    (sg.rules ?? []).some((r) => r.direction === "inbound" && (r.cidr_or_sg === "0.0.0.0/0" || r.cidr_or_sg === "::/0")),
  );
  const hasPublicFw = activeFw.some((f) => f.direction === "inbound" || !!f.nat_public);
  const needsInternet = projectDomains.length > 0 || hasCloudflare || hasPublicSgInbound || hasPublicFw;
  const needsFirewall = hasPublicFw || hasPublicSgInbound;

  let cursorX = originX;
  let internetNode = findNodeByKind("internet");
  if (needsInternet) {
    if (!internetNode) {
      internetNode = newNode("internet", cursorX, originY + 120, { label: "Internet" });
      baseNodes.push(internetNode);
    }
    cursorX += 208;
  }

  // Domains column
  if (projectDomains.length > 0) {
    let domainY = originY + 40;
    let addedAnyDomain = false;
    for (const d of projectDomains) {
      if (!domainNodeById.has(d.id)) {
        const node = newNode("domain", cursorX, domainY, {
          label: d.name,
          note: [d.target, d.provider].filter(Boolean).join(" · "),
        });
        baseNodes.push(node);
        domainNodeById.set(d.id, node);
        domainY += 96;
        addedAnyDomain = true;
      }
    }
    if (addedAnyDomain || input.mode === "reset") cursorX += 240;
  }

  // Cloudflare column (auto-inserted when any domain provider mentions Cloudflare)
  let cloudflareNode = findNodeByKind("cloudflare");
  if (hasCloudflare) {
    if (!cloudflareNode) {
      cloudflareNode = newNode("cloudflare", cursorX, originY + 120, {
        label: "Cloudflare",
        note: "WAF / CDN / DNS",
      });
      baseNodes.push(cloudflareNode);
    }
    cursorX += 224;
  }

  // Firewall / NAT column
  let firewallNode = findNodeByKind("firewall");
  if (needsFirewall) {
    if (!firewallNode) {
      const publicIps = [...new Set(activeFw.map((f) => f.nat_public).filter(Boolean))].slice(0, 2).join(", ");
      firewallNode = newNode("firewall", cursorX, originY + 120, {
        label: "Firewall / NAT",
        note: publicIps,
      });
      baseNodes.push(firewallNode);
    }
    cursorX += 216;
  }

  // --- 2. Group servers into VPCs (fallback to Prefix CIDR, then Unassigned) ---
  type ZoneBucket = {
    key: string;
    label: string;
    note: string;
    vpc?: ProjectVpc;
    servers: ServerRow[];
  };
  const buckets = new Map<string, ZoneBucket>();

  for (const vpc of input.vpcs) {
    const key = norm(vpc.name);
    buckets.set(key, {
      key,
      label: vpc.name,
      note: [vpc.cidr, vpc.provider, vpc.region].filter(Boolean).join(" · "),
      vpc,
      servers: [],
    });
  }

  for (const server of activeServers) {
    if (server.vpc_id) {
      const vpc = input.vpcs.find((v) => v.id === server.vpc_id);
      if (vpc) {
        buckets.get(norm(vpc.name))?.servers.push(server);
        continue;
      }
    }
    const prefix = input.prefixes.find((p) => server.primary_ip && contains(p.cidr, server.primary_ip));
    if (prefix) {
      const label = prefix.note || prefix.cidr;
      const key = norm(label);
      const existingBucket = buckets.get(key);
      if (existingBucket) {
        existingBucket.servers.push(server);
      } else {
        buckets.set(key, {
          key,
          label,
          note: [prefix.cidr, prefix.vlan ? `VLAN ${prefix.vlan}` : ""].filter(Boolean).join(" · "),
          servers: [server],
        });
      }
      continue;
    }
    const fallbackKey = "__unassigned__";
    const fallback = buckets.get(fallbackKey) ?? {
      key: fallbackKey,
      label: "Infrastructure",
      note: "",
      servers: [],
    };
    fallback.servers.push(server);
    buckets.set(fallbackKey, fallback);
  }

  // Layout VPC Zones horizontally (Left -> Right, wrapping to next row after 2 VPCs)
  const zoneStartX = cursorX;
  let zoneX = zoneStartX;
  let zoneY = originY;
  let rowMaxH = 0;
  let colInRow = 0;

  const ZONE_PAD_X = 28;
  const ZONE_PAD_TOP = 64;
  const ZONE_PAD_BOTTOM = 28;
  const TIER_GAP_X = 56;
  const SRV_W = 168;
  const SRV_H = 84;
  const SRV_GAP_X = 20;
  const SRV_GAP_Y = 20;
  const GROUP_PAD_X = 20;
  const GROUP_HEAD_H = 48;
  const GROUP_PAD_B = 20;
  const GROUP_GAP_Y = 24;

  type TierBlock = {
    name: string;
    isGroup: boolean;
    servers: ServerRow[];
    cols: number;
    w: number;
    h: number;
  };

  for (const bucket of buckets.values()) {
    const newServers = bucket.servers.filter((s) => !serverNodeById.has(s.id));
    const existingZone = zoneByKey.get(bucket.key);

    // Group servers by custom Server Group first, falling back to Role (matching the Servers tab)
    const byGroup = new Map<string, ServerRow[]>();
    for (const s of newServers) {
      const gName = serverGroupName(s);
      const list = byGroup.get(gName);
      if (list) list.push(s);
      else byGroup.set(gName, [s]);
    }

    const tierBlocks: [TierBlock[], TierBlock[], TierBlock[]] = [[], [], []];
    for (const [gName, list] of byGroup.entries()) {
      list.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
      const sampleRole = list[0]?.role ?? gName;
      const tierIdx = roleTier(gName) !== 1 ? roleTier(gName) : roleTier(sampleRole);
      if (list.length >= 2) {
        const cols = tierIdx === 1 ? Math.min(2, list.length) : list.length >= 4 ? 2 : 1;
        const rows = Math.ceil(list.length / cols);
        const w = cols * SRV_W + (cols - 1) * SRV_GAP_X + GROUP_PAD_X * 2;
        const h = rows * SRV_H + (rows - 1) * SRV_GAP_Y + GROUP_HEAD_H + GROUP_PAD_B;
        tierBlocks[tierIdx].push({ name: gName, isGroup: true, servers: list, cols, w, h });
      } else {
        tierBlocks[tierIdx].push({ name: gName, isGroup: false, servers: list, cols: 1, w: SRV_W, h: SRV_H });
      }
    }
    for (const blocks of tierBlocks) {
      blocks.sort((a, b) => Number(b.isGroup) - Number(a.isGroup) || a.name.localeCompare(b.name, "en"));
    }

    const tierDims = tierBlocks.map((blocks) => {
      if (!blocks.length) return { w: 0, h: 0 };
      const w = Math.max(...blocks.map((b) => b.w));
      const h = blocks.reduce((sum, b) => sum + b.h, 0) + (blocks.length - 1) * GROUP_GAP_Y;
      return { w, h };
    });

    const activeTierCount = tierDims.filter((d) => d.w > 0).length;
    const innerW = activeTierCount
      ? tierDims.reduce((sum, d) => sum + d.w, 0) + Math.max(0, activeTierCount - 1) * TIER_GAP_X
      : 220;
    const innerH = Math.max(140, ...tierDims.map((d) => d.h));
    const zoneW = snap(innerW + ZONE_PAD_X * 2);
    const zoneH = snap(innerH + ZONE_PAD_TOP + ZONE_PAD_BOTTOM);

    let zx = zoneX;
    let zy = zoneY;
    if (existingZone) {
      zx = existingZone.x;
      zy = existingZone.y;
      if (newServers.length > 0) {
        // Place newly added servers below existing content inside the zone and expand height if needed
        const prevH = existingZone.height ?? 192;
        zy = existingZone.y + prevH - 24;
        existingZone.width = Math.max(existingZone.width ?? 220, zoneW);
        existingZone.height = snap(prevH + innerH + 24);
      }
    } else if (bucket.key !== "__unassigned__" || newServers.length > 0) {
      const zNode = newNode("zone", zx, zy, {
        label: bucket.label,
        note: bucket.note,
        width: zoneW,
        height: zoneH,
      });
      baseNodes.unshift(zNode);
      zoneByKey.set(bucket.key, zNode);
      rowMaxH = Math.max(rowMaxH, zoneH);
      colInRow += 1;
      if (colInRow >= 2) {
        colInRow = 0;
        zoneX = zoneStartX;
        zoneY = snap(zoneY + rowMaxH + 88);
        rowMaxH = 0;
      } else {
        zoneX = snap(zoneX + zoneW + 96);
      }
    }

    if (activeTierCount === 0) continue;

    let innerX = zx + ZONE_PAD_X;
    const innerTop = existingZone ? zy : zy + ZONE_PAD_TOP;

    tierBlocks.forEach((blocks, tierIdx) => {
      const dim = tierDims[tierIdx];
      if (!blocks.length || !dim || dim.w === 0) return;
      let curY = innerTop;
      for (const block of blocks) {
        if (block.isGroup) {
          const unit = isClusterRole(block.name) ? "nodes" : "servers";
          const frame = newNode("cluster", innerX, curY, {
            label: block.name,
            note: `${block.servers.length} ${unit}`,
            width: snap(block.w),
            height: snap(block.h),
          });
          baseNodes.push(frame);
          block.servers.forEach((s, idx) => {
            const sx = innerX + GROUP_PAD_X + (idx % block.cols) * (SRV_W + SRV_GAP_X);
            const sy = curY + GROUP_HEAD_H + Math.floor(idx / block.cols) * (SRV_H + SRV_GAP_Y);
            const node = newNode("server", sx, sy, { server_id: s.id });
            baseNodes.push(node);
            serverNodeById.set(s.id, node);
            serverToClusterId.set(s.id, frame.id);
          });
        } else {
          const s = block.servers[0];
          if (s) {
            const node = newNode("server", innerX, curY, { server_id: s.id });
            baseNodes.push(node);
            serverNodeById.set(s.id, node);
          }
        }
        curY += block.h + GROUP_GAP_Y;
      }
      innerX += dim.w + TIER_GAP_X;
    });
  }

  // --- 3. External / Remote Peer VPC Zones ---
  if (rowMaxH > 0) {
    zoneY = snap(zoneY + rowMaxH + 88);
    zoneX = zoneStartX;
  }
  for (const p of activePeerings) {
    const rKey = norm(p.remote_vpc);
    if (!rKey || zoneByKey.has(rKey)) continue;
    const remoteZone = newNode("zone", zoneX, zoneY, {
      label: p.remote_vpc.replace(/\s*\([^)]*\)\s*/g, "").trim() || p.remote_vpc,
      note: [p.remote_cidr, peeringLabel(p.kind)].filter(Boolean).join(" · "),
      width: 240,
      height: 152,
    });
    baseNodes.unshift(remoteZone);
    zoneByKey.set(rKey, remoteZone);
    zoneX += 320;
  }

  // --- 4. Edge deduplication & port merging ---
  const edgeIndex = new Map<string, MapEdge>();
  for (const e of baseEdges) {
    edgeIndex.set(`${e.source}=>${e.target}`, e);
  }

  const addOrMergeEdge = (
    source: string,
    target: string,
    opts: { port?: string; protocol?: string; label?: string; style?: string; both_ways?: boolean } = {},
  ) => {
    if (!source || !target || source === target) return;
    const key = `${source}=>${target}`;
    const reverseKey = `${target}=>${source}`;
    const existing = edgeIndex.get(key) ?? (opts.both_ways ? edgeIndex.get(reverseKey) : undefined);
    const cleanPort = (opts.port ?? "").trim();
    const portToken = cleanPort && !/^(all|any)$/i.test(cleanPort) ? cleanPort : "";
    const proto = (opts.protocol ?? "").trim().toUpperCase();
    const protoClean = proto && proto !== "ALL" && proto !== "ANY" ? proto : "";

    if (existing) {
      if (portToken) {
        const cur = (existing.target_port ?? "")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
        for (const p of portToken.split(",").map((x) => x.trim()).filter(Boolean)) {
          if (!cur.includes(p)) cur.push(p);
        }
        existing.target_port = cur.join(", ");
      }
      if (!existing.protocol && protoClean) existing.protocol = protoClean;
      if (!existing.label && opts.label) existing.label = opts.label;
      return;
    }

    const edge: MapEdge = {
      id: newId(),
      source,
      target,
      label: opts.label ?? "",
      source_port: "",
      target_port: portToken,
      protocol: protoClean,
      style: opts.style ?? "solid",
      both_ways: !!opts.both_ways,
    };
    baseEdges.push(edge);
    edgeIndex.set(key, edge);
  };

  /** Maps a server ID to its Cluster frame ID if inside a Cluster (prevents spaghetti!), else its server node ID. */
  const visualTargetOfServer = (serverId: string): string | undefined =>
    serverToClusterId.get(serverId) ?? serverNodeById.get(serverId)?.id;

  // 4a. VPC Peering edges (Zone <-> Zone, dashed bidirectional)
  for (const p of activePeerings) {
    const a = zoneByKey.get(norm(p.local_vpc));
    const b = zoneByKey.get(norm(p.remote_vpc));
    if (a && b && a.id !== b.id) {
      addOrMergeEdge(a.id, b.id, {
        label: peeringLabel(p.kind),
        style: "dashed",
        both_ways: true,
      });
    }
  }

  // 4b. External Entry flow: Internet -> Domain -> Cloudflare -> Firewall -> Target Server
  const entryGateway = firewallNode ?? cloudflareNode ?? internetNode;
  if (internetNode && projectDomains.length === 0) {
    if (cloudflareNode) addOrMergeEdge(internetNode.id, cloudflareNode.id, { port: "443", protocol: "HTTPS" });
    else if (firewallNode) addOrMergeEdge(internetNode.id, firewallNode.id, { port: "443", protocol: "HTTPS" });
  }
  if (cloudflareNode && firewallNode) {
    addOrMergeEdge(cloudflareNode.id, firewallNode.id, { port: "443", protocol: "HTTPS" });
  }

  for (const d of projectDomains) {
    const dNode = domainNodeById.get(d.id);
    if (!dNode) continue;
    if (internetNode) addOrMergeEdge(internetNode.id, dNode.id, { protocol: "DNS", style: "dotted" });

    const viaCf = /cloudflare/i.test(d.provider) && cloudflareNode;
    if (viaCf && cloudflareNode) {
      addOrMergeEdge(dNode.id, cloudflareNode.id, { port: "443", protocol: "HTTPS" });
    } else if (firewallNode) {
      addOrMergeEdge(dNode.id, firewallNode.id, { port: "443", protocol: "HTTPS" });
    }

    // Resolve target server for this domain
    const targetSrv =
      (d.server_id ? activeServers.find((s) => s.id === d.server_id) : undefined) ??
      (d.target
        ? activeServers.find(
            (s) =>
              s.primary_ip === d.target.trim() ||
              (s.vip_ip && s.vip_ip.split(",").some((v) => v.trim() === d.target.trim())) ||
              s.elastic_ip?.split(", ").includes(d.target.trim()),
          )
        : undefined);
    const targetNodeId = targetSrv ? visualTargetOfServer(targetSrv.id) : undefined;
    const upstream = viaCf ? (firewallNode ?? cloudflareNode) : (firewallNode ?? dNode);
    if (targetNodeId && upstream) {
      addOrMergeEdge(upstream.id, targetNodeId, { port: "443", protocol: "HTTPS" });
    }
  }

  // 4c. Security Group Inbound Rules (SG <-> SG, 0.0.0.0/0 -> SG, Server IP -> SG)
  const serversBySgId = new Map<string, ServerRow[]>();
  for (const s of activeServers) {
    for (const sgId of s.security_group_ids ?? []) {
      const list = serversBySgId.get(sgId);
      if (list) list.push(s);
      else serversBySgId.set(sgId, [s]);
    }
  }

  const resolveEndpointNodes = (ref: string): string[] => {
    const trimmed = ref.trim();
    if (!trimmed) return [];
    if (trimmed === "0.0.0.0/0" || trimmed === "::/0" || /^any$/i.test(trimmed)) {
      return entryGateway ? [entryGateway.id] : [];
    }
    // Match Security Group by name or sg_id
    const sgMatch = input.securityGroups.find(
      (sg) =>
        trimmed.toLowerCase() === sg.name.toLowerCase() ||
        (sg.sg_id && (trimmed.toLowerCase() === sg.sg_id.toLowerCase() || trimmed.toLowerCase() === `${sg.name} (${sg.sg_id})`.toLowerCase())),
    );
    if (sgMatch) {
      const targets = new Set<string>();
      for (const s of serversBySgId.get(sgMatch.id) ?? []) {
        const id = visualTargetOfServer(s.id);
        if (id) targets.add(id);
      }
      return [...targets];
    }
    // Match Server by IP/32, IP, VIP, or "name (ip)"
    const bareIp = trimmed.replace(/\/32$/, "");
    const srvMatch = activeServers.find(
      (s) =>
        s.primary_ip === bareIp ||
        trimmed.includes(`(${s.primary_ip})`) ||
        (s.vip_ip && s.vip_ip.split(",").some((v) => v.trim() === bareIp || trimmed.includes(v.trim()))) ||
        s.elastic_ip?.split(", ").includes(bareIp) ||
        norm(trimmed) === norm(s.name),
    );
    if (srvMatch) {
      const id = visualTargetOfServer(srvMatch.id);
      return id ? [id] : [];
    }
    return [];
  };

  for (const sg of input.securityGroups) {
    const destServers = serversBySgId.get(sg.id) ?? [];
    if (!destServers.length) continue;
    const destIds = [...new Set(destServers.map((s) => visualTargetOfServer(s.id)).filter((x): x is string => !!x))];
    for (const rule of sg.rules ?? []) {
      if (rule.direction !== "inbound") continue;
      const srcIds = resolveEndpointNodes(rule.cidr_or_sg);
      for (const src of srcIds) {
        for (const dst of destIds) {
          addOrMergeEdge(src, dst, { port: rule.port, protocol: rule.protocol });
        }
      }
    }
  }

  // 4d. Firewall & NAT Matrix Rules
  for (const fw of activeFw) {
    const srcIds = resolveEndpointNodes(fw.source);
    const dstIds = resolveEndpointNodes(fw.nat_private || fw.destination);
    for (const src of srcIds) {
      for (const dst of dstIds) {
        addOrMergeEdge(src, dst, { port: fw.port, protocol: fw.protocol });
      }
    }
  }

  // 4e. Server Dependencies (depends_on)
  for (const dep of input.dependencies) {
    const src = visualTargetOfServer(dep.server_id);
    const dst = visualTargetOfServer(dep.depends_on_id);
    if (src && dst && src !== dst && !edgeIndex.has(`${src}=>${dst}`)) {
      addOrMergeEdge(src, dst, { label: dep.note, style: "solid" });
    }
  }

  return {
    data: { nodes: baseNodes, edges: baseEdges },
    addedNodes: baseNodes.length - initialNodes,
    addedEdges: baseEdges.length - initialEdges,
  };
}
