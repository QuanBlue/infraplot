import { all, child } from "./office";

/**
 * Lays a Word document out in pages. Word saves where each page began the last time it drew the document;
 * the renderer cannot break inside tables, so the copy that is drawn is cut there beforehand.
 */

export const MARK = "infraplot-paragraph-";
/** The rest of a paragraph that began on the page before. */
export const CONTINUED = "infraplot-continued-";
const VANISHED = "infraplot-vanished";
/** Stand for the page number and the number of pages until the pages are known. */
export const PAGE = "\uE000";
export const PAGES = "\uE001";

const PROPERTIES = new Set(["pPr", "rPr", "tcPr"]);
const DRAWN = new Set(["drawing", "pict", "object", "sym", "oMath", "footnoteReference", "endnoteReference"]);
const LAST_BREAK = "lastRenderedPageBreak";

const attr = (el: Element | null | undefined, name: string) => el?.getAttributeNS(el.namespaceURI, name) ?? null;
const setAttr = (el: Element, name: string, value: string) =>
  el.setAttributeNS(el.namespaceURI, `${el.prefix ? `${el.prefix}:` : ""}${name}`, value);
const isOn = (el: Element | null) => Boolean(el) && !["0", "false", "off"].includes(attr(el, "val") ?? "");
const create = (near: Element, name: string) =>
  near.ownerDocument.createElementNS(near.namespaceURI, `${near.prefix ? `${near.prefix}:` : ""}${name}`);
const isPageBreak = (el: Element) => el.localName === "br" && attr(el, "type") === "page";

const draws = (node: Node): boolean => {
  const el = node as Element;
  if (DRAWN.has(el.localName)) return true;
  if (el.localName === "t") return Boolean(el.textContent?.trim());
  return Array.from(el.children ?? []).some(draws);
};
const siblings = (node: Element, side: "previousElementSibling" | "nextElementSibling") => {
  const out: Element[] = [];
  for (let at = node[side]; at; at = at[side]) out.push(at);
  return out;
};

/** Moves a break out of everything it stands at the very start (or end) of, up to `root`. */
function lift(mark: Element, root: Element, first: "start" | "end") {
  const outward = (start: boolean) => {
    while (mark.parentElement && mark.parentElement !== root
      && !siblings(mark, start ? "previousElementSibling" : "nextElementSibling").some(draws)) {
      if (start) mark.parentElement.before(mark);
      else mark.parentElement.after(mark);
    }
  };
  outward(first === "start");
  outward(first !== "start");
}

/** Cuts `root` at a break inside it and returns the part that follows. */
function cut(root: Element, mark: Element): Element {
  let at = mark;
  let rest: Element | null = null;
  while (at !== root) {
    const parent = at.parentElement as Element;
    const half = parent.cloneNode(false) as Element;
    for (const el of Array.from(parent.children)) {
      if (PROPERTIES.has(el.localName)) half.append(el.cloneNode(true));
    }
    if (parent.localName === "tbl") {
      for (const el of Array.from(parent.children)) if (["tblPr", "tblGrid"].includes(el.localName)) half.append(el.cloneNode(true));
    }
    if (parent.localName === "p") {
      // The section ends with the last part.
      child(child(parent, "pPr"), "sectPr")?.remove();
      const own = Array.from(parent.children).find((el) => el.localName === "bookmarkStart" && attr(el, "name")?.startsWith("infraplot-"));
      if (own) {
        const copy = own.cloneNode(true) as Element;
        setAttr(copy, "name", CONTINUED + (attr(own, "name") ?? "").split("-").pop());
        half.append(copy);
      }
    }
    const following = siblings(at, "nextElementSibling");
    if (rest) half.append(rest);
    half.append(...following);
    if (at === mark) mark.remove();
    rest = half;
    at = parent;
  }
  return rest as Element;
}

/** A paragraph that takes up next to no room. */
function small(near: Element) {
  const paragraph = create(near, "p");
  const properties = create(near, "pPr");
  const spacing = create(near, "spacing");
  for (const [name, size] of [["before", "0"], ["after", "0"], ["line", "20"], ["lineRule", "exact"]] as const) setAttr(spacing, name, size);
  properties.append(spacing);
  paragraph.append(properties);
  return paragraph;
}

type Item =
  | { kind: "block"; el: Element }
  | { kind: "row"; el: Element; table: Element }
  | { kind: "soft" }
  | { kind: "hard" }
  | { kind: "section" };
type OpenTable = { source: Element; el: Element; headings: Element[]; plain: boolean };

/** A row that Word split over pages, as one row for each page. Null stands for a page break. */
function splitRow(row: Element, saved: boolean): (Element | null)[] {
  const cells = Array.from(row.children).filter((el) => el.localName === "tc");
  const parts = cells.map((cell) => {
    for (const mark of all(cell, "*").filter((el) => el.localName === LAST_BREAK || isPageBreak(el))) {
      if (isPageBreak(mark) && saved) {
        // Word paid no attention to this one, or it would have saved a new page after it.
        mark.remove();
        continue;
      }
      // A table inside the cell is only cut between its rows.
      let inner: Element | null = null;
      for (let up = mark.parentElement; up && up !== cell; up = up.parentElement) if (up.localName === "tr") inner = up;
      inner?.before(mark);
      lift(mark, cell, "start");
    }
    const out = [cell];
    for (;;) {
      const last = out[out.length - 1] as Element;
      const mark = all(last, "*").find((el) => el.localName === LAST_BREAK || isPageBreak(el));
      if (!mark) break;
      const rest = cut(last, mark);
      // A second break in the same place adds nothing.
      if (out.length === 1 || draws(last)) out.push(rest);
      else out[out.length - 1] = rest;
    }
    return out;
  });
  const first = parts.find((part) => part.length > 1 || part.some(draws));
  const moved = first && first.length > 1 && !draws(first[0] as Element);
  if (moved) for (const part of parts) if (part.length > 1 && !draws(part[0] as Element)) part.shift();

  const out: (Element | null)[] = moved ? [null] : [];
  const count = Math.max(1, ...parts.map((part) => part.length));
  for (let at = 0; at < count; at++) {
    const piece = row.cloneNode(false) as Element;
    let column = 0;
    for (const el of Array.from(row.children)) {
      if (el.localName !== "tc") {
        const copy = el.cloneNode(true) as Element;
        // The height was that of the whole row.
        if (count > 1) child(copy, "trHeight")?.remove();
        piece.append(copy);
        continue;
      }
      const cell = parts[column++]?.[at] ?? el.cloneNode(false) as Element;
      if (!cell.parentElement && !cell.children.length) {
        const properties = child(el, "tcPr");
        if (properties) cell.append(properties.cloneNode(true));
      }
      if (!Array.from(cell.children).some((inner) => !PROPERTIES.has(inner.localName))) cell.append(small(cell));
      piece.append(cell === el ? cell.cloneNode(true) : cell);
    }
    if (at) out.push(null);
    out.push(piece);
  }
  return out;
}

function pageNumber(value: number, format: string | null) {
  if (/roman/i.test(format ?? "") && value > 0 && value < 4000) {
    let left = value;
    let out = "";
    for (const [size, sign] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as const) {
      while (left >= size) { out += sign; left -= size; }
    }
    return format === "upperRoman" ? out.toUpperCase() : out;
  }
  if (/letter/i.test(format ?? "") && value > 0) {
    const letter = String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.ceil(value / 26));
    return format === "upperLetter" ? letter.toUpperCase() : letter;
  }
  return String(value);
}

/** Gives empty paragraphs in the copy the size, and the absence, that Word gives them. */
export function matchEmptyParagraphs(source: Document) {
  for (const paragraph of all(source, "p")) {
    const properties = child(paragraph, "pPr");
    const mark = child(properties, "rPr");
    if (!properties || paragraph.namespaceURI !== source.documentElement.namespaceURI || draws(paragraph)) continue;
    if (child(properties, "sectPr")) {
      // Word does not number a paragraph that only ends a section.
      child(properties, "numPr")?.remove();
      const numbering = create(paragraph, "numPr");
      const id = create(paragraph, "numId");
      setAttr(id, "val", "0");
      numbering.append(id);
      properties.append(numbering);
    } else if (isOn(child(mark, "vanish")) && (paragraph.nextElementSibling?.localName === "p")) {
      // It is not shown, yet the numbers after it count it.
      child(mark, "vanish")?.remove();
      const hidden = create(paragraph, "bookmarkStart");
      setAttr(hidden, "id", "899999");
      setAttr(hidden, "name", VANISHED);
      properties.after(hidden);
      continue;
    }
    if (mark && child(mark, "sz") && !all(paragraph, "r").length) {
      const run = create(paragraph, "r");
      run.append(mark.cloneNode(true), create(paragraph, "t"));
      paragraph.append(run);
    }
  }
}

/** Whether a paragraph has a setting, by itself or through its style. */
export function paragraphSetting(styles: Document | null, name: string) {
  const byId = new Map((styles ? all(styles, "style") : []).map((style) => [attr(style, "styleId"), style]));
  const usual = Array.from(byId.values()).find((style) => attr(style, "type") === "paragraph" && attr(style, "default") === "1");
  const known = new Map<Element, boolean>();
  const inStyle = (style: Element | undefined, depth = 0): boolean => {
    if (!style || depth > 20) return false;
    let value = known.get(style);
    if (value === undefined) {
      const own = child(child(style, "pPr"), name);
      value = own ? isOn(own) : inStyle(byId.get(attr(child(style, "basedOn"), "val")), depth + 1);
      known.set(style, value);
    }
    return value;
  };
  return (paragraph: Element) => {
    const properties = child(paragraph, "pPr");
    const own = child(properties, name);
    if (own) return isOn(own);
    const style = child(properties, "pStyle");
    return inStyle(style ? byId.get(attr(style, "val")) : usual);
  };
}

/** Cuts the copy into pages and returns the number each page carries. `saved` tells whether Word noted its pages. */
export function paginate(source: Document, startsPage: (paragraph: Element) => boolean, saved: boolean): string[] {
  const body = child(source.documentElement, "body");
  if (!body) return [];
  for (let box = child(body, "sdt"); box; box = child(body, "sdt")) box.replaceWith(...Array.from(child(box, "sdtContent")?.children ?? []));
  const breaks = all(body, LAST_BREAK);
  for (const mark of breaks) {
    for (let up = mark.parentElement; up && up !== body; up = up.parentElement) {
      if (["txbxContent", "drawing", "pict", "del"].includes(up.localName)) { mark.remove(); break; }
    }
  }
  const sections = all(body, "sectPr").filter((el) => el.parentElement === body || el.parentElement?.parentElement?.parentElement === body);
  // A section without a header or footer of its own has the one before it.
  sections.forEach((el, index) => {
    for (const ref of Array.from(sections[index - 1]?.children ?? [])) {
      if (!/^(header|footer)Reference$/.test(ref.localName)) continue;
      const own = Array.from(el.children).some((other) => other.localName === ref.localName && attr(other, "type") === attr(ref, "type"));
      if (!own) el.prepend(ref.cloneNode(true));
    }
  });

  const items: Item[] = [];
  let section = 0;
  for (const block of Array.from(body.children)) {
    if (block.localName === "tbl") {
      let carried = false;
      for (const row of all(block, "tr").filter((el) => el.parentElement === block)) {
        const pieces = splitRow(row, saved);
        // After a row that runs over a page, Word notes the same page again at the next row.
        if (carried && pieces[0] === null) pieces.shift();
        carried = saved && pieces.slice(1).includes(null);
        for (const piece of pieces) items.push(piece ? { kind: "row", el: piece, table: block } : { kind: "soft" });
      }
      continue;
    }
    if (block.localName !== "p") {
      items.push({ kind: "block", el: block });
      continue;
    }
    if (startsPage(block)) items.push({ kind: "soft" });
    // Holds the pieces of this paragraph and the breaks between them.
    const holder = create(body, "body");
    holder.append(block);
    for (;;) {
      const mark = all(holder, "*").find((el) => el.parentElement !== holder && (el.localName === LAST_BREAK || isPageBreak(el)));
      if (!mark) break;
      lift(mark, holder, isPageBreak(mark) ? "end" : "start");
      if (mark.parentElement === holder) continue;
      let piece = mark;
      while (piece.parentElement && piece.parentElement !== holder) piece = piece.parentElement;
      const again = mark.cloneNode(false);
      piece.after(again, cut(piece, mark));
    }
    for (const el of Array.from(holder.children)) {
      items.push(el.localName === LAST_BREAK ? { kind: "soft" } : isPageBreak(el) ? { kind: "hard" } : { kind: "block", el });
    }
    if (child(child(holder.lastElementChild?.localName === "p" ? holder.lastElementChild : block, "pPr"), "sectPr")) {
      section++;
      if (attr(child(sections[section] ?? null, "type"), "val") !== "continuous") items.push({ kind: "section" });
    }
  }

  const out: Element[] = [];
  const numbers: string[] = [];
  let pending = false;
  let filled = false;
  let open = null as OpenTable | null;
  let current = 0;
  let counted = -1;
  let value = 0;

  const count = () => {
    const type = child(sections[current] ?? null, "pgNumType");
    const start = Number.parseInt(attr(type, "start") ?? "", 10);
    value = counted !== current && Number.isFinite(start) ? start : value + 1;
    counted = current;
    numbers.push(pageNumber(value, attr(type, "fmt")));
  };
  const turn = () => {
    if (!pending) return;
    let last = out[out.length - 1];
    if (last?.localName !== "p") out.push(last = small(body));
    const run = create(body, "r");
    const mark = create(body, "br");
    setAttr(mark, "type", "page");
    run.append(mark);
    last.append(run);
    pending = filled = false;
    count();
  };

  count();
  for (const item of items) {
    if (item.kind === "soft") {
      if (filled) pending = true;
    } else if (item.kind === "hard") {
      // Two breaks in a row leave an empty page.
      if (pending) { turn(); out.push(small(body)); }
      pending = true;
    } else if (item.kind === "section") {
      pending = true;
    } else if (item.kind === "row") {
      const fresh: boolean = open?.source !== item.table;
      const heading = isOn(child(child(item.el, "trPr"), "tblHeader"));
      if (fresh || pending) {
        const before: OpenTable | null = fresh ? null : open;
        turn();
        const el = item.table.cloneNode(false) as Element;
        for (const part of Array.from(item.table.children)) if (["tblPr", "tblGrid"].includes(part.localName)) el.append(part.cloneNode(true));
        out.push(el);
        open = { source: item.table, el, headings: before?.headings ?? [], plain: before?.plain ?? false };
        if (before && !heading) {
          for (const row of open.headings) {
            const copy = row.cloneNode(true) as Element;
            // These repeat paragraphs that are already on an earlier page.
            for (const mark of all(copy, "bookmarkStart")) mark.remove();
            el.append(copy);
          }
        }
        if (before) {
          for (const cell of Array.from(item.el.children)) {
            const merge = child(child(cell, "tcPr"), "vMerge");
            if (merge) setAttr(merge, "val", "restart");
          }
        }
      }
      if (open) {
        if (heading && !open.plain) open.headings.push(item.el);
        else open.plain = true;
        open.el.append(item.el);
      }
      filled ||= draws(item.el);
    } else {
      if (item.el.localName !== "sectPr") turn();
      open = null;
      out.push(item.el);
      filled ||= draws(item.el);
      if (item.el.localName === "p" && child(child(item.el, "pPr"), "sectPr")) current++;
    }
  }
  body.replaceChildren(...out);
  return numbers;
}

/** Puts stand-ins where a header or footer shows the page number. */
export function markPageFields(part: Document) {
  const sign = (code: string) => /^\s*PAGE\b/i.test(code) ? PAGE : /^\s*NUMPAGES\b/i.test(code) ? PAGES : null;
  const fill = (texts: Element[], text: string) => texts.forEach((el, index) => { el.textContent = index ? "" : text; });
  for (const field of all(part, "fldSimple")) {
    const text = sign(attr(field, "instr") ?? "");
    if (text) fill(all(field, "t"), text);
  }
  let field: { code: string; texts: Element[]; result: boolean } | null = null;
  for (const el of all(part, "*")) {
    if (el.localName === "fldChar") {
      const type = attr(el, "fldCharType");
      if (type === "begin") field = { code: "", texts: [], result: false };
      else if (type === "separate" && field) field.result = true;
      else if (type === "end" && field) {
        const text = sign(field.code);
        const run = el.parentElement;
        if (text && field.texts.length) fill(field.texts, text);
        else if (text && run) {
          const added = create(run, "r");
          const style = child(run, "rPr");
          if (style) added.append(style.cloneNode(true));
          const shown = create(run, "t");
          shown.textContent = text;
          added.append(shown);
          run.before(added);
        }
        field = null;
      }
    } else if (field && el.localName === "instrText") field.code += el.textContent ?? "";
    else if (field?.result && el.localName === "t") field.texts.push(el);
  }
}

/** Writes the real numbers over the stand-ins, and joins up paragraphs that run over a page. */
export function finishPages(root: HTMLElement, numbers: string[]) {
  const pages = Array.from(root.querySelectorAll<HTMLElement>("section.docx"));
  const known = numbers.length === pages.length;
  pages.forEach((page, index) => {
    for (const part of Array.from(page.children)) {
      if (!["HEADER", "FOOTER"].includes(part.tagName)) continue;
      const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        text.nodeValue = (text.nodeValue ?? "").replaceAll(PAGE, (known && numbers[index]) || String(index + 1)).replaceAll(PAGES, String(pages.length));
      }
    }
  });
  root.querySelectorAll(`[id^="${CONTINUED}"]`).forEach((mark) => mark.closest("p")?.classList.add("continued"));
  root.querySelectorAll(`[id="${VANISHED}"]`).forEach((mark) => mark.closest("p")?.classList.add("vanished"));
}

/** Finds the paragraphs a new page should start at where a page holds more than fits. Needs the page to be laid out. */
export function overflowing(root: HTMLElement, slack: number, keepsNext: (index: number) => boolean): Set<number> {
  const out = new Set<number>();
  const indexOf = (el: Element) => {
    const id = el.querySelector(`[id^="${MARK}"]`)?.id;
    return id ? Number(id.slice(MARK.length)) : -1;
  };
  root.querySelectorAll<HTMLElement>("section.docx").forEach((page) => {
    const style = getComputedStyle(page);
    const height = Number.parseFloat(style.minHeight);
    if (!height || page.offsetHeight <= height * slack + 2) return;
    const articles = Array.from(page.children).filter((el): el is HTMLElement => el.tagName === "ARTICLE");
    const first = articles[0];
    if (!first || articles.some((el) => Number(el.style.columnCount) > 1)) return;
    let start = first.getBoundingClientRect().top;
    const room = height - (start - page.getBoundingClientRect().top) - Number.parseFloat(style.paddingBottom);
    if (room < 100) return;
    const units = articles.flatMap((article) => Array.from(article.children))
      .flatMap((el) => el.tagName === "TABLE" ? Array.from((el as HTMLTableElement).rows) : [el]);
    let from = 0;
    for (let at = 1; at < units.length; at++) {
      if ((units[at] as Element).getBoundingClientRect().bottom - start <= room) continue;
      if (at === from) continue;
      let begin = at;
      // A heading goes with what follows it.
      while (begin - 1 > from && units[begin - 1]?.tagName === "P" && keepsNext(indexOf(units[begin - 1] as Element))) begin--;
      if (begin - 1 === from && units[from]?.tagName === "P" && keepsNext(indexOf(units[from] as Element))) begin = at;
      // What is left is only empty lines, which need no page of their own.
      if (!units.slice(begin).some((unit) => unit.textContent?.trim() || unit.querySelector("img, svg"))) break;
      const index = indexOf(units[begin] as Element);
      if (index < 0) continue;
      out.add(index);
      from = begin;
      start = (units[begin] as Element).getBoundingClientRect().top;
    }
  });
  return out;
}
