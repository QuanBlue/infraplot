import type JSZip from "jszip";

/** Shared pieces for reading and changing Office files, which are ZIP archives of XML. */

const REL_TYPE = "/officeDocument";

export async function openZip(data: ArrayBuffer | Uint8Array): Promise<JSZip> {
  const { default: Zip } = await import("jszip");
  return Zip.loadAsync(data);
}

/** Unchanged entries keep their compressed bytes, so large files save quickly. */
export const zipBytes = (zip: JSZip) => zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });

export async function readXml(zip: JSZip, path: string): Promise<Document | null> {
  const text = await zip.file(path)?.async("string");
  if (text === undefined) return null;
  const xml = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ""), "application/xml");
  if (xml.getElementsByTagName("parsererror").length) throw new Error(`Invalid XML in ${path}`);
  return xml;
}

export function writeXml(zip: JSZip, path: string, xml: Document) {
  const body = new XMLSerializer().serializeToString(xml).replace(/^<\?xml[^>]*\?>\s*/, "");
  zip.file(path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${body}`);
}

export const all = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS("*", name));
export const child = (parent: Element | null | undefined, name: string) =>
  Array.from(parent?.children ?? []).find((el) => el.localName === name) ?? null;

function resolvePath(base: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** The parts a part points to. An empty path reads the package's own list. */
export async function relations(zip: JSZip, path: string) {
  const cut = path.lastIndexOf("/") + 1;
  const xml = await readXml(zip, `${path.slice(0, cut)}_rels/${path.slice(cut)}.rels`);
  return (xml ? all(xml, "Relationship") : [])
    .filter((el) => el.getAttribute("TargetMode") !== "External")
    .map((el) => ({
      id: el.getAttribute("Id") ?? "",
      type: el.getAttribute("Type") ?? "",
      path: resolvePath(path, el.getAttribute("Target") ?? ""),
    }));
}

export async function mainPart(zip: JSZip): Promise<string> {
  const main = (await relations(zip, "")).find((item) => item.type.endsWith(REL_TYPE));
  if (!main) throw new Error("Not an Office document");
  return main.path;
}
