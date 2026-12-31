import { ProfileHover } from "../components/ProfileCard";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../api/client";
import { useRefresh } from "../api/queries";
import type { CheckResult, InventoryItem, InventorySummary } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, Loaded, Panel, Status, Tabs } from "../components/ui";
import { date, deviceName, matches } from "../lib/format";
import { useT } from "../lib/i18n";
import type { Tone } from "../lib/labels";
import { useMe } from "../me";

export function Inventory() {
  const t = useT();
  const results: Record<CheckResult, [string, Tone]> = {
    pending: [t("Chưa kiểm", "Pending"), "off"],
    found: [t("Có", "Found"), "ok"],
    missing: [t("Thiếu", "Missing"), "error"],
    mismatch: [t("Sai thông tin", "Mismatch"), "warn"],
  };
  const { id = "" } = useParams();
  const { can } = useMe();
  const client = useQueryClient();
  const refresh = useRefresh();
  const summary = useQuery({ queryKey: ["inventories"], queryFn: () => api<InventorySummary[]>("GET", "/inventories") }).data?.find((item) => item.id === id);
  const items = useQuery({ queryKey: ["inventories", id], queryFn: () => api<InventoryItem[]>("GET", `/inventories/${id}`) });
  const [tab, setTab] = useState<"all" | CheckResult>("all");
  const [query, setQuery] = useState("");
  const open = can("assets.edit") && !!summary && !summary.closed_at;
  const all = items.data ?? [];
  const count = (result: CheckResult) => all.filter((item) => item.result === result).length;
  const shown = all.filter((item) => (tab === "all" || item.result === tab) && matches(query, item.tag, item.model, item.holder, item.holder_account, item.location));

  /** Marks at once and puts the old value back if saving fails, so walking a room stays quick. */
  const mark = async (item: InventoryItem, change: Partial<Pick<InventoryItem, "result" | "note">>) => {
    const next = { ...item, ...change };
    const put = (value: InventoryItem) =>
      client.setQueryData<InventoryItem[]>(["inventories", id], (list) => list?.map((entry) => (entry.asset_id === item.asset_id ? value : entry)));
    put(next);
    try {
      await api("PUT", `/inventories/${id}/items/${item.asset_id}`, { result: next.result, note: next.note });
    } catch (error) {
      put(item);
      toast(error instanceof Error ? error.message : t("Chưa lưu được.", "Could not save."));
    }
  };

  return (
    <Panel>
      <div className="cluster">
        <div className="flex-1">
          <Link className="link" to="/assets">
            {t("PC và thiết bị", "PCs & devices")}
          </Link>
          <h1>{summary?.name ?? t("Kiểm kê", "Inventory")}</h1>
          {summary && (
            <p className="text-muted">
              {t(`Bắt đầu ${date(summary.created_at)}`, `Started ${date(summary.created_at)}`)}
              {summary.closed_at && t(`, chốt ${date(summary.closed_at)}`, `, closed ${date(summary.closed_at)}`)}
            </p>
          )}
        </div>
        {open && (
          <ActionButton
            ask={
              count("pending")
                ? t(
                    `Còn ${count("pending")} thiết bị chưa kiểm. Chốt rồi thì không sửa được nữa.`,
                    `${count("pending")} devices are still unchecked. Once closed, it cannot be edited.`,
                  )
                : t("Chốt rồi thì không sửa được nữa.", "Once closed, it cannot be edited.")
            }
            action={async () => {
              await api("POST", `/inventories/${id}/close`);
              await refresh();
              toast(t("Đã chốt đợt kiểm kê", "Inventory closed"));
            }}
          >
            {t("Chốt kiểm kê", "Close inventory")}
          </ActionButton>
        )}
      </div>
      <span className="meter">
        <i style={{ width: `${((all.length - count("pending")) / Math.max(1, all.length)) * 100}%` }} />
      </span>
      <Tabs<"all" | CheckResult>
        label={t("Kết quả", "Result")}
        value={tab}
        onChange={setTab}
        items={[
          ["all", t("Tất cả", "All"), all.length],
          ...(Object.keys(results) as CheckResult[]).map((key): [CheckResult, string, number] => [key, results[key][0], count(key)]),
        ]}
      />
      <input
        className="input !w-[260px]"
        type="search"
        aria-label={t("Tìm trong đợt kiểm kê", "Search inventory")}
        placeholder={t("Mã, model, người giữ, vị trí", "Tag, model, holder, location")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <Loaded query={items} skeleton="table">
        {() =>
          shown.length ? (
            <div className="overflow-x-auto">
              <table className="table min-w-[860px]">
                <thead>
                  <tr>
                    <th className="w-[11%]">{t("Mã", "Tag")}</th>
                    <th>{t("Thiết bị", "Device")}</th>
                    <th className="w-[16%]">{t("Người giữ", "Holder")}</th>
                    <th className="w-[13%]">{t("Vị trí", "Location")}</th>
                    <th className="w-[25%]">{t("Kết quả", "Result")}</th>
                    <th className="w-[17%]">{t("Ghi chú", "Note")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => (
                    <tr key={item.asset_id}>
                      <th className="mono">
                        <Link className="link" to={`/assets/${item.asset_id}`}>
                          {item.tag}
                        </Link>
                      </th>
                      <td title={item.model}>{deviceName(item.type, item.model)}</td>
                      <td><ProfileHover contactId={item.holder_id} name={item.holder} account={item.holder_account} /></td>
                      <td>{item.location}</td>
                      <td>
                        {open ? (
                          <span className="flex gap-1" role="group" aria-label={t(`Kết quả ${item.tag}`, `Result for ${item.tag}`)}>
                            {(["found", "missing", "mismatch"] as const).map((key) => (
                              <Button key={key} small active={item.result === key} onClick={() => mark(item, { result: item.result === key ? "pending" : key })}>
                                {results[key][0]}
                              </Button>
                            ))}
                          </span>
                        ) : (
                          <Status tone={results[item.result][1]}>{results[item.result][0]}</Status>
                        )}
                      </td>
                      <td>
                        {open ? (
                          <input
                            className="input !h-6"
                            aria-label={t(`Ghi chú ${item.tag}`, `Note for ${item.tag}`)}
                            defaultValue={item.note}
                            onBlur={(event) => event.target.value !== item.note && mark(item, { note: event.target.value })}
                          />
                        ) : (
                          item.note
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={t("Không có thiết bị nào ở mục này", "No devices in this category")} />
          )
        }
      </Loaded>
    </Panel>
  );
}
