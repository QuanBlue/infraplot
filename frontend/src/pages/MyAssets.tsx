import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useRefresh } from "../api/queries";
import type { MyAsset } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Empty, Loaded, Panel, Status, order } from "../components/ui";
import { date, deviceName } from "../lib/format";

export function MyAssets() {
  const refresh = useRefresh();
  const assets = useQuery({ queryKey: ["my-assets"], queryFn: () => api<MyAsset[]>("GET", "/my/assets") });
  return (
    <Panel>
      <h1>Thiết bị của tôi</h1>
      <Loaded query={assets}>
        {(data) =>
          data.length ? (
            <ul className="flex max-w-[720px] flex-col">
              {data.map((asset, index) => (
                <li key={asset.assignment_id} style={order(index)} className="cluster list-none border-b border-border py-3">
                  <span className="min-w-0 flex-1">
                    <b className="mono">{asset.tag}</b> <span>{deviceName(asset.type, asset.model)}</span>
                    <span className="block text-muted">
                      {asset.serial && `Serial ${asset.serial}, `}nhận ngày {date(asset.assigned_at)}
                    </span>
                  </span>
                  {asset.confirmed_at ? (
                    <Status tone="ok">Đã xác nhận {date(asset.confirmed_at)}</Status>
                  ) : (
                    <ActionButton
                      variant="primary"
                      action={async () => {
                        await api("POST", `/my/assets/${asset.assignment_id}/confirm`);
                        await refresh();
                        toast(`Đã xác nhận ${asset.tag}`);
                      }}
                    >
                      Tôi đã nhận máy này
                    </ActionButton>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Bạn chưa giữ thiết bị nào">Nếu bạn đang dùng máy của công ty mà không thấy ở đây, hãy báo cho nhóm IT.</Empty>
          )
        }
      </Loaded>
    </Panel>
  );
}
