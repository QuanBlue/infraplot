import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import { type Saved, useContacts, useProjects, useRefresh } from "../api/queries";
import type { Contact, NewProject, Project, ProjectRow } from "../api/types";
import { Picker } from "../components/Picker";
import { toast } from "../components/toast";
import { Button, Dialog, Empty, Field, Form, Loaded, Panel, Status, TextField, order } from "../components/ui";
import { date, matches } from "../lib/format";
import { useMe } from "../me";

export function Projects() {
  const { can } = useMe();
  const navigate = useNavigate();
  const projects = useProjects();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const editable = can("projects.edit");
  return (
    <Panel className="!gap-5 !px-6 !py-5">
      <div className="cluster">
        <h1 className="flex-1">Dự án</h1>
        <input
          className="input !w-[240px]"
          type="search"
          aria-label="Lọc dự án"
          placeholder="Tên, mã hoặc owner"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button active={archived} onClick={() => setArchived(!archived)}>
          Đã lưu trữ
        </Button>
        {editable && (
          <Button variant="primary" onClick={() => setParams({ new: "" })}>
            Tạo dự án
          </Button>
        )}
      </div>
      <Loaded query={projects}>
        {(data) => {
          const found = data.filter(
            (project) => project.archived === archived && matches(query, project.name, project.code, project.owner, project.bo),
          );
          if (!found.length) {
            return query ? (
              <Empty title="Không có dự án nào khớp">
                <Button onClick={() => setQuery("")}>Xóa bộ lọc</Button>
              </Empty>
            ) : (
              <Empty title={archived ? "Không có dự án nào đã lưu trữ" : "Chưa có dự án nào"}>
                {!archived && (editable ? "Mỗi server thuộc một dự án, nên hãy tạo dự án trước." : "Nhờ nhóm IT thêm bạn vào dự án cần xem.")}
              </Empty>
            );
          }
          return (
            <>
              <div className="overflow-x-auto">
                <table className="table min-w-[640px]">
                  <thead>
                    <tr>
                      <th className="w-[30%]">Dự án</th>
                      <th className="w-[14%]">Mã</th>
                      <th className="w-[9%]">Server</th>
                      <th>Owner</th>
                      <th>BO</th>
                      <th className="w-[11%]">Server map</th>
                      <th className="w-[11%]">Cập nhật</th>
                    </tr>
                  </thead>
                  <tbody>
                    {found.map((project, index) => (
                      <tr key={project.id} data-href="" style={order(index)} onClick={() => navigate(`/projects/${project.id}`)}>
                        <th title={project.name}>
                          <Link to={`/projects/${project.id}`}>{project.name}</Link>
                        </th>
                        <td className="mono">{project.code}</td>
                        <td>{project.servers}</td>
                        <td>{project.owner ?? <Status tone="warn">Chưa có</Status>}</td>
                        <td>{project.bo ?? <Status tone="warn">Chưa có</Status>}</td>
                        <td>{project.maps ? `${project.maps} sơ đồ` : <span className="text-muted">Chưa vẽ</span>}</td>
                        <td>{date(project.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-muted">{found.length} dự án</p>
            </>
          );
        }}
      </Loaded>
      {params.has("new") && editable && (
        <ProjectDialog onClose={() => setParams({})} onSaved={(project) => navigate(`/projects/${project.id}`)} />
      )}
    </Panel>
  );
}

export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project?: ProjectRow;
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  const refresh = useRefresh();
  const contacts = useContacts();
  const [owner, setOwner] = useState(project?.owner_id ?? "");
  const [bo, setBo] = useState(project?.bo_id ?? "");
  const people = (contacts.data ?? [])
    .filter((item) => item.active || item.id === owner || item.id === bo)
    .map((item) => ({ id: item.id, name: item.name, detail: item.email || item.department }));
  const addPerson = async (name: string) => {
    const contact: Contact = { kind: "person", name, email: "", phone: "", department: "", active: true };
    const saved = await api<Saved<Contact>>("POST", "/contacts", contact);
    await contacts.refetch();
    return saved.id;
  };
  return (
    <Dialog title={project ? "Sửa dự án" : "Tạo dự án"} onClose={onClose}>
      <Form
        submit={project ? "Lưu" : "Tạo dự án"}
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async (values) => {
          const input: NewProject = {
            code: values.code ?? "",
            name: values.name ?? "",
            description: values.description ?? "",
            owner_id: owner || null,
            bo_id: bo || null,
          };
          const saved = project
            ? await api<Project>("PATCH", `/projects/${project.id}`, { ...input, archived: project.archived, version: project.version })
            : await api<Project>("POST", "/projects", input);
          await refresh();
          toast(`Đã lưu ${saved.name}`);
          onSaved(saved);
        }}
      >
        <Field label="Tên dự án" name="name" defaultValue={project?.name} required maxLength={200} autoFocus />
        <Field label="Mã dự án" name="code" defaultValue={project?.code} className="mono" required maxLength={40} hint="Ngắn, không trùng, dùng trong báo cáo và file CSV." />
        <Picker label="Owner" name="owner_id" value={owner} onChange={setOwner} options={people} onCreate={addPerson} />
        <Picker label="BO" name="bo_id" value={bo} onChange={setBo} options={people} onCreate={addPerson} />
        <TextField label="Mô tả" name="description" defaultValue={project?.description} />
      </Form>
    </Dialog>
  );
}
