import { useParams } from "react-router";
import { VulnerabilityListView } from "../components/VulnerabilityListView";
import { useT } from "../lib/i18n";

export function Vulnerabilities() {
  const t = useT();
  const { id } = useParams();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <h1>{t("Lỗ hổng ATTT & Giao việc xử lý", "Security Vulnerabilities & Remediation Tasks")}</h1>
      <VulnerabilityListView initialId={id} />
    </div>
  );
}
