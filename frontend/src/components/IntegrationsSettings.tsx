import { useState } from "react";
import { useT } from "../lib/i18n";
import { Icon, type IconName } from "./Icon";
import { WikiHubSettingsTab } from "./WikiHubSettings";

type IntegrationId = "wikihub";

interface IntegrationEntry {
  id: IntegrationId;
  name: string;
  icon: IconName;
  description: string;
}

/** Hub for configuring external application integrations (WikiHub and future apps). */
export function IntegrationsSettings() {
  const t = useT();
  const [selected, setSelected] = useState<IntegrationId>("wikihub");

  const integrations: IntegrationEntry[] = [
    {
      id: "wikihub",
      name: "WikiHub",
      icon: "docs",
      description: t("Tài liệu vận hành & runbook theo dự án", "Operational docs & project runbooks"),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t("Danh sách tích hợp", "Integrations")}>
        {integrations.map((item) => {
          const active = selected === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelected(item.id)}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
                active
                  ? "border-accent/60 bg-accent-soft/45 text-text"
                  : "border-border bg-surface text-muted hover:border-border/80 hover:bg-subtle hover:text-text"
              }`}
            >
              <span className={`flex h-7 w-7 flex-none items-center justify-center rounded-md ${active ? "bg-accent/15 text-accent" : "bg-subtle text-muted"}`}>
                <Icon name={item.icon} size={15} />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold leading-tight">{item.name}</span>
                <span className="block text-[11px] leading-tight text-muted">{item.description}</span>
              </span>
            </button>
          );
        })}
      </div>

      {selected === "wikihub" && <WikiHubSettingsTab />}
    </div>
  );
}
