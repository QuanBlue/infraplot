import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { api } from "../api/client";
import { useRefresh } from "../api/queries";
import type { CheckResult, InventoryItem, InventorySummary } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, Loaded, Panel, Status, Tabs, order } from "../components/ui";
import { date, deviceName, matches } from "../lib/format";
import type { Tone } from "../lib/labels";
import { useMe } from "../me";

const RESULTS: Record<CheckResult, [string, Tone]> = {
  pending: ["Chưa kiểm", "off"],
  found: ["Có", "ok"],
  missing: ["Thiếu", "error"],
  mismatch: ["Sai thông tin", "warn"],
};

export function Inventory() {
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
  const shown = all.filter((item) => (tab === "all" || item.result === tab) && matches(query, item.tag, item.model, item.holder, item.location));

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
      toast(error instanceof Error ? error.message : "Chưa lưu được.");
    }
  };

  return (
    <Panel>
      <div className="cluster">
        <div className="flex-1">
          <Link className="link" to="/assets">
            PC và thiết bị
          </Link>
          <h1>{summary?.name ?? "Kiểm kê"}</h1>
          {summary && (
            <p className="text-muted">
              Bắt đầu {date(summary.created_at)}
              {summary.closed_at && `, chốt ${date(summary.closed_at)}`}
            </p>
          )}
        </div>
        {open && (
          <ActionButton
            ask={count("pending") ? `Còn ${count("pending")} thiết bị chưa kiểm. Chốt rồi thì không sửa được nữa.` : "Chốt rồi thì không sửa được nữa."}
            action={async () => {
              await api("POST", `/inventories/${id}/close`);
              await refresh();
              toast("Đã chốt đợt kiểm kê");
            }}
          >
            Chốt kiểm kê
          </ActionButton>
        )}
      </div>
      <span className="meter">
        <i style={{ width: `${((all.length - count("pending")) / Math.max(1, all.length)) * 100}%` }} />
      </span>
      <Tabs<"all" | CheckResult>
        label="Kết quả"
        value={tab}
        onChange={setTab}
        items={[["all", `Tất cả ${all.length}`], ...(Object.keys(RESULTS) as CheckResult[]).map((key) => [key, `${RESULTS[key][0]} ${count(key)}`] as [CheckResult, string])]}
      />
      <input
        className="input !w-[260px]"
        type="search"
        aria-label="Tìm trong đợt kiểm kê"
        placeholder="Mã, model, người giữ, vị trí"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <Loaded query={items}>
        {() =>
          shown.length ? (
            <div className="overflow-x-auto">
              <table className="table min-w-[860px]">
                <thead>
                  <tr>
                    <th className="w-[11%]">Mã</th>
                    <th>Thiết bị</th>
                    <th className="w-[16%]">Người giữ</th>
                    <th className="w-[13%]">Vị trí</th>
                    <th className="w-[25%]">Kết quả</th>
                    <th className="w-[17%]">Ghi chú</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item, index) => (
                    <tr key={item.asset_id} style={order(index)}>
                      <th className="mono">
                        <Link className="link" to={`/assets/${item.asset_id}`}>
                          {item.tag}
                        </Link>
                      </th>
                      <td title={item.model}>{deviceName(item.type, item.model)}</td>
                      <td>{item.holder}</td>
                      <td>{item.location}</td>
                      <td>
                        {open ? (
                          <span className="flex gap-1" role="group" aria-label={`Kết quả ${item.tag}`}>
                            {(["found", "missing", "mismatch"] as const).map((key) => (
                              <Button key={key} small active={item.result === key} onClick={() => mark(item, { result: item.result === key ? "pending" : key })}>
                                {RESULTS[key][0]}
                              </Button>
                            ))}
                          </span>
                        ) : (
                          <Status tone={RESULTS[item.result][1]}>{RESULTS[item.result][0]}</Status>
                        )}
                      </td>
                      <td>
                        {open ? (
                          <input
                            className="input !h-6"
                            aria-label={`Ghi chú ${item.tag}`}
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
            <Empty title="Không có thiết bị nào ở mục này" />
          )
        }
      </Loaded>
    </Panel>
  );
}
