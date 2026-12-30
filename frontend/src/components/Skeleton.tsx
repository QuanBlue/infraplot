import { type ReactNode, useEffect, useState } from "react";
import { useT } from "../lib/i18n";

export type SkeletonShape = "table" | "cards" | "detail";

export const SKELETON_DELAY = 150;

const Bar = ({ width, className = "" }: { width: string; className?: string }) => (
  <span className={`skeleton skeleton--steady ${className}`} style={{ width }} />
);
const many = <T,>(count: number, draw: (index: number) => T) => Array.from({ length: count }, (_, index) => draw(index));
/** Uneven widths look like text. Fixed by position, so nothing changes between renders. */
const uneven = (index: number, min: number, spread: number) => `${min + ((index * 37) % spread)}%`;

const shapes: Record<SkeletonShape, () => ReactNode> = {
  // A real table, so rows are exactly as tall as the ones that replace them.
  table: () => (
    <div className="overflow-hidden">
      <table className="table">
        <thead>
          <tr>{many(5, (column) => <th key={column} className={column > 2 ? "hide-mobile" : ""}><Bar width={uneven(column, 30, 25)} /></th>)}</tr>
        </thead>
        <tbody>
          {many(10, (row) => (
            <tr key={row}>
              {many(5, (column) => <td key={column} className={column > 2 ? "hide-mobile" : ""}><Bar width={uneven(row * 5 + column, 40, 45)} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
  cards: () => (
    <div className="flex flex-col gap-3">
      {many(4, (card) => (
        <div key={card} className="flex flex-col gap-3 rounded-xl border border-border p-4">
          <Bar width={uneven(card, 25, 20)} className="!h-3.5" />
          <Bar width={uneven(card, 60, 30)} />
          <Bar width={uneven(card + 2, 35, 30)} />
        </div>
      ))}
    </div>
  ),
  detail: () => (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <Bar width="40px" className="!h-10 flex-none !rounded-[10px]" />
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          <Bar width="min(260px, 70%)" className="!h-4" />
          <Bar width="min(380px, 90%)" />
        </div>
      </div>
      <div className="flex gap-6 border-b border-border pb-3">{many(4, (tab) => <Bar key={tab} width="64px" />)}</div>
      <div className="flex flex-col gap-5">
        {many(7, (row) => (
          <div key={row} className="flex justify-between gap-6">
            <Bar width={uneven(row, 14, 12)} />
            <Bar width={uneven(row + 3, 20, 25)} />
          </div>
        ))}
      </div>
    </div>
  ),
};

/** The outline of what is coming. It holds its space at once but shows only after a moment, so quick loads do not flash. */
export function Skeleton({ shape }: { shape: SkeletonShape }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div aria-busy="true" className="min-w-0">
      <span role="status" className="sr-only">{shown && t("Đang tải…", "Loading…")}</span>
      <div aria-hidden="true" className={shown ? "" : "invisible"}>{shapes[shape]()}</div>
    </div>
  );
}
