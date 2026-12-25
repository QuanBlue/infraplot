import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { MapView } from "../api/types";
import { bounds, routeBetween, sized, toPath } from "../lib/map";
import { order } from "./ui";

/** A small drawing of a map whose lines connect as it appears. */
export function MapPreview({ id }: { id: string }) {
  const map = useQuery({ queryKey: ["map", id], queryFn: () => api<MapView>("GET", `/maps/${id}`) });
  if (!map.data) return <div className="skeleton !h-40 !rounded-none" />;
  const { nodes, edges } = map.data.data;
  if (!nodes.length) return <div className="flex h-40 items-center justify-center text-muted">Sơ đồ trống</div>;
  const box = bounds(nodes);
  const names = new Map(map.data.servers.map((server) => [server.id, server.name]));
  return (
    <svg
      className="block h-40 w-full bg-canvas"
      viewBox={`${box.x - 24} ${box.y - 24} ${box.width + 48} ${box.height + 48}`}
      role="img"
      aria-label={`Sơ đồ ${map.data.map.name}, ${nodes.length} khối`}
    >
      {[...nodes]
        .sort((a, b) => Number(b.kind === "zone") - Number(a.kind === "zone"))
        .map((node, index) => {
          const { x, y, width, height } = sized(node);
          const zone = node.kind === "zone";
          return (
            <g key={node.id} className="map-pop" style={order(index)}>
              <rect
                {...{ x, y, width, height }}
                rx={3}
                fill={zone ? "var(--color-zone)" : "var(--color-surface)"}
                stroke="var(--color-border-strong)"
                strokeWidth={2}
                strokeDasharray={zone ? "8 6" : undefined}
              />
              <text x={x + 12} y={y + (zone ? 26 : height / 2 + 6)} fontSize={17} fontWeight={600} fill="var(--color-text)">
                {(node.server_id ? (names.get(node.server_id) ?? "Server khác") : node.label).slice(0, 14)}
              </text>
            </g>
          );
        })}
      {edges.map((edge, index) => {
        const source = nodes.find((node) => node.id === edge.source);
        const target = nodes.find((node) => node.id === edge.target);
        if (!source || !target) return null;
        return (
          <path
            key={edge.id}
            className="map-draw"
            style={order(index)}
            pathLength={1}
            d={toPath(routeBetween(sized(source), sized(target)))}
            fill="none"
            stroke="var(--color-connector)"
            strokeWidth={3}
          />
        );
      })}
    </svg>
  );
}
