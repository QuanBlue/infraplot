import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Me, Project, ProjectDocDetail, ProjectDocRow, ProjectWikiHubBinding, WikiHubPageDetail, WikiHubPageList } from "../api/types";
import { ProjectDocs } from "../components/ProjectDocs";
import { WikiHubSettingsTab } from "../components/WikiHubSettings";
import { MarkdownView, diffLines, sanitizeWikiHtml } from "../lib/markdown";
import { MeContext } from "../me";

const sampleProject: Project = {
  id: "proj-1",
  code: "DMS",
  name: "DMS Platform",
  description: "Main platform",
  summary: "",
  category: "Core",
  icon_name: null,
  icon_color: null,
  icon_data: null,
  links: [],
  owner_id: null,
  pm_id: null,
  bo_id: null,
  app_bo_id: null,
  deploy_dev_id: null,
  project_dev_id: null,
  archived: false,
  version: 1,
  updated_at: "2026-12-30T00:00:00Z",
};

const memberMe: Me = {
  user: {
    id: "u-member",
    username: "member",
    name: "Regular Member",
    email: "member@example.com",
    role: "user",
    must_change_password: false,
    two_factor: false,
    receive_emails: false,
    avatar_version: 0,
  },
  next_step: null,
  permissions: ["projects.view", "projects.edit", "servers.edit"],
  owner_projects: [],
  bo_projects: [],
};

const ownerMe: Me = {
  ...memberMe,
  user: { ...memberMe.user, id: "u-owner", username: "owner", name: "Project Owner", email: "owner@example.com" },
  owner_projects: ["proj-1"],
};

const superAdminMe: Me = {
  ...memberMe,
  user: { ...memberMe.user, id: "u-sa", username: "admin", name: "Super Admin", email: "admin@example.com", role: "superadmin" },
};

function setup(responder?: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (responder) return responder(url, init);
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });

  function render(content: ReactNode, me: Me, path = "/projects/proj-1?tab=docs") {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <MeContext value={me}>
            <MemoryRouter initialEntries={[path]}>{content}</MemoryRouter>
          </MeContext>
        </QueryClientProvider>,
      ),
    );
  }

  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
    client.clear();
    vi.unstubAllGlobals();
  });

  return { client, fetchMock, box, render };
}

test("sanitizeWikiHtml strips scripts, event handlers, and javascript URLs while resolving relative links", () => {
  const dirty = `
    <h1>Runbook</h1>
    <script>alert('xss')</script>
    <p onclick="evil()">Check <a href="/spaces/OPS/pages/db">DB Guide</a> and <a href="javascript:alert(1)">bad</a></p>
    <img src="/uploads/arch.png" onerror="alert(2)" alt="Arch" />
  `;
  const clean = sanitizeWikiHtml(dirty, "https://wiki.company.local");
  expect(clean).not.toContain("<script");
  expect(clean).not.toContain("onclick");
  expect(clean).not.toContain("onerror");
  expect(clean).not.toContain("javascript:");
  expect(clean).toContain('href="https://wiki.company.local/spaces/OPS/pages/db"');
  expect(clean).toContain('target="_blank"');
  expect(clean).toContain('rel="noopener noreferrer"');
  expect(clean).toContain('src="https://wiki.company.local/uploads/arch.png"');
});

test("diffLines computes added, deleted, and unchanged lines", () => {
  const res = diffLines("alpha\nbeta\ngamma", "alpha\nbeta2\ngamma\ndelta");
  expect(res).toEqual([
    { kind: "same", text: "alpha" },
    { kind: "del", text: "beta" },
    { kind: "add", text: "beta2" },
    { kind: "same", text: "gamma" },
    { kind: "add", text: "delta" },
  ]);
});

test("MarkdownView renders headings, checklists, tables, and fenced code blocks", () => {
  const { box, render } = setup();
  const md = [
    "# Failover Runbook",
    "",
    "- [x] Verify backup",
    "- [ ] Promote standby",
    "",
    "```bash",
    "pg_ctl promote",
    "```",
  ].join("\n");
  render(<MarkdownView content={md} />, memberMe);
  expect(box.textContent).toContain("Failover Runbook");
  expect(box.textContent).toContain("Verify backup");
  expect(box.textContent).toContain("Promote standby");
  expect(box.textContent).toContain("pg_ctl promote");
});

test("ProjectDocs enforces read-only UI for members and allows edits & WikiHub preview", async () => {
  const docRow: ProjectDocRow = {
    id: "doc-1",
    project_id: "proj-1",
    title: "PostgreSQL Failover",
    category: "backup_dr",
    tags: ["postgres", "dr"],
    kind: "markdown",
    status: "published",
    pinned: true,
    restricted: false,
    version: 2,
    created_by: "owner@example.com",
    updated_by: "owner@example.com",
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
    file_count: 1,
    revision_count: 2,
    excerpt: "Steps to promote standby",
  };

  const docDetail: ProjectDocDetail = {
    doc: {
      ...docRow,
      content: "## Recovery\nRun `pg_ctl promote` safely.",
    },
    files: [
      {
        id: "file-1",
        doc_id: "doc-1",
        name: "topology.pdf",
        mime: "application/pdf",
        size: 10240,
        version: 1,
        uploaded_by: "owner@example.com",
        created_at: "2026-12-30T00:00:00Z",
      },
    ],
    revision_count: 2,
  };

  const binding: ProjectWikiHubBinding = {
    project_id: "proj-1",
    configured: true,
    public_url: "https://wiki.company.local",
    can_write: true,
    site_name: "Company WikiHub",
    space_key: "OPS",
    space_name: "Operations",
    root_page_id: "",
    root_page_title: "",
    pinned_pages: [],
    updated_by: "owner@example.com",
    updated_at: "2026-12-30T00:00:00Z",
  };

  const wikiPages: WikiHubPageList = {
    space_key: "OPS",
    space_name: "Operations",
    public_url: "https://wiki.company.local",
    pages: [
      {
        id: "wp-1",
        space_key: "OPS",
        parent_id: null,
        slug: "incident-guide",
        title: "Incident Escalation Guide",
        status: "published",
        updated_at: "2026-12-30T00:00:00Z",
        updated_by_name: "Admin",
        position: 0,
        excerpt: "Who to page",
      },
    ],
  };

  const wikiDetail: WikiHubPageDetail = {
    id: "wp-1",
    space_key: "OPS",
    space_name: "Operations",
    parent_id: null,
    slug: "incident-guide",
    title: "Incident Escalation Guide",
    status: "published",
    content_html: "<p>Call on-call engineer immediately.</p>",
    content_text: "Call on-call engineer immediately.",
    updated_at: "2026-12-30T00:00:00Z",
    updated_by_name: "Admin",
    url_path: "/spaces/OPS/pages/incident-guide",
    external_url: "https://wiki.company.local/spaces/OPS/pages/incident-guide",
  };

  const { box, render } = setup((url) => {
    if (url === "/api/v1/projects/proj-1/docs") return Response.json([docRow]);
    if (url === "/api/v1/docs/doc-1") return Response.json(docDetail);
    if (url === "/api/v1/projects/proj-1/wikihub") return Response.json(binding);
    if (url === "/api/v1/projects/proj-1/wikihub/pages") return Response.json(wikiPages);
    if (url === "/api/v1/projects/proj-1/wikihub/page?page_id=wp-1") return Response.json(wikiDetail);
    return Response.json([]);
  });

  // Member (even with projects.edit permission group!) gets read-only UI.
  render(
    <Routes>
      <Route path="/projects/:id" element={<ProjectDocs project={sampleProject} />} />
    </Routes>,
    memberMe,
  );
  await vi.waitFor(() => {
    expect(box.textContent).toContain("PostgreSQL Failover");
    expect(box.textContent).toContain("pg_ctl promote");
    expect(box.textContent).toContain("topology.pdf");
    expect(box.textContent).toContain("Incident Escalation Guide");
  });
  expect(box.textContent).not.toContain("Upload file");
  expect(box.textContent).not.toContain("Tải tệp lên");
  expect(box.textContent).not.toContain("New WikiHub page");
  expect(box.textContent).not.toContain("Tạo trang WikiHub");

  // Click WikiHub page to open read-only preview + external edit button.
  const wikiBtn = Array.from(box.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Incident Escalation Guide"),
  );
  expect(wikiBtn).toBeTruthy();
  act(() => {
    wikiBtn?.click();
  });
  await vi.waitFor(() => {
    expect(box.textContent).toContain("Call on-call engineer immediately.");
  });
  const extLink = box.querySelector('a[href="https://wiki.company.local/spaces/OPS/pages/incident-guide"]');
  expect(extLink).toBeTruthy();

  // Owner sees write & WikiHub management actions.
  render(
    <Routes>
      <Route path="/projects/:id" element={<ProjectDocs project={sampleProject} />} />
    </Routes>,
    ownerMe,
  );
  await vi.waitFor(() => {
    expect(box.textContent).toMatch(/Tải tệp lên|Upload file/);
    expect(box.textContent).toMatch(/Tạo trang WikiHub|New WikiHub page/);
  });
});

test("WikiHubSettingsTab loads settings and displays connection test result", async () => {
  const { box, fetchMock, render } = setup((url, init) => {
    if (url === "/api/v1/settings/wikihub" && (!init?.method || init.method === "GET")) {
      return Response.json({
        enabled: true,
        public_url: "https://wiki.company.local",
        api_url: "http://wikihub:8000",
        has_token: true,
        can_write: true,
        site_name: "Company WikiHub",
        updated_at: "2026-12-30T00:00:00Z",
      });
    }
    if (url === "/api/v1/settings/wikihub/test" && init?.method === "POST") {
      return Response.json({
        ok: true,
        site_name: "Company WikiHub",
        scope: "write",
        can_write: true,
        spaces: [{ id: "sp-1", key: "OPS", name: "Operations", description: "", icon: null }],
        message: "Connected to Company WikiHub (1 spaces)",
      });
    }
    return Response.json({});
  });

  render(<WikiHubSettingsTab />, superAdminMe, "/system");
  const testButton = () => Array.from(box.querySelectorAll("button")).find((b) =>
    /Kiểm tra kết nối|Test connection/.test(b.textContent ?? ""),
  );
  // The button stays disabled until the loaded addresses fill the form.
  await vi.waitFor(() => expect(testButton()?.disabled).toBe(false));
  const testBtn = testButton();
  act(() => {
    testBtn?.click();
  });
  await vi.waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/settings/wikihub/test",
      expect.objectContaining({ method: "POST" }),
    );
    expect(box.textContent).toContain("OPS");
    expect(box.textContent).toContain("Operations");
  });
});

test("document snippets are guarded and delete confirmation closes without a second prompt", async () => {
  const { client, box, render, fetchMock } = setup();
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  const doc = {
    id: "doc-1", title: "Recovery", category: "runbook", tags: [], kind: "markdown", status: "published",
    content: "Restore backup", version: 1, updated_at: "2026-12-30T00:00:00Z",
  };
  client.setQueryData(["project-docs", sampleProject.id], [doc]);
  client.setQueryData(["project-doc-detail", doc.id], { doc, files: [], revision_count: 1 });
  client.setQueryData(["project-wikihub", sampleProject.id], { configured: false });
  render(<ProjectDocs project={sampleProject} />, ownerMe);
  const click = (text: string) => act(() => Array.from(box.querySelectorAll("button")).find((button) => button.textContent === text)!.click());
  act(() => box.querySelector<HTMLButtonElement>('[aria-label="Delete document"]')!.click());
  expect(box.querySelector("dialog")?.textContent).toContain("Delete document");
  await act(async () => box.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')!.click());
  expect(box.querySelector("dialog")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(box.textContent).not.toContain("Write doc");
  // Documents written earlier can still be edited.
  click("Edit");
  click("Checklist");
  click("Cancel");
  click("Stay");
  expect(box.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toContain("- [ ]");
  click("Cancel");
  click("Discard");
  expect(box.querySelector("dialog")).toBeNull();
});

test("a file is checked before upload, and a failed upload leaves no empty document", async () => {
  const { client, box, render, fetchMock } = setup();
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  client.setQueryData(["project-docs", sampleProject.id], []);
  client.setQueryData(["project-wikihub", sampleProject.id], { configured: false });
  const calls: string[] = [];
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/files")) return Response.json({ code: "x", message: "Disk full" }, { status: 500 });
    return init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ doc: { id: "new" }, files: [], revision_count: 1 });
  });
  render(<ProjectDocs project={sampleProject} />, ownerMe);
  const button = (text: string) => Array.from(box.querySelectorAll("button")).find((b) => b.textContent === text)!;
  act(() => button("Upload file").click());
  const pick = (name: string, body = "x") => act(async () => {
    const input = box.querySelector<HTMLInputElement>("#doc-initial-file")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([body], name)] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await pick("empty.bin", "");
  expect(box.querySelector("dialog")!.textContent).toContain("This file is empty");
  expect(button("Upload").disabled).toBe(true);
  await pick("failover plan.pdf");
  expect(box.querySelector<HTMLInputElement>("#doc-title")!.value).toBe("failover plan");
  await act(async () => { button("Upload").click(); await new Promise((done) => setTimeout(done, 20)); });
  expect(calls.filter((call) => !call.startsWith("GET"))).toEqual([
    `POST /api/v1/projects/${sampleProject.id}/docs`, "POST /api/v1/docs/new/files?name=failover%20plan.pdf", "DELETE /api/v1/docs/new",
  ]);
  expect(box.querySelector("dialog")).not.toBeNull();
});

test("documents are grouped by category, and a file is read and edited in place", async () => {
  const doc = (id: string, category: string): ProjectDocRow => ({
    id, project_id: sampleProject.id, title: `Doc ${id}`, category, tags: [], kind: "file", status: "published", pinned: false,
    restricted: false, version: 1, created_by: "Owner", updated_by: "Owner", created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z", file_count: 1, revision_count: 1, excerpt: "",
  });
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  const rows = [doc("a", "Mạng"), doc("b", "deployment"), doc("c", "runbook")];
  const file = { id: "f1", doc_id: "a", name: "notes.txt", mime: "text/plain; charset=utf-8", size: 9, version: 3, uploaded_by: "o@example.com", created_at: "2026-12-30T00:00:00Z" };
  let saved = file;
  let body = "one\r\ntwo";
  let conflict = true;
  const { box, render, fetchMock } = setup(async (url, init) => {
    if (url.endsWith("/wikihub")) return Response.json({ configured: false });
    if (url === `/api/v1/projects/${sampleProject.id}/docs`) return Response.json(rows);
    if (init?.method === "PATCH") {
      const input = JSON.parse(String(init.body));
      expect(input).toMatchObject({ version: 1, category: "Mạng", kind: "file", restricted: false });
      rows[0] = { ...rows[0]!, title: input.title, version: 2 };
    }
    if (url.startsWith("/api/v1/docs/")) return Response.json({ doc: { ...rows[0], content: "" }, files: [saved], revision_count: 1 });
    if (init?.method === "PUT") {
      if (conflict) return Response.json({ code: "stale", message: "", field: null }, { status: 409 });
      body = new TextDecoder().decode(await (init.body as Blob).arrayBuffer());
      saved = { ...file, version: 4 };
      return Response.json(saved);
    }
    return new Response(body);
  });
  const button = (text: string) => Array.from(box.querySelectorAll("button")).find((el) => el.textContent === text);
  render(<ProjectDocs project={sampleProject} />, ownerMe);
  await vi.waitFor(() => expect(box.textContent).toContain("notes.txt"));
  // Nothing is downloaded until the reader asks for it.
  expect(fetchMock.mock.calls.some(([url]) => url.includes("/doc-files/"))).toBe(false);
  act(() => button("View")!.click());
  await vi.waitFor(() => expect(box.querySelector("pre")?.textContent).toBe("one\ntwo"));
  const groups = Array.from(box.querySelectorAll("ul[aria-label] [aria-expanded]"));
  expect(groups.map((el) => el.textContent)).toEqual(["Runbook1", "Deployment1", "Mạng1"]);
  // An uploaded document is one file: it is replaced, never added to or emptied.
  expect(button("Add file")).toBeUndefined();
  expect(button("Replace")).toBeTruthy();
  // The tree downloads folders; a document is downloaded from its own card, however many files it has.
  expect(Array.from(box.querySelectorAll("button")).filter((el) => el.textContent === "Download all")).toHaveLength(2);
  expect(Array.from(box.querySelectorAll('ul[aria-label="Documents by category"] [aria-label^="Download"]')).map((el) => el.getAttribute("aria-label")))
    .toEqual(["Download folder Runbook", "Download folder Deployment", "Download folder Mạng"]);
  expect(box.querySelector('[aria-label="Delete file"]')).toBeNull();
  act(() => (groups[0] as HTMLElement).click());
  expect(box.textContent).not.toContain("Doc c");

  act(() => button("Quick edit")!.click());
  const area = box.querySelector("textarea")!;
  expect(button("Save")!.disabled).toBe(true);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "one\nthree");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Save")!.click());
  // A conflict keeps what was typed.
  await vi.waitFor(() => expect(box.textContent).toContain("Someone else has just changed this file"));
  expect(box.querySelector("textarea")!.value).toBe("one\nthree");
  conflict = false;
  act(() => button("Save")!.click());
  await vi.waitFor(() => expect(box.querySelector("pre")?.textContent).toBe("one\nthree"));
  expect(fetchMock).toHaveBeenCalledWith("/api/v1/doc-files/f1?version=3", expect.objectContaining({ method: "PUT" }));
  expect(body).toBe("one\r\nthree");
  expect(button("Versions")).toBeTruthy();

  act(() => button("Full screen")!.click());
  expect(button("Exit full screen")).toBeTruthy();
  expect(box.querySelector("pre")).not.toBeNull();
  act(() => box.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')!.click());
  expect(box.querySelector("dialog")).toBeNull();

  act(() => box.querySelector<HTMLButtonElement>('[aria-label="Rename document"]')!.click());
  const name = box.querySelector<HTMLInputElement>('[aria-label="Document title"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "New name");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Save name")!.click());
  await vi.waitFor(() => expect(box.querySelectorAll("h2")[1]?.textContent).toBe("New name"));

  render(<ProjectDocs project={sampleProject} />, memberMe);
  expect(box.querySelector('[aria-label="Rename document"]')).toBeNull();
  expect(button("Quick edit")).toBeUndefined();
  expect(button("Add file")).toBeUndefined();
});

test("a folder is uploaded with its subfolders, and failed files can be sent again", async () => {
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  const created: { title: string; category: string }[] = [];
  const removed: string[] = [];
  let broken = true;
  const present = { id: "old", title: "old.txt", category: "HoSo", tags: [], kind: "file", status: "published", excerpt: "", updated_by: "", updated_at: "2026-12-30T00:00:00Z", file_count: 1 };
  const { box, render } = setup(async (url, init) => {
    if (url.endsWith("/wikihub")) return Response.json({ configured: false });
    if (init?.method === "POST" && url.endsWith("/docs")) {
      created.push(JSON.parse(String(init.body)));
      return Response.json({ doc: { id: `n${created.length}` } });
    }
    if (init?.method === "POST") return broken && url.includes("b.exe")
      ? Response.json({ code: "x", message: "Disk full", field: null }, { status: 500 }) : Response.json({});
    if (init?.method === "DELETE") {
      removed.push(url);
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/docs")) return Response.json([present]);
    return Response.json({ doc: { ...present, content: "" }, files: [], revision_count: 1 });
  });
  const button = (text: string) => Array.from(box.querySelectorAll("button")).find((el) => el.textContent === text);
  render(<ProjectDocs project={sampleProject} />, ownerMe);
  await vi.waitFor(() => expect(box.textContent).toContain("old.txt"));
  const input = box.querySelector<HTMLInputElement>('[aria-label="Folder to upload"]')!;
  expect(input.hasAttribute("webkitdirectory")).toBe(true);
  const file = (path: string, body = "x") => {
    const made = new File([body], path.split("/").at(-1)!);
    Object.defineProperty(made, "webkitRelativePath", { value: path });
    return made;
  };
  Object.defineProperty(input, "files", { configurable: true, value: [
    file("HoSo/a.docx"), file("HoSo/Mang/b.exe"), file("HoSo/old.txt"), file("HoSo/empty.txt", ""), file("HoSo/.DS_Store"), file("HoSo/.git/config"),
  ] });
  act(() => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(box.querySelector("dialog")!.textContent).toContain("2 files will be uploaded");
  expect(box.querySelector("dialog")!.textContent).toContain("Already here");
  act(() => button("Upload")!.click());
  await vi.waitFor(() => expect(button("Retry failed")?.disabled).toBe(false));
  expect(created.map(({ title, category }) => `${category}/${title}`)).toEqual(["HoSo/a.docx", "HoSo/Mang/b.exe"]);
  expect(removed).toEqual(["/api/v1/docs/n2"]);
  expect(box.textContent).toContain("Disk full");
  broken = false;
  act(() => button("Retry failed")!.click());
  await vi.waitFor(() => expect(box.querySelector("dialog")).toBeNull());
  expect(created.map((item) => item.title)).toEqual(["a.docx", "b.exe", "b.exe"]);
});
