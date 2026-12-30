import { useState } from "react";
import type { AssignedIp, ServerRow } from "../api/types";
import { useT } from "../lib/i18n";
import { CopyButton } from "./ui";

function split(value: string | null) {
  return (value ?? "").split(",").map((ip) => ip.trim()).filter(Boolean);
}

function addresses(server: ServerRow, assigned: AssignedIp[] = []) {
  const primary = assigned.find((ip) => ip.is_primary)?.address ?? server.primary_ip?.trim();
  const vip = new Set(split(server.vip_ip));
  const elastic = new Set(split(server.elastic_ip));
  const unique = new Set([primary, ...split(server.ips), ...assigned.map((ip) => ip.address), ...vip, ...elastic]);
  return [...unique].filter((ip): ip is string => !!ip).map((ip) => ({
    ip,
    primary: ip === primary,
    label: [vip.has(ip) && "VIP", elastic.has(ip) && "Elastic IP"].filter(Boolean).join(" / "),
  }));
}

export function HeaderAddresses({ server, ips }: { server: ServerRow; ips: AssignedIp[] }) {
  const t = useT();
  const items = addresses(server, ips);
  if (!items.length) return <span>IP —</span>;
  return items.map(({ ip, primary, label }) => (
    <span key={ip} className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
        {primary ? t("IP chính", "Primary IP") : !label && t("IP phụ", "Secondary IP")}
        {primary && label && " · "}{label}
      </span>
      {/* The label moves to its own line first; only an address longer than the whole row may break. */}
      <span className="inline-flex max-w-full items-center gap-1.5">
        <span className={`mono [overflow-wrap:break-word] ${primary ? "font-semibold text-text" : "text-muted"}`}>{ip}</span>
        <CopyButton small value={ip} field={ip} />
      </span>
    </span>
  ));
}

const visibleCount = 4;

export function ServerAddressCell({ server }: { server: ServerRow }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const items = addresses(server);
  const extra = items.length - visibleCount;
  return (
    <td className="mono">
      <div className="whitespace-normal [overflow-wrap:break-word]">
        {!items.length && "—"}
        {items.slice(0, expanded ? items.length : visibleCount).map(({ ip, primary, label }) => (
          <div key={ip} className={primary ? "font-semibold text-text" : "text-[12px] leading-4 text-muted"}>
            {label && <span className="mr-1 text-[11px] font-semibold">{label}</span>}
            <span className="inline-block max-w-full">{ip}</span>
          </div>
        ))}
        {extra > 0 && (
          <button
            type="button"
            className="link text-[12px]"
            aria-expanded={expanded}
            onDoubleClick={(event) => event.stopPropagation()}
            aria-label={expanded ? t("Thu gọn IP", "Show fewer IPs") : t(`Xem thêm ${extra} IP`, `Show ${extra} more IPs`)}
            onClick={(event) => {
              event.stopPropagation();
              setExpanded(!expanded);
            }}
          >
            {expanded ? t("Thu gọn", "Less") : `+${extra}`}
          </button>
        )}
      </div>
    </td>
  );
}
