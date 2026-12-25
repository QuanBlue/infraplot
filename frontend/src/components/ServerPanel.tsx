import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../api/client";
import { type Issue, useProjects, useRefresh } from "../api/queries";
import type { ServerDetail, ServerRow } from "../api/types";
import { date } from "../lib/format";
import { ENVIRONMENTS, ISSUES, SERVER_STATUS } from "../lib/labels";
import { useMe } from "../me";
import { toast } from "./toast";
import { ActionButton, CopyButton, QuickPanel, Row, Status } from "./ui";

export function ServerStatusLabel({ server, live }: { server: Pick<ServerRow, "status">; live?: boolean }) {
  const [name, tone] = SERVER_STATUS[server.status];
  return (
    <Status tone={tone} live={live}>
      {name}
    </Status>
  );
}

export const useServer = (id: string | undefined) =>
  useQuery({ queryKey: ["servers", id], queryFn: () => api<ServerDetail>("GET", `/servers/${id}`), enabled: !!id });

export function ReviewButton({ server, small }: { server: Pick<ServerRow, "id" | "version">; small?: boolean }) {
  const refresh = useRefresh();
  return (
    <ActionButton
      small={small}
      action={async () => {
        await api("POST", `/servers/${server.id}/review`);
        await refresh();
        toast("Đã ghi nhận rà soát");
      }}
    >
      Đã rà soát
    </ActionButton>
  );
}

/** Quick look at one server beside a list. */
export function ServerPanel({ server, issues, onClose }: { server: ServerRow; issues: Issue[]; onClose: () => void }) {
  const { can } = useMe();
  const detail = useServer(server.id);
  const project = useProjects().data?.find((item) => item.id === server.project_id);
  return (
    <QuickPanel
      label="Xem nhanh server"
      title={server.name}
      status={<ServerStatusLabel server={server} live />}
      onClose={onClose}
      width={336}
    >
      <div className="cluster justify-between">
        <span className="mono !text-[17px] font-medium">{server.primary_ip ?? "Chưa có IP"}</span>
        {server.primary_ip && <CopyButton value={server.primary_ip} />}
      </div>
      {issues.length > 0 && (
        <div className="notice !flex-col !items-start !gap-1.5">
          {issues.map((issue) => (
            <Status key={issue.issue} tone="warn">
              {ISSUES[issue.issue]}
              {issue.issue === "not_reviewed" && `, lần cuối ${date(issue.detail)}`}
            </Status>
          ))}
          {can("servers.edit") && (
            <div className="cluster pt-1">
              {issues.some((issue) => issue.issue === "not_reviewed") && <ReviewButton small server={server} />}
              <Link className="btn btn--small" to={`/servers/${server.id}/edit`}>
                Sửa thông tin
              </Link>
            </div>
          )}
        </div>
      )}
      <div>
        <Row label="Dự án">{server.project_name}</Row>
        <Row label="Chức năng">{server.role}</Row>
        <Row label="Môi trường">{ENVIRONMENTS[server.environment]}</Row>
        <Row label="Owner">{server.owner}</Row>
        <Row label="BO">{server.bo}</Row>
        <Row label="VMID" mono>
          {server.vmid}
        </Row>
      </div>
      <div>
        <h3 className="pb-0.5">Service và port</h3>
        {detail.data?.ports.map((port) => (
          <div key={`${port.port}${port.protocol}`} className="field-row">
            <span className="!text-text">{port.service || "Chưa ghi service"}</span>
            <span className="mono">
              {port.port}/{port.protocol}
            </span>
          </div>
        ))}
        {detail.data?.ports.length === 0 && <p className="py-1.5 text-muted">Chưa khai báo port.</p>}
      </div>
      <div className="cluster">
        <Link className="btn btn--primary flex-1" to={`/servers/${server.id}`}>
          Xem chi tiết
        </Link>
        {!!project?.maps && (
          <Link className="btn" to={`/projects/${server.project_id}`}>
            Server map
          </Link>
        )}
      </div>
    </QuickPanel>
  );
}
