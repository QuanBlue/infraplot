import JSZip from "jszip";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectDocRow } from "../api/types";
import { buildFolders, downloadDocs } from "./docFolders";

const doc = (id: string, category: string) => ({ id, title: `Doc ${id}`, category }) as ProjectDocRow;
afterEach(() => vi.unstubAllGlobals());

test("categories with a slash become folders inside folders", () => {
  const tree = buildFolders([doc("1", "Mạng/Sơ đồ"), doc("2", "Mạng"), doc("3", "runbook"), doc("4", ""), doc("5", " Mạng / Sơ đồ ")], ["runbook", "other"]);
  expect(tree.map(({ path, count }) => `${path} ${count}`)).toEqual(["runbook 1", "other 1", "Mạng 3"]);
  expect(tree[2]!.docs.map((item) => item.id)).toEqual(["2"]);
  expect(tree[2]!.folders[0]).toMatchObject({ path: "Mạng/Sơ đồ", name: "Sơ đồ", count: 2 });
});

test("a folder is saved as one ZIP, and files with the same name are all kept", async () => {
  let saved: Blob | undefined;
  let name = "";
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => { saved = blob; return "blob:x"; }, revokeObjectURL: () => undefined }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { name = this.download; });
  vi.stubGlobal("fetch", async (url: string) => {
    const id = url.split("/").at(-1)!;
    return url.includes("/doc-files/") ? new Response(id) : Response.json({ doc: { kind: "file", content: "" }, files: [{ id: `f${id}`, name: "../plan.txt" }] });
  });
  const folder = (item: ProjectDocRow) => item.category.split("/");
  await downloadDocs([doc("1", "A"), doc("2", "A"), doc("3", "A/B"), doc("4", "../..")], "A", folder, () => undefined);
  expect(name).toBe("A.zip");
  const zip = await JSZip.loadAsync(await saved!.arrayBuffer());
  const files = Object.values(zip.files).filter((entry) => !entry.dir).map((entry) => entry.name);
  expect(files).toEqual(["A/.._plan.txt", "A/.._plan (2).txt", "A/B/.._plan.txt", "_/_/.._plan.txt"]);
  await downloadDocs([doc("1", "A")], "Doc 1", folder, () => undefined);
  expect(name).toBe(".._plan.txt");
});
