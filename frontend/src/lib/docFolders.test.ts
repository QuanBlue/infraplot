import JSZip from "jszip";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectDocRow } from "../api/types";
import { allFolders, buildFolders, docParts, docsWithin, downloadDocs, joinPath, pickFolders } from "./docFolders";

const doc = (id: string, category: string, title = `Doc ${id}`, files = 1) =>
  ({ id, title, category, kind: "file", files: Array.from({ length: files }, (_, i) => ({ id: `${id}${i}`, name: `${i}.txt` })) }) as ProjectDocRow;
afterEach(() => vi.unstubAllGlobals());

test("documents become folders inside folders", () => {
  const tree = buildFolders([doc("1", "Mạng/Sơ đồ"), doc("2", "", "Mạng", 3), doc("3", "runbook"), doc("4", ""), doc("5", " Mạng / Sơ đồ ", "Doc 1")]);
  const all = allFolders(tree);
  expect(all.map((item) => `${item.key} ${item.count}`)).toEqual([
    "runbook 1", "runbook/Doc 3 1", "Doc 4 1", "Mạng 5", "Mạng/Sơ đồ 2", "Mạng/Sơ đồ/Doc 1 1", "Mạng/Sơ đồ/Doc 1/5 1",
  ]);
  // The folder that only leads somewhere has no document of its own.
  expect(all.filter((item) => !item.doc).map((item) => item.key)).toEqual(["runbook", "Mạng/Sơ đồ"]);
  expect(docsWithin(tree[2]!).map((item) => item.id)).toEqual(["2", "1", "5"]);
  // A match keeps the way to it, and folders keep their full counts.
  const found = pickFolders(tree, (item) => item.id === "1");
  expect(allFolders(found).map((item) => `${item.key} ${item.count}`)).toEqual(["Mạng 5", "Mạng/Sơ đồ 2", "Mạng/Sơ đồ/Doc 1 1"]);
});

test("a usual folder typed by its name is that folder", () => {
  expect(joinPath([], "Runbook/A / B")).toEqual(["runbook", "A", "B"]);
  expect(joinPath(["Mạng"], "Runbook")).toEqual(["Mạng", "Runbook"]);
  expect(joinPath([], "")).toEqual([]);
});

test("folders are saved as one ZIP, and files with the same name are all kept", async () => {
  let saved: Blob | undefined;
  let name = "";
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => { saved = blob; return "blob:x"; }, revokeObjectURL: () => undefined }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { name = this.download; });
  vi.stubGlobal("fetch", async (url: string) => {
    const id = url.split("/").at(-1)!;
    return url.includes("/doc-files/") ? new Response(id) : Response.json({ doc: { kind: "file", content: "" }, files: [{ id: `f${id}`, name: "../plan.txt" }] });
  });
  await downloadDocs([doc("1", "", "A"), doc("2", "", "A"), doc("3", "A", "B"), doc("4", "..", "..")], "A", docParts, () => undefined);
  expect(name).toBe("A.zip");
  const zip = await JSZip.loadAsync(await saved!.arrayBuffer());
  const files = Object.values(zip.files).filter((entry) => !entry.dir).map((entry) => entry.name);
  expect(files).toEqual(["A/.._plan.txt", "A/.._plan (2).txt", "A/B/.._plan.txt", "_/_/.._plan.txt"]);
  await downloadDocs([doc("1", "", "A")], "A", docParts, () => undefined);
  expect(name).toBe(".._plan.txt");
});
