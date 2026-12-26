import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { MapView } from "../api/types";
import { useT } from "../lib/i18n";
import { bounds, routeBetween, sized, toPath } from "../lib/map";

/** A small drawing of a map. */
export function MapPreview({ id }: { id: string }) {
  const t = useT();
  const map = useQuery({ queryKey: ["map", id], queryFn: () => api<MapView>("GET", `/maps/${id}`) });
  if (!map.data) return <div className="skeleton !h-40 !rounded-none" />;
  const { nodes, edges } = map.data.data;
  if (!nodes.length) return <div className="flex h-40 items-center justify-center text-muted">{t("Sơ đồ trống", "Empty map")}</div>;
  const box = bounds(nodes);
  const names = new Map(map.data.servers.map((server) => [server.id, server.name]));
  return (
    <svg
      className="block h-40 w-full bg-canvas"
      viewBox={`${box.x - 24} ${box.y - 24} ${box.width + 48} ${box.height + 48}`}
      role="img"
      aria-label={t(`Sơ đồ ${map.data.map.name}, ${nodes.length} khối`, `Map ${map.data.map.name}, ${nodes.length} nodes`)}
    >
      {[...nodes]
        .sort((a, b) => {
          const rank = (k: string) => (k === "zone" ? 0 : k === "cluster" ? 1 : 2);
          return rank(a.kind) - rank(b.kind);
        })
        .map((node) => {
          const { x, y, width, height } = sized(node);
          const container = node.kind === "zone" || node.kind === "cluster";
          return (
            <g key={node.id}>
              <rect
                {...{ x, y, width, height }}
                rx={container ? 8 : 4}
                fill={container ? "var(--color-zone)" : "var(--color-surface)"}
                stroke={node.kind === "cluster" ? "var(--color-accent)" : "var(--color-border-strong)"}
                strokeWidth={2}
                strokeDasharray={container ? "8 6" : undefined}
              />
              <text x={x + 12} y={y + (container ? 26 : height / 2 + 6)} fontSize={17} fontWeight={600} fill="var(--color-text)">
                {(node.server_id ? (names.get(node.server_id) ?? t("Server khác", "Other server")) : node.label).slice(0, 14)}
              </text>
            </g>
          );
        })}
      {edges.map((edge) => {
        const source = nodes.find((node) => node.id === edge.source);
        const target = nodes.find((node) => node.id === edge.target);
        if (!source || !target) return null;
        return (
          <path
            key={edge.id}
            d={toPath(routeBetween(sized(source), sized(target)))}
            fill="none"
            stroke="var(--color-connector)"
            strokeWidth={edge.style === "bold" ? 4.5 : 3}
            strokeDasharray={edge.style === "dashed" ? "10 7" : edge.style === "dotted" ? "3 7" : undefined}
          />
        );
      })}
    </svg>
  );
}
