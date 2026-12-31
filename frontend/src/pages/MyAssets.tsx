import { ProfileHover } from "../components/ProfileCard";
import { useMe } from "../me";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useRefresh } from "../api/queries";
import type { MyAsset } from "../api/types";
import { toast } from "../components/toast";
import { ActionButton, Empty, Loaded, Panel, Status } from "../components/ui";
import { date, deviceName } from "../lib/format";
import { useT } from "../lib/i18n";

export function MyAssets() {
  const t = useT();
  const { user } = useMe();
  const refresh = useRefresh();
  const assets = useQuery({ queryKey: ["my-assets"], queryFn: () => api<MyAsset[]>("GET", "/my/assets") });
  return (
    <Panel>
      <h1>{t("Thiết bị của tôi", "My devices")}</h1>
      <div className="text-muted"><ProfileHover userId={user.id} name={user.name} account={user.username} /></div>
      <Loaded query={assets} skeleton="cards">
        {(data) =>
          data.length ? (
            <ul className="flex max-w-[720px] flex-col">
              {data.map((asset) => (
                <li id={asset.id} key={asset.assignment_id} className="target:bg-subtle cluster list-none border-b border-border py-3">
                  <span className="min-w-0 flex-1">
                    <b className="mono">{asset.tag}</b> <span>{deviceName(asset.type, asset.model)}</span>
                    <span className="block text-muted">
                      {asset.serial && `Serial ${asset.serial}, `}
                      {t(`nhận ngày ${date(asset.assigned_at)}`, `assigned ${date(asset.assigned_at)}`)}
                    </span>
                  </span>
                  {asset.confirmed_at ? (
                    <Status tone="ok">{t(`Đã xác nhận ${date(asset.confirmed_at)}`, `Confirmed ${date(asset.confirmed_at)}`)}</Status>
                  ) : (
                    <ActionButton
                      variant="primary"
                      action={async () => {
                        await api("POST", `/my/assets/${asset.assignment_id}/confirm`);
                        await refresh();
                        toast(t(`Đã xác nhận ${asset.tag}`, `Confirmed ${asset.tag}`));
                      }}
                    >
                      {t("Tôi đã nhận máy này", "I received this device")}
                    </ActionButton>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={t("Bạn chưa giữ thiết bị nào", "No devices assigned to you")}>
              {t("Nếu bạn đang dùng máy của công ty mà không thấy ở đây, hãy báo cho nhóm IT.", "If you're using a company device that isn't listed here, please contact IT.")}
            </Empty>
          )
        }
      </Loaded>
    </Panel>
  );
}
