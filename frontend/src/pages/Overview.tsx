import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useMemo, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { useIssues, useProjects, useServers } from "../api/queries";
import type { AuditEntry, ServerRow } from "../api/types";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { ServerPanel, ServerStatusLabel } from "../components/ServerPanel";
import { Button, Count, Empty, Loaded, Status, Tabs, order } from "../components/ui";
import { matches } from "../lib/format";
import { ENVIRONMENTS, ISSUES } from "../lib/labels";
import { useProjectScope } from "../lib/store";
import { useMe } from "../me";

/** How many servers a project shows before linking to the full list. */
const PER_PROJECT = 30;

export function Overview() {
  const { can } = useMe();
  const [scope, setScope] = useProjectScope();
  const servers = useServers();
  const projects = useProjects();
  const issues = useIssues();
  const changes = useQuery({
    queryKey: ["changes"],
    queryFn: () => api<AuditEntry[]>("GET", "/changes"),
    enabled: can("servers.edit"),
  });
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState("");

  const byServer = useMemo(() => {
    const map = new Map<string, NonNullable<typeof issues.data>>();
    for (const issue of issues.data ?? []) {
      if (issue.entity === "server") map.set(issue.id, [...(map.get(issue.id) ?? []), issue]);
    }
    return map;
  }, [issues.data]);

  const inScope = (servers.data ?? []).filter((server) => !scope || server.project_id === scope);
  const live = inScope.filter((server) => server.status !== "retired");
  const withIssue = (kind: string) => inScope.filter((server) => byServer.get(server.id)?.some((issue) => issue.issue === kind));
  const shown = (tab === "all" ? live : withIssue(tab)).filter((server) =>
    matches(query, server.name, server.ips, server.vmid, server.owner, server.project, server.project_name),
  );
  const filtering = !!query || tab !== "all";
  const groups = (projects.data ?? [])
    .filter((project) => !scope || project.id === scope)
    .map((project) => ({ project, servers: shown.filter((server) => server.project_id === project.id) }))
    .filter((group) => group.servers.length || (!filtering && !group.project.archived));
  const isOpen = (id: string, index: number) => opened[id] ?? (filtering || !!scope || index === 0);
  const setAll = (value: boolean) => setOpened(Object.fromEntries(groups.map((group) => [group.project.id, value])));
  const current = inScope.find((server) => server.id === selected);
  const needsWork = inScope.filter((server) => byServer.has(server.id)).length;

  /** Arrow keys walk the tree the way file managers do. */
  const walk = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(".tree-node");
    if (!button) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const all = [...event.currentTarget.querySelectorAll<HTMLElement>(".tree-node")];
      all[all.indexOf(button) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
    const expanded = button.getAttribute("aria-expanded");
    if ((event.key === "ArrowRight" && expanded === "false") || (event.key === "ArrowLeft" && expanded === "true")) {
      event.preventDefault();
      button.click();
    }
  };

  return (
    <>
      <div className="panel flex min-w-0 flex-[1_1_0] flex-col gap-4 px-5 pt-4 pb-6">
        <div className="cluster !gap-x-7 !items-baseline">
          <h1 className="flex-1">Tổng quan</h1>
          <span>
            <Count value={live.length} /> <span className="text-muted">server</span>
          </span>
          <span>
            <Count value={scope ? 1 : (projects.data ?? []).filter((project) => !project.archived).length} />{" "}
            <span className="text-muted">dự án</span>
          </span>
          <span>
            <Count value={needsWork} /> <span className="text-muted">cần xử lý</span>
          </span>
        </div>
        <Tabs
          label="Lọc theo việc cần xử lý"
          value={tab}
          onChange={(value) => {
            setTab(value);
            setOpened({});
          }}
          items={[
            ["all", `Tất cả ${live.length}`],
            ...["not_reviewed", "no_ports", "retired_with_ip", "inactive_contact"]
              .map((kind) => [kind, withIssue(kind).length] as const)
              .filter(([kind, count]) => count || kind === tab)
              .map(([kind, count]) => [kind, `${ISSUES[kind]} ${count}`] as [string, string]),
          ]}
        />
        <div className="cluster">
          <input
            className="input !w-[260px]"
            type="search"
            aria-label="Lọc cây dự án"
            placeholder="Lọc dự án, server, IP, owner"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {filtering && (
            <button type="button" className="link" onClick={() => (setQuery(""), setTab("all"))}>
              Xóa bộ lọc
            </button>
          )}
          <div className="flex-1" />
          <Button variant="quiet" onClick={() => setAll(true)}>
            Mở hết
          </Button>
          <Button variant="quiet" onClick={() => setAll(false)}>
            Thu hết
          </Button>
        </div>
        <Loaded query={servers.data && projects.data ? servers : projects.data ? servers : { ...projects, data: undefined }}>
          {() =>
            groups.length ? (
              <div className="overflow-x-auto">
                <table className={`table tree ${current ? "is-compact" : ""}`}>
                  <thead>
                    <tr>
                      <th className="w-[31%]">Dự án, server</th>
                      <th className="w-[12%]">IP</th>
                      <th className="col-func w-[11%]">Chức năng</th>
                      <th className="col-env w-[9%]">Môi trường</th>
                      <th className="col-own w-[14%]">Owner</th>
                      <th className="col-iss w-[14%]">Cần xử lý</th>
                      <th className="w-[9%]">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody onKeyDown={walk}>
                    {groups.map(({ project, servers: rows }, index) => {
                      const open = isOpen(project.id, index);
                      const visible = open ? rows.slice(0, PER_PROJECT) : [];
                      const broken = rows.filter((server) => byServer.has(server.id)).length;
                      return [
                        <tr
                          key={project.id}
                          className="tree-project"
                          onClick={() => setOpened({ ...opened, [project.id]: !open })}
                        >
                          <th title={project.name}>
                            <button type="button" className="tree-node" aria-expanded={open}>
                              <Icon name="right" className={`chevron ${open ? "rotate-90" : ""}`} />
                              <Icon name="folder" size={16} />
                              <b>{project.name}</b>
                              <span className="whitespace-nowrap text-muted">{rows.length}</span>
                            </button>
                          </th>
                          <td />
                          <td className="col-func" />
                          <td className="col-env" />
                          <td className="col-own">{project.owner}</td>
                          <td className="col-iss">{broken > 0 && <Status tone="warn">{broken} server</Status>}</td>
                          <td />
                        </tr>,
                        ...visible.map((server, row) => (
                          <ServerLine
                            key={server.id}
                            server={server}
                            index={row}
                            last={row === visible.length - 1 && rows.length <= PER_PROJECT}
                            issue={byServer.get(server.id)?.map((issue) => ISSUES[issue.issue]).join(", ")}
                            selected={server.id === selected}
                            onPick={() => setSelected(server.id === selected ? "" : server.id)}
                          />
                        )),
                        open && rows.length > PER_PROJECT && (
                          <tr key={`${project.id}more`} className="tree-server">
                            <th colSpan={7}>
                              <Link className="tree-node text-accent" to="/servers" onClick={() => setScope(project.id)}>
                                <span className="tree-line is-last" />
                                Xem đủ {rows.length} server
                              </Link>
                            </th>
                          </tr>
                        ),
                        open && !rows.length && (
                          <tr key={`${project.id}none`} className="tree-server">
                            <th colSpan={7}>
                              <span className="tree-node text-muted">
                                <span className="tree-line is-last" />
                                Chưa có server
                              </span>
                            </th>
                          </tr>
                        ),
                      ];
                    })}
                  </tbody>
                </table>
              </div>
            ) : filtering ? (
              <Empty title="Không có dự án hay server nào khớp">
                <Button onClick={() => (setQuery(""), setTab("all"))}>Xóa bộ lọc</Button>
              </Empty>
            ) : (
              <Start />
            )
          }
        </Loaded>
        {changes.data && changes.data.length > 0 && (
          <section className="pt-2">
            <h2 className="pb-1">Thay đổi gần đây</h2>
            <History entries={changes.data.slice(0, 12)} />
          </section>
        )}
      </div>
      {current && <ServerPanel key={current.id} server={current} issues={byServer.get(current.id) ?? []} onClose={() => setSelected("")} />}
    </>
  );
}

function ServerLine(props: {
  server: ServerRow;
  index: number;
  last: boolean;
  issue: string | undefined;
  selected: boolean;
  onPick: () => void;
}) {
  const { server, issue } = props;
  return (
    <tr className={`tree-server ${props.selected ? "is-selected" : ""}`} style={order(props.index)} onClick={props.onPick}>
      <th title={server.name}>
        <button type="button" className="tree-node">
          <span className={`tree-line ${props.last ? "is-last" : ""}`} />
          <Icon name="server" />
          <span className="row-name">{server.name}</span>
        </button>
      </th>
      <td className="mono">{server.primary_ip}</td>
      <td className="col-func">{server.role}</td>
      <td className="col-env">{ENVIRONMENTS[server.environment]}</td>
      <td className="col-own" title={server.owner}>
        {server.owner}
      </td>
      <td className="col-iss" title={issue}>
        {issue && <Status tone="warn">{issue}</Status>}
      </td>
      <td>
        <ServerStatusLabel server={server} />
      </td>
    </tr>
  );
}

/** First steps for an empty installation. */
function Start() {
  const { can } = useMe();
  if (!can("servers.edit")) return <Empty title="Bạn chưa được thêm vào dự án nào">Nhờ nhóm IT thêm bạn vào dự án cần xem.</Empty>;
  return (
    <Empty title="Chưa có dữ liệu">
      <span>Làm lần lượt ba bước này, mỗi bước chỉ vài phút.</span>
      <div className="cluster justify-center">
        <Link className="btn" to="/lists">
          1. Tạo danh mục
        </Link>
        <Link className="btn" to="/projects?new">
          2. Tạo dự án
        </Link>
        <Link className="btn btn--primary" to="/servers/new">
          3. Thêm server
        </Link>
      </div>
    </Empty>
  );
}
