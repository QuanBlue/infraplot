import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api/client";
import { useBackups } from "../api/queries";
import type { AuditPage } from "../api/types";
import { History } from "../components/History";
import { toast } from "../components/toast";
import { ActionButton, Button, Empty, Loaded, Panel, Status, Tabs, order } from "../components/ui";
import { dateTime, fileSize } from "../lib/format";
import { ENTITIES } from "../lib/labels";
import { Select } from "./Servers";

export function System() {
  const [tab, setTab] = useState<"audit" | "backups">("audit");
  return (
    <Panel>
      <h1>Hệ thống</h1>
      <Tabs label="Hệ thống" value={tab} onChange={setTab} items={[["audit", "Nhật ký"], ["backups", "Sao lưu"]]} />
      <div key={tab} className="swap flex flex-col gap-3.5">
        {tab === "audit" ? <Audit /> : <Backups />}
      </div>
    </Panel>
  );
}

function Audit() {
  const [entity, setEntity] = useState("");
  const audit = useInfiniteQuery({
    queryKey: ["audit", entity],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams();
      if (pageParam) query.set("before", String(pageParam));
      if (entity) query.set("entity", entity);
      return api<AuditPage>("GET", `/audit?${query}`);
    },
    initialPageParam: 0,
    getNextPageParam: (page) => page.next,
  });
  return (
    <>
      <div className="cluster">
        <p className="flex-1 text-muted">Mọi thay đổi và lần đăng nhập. Không ai sửa hoặc xóa được nhật ký từ ứng dụng.</p>
        <Select
          label="Mọi loại"
          value={entity}
          onChange={setEntity}
          options={Object.entries(ENTITIES)
            .filter(([, name]) => name)
            .map(([key, name]) => [key, name.charAt(0).toUpperCase() + name.slice(1)] as const)}
        />
      </div>
      <Loaded query={audit}>{(data) => <History entries={data.pages.flatMap((page) => page.entries)} />}</Loaded>
      {audit.hasNextPage && (
        <Button className="self-start" disabled={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>
          {audit.isFetchingNextPage ? "Đang tải…" : "Xem cũ hơn"}
        </Button>
      )}
    </>
  );
}

function Backups() {
  const backups = useBackups();
  return (
    <Loaded query={backups}>
      {(data) =>
        data.configured ? (
          <>
            <div className="cluster">
              <div className="flex-1">
                <Status tone={data.stale ? "warn" : "ok"} live>
                  {data.stale ? "Chưa có bản sao lưu nào trong 26 giờ qua" : "Sao lưu hằng ngày đang chạy"}
                </Status>
                <p className="text-muted">
                  Bản sao lưu gồm toàn bộ dữ liệu và file đính kèm, đã mã hóa. Muốn khôi phục cần file khóa, hãy cất khóa ở nơi khác máy chủ này.
                </p>
                {!data.second_copy && <p className="text-muted">Chưa có nơi lưu thứ hai. Nếu hỏng ổ đĩa thì mất cả bản sao lưu.</p>}
              </div>
              <ActionButton
                variant="primary"
                action={async () => {
                  await api("POST", "/backups");
                  await backups.refetch();
                  toast("Đang sao lưu, danh sách tự cập nhật khi xong");
                }}
              >
                Sao lưu ngay
              </ActionButton>
            </div>
            {data.files.length ? (
              <table className="table max-w-[720px]">
                <thead>
                  <tr>
                    <th className="w-[30%]">Thời điểm</th>
                    <th>File</th>
                    <th className="w-[16%]">Dung lượng</th>
                  </tr>
                </thead>
                <tbody>
                  {data.files.map((file, index) => (
                    <tr key={file.name} style={order(index)}>
                      <th>{dateTime(file.at)}</th>
                      <td className="mono" title={file.name}>
                        {file.name}
                      </td>
                      <td>{fileSize(file.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <Empty title="Chưa có bản sao lưu nào">Bấm "Sao lưu ngay" để tạo bản đầu tiên.</Empty>
            )}
          </>
        ) : (
          <Empty title="Chưa bật sao lưu">Cài bằng deploy/setup.sh sẽ tự bật. Xem hướng dẫn trong docs/backup.md nếu bạn tự cấu hình.</Empty>
        )
      }
    </Loaded>
  );
}
