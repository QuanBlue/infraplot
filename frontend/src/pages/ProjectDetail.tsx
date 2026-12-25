import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects, useRefresh, useServers } from "../api/queries";
import type { MapSummary, MapView, Person } from "../api/types";
import { MapPreview } from "../components/MapPreview";
import { ServerStatusLabel } from "../components/ServerPanel";
import { toast } from "../components/toast";
import {
  ActionButton,
  Button,
  Count,
  Dialog,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loaded,
  Loading,
  Panel,
  Row,
  Status,
  order,
} from "../components/ui";
import { ago, matches } from "../lib/format";
import { ENVIRONMENTS } from "../lib/labels";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";
import { ProjectDialog } from "./Projects";

const SHOWN = 15;

export function ProjectDetail() {
  const { id = "" } = useParams();
  const { can } = useMe();
  const navigate = useNavigate();
  const refresh = useRefresh();
  const [, setScope] = useProjectScope();
  const projects = useProjects();
  const servers = useServers();
  const issues = useIssues();
  const maps = useQuery({ queryKey: ["maps", id], queryFn: () => api<MapSummary[]>("GET", `/projects/${id}/maps`) });
  const members = useQuery({ queryKey: ["members", id], queryFn: () => api<Person[]>("GET", `/projects/${id}/members`) });
  const [dialog, setDialog] = useState<"edit" | "members" | "map" | null>(null);
  const close = () => setDialog(null);
  const project = projects.data?.find((item) => item.id === id);

  if (!project) {
    return (
      <Panel>
        {projects.isPending ? <Loading /> : <Empty title="Không tìm thấy dự án">Dự án này không tồn tại, hoặc bạn không có quyền xem.</Empty>}
      </Panel>
    );
  }
  const editable = can("projects.edit");
  const mine = (servers.data ?? []).filter((server) => server.project_id === id && server.status !== "retired");
  const broken = new Set((issues.data ?? []).filter((issue) => issue.project_id === id).map((issue) => issue.id));

  return (
    <>
      <Panel className="!gap-6">
        <div className="cluster !items-start">
          <div className="min-w-0 flex-1">
            <h1 className="!whitespace-normal">{project.name}</h1>
            <span className="mono text-muted">{project.code}</span>
            {project.archived && <Status tone="off"> Đã lưu trữ</Status>}
          </div>
          {can("servers.edit") && !project.archived && (
            <Link className="btn" to={`/servers/new?project=${id}`}>
              Thêm server
            </Link>
          )}
          {editable && <Button onClick={() => setDialog("edit")}>Sửa dự án</Button>}
        </div>
        {project.description && <p className="max-w-[680px] whitespace-pre-wrap">{project.description}</p>}

        <section>
          <div className="cluster pb-2">
            <h2 className="flex-1">Server map</h2>
            {can("maps.edit") && <Button onClick={() => setDialog("map")}>Tạo sơ đồ</Button>}
          </div>
          <ErrorMessage error={maps.error} />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3">
            {maps.data?.map((map) => (
              <Link
                key={map.id}
                to={`/projects/${id}/maps/${map.id}`}
                className="swap group overflow-hidden rounded-[3px] border border-border transition-colors hover:border-accent"
              >
                <MapPreview id={map.id} />
                <span className="flex justify-between gap-3 border-t border-border px-3 py-2">
                  <b className="truncate group-hover:text-accent">{map.name}</b>
                  <span className="whitespace-nowrap text-muted">{ago(map.updated_at)}</span>
                </span>
              </Link>
            ))}
          </div>
          {maps.data?.length === 0 && (
            <p className="text-muted">
              Chưa có sơ đồ.{can("maps.edit") && " Bấm Tạo sơ đồ, hệ thống có thể tự xếp sẵn server theo dải mạng."}
            </p>
          )}
        </section>

        <section>
          <div className="cluster pb-1">
            <h2 className="flex-1">Server</h2>
            {mine.length > SHOWN && (
              <Link className="link" to="/servers" onClick={() => setScope(id)}>
                Xem đủ {mine.length} server
              </Link>
            )}
          </div>
          {mine.length > 0 ? (
            <table className="table">
              <thead>
                <tr>
                  <th className="w-[28%] max-[760px]:!w-[38%]">Tên</th>
                  <th className="w-[18%] max-[760px]:!w-[34%]">IP</th>
                  <th className="hide-mobile">Chức năng</th>
                  <th className="hide-mobile">Môi trường</th>
                  <th className="w-[18%] max-[760px]:!w-[28%]">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {mine.slice(0, SHOWN).map((server, index) => (
                  <tr key={server.id} data-href="" style={order(index)} onClick={() => navigate(`/servers/${server.id}`)}>
                    <th>
                      <Link to={`/servers/${server.id}`}>{server.name}</Link>
                    </th>
                    <td className="mono">{server.primary_ip}</td>
                    <td className="hide-mobile">{server.role}</td>
                    <td className="hide-mobile">{ENVIRONMENTS[server.environment]}</td>
                    <td>
                      <ServerStatusLabel server={server} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted">Dự án này chưa có server.</p>
          )}
        </section>
      </Panel>
      <section className="panel flex w-[272px] flex-none flex-col gap-5 self-start p-4 max-[1180px]:!w-full">
        <div>
          <Row label="Server đang dùng">
            <Count value={mine.length} />
          </Row>
          <Row label="Cần xử lý">
            <Count value={broken.size} />
          </Row>
          <Row label="Owner">{project.owner}</Row>
          <Row label="BO">{project.bo}</Row>
        </div>
        <div>
          <div className="cluster pb-1">
            <h3 className="flex-1">Người được xem</h3>
            {editable && (
              <Button small onClick={() => setDialog("members")}>
                Chọn
              </Button>
            )}
          </div>
          <ErrorMessage error={members.error} />
          {members.data?.map((person) => (
            <div key={person.id} className="border-b border-border py-1.5">
              {person.name}
              <br />
              <span className="[overflow-wrap:anywhere] text-muted">{person.email}</span>
            </div>
          ))}
          {members.data?.length === 0 && <p className="text-muted">Ngoài IT và quản trị viên, chưa ai xem được dự án này.</p>}
        </div>
        {editable && (
          <ActionButton
            ask={project.archived ? undefined : "Dự án lưu trữ không nhận server mới và không hiện trong danh sách chọn. Mở lại được bất cứ lúc nào."}
            action={async () => {
              const { code, name, description, owner_id, bo_id, archived, version } = project;
              await api("PATCH", `/projects/${id}`, { code, name, description, owner_id, bo_id, archived: !archived, version });
              await refresh();
              toast(archived ? "Đã mở lại dự án" : "Đã lưu trữ dự án");
            }}
          >
            {project.archived ? "Mở lại dự án" : "Lưu trữ dự án"}
          </ActionButton>
        )}
      </section>

      {dialog === "edit" && (
        <ProjectDialog project={project} onClose={close} onSaved={close} />
      )}
      {dialog === "members" && members.data && <Members id={id} selected={members.data} onClose={close} />}
      {dialog === "map" && (
        <Dialog title="Tạo sơ đồ" onClose={close}>
          <Form
            submit="Tạo và mở"
            actions={<Button onClick={close}>Hủy</Button>}
            onSubmit={async (values) => {
              const view = await api<MapSummary | MapView>("POST", `/projects/${id}/maps`, values);
              await refresh();
              navigate(`/projects/${id}/maps/${"map" in view ? view.map.id : view.id}`);
            }}
          >
            <Field label="Tên sơ đồ" name="name" defaultValue={maps.data?.length ? "" : "Tổng quan"} required maxLength={100} autoFocus />
          </Form>
        </Dialog>
      )}
    </>
  );
}

function Members({ id, selected, onClose }: { id: string; selected: Person[]; onClose: () => void }) {
  const refresh = useRefresh();
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(selected.map((person) => person.id)));
  const [query, setQuery] = useState("");
  const people = useQuery({ queryKey: ["directory"], queryFn: () => api<Person[]>("GET", "/directory") });
  return (
    <Dialog title="Người được xem dự án" onClose={onClose}>
      <p className="text-muted">Họ xem được server và sơ đồ của dự án này, không sửa được.</p>
      <Loaded query={people}>
        {(data) => (
          <Form
            submit={`Lưu ${ids.size} người`}
            actions={<Button onClick={onClose}>Hủy</Button>}
            onSubmit={async () => {
              await api("PUT", `/projects/${id}/members`, { user_ids: [...ids] });
              await refresh();
              toast("Đã lưu người được xem");
              onClose();
            }}
          >
            <input className="input" type="search" aria-label="Tìm người" placeholder="Tên hoặc email" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="max-h-80 overflow-y-auto">
              {data
                .filter((person) => matches(query, person.name, person.email))
                .map((person) => (
                  <label key={person.id} className="list-item">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={ids.has(person.id)}
                      onChange={() => {
                        const next = new Set(ids);
                        if (!next.delete(person.id)) next.add(person.id);
                        setIds(next);
                      }}
                    />
                    <span className="flex-1">{person.name}</span>
                    <span className="truncate text-muted">{person.email}</span>
                  </label>
                ))}
            </div>
          </Form>
        )}
      </Loaded>
    </Dialog>
  );
}
