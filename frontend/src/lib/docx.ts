import type JSZip from "jszip";
import { markPairedBorders } from "./docxView";
import { child, mainPart, openZip, readXml, writeXml, zipBytes } from "./office";

const XML_NS = "http://www.w3.org/XML/1998/namespace";
const MARK = "infraplot-paragraph-";
/** Content whose text cannot be matched one to one with what the page shows. */
const OPAQUE = new Set(["drawing", "pict", "object", "AlternateContent", "sym", "noBreakHyphen", "softHyphen", "cr", "ptab", "footnoteReference", "endnoteReference", "oMath", "oMathPara"]);
const SKIPPED = new Set(["pPr", "rPr", "del", "sdtPr", "sdtEndPr", "instrText", "fldChar"]);

type Piece = { el: Element; text: string; kind: "text" | "fixed" };

/** Null when the paragraph holds something other than plain text, tabs and line breaks. */
function pieces(paragraph: Element): Piece[] | null {
  const out: Piece[] = [];
  const walk = (parent: Element): boolean => {
    for (const el of Array.from(parent.children)) {
      const name = el.localName;
      if (SKIPPED.has(name)) continue;
      if (OPAQUE.has(name)) return false;
      if (name === "t") out.push({ el, text: el.textContent ?? "", kind: "text" });
      else if (name === "tab") out.push({ el, text: "\u2003", kind: "fixed" });
      else if (name === "br") {
        const type = el.getAttributeNS(el.namespaceURI, "type");
        if (type && type !== "textWrapping") return false;
        out.push({ el, text: "\n", kind: "fixed" });
      } else if (!walk(el)) return false;
    }
    return true;
  };
  return walk(paragraph) ? out : null;
}

export const paragraphText = (paragraph: Element) => pieces(paragraph)?.map((piece) => piece.text).join("") ?? null;

function make(paragraph: Element, name: string) {
  const prefix = paragraph.prefix ? `${paragraph.prefix}:` : "";
  return paragraph.ownerDocument.createElementNS(paragraph.namespaceURI, prefix + name);
}

function setText(el: Element, text: string) {
  el.textContent = text;
  el.setAttributeNS(XML_NS, "xml:space", "preserve");
}

/** Changes only the characters that differ, so the formatting around them stays. */
export function setParagraphText(paragraph: Element, after: string) {
  const parts = pieces(paragraph);
  if (!parts) return;
  const before = parts.map((piece) => piece.text).join("");
  if (before === after) return;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = before.length;
  let tail = after.length;
  while (end > start && tail > start && before[end - 1] === after[tail - 1]) { end--; tail--; }
  let insert = after.slice(start, tail);

  let at = 0;
  let previous: Element | null = null;
  for (const { el, text, kind } of parts) {
    const from = at;
    at += text.length;
    if (kind === "fixed") {
      if (from >= start && at <= end) el.remove();
      else if (at <= start) previous = el;
      continue;
    }
    const cutFrom = Math.max(start, from) - from;
    const cutTo = Math.min(end, at) - from;
    const holds = start >= from && start <= at;
    if (cutFrom >= cutTo && !(holds && insert)) {
      if (at <= start) previous = el;
      continue;
    }
    setText(el, text.slice(0, cutFrom) + (holds ? insert : "") + text.slice(Math.max(cutFrom, cutTo)));
    if (holds) insert = "";
    previous = el;
  }
  if (!insert) return;

  const added = make(paragraph, "t");
  setText(added, insert);
  if (previous?.parentElement) {
    previous.after(added);
    return;
  }
  const run = make(paragraph, "r");
  const properties = child(paragraph, "pPr");
  const style = child(properties, "rPr");
  if (style) {
    const copy = style.cloneNode(true) as Element;
    // These mark the paragraph sign itself as a tracked change.
    for (const el of Array.from(copy.children)) if (["ins", "del", "moveFrom", "moveTo"].includes(el.localName)) el.remove();
    run.append(copy);
  }
  run.append(added);
  if (properties) properties.after(run);
  else paragraph.prepend(run);
}

export type DocxFile = {
  paragraphs: Element[];
  /** A copy whose paragraphs carry a bookmark, so the rendered ones can be found again. */
  marked: () => Promise<Uint8Array>;
  bytes: () => Promise<Uint8Array>;
};

export async function openDocx(data: ArrayBuffer | Uint8Array): Promise<DocxFile> {
  const zip: JSZip = await openZip(data);
  const path = await mainPart(zip);
  const xml = await readXml(zip, path);
  if (!xml) throw new Error("Not a Word document");
  const find = (source: Document) => Array.from(source.getElementsByTagNameNS(source.documentElement.namespaceURI, "p"));
  const write = async (source: Document) => {
    writeXml(zip, path, source);
    return zipBytes(zip);
  };
  return {
    paragraphs: find(xml),
    marked: () => {
      const copy = xml.cloneNode(true) as Document;
      markPairedBorders(copy);
      find(copy).forEach((paragraph, index) => {
        const mark = make(paragraph, "bookmarkStart");
        const prefix = paragraph.prefix ? `${paragraph.prefix}:` : "";
        mark.setAttributeNS(paragraph.namespaceURI, `${prefix}id`, String(900_000 + index));
        mark.setAttributeNS(paragraph.namespaceURI, `${prefix}name`, MARK + index);
        const properties = child(paragraph, "pPr");
        if (properties) properties.after(mark);
        else paragraph.prepend(mark);
      });
      return write(copy);
    },
    bytes: () => write(xml),
  };
}

export function renderedText(root: Node): string {
  if (root.nodeType === Node.TEXT_NODE) return root.nodeValue ?? "";
  if (root.nodeName.toLowerCase() === "br") return "\n";
  return Array.from(root.childNodes, renderedText).join("");
}

/** What the editor holds, without the characters browsers add on their own. */
export function editedText(root: Node, before: string): string {
  let text = renderedText(root);
  if (!before.includes("\u00a0")) text = text.replaceAll("\u00a0", " ");
  if (text.endsWith("\n") && !before.endsWith("\n")) text = text.slice(0, -1);
  return text;
}

/** Pairs each rendered paragraph with its source, leaving out those that cannot be edited safely. */
export function editableParagraphs(root: ParentNode, file: DocxFile) {
  const out = new Map<HTMLElement, { source: Element; before: string }>();
  root.querySelectorAll<HTMLElement>(`[id^="${MARK}"]`).forEach((mark) => {
    const shown = mark.closest("p");
    const source = file.paragraphs[Number(mark.id.slice(MARK.length))];
    if (!shown || !source) return;
    const before = paragraphText(source);
    if (before !== null && before === renderedText(shown)) out.set(shown, { source, before });
  });
  return out;
}
