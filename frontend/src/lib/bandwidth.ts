type ServerBandwidth = { bandwidth_mbps?: number | null; bandwidth?: string };

export const MAX_BANDWIDTH_MBPS = 10_000_000;

// Match the API's exact decimal conversion. Free text and fractions of a Mbps
// stay unmeasured, without rounding or counting part of a compound label.
export function parseBandwidthToMbps(text: string | null | undefined): number | null {
  const match = text?.trim().match(/^(\d+)(?:[.,](\d+))?\s*([mg])(?:bps)?$/i);
  if (!match) return null;
  const scale = match[3]?.toLowerCase() === "g" ? 3 : 0;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > scale) return null;
  const mbps = Number(match[1] + fraction.padEnd(scale, "0"));
  return mbps <= MAX_BANDWIDTH_MBPS ? mbps : null;
}

export function formatBandwidthMbps(mbps: number): string {
  return mbps >= 1000 ? `${Math.round(mbps / 10) / 100} Gbps` : `${mbps} Mbps`;
}

export function serverBandwidthLabel(server: ServerBandwidth): string {
  return server.bandwidth || (server.bandwidth_mbps == null ? "" : formatBandwidthMbps(server.bandwidth_mbps));
}

export function serverBandwidthMbps(server: ServerBandwidth): number {
  return server.bandwidth_mbps ?? parseBandwidthToMbps(server.bandwidth) ?? 0;
}

export function sumBandwidthMbps(servers: readonly ServerBandwidth[]): number {
  return servers.reduce((sum, server) => sum + serverBandwidthMbps(server), 0);
}
