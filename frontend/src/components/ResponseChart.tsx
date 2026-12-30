import { useId, useState } from "react";
import { useT } from "../lib/i18n";

/** Ten minutes of checks: the average of the good ones and how many failed. */
export type ChartPoint = { at: string; latency: number | null; failed: number };

const WIDTH = 340;
const HEIGHT = 132;
const PLOT = { left: 44, right: 6, top: 10, bottom: 24 };
const DAY = 86_400_000;
const STEP = 600_000;

const clock = (at: number) => new Date(at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
export const millis = (ms: number) => ms >= 10_000 ? `${(ms / 1000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} s` : `${Math.round(ms).toLocaleString("vi-VN")} ms`;

/** The next round number, so that the axis ends on something readable. */
function ceiling(value: number) {
  const base = 10 ** Math.floor(Math.log10(Math.max(value, 10)));
  return [1, 2, 4, 5, 10].map((n) => n * base).find((n) => n >= value)!;
}

export function ResponseChart({ points, interval, now = Date.now() }: { points: ChartPoint[]; interval: number; now?: number }) {
  const t = useT();
  const id = useId();
  const [chosen, setChosen] = useState<number | null>(null);
  const start = now - DAY;
  const data = points.map((p) => ({ ...p, time: Math.max(start, Math.min(now, Date.parse(p.at) + STEP / 2)) }));
  const good = data.filter((p) => p.latency != null);
  const failures = data.reduce((sum, p) => sum + p.failed, 0);
  const title = t("Thời gian phản hồi 24 giờ", "Response time, last 24 hours");
  if (!data.length) return null;

  const top = ceiling(Math.max(...good.map((p) => p.latency!), 0));
  const bottom = HEIGHT - PLOT.bottom;
  const x = (time: number) => PLOT.left + ((time - start) / DAY) * (WIDTH - PLOT.left - PLOT.right);
  const y = (value: number) => bottom - (value / top) * (bottom - PLOT.top);
  // A longer silence, such as a pause, breaks the line instead of drawing a value nobody measured.
  const gap = Math.max(interval * 1000, STEP) * 2.5;
  const runs: (typeof good)[] = [];
  for (const [index, point] of data.entries()) {
    if (point.latency == null) continue;
    const before = data[index - 1];
    if (before?.latency != null && point.time - before.time <= gap) runs.at(-1)!.push(point);
    else runs.push([point]);
  }
  const slow = good.reduce<(typeof good)[number] | null>((a, b) => (a && a.latency! >= b.latency! ? a : b), null);
  const current = chosen == null ? null : data[chosen];
  const describe = (p: (typeof data)[number]) => [
    clock(p.time),
    p.latency != null && millis(p.latency),
    p.failed > 0 && t(`${p.failed} lần lỗi`, `${p.failed} failed`),
  ].filter(Boolean).join(" · ");
  const summary = [
    slow && t(`Chậm nhất ${millis(slow.latency!)} lúc ${clock(slow.time)}`, `Slowest ${millis(slow.latency!)} at ${clock(slow.time)}`),
    failures ? t(`${failures} lần lỗi`, `${failures} failed checks`) : t("Không có lần lỗi", "No failed checks"),
  ].filter(Boolean).join(" · ");
  const pick = (clientX: number, box: DOMRect) => {
    const time = start + (((clientX - box.left) / box.width) * WIDTH - PLOT.left) / (WIDTH - PLOT.left - PLOT.right) * DAY;
    let best = 0;
    for (const [index, point] of data.entries()) if (Math.abs(point.time - time) < Math.abs(data[best]!.time - time)) best = index;
    setChosen(best);
  };
  const move = (by: number) => setChosen((at) => Math.max(0, Math.min(data.length - 1, (at ?? data.length) + by)));

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1">
      <figcaption id={id} className="text-[12px] text-muted">{title}</figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="block h-auto w-full touch-pan-y"
        role="img"
        tabIndex={0}
        aria-labelledby={id}
        aria-describedby={`${id}-text`}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setChosen(null)}
        onBlur={() => setChosen(null)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          move(e.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        {[0, 0.5, 1].map((part) => (
          <g key={part}>
            <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={y(top * part)} y2={y(top * part)} stroke="var(--color-border)" />
            <text x={PLOT.left - 6} y={y(top * part) + 4} textAnchor="end" fontSize="11" fill="var(--color-text-muted)">
              {part ? (top >= 1000 ? `${((top * part) / 1000).toLocaleString("vi-VN")} s` : `${top * part} ms`) : "0"}
            </text>
          </g>
        ))}
        {[0, 6, 12, 18, 24].map((hours) => (
          <text
            key={hours}
            x={x(start + hours * 3_600_000)}
            y={HEIGHT - 6}
            textAnchor={hours === 0 ? "start" : hours === 24 ? "end" : "middle"}
            fontSize="11"
            fill="var(--color-text-muted)"
          >
            {clock(start + hours * 3_600_000)}
          </text>
        ))}
        {data.filter((p) => p.failed).map((p) => (
          <g key={p.at} stroke="var(--color-error)" data-failed="">
            <line x1={x(p.time)} x2={x(p.time)} y1={PLOT.top} y2={bottom} strokeWidth="2" opacity="0.28" />
            <path d={`M${x(p.time) - 3} ${bottom - 7}l6 6m0 -6l-6 6`} strokeWidth="1.75" strokeLinecap="round" />
          </g>
        ))}
        {runs.map((run) => run.length > 1 ? (
          <path
            key={run[0]!.at}
            d={run.map((p, i) => `${i ? "L" : "M"}${x(p.time).toFixed(1)} ${y(p.latency!).toFixed(1)}`).join("")}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : <circle key={run[0]!.at} cx={x(run[0]!.time)} cy={y(run[0]!.latency!)} r="2.5" fill="var(--color-accent)" />)}
        {current && (
          <g pointerEvents="none">
            <line x1={x(current.time)} x2={x(current.time)} y1={PLOT.top} y2={bottom} stroke="var(--color-text-muted)" />
            {current.latency != null && <circle cx={x(current.time)} cy={y(current.latency)} r="4" fill="var(--color-accent)" stroke="var(--color-surface)" strokeWidth="2" />}
          </g>
        )}
      </svg>
      <span id={`${id}-text`} className="sr-only">{summary}</span>
      <small aria-live="polite" className={`text-[12px] ${current ? "font-medium" : "text-muted"}`}>{current ? describe(current) : summary}</small>
    </figure>
  );
}
