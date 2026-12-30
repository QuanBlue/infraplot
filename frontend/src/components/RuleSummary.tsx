import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../api/client";
import type { RuleFinding } from "../api/types";
import { useT } from "../lib/i18n";

export function useFindings() {
  return useQuery({
    queryKey: ["rule-review"],
    queryFn: () => api<RuleFinding[]>("GET", "/rule-review"),
    refetchInterval: 300_000,
  });
}

export function RuleSummary({ project }: { project: string }) {
  const t = useT();
  const { data } = useFindings();
  const open = data?.filter(f => f.project_id === project && !f.accepted);
  const high = open?.filter(f => ["critical", "high"].includes(f.severity)).length;
  return <Link className="btn btn--small mb-2 flex-wrap self-start" to={`/rule-review?project=${project}`}>
    {t("Rà soát luật mạng", "Network rule review")}
    {open && <span>{t(`${open.length} cần xem · ${high} cao hoặc nghiêm trọng`, `${open.length} open · ${high} high or critical`)}</span>}
    →
  </Link>;
}
