import type JSZip from "jszip";
import { all, child, mainPart, openZip, readXml, relations, writeXml, zipBytes } from "./office";

export type XlsxCell = { text: string; raw: string; numeric: boolean; bold: boolean; locked: "" | "formula" | "date" | "header" | "value" };
export type XlsxSheet = {
  name: string;
  cells: Map<string, XlsxCell>;
  rows: number;
  columns: number;
  hiddenRows: Set<number>;
  hiddenColumns: Set<number>;
  widths: Map<number, number>;
  /** Top left cell of each merged block. */
  spans: Map<string, { rows: number; columns: number }>;
  covered: Set<string>;
};
export type XlsxFile = {
  sheets: XlsxSheet[];
  hasFormulas: boolean;
  /** Edits are keyed by sheet number, then by cell key. */
  bytes: (edits: Map<number, Map<string, string>>) => Promise<Uint8Array>;
};

export const cellKey = (row: number, column: number) => `${row}:${column}`;

export function columnName(column: number): string {
  let name = "";
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function parseRef(ref: string): [row: number, column: number] {
  const [, letters = "", digits = "0"] = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref) ?? [];
  return [Number(digits), [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0)];
}

function parseRange(ref: string) {
  const [from = "", to = from] = ref.split(":");
  const [top, left] = parseRef(from);
  const [bottom, right] = parseRef(to);
  return { top, left, bottom, right };
}

const on = (value: string | null | undefined) => value === "1" || value === "true";
const isDateFormat = (id: number, code: string) =>
  (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[dmyhs]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, ""));
const richText = (el: Element) =>
  all(el, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent ?? "").join("");

function dateText(serial: number, epoch1904: boolean) {
  const date = new Date(Math.round((serial + (epoch1904 ? 1462 : 0) - 25569) * 86_400) * 1000);
  if (Number.isNaN(date.getTime())) return String(serial);
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
  const day = `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
  return serial < 1 ? time : serial % 1 ? `${day} ${time}` : day;
}

function numberText(value: number, code: string) {
  const decimals = /\.([0#]+)/.exec(code)?.[1]?.length ?? 0;
  if (code.includes("%")) return `${(value * 100).toFixed(decimals)}%`;
  if (code.includes("#,##0")) return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return String(Number(value.toPrecision(15)));
}

type Part = { path: string; xml: Document };

function writeCell({ xml }: Part, key: string, text: string, numeric: boolean | undefined) {
  const [row = 0, column = 0] = key.split(":").map(Number);
  const data = all(xml, "sheetData")[0];
  if (!data) return;
  const make = (name: string) =>
    xml.createElementNS(data.namespaceURI, (data.prefix ? `${data.prefix}:` : "") + name);
  let line = Array.from(data.children).find((el) => Number(el.getAttribute("r")) >= row) ?? null;
  if (!line || Number(line.getAttribute("r")) !== row) {
    const added = make("row");
    added.setAttribute("r", String(row));
    data.insertBefore(added, line);
    line = added;
  }
  let cell = Array.from(line.children).find((el) => parseRef(el.getAttribute("r") ?? "")[1] >= column) ?? null;
  if (!cell || parseRef(cell.getAttribute("r") ?? "")[1] !== column) {
    const added = make("c");
    added.setAttribute("r", `${columnName(column)}${row}`);
    line.insertBefore(added, cell);
    line.removeAttribute("spans");
    cell = added;
  }
  cell.replaceChildren();
  cell.removeAttribute("t");
  if (!text) return;
  // A text cell stays text, and codes such as 007 or long identifiers are never turned into numbers.
  if (numeric !== false && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text)) {
    const value = make("v");
    value.textContent = text;
    cell.append(value);
    return;
  }
  cell.setAttribute("t", "inlineStr");
  const holder = make("is");
  const content = make("t");
  content.textContent = text;
  content.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
  holder.append(content);
  cell.append(holder);
}

export async function openXlsx(data: ArrayBuffer | Uint8Array): Promise<XlsxFile> {
  const zip: JSZip = await openZip(data);
  const bookPath = await mainPart(zip);
  const book = await readXml(zip, bookPath);
  if (!book) throw new Error("Not an Excel workbook");
  const links = await relations(zip, bookPath);
  const linked = async (type: string) => {
    const link = links.find((item) => item.type.endsWith(type));
    return link ? readXml(zip, link.path) : null;
  };
  const [stringsXml, styles] = await Promise.all([linked("/sharedStrings"), linked("/styles")]);
  const strings = stringsXml ? all(stringsXml, "si").map(richText) : [];
  const codes = new Map((styles ? all(styles, "numFmt") : []).map((el) => [Number(el.getAttribute("numFmtId")), el.getAttribute("formatCode") ?? ""]));
  const builtIn: Record<number, string> = { 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 37: "#,##0", 38: "#,##0", 39: "#,##0.00", 40: "#,##0.00" };
  const bolds = Array.from((styles && all(styles, "fonts")[0]?.children) ?? [], (font) => {
    const bold = child(font, "b");
    return !!bold && bold.getAttribute("val") !== "0" && bold.getAttribute("val") !== "false";
  });
  const formats = Array.from((styles && all(styles, "cellXfs")[0]?.children) ?? [], (xf) => {
    const id = Number(xf.getAttribute("numFmtId") ?? 0);
    const code = codes.get(id) ?? builtIn[id] ?? "";
    return { code, date: isDateFormat(id, code), bold: bolds[Number(xf.getAttribute("fontId") ?? 0)] ?? false };
  });
  const epoch1904 = on(all(book, "workbookPr")[0]?.getAttribute("date1904"));

  const parts: Part[] = [];
  const sheets: XlsxSheet[] = [];
  let hasFormulas = false;
  for (const entry of all(book, "sheet")) {
    if ((entry.getAttribute("state") ?? "visible") !== "visible") continue;
    const id = Array.from(entry.attributes).find((attr) => attr.localName === "id" && attr.prefix)?.value;
    const link = links.find((item) => item.id === id);
    if (!link?.type.endsWith("/worksheet")) continue;
    const xml = await readXml(zip, link.path);
    if (!xml) continue;

    // Excel rejects a file whose table headings differ from the names stored in the table.
    const headings = new Set<string>();
    for (const table of await relations(zip, link.path)) {
      if (!table.type.endsWith("/table")) continue;
      const root = (await readXml(zip, table.path))?.documentElement;
      if (!root || root.getAttribute("headerRowCount") === "0") continue;
      const { top, left, right } = parseRange(root.getAttribute("ref") ?? "");
      for (let column = left; column <= right; column++) headings.add(cellKey(top, column));
    }

    const sheet: XlsxSheet = {
      name: entry.getAttribute("name") ?? "", cells: new Map(), rows: 0, columns: 0,
      hiddenRows: new Set(), hiddenColumns: new Set(), widths: new Map(), spans: new Map(), covered: new Set(),
    };
    for (const col of all(xml, "col")) {
      const last = Math.min(Number(col.getAttribute("max")), 500);
      for (let column = Number(col.getAttribute("min")); column <= last; column++) {
        if (on(col.getAttribute("hidden"))) sheet.hiddenColumns.add(column);
        const width = Number(col.getAttribute("width"));
        if (width) sheet.widths.set(column, width);
      }
    }
    let nextRow = 0;
    for (const line of Array.from(all(xml, "sheetData")[0]?.children ?? [])) {
      const row = Number(line.getAttribute("r")) || nextRow + 1;
      // Rows and cells may leave out their address; writing needs it.
      line.setAttribute("r", String(row));
      nextRow = row;
      if (on(line.getAttribute("hidden"))) sheet.hiddenRows.add(row);
      let nextColumn = 0;
      for (const cell of Array.from(line.children)) {
        if (cell.localName !== "c") continue;
        const column = parseRef(cell.getAttribute("r") ?? "")[1] || nextColumn + 1;
        cell.setAttribute("r", `${columnName(column)}${row}`);
        nextColumn = column;
        const type = cell.getAttribute("t") ?? "n";
        const value = child(cell, "v")?.textContent ?? "";
        const format = formats[Number(cell.getAttribute("s") ?? 0)];
        const formula = !!child(cell, "f");
        hasFormulas ||= formula;
        const inline = child(cell, "is");
        const numeric = type === "n" && value !== "";
        const date = numeric && !!format?.date;
        const raw = type === "s" ? strings[Number(value)] ?? "" : inline ? richText(inline)
          : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : numeric ? String(Number(value)) : value;
        const text = date ? dateText(Number(value), epoch1904) : numeric ? numberText(Number(value), format?.code ?? "") : raw;
        const key = cellKey(row, column);
        const locked = formula ? "formula" : date ? "date" : headings.has(key) ? "header" : type === "b" || type === "e" ? "value" : "";
        if (!text && !locked) continue;
        sheet.cells.set(key, { text, raw, numeric, bold: format?.bold ?? false, locked });
        sheet.rows = Math.max(sheet.rows, row);
        sheet.columns = Math.max(sheet.columns, column);
      }
    }
    for (const merge of all(xml, "mergeCell")) {
      const { top, left, bottom, right } = parseRange(merge.getAttribute("ref") ?? "");
      if (top > sheet.rows || left > sheet.columns) continue;
      const lastRow = Math.min(bottom, sheet.rows);
      const lastColumn = Math.min(right, sheet.columns);
      const shown = (from: number, to: number, hidden: Set<number>) => {
        let count = 0;
        for (let n = from; n <= to; n++) if (!hidden.has(n)) count++;
        return Math.max(count, 1);
      };
      sheet.spans.set(cellKey(top, left), {
        rows: shown(top, lastRow, sheet.hiddenRows), columns: shown(left, lastColumn, sheet.hiddenColumns),
      });
      for (let row = top; row <= lastRow; row++) {
        for (let column = left; column <= lastColumn; column++) {
          if (row !== top || column !== left) sheet.covered.add(cellKey(row, column));
        }
      }
    }
    parts.push({ path: link.path, xml });
    sheets.push(sheet);
  }
  if (!sheets.length) throw new Error("The workbook has no sheets");

  return {
    sheets,
    hasFormulas,
    bytes: async (edits) => {
      for (const [index, cells] of edits) {
        const part = parts[index];
        if (!part) continue;
        for (const [key, text] of cells) {
          const cell = sheets[index]?.cells.get(key);
          writeCell(part, key, text, cell ? cell.numeric : undefined);
        }
        writeXml(zip, part.path, part.xml);
      }
      if (hasFormulas) {
        // Stored results may depend on the edited cells, so Excel recalculates when it opens the file.
        let calc = all(book, "calcPr")[0];
        if (!calc) {
          const root = book.documentElement;
          calc = book.createElementNS(root.namespaceURI, (root.prefix ? `${root.prefix}:` : "") + "calcPr");
          (child(root, "definedNames") ?? child(root, "externalReferences") ?? child(root, "functionGroups") ?? child(root, "sheets"))?.after(calc);
        }
        calc.setAttribute("fullCalcOnLoad", "1");
        writeXml(zip, bookPath, book);
      }
      return zipBytes(zip);
    },
  };
}
