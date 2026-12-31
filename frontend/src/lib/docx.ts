import type JSZip from "jszip";
import { CONTINUED, MARK, markPageFields, matchEmptyParagraphs, paginate, paragraphSetting } from "./docxPages";
import { markPairedBorders } from "./docxView";
import { all, child, mainPart, openZip, readXml, relations, writeXml, zipBytes } from "./office";

const XML_NS = "http://www.w3.org/XML/1998/namespace";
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
  /** Whether Word saved where its pages begin. */
  paged: boolean;
  keepsNext: (index: number) => boolean;
  /**
   * A copy to draw, whose paragraphs carry a bookmark so the rendered ones can be found again.
   * With `pages` it is cut into pages: where Word did, and before the paragraphs listed.
   */
  marked: (pages: Set<number> | null) => Promise<{ data: Uint8Array; numbers: string[] }>;
  bytes: () => Promise<Uint8Array>;
};

export async function openDocx(data: ArrayBuffer | Uint8Array): Promise<DocxFile> {
  const zip: JSZip = await openZip(data);
  const path = await mainPart(zip);
  const xml = await readXml(zip, path);
  if (!xml) throw new Error("Not a Word document");
  const parts = await relations(zip, path);
  const stylesPath = parts.find((part) => part.type.endsWith("/styles"))?.path;
  const styles = stylesPath ? await readXml(zip, stylesPath) : null;
  const keepsNext = paragraphSetting(styles, "keepNext");
  const find = (source: Document) => Array.from(source.getElementsByTagNameNS(source.documentElement.namespaceURI, "p"));
  const paragraphs = find(xml);
  const paged = all(xml, "lastRenderedPageBreak").length > 0;

  /** Packs a changed copy, then puts the document's own parts back. */
  const packCopy = async (copies: [path: string, xml: Document][]) => {
    const own = copies.map(([name]) => [name, zip.files[name]] as const);
    try {
      for (const [name, copy] of copies) writeXml(zip, name, copy);
      return await zipBytes(zip);
    } finally {
      for (const [name, entry] of own) if (entry) zip.files[name] = entry;
    }
  };
  return {
    paragraphs,
    paged,
    keepsNext: (index) => Boolean(paragraphs[index] && keepsNext(paragraphs[index])),
    marked: async (pages) => {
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
        if (pages?.has(index)) {
          const run = make(paragraph, "r");
          run.append(make(paragraph, "lastRenderedPageBreak"));
          mark.after(run);
        }
      });
      matchEmptyParagraphs(copy);
      const copies: [string, Document][] = [[path, copy]];
      let numbers: string[] = [];
      if (pages) {
        numbers = paginate(copy, paragraphSetting(styles, "pageBreakBefore"), paged);
        // These breaks are in the copy already.
        for (const el of all(copy, "pageBreakBefore")) el.remove();
        if (styles && stylesPath && all(styles, "pageBreakBefore").length) {
          const plain = styles.cloneNode(true) as Document;
          for (const el of all(plain, "pageBreakBefore")) el.remove();
          copies.push([stylesPath, plain]);
        }
      }
      for (const part of new Map(parts.filter(({ type }) => /\/(header|footer)$/.test(type)).map((item) => [item.path, item])).values()) {
        const own = await readXml(zip, part.path);
        if (!own) continue;
        markPageFields(own);
        copies.push([part.path, own]);
      }
      return { data: await packCopy(copies), numbers };
    },
    bytes: () => {
      writeXml(zip, path, xml);
      return zipBytes(zip);
    },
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

type Editable = { source: Element; before: string; parts: { el: HTMLElement; before: string }[] };

/** Pairs each rendered paragraph with its source, leaving out those that cannot be edited safely. */
export function editableParagraphs(root: ParentNode, file: DocxFile) {
  const shown = new Map<number, HTMLElement[]>();
  // A paragraph that runs over a page is drawn in more than one piece.
  root.querySelectorAll<HTMLElement>(`[id^="${MARK}"], [id^="${CONTINUED}"]`).forEach((mark) => {
    const el = mark.closest("p");
    const index = Number(mark.id.split("-").pop());
    if (el) shown.set(index, [...(shown.get(index) ?? []), el]);
  });
  const out = new Map<HTMLElement, Editable>();
  for (const [index, els] of shown) {
    const source = file.paragraphs[index];
    const before = source ? paragraphText(source) : null;
    const parts = els.map((el) => ({ el, before: renderedText(el) }));
    if (!source || before === null || before !== parts.map((part) => part.before).join("")) continue;
    for (const el of els) out.set(el, { source, before, parts });
  }
  return out;
}

export const editedParagraph = ({ parts }: Editable) => parts.map((part) => editedText(part.el, part.before)).join("");
