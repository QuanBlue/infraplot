import JSZip from "jszip";
import { expect, test } from "vitest";
import { editedText, openDocx, paragraphText, setParagraphText } from "./docx";
import { cellKey, openXlsx } from "./workbook";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const paragraph = (body: string) =>
  new DOMParser().parseFromString(`<w:p xmlns:w="${W}">${body}</w:p>`, "application/xml").documentElement;
const run = (text: string, style = "") => `<w:r>${style && `<w:rPr>${style}</w:rPr>`}<w:t>${text}</w:t></w:r>`;
const runs = (el: Element) => Array.from(el.getElementsByTagNameNS(W, "t"), (t) => t.textContent);

async function pack(files: Record<string, string>) {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(files)) zip.file(path, body);
  return zip.generateAsync({ type: "uint8array" });
}
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (items: [id: string, type: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) =>
    `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

test("editing a paragraph changes only the runs that differ", () => {
  const cases: [before: string[], after: string, expected: string[]][] = [
    [["IP: ", "10.0.0.1", " (prod)"], "IP: 10.0.0.25 (prod)", ["IP: ", "10.0.0.25", " (prod)"]],
    [["abc", "def"], "abXef", ["abX", "ef"]],
    [["abc", "def", "ghi"], "ahi", ["a", "", "hi"]],
    [["abc", "def"], "", ["", ""]],
    [["abc"], "0abc1", ["0abc1"]],
    [["aa", "aa"], "aaaaa", ["aa", "aaa"]],
  ];
  for (const [before, after, expected] of cases) {
    const el = paragraph(before.map((text) => run(text, "<w:b/>")).join(""));
    setParagraphText(el, after);
    expect(paragraphText(el)).toBe(after);
    expect(runs(el)).toEqual(expected);
    expect(el.getElementsByTagNameNS(W, "b")).toHaveLength(before.length);
  }
});

test("tabs, line breaks and empty paragraphs are handled, and pictures are left alone", () => {
  const el = paragraph(`${run("Host")}<w:r><w:tab/></w:r>${run("db01")}<w:r><w:br/></w:r>`);
  expect(paragraphText(el)).toBe("Host\u2003db01\n");
  setParagraphText(el, "Host\u2003db02\n");
  expect(paragraphText(el)).toBe("Host\u2003db02\n");
  setParagraphText(el, "Hostdb02\n");
  expect(el.getElementsByTagNameNS(W, "tab")).toHaveLength(0);

  const empty = paragraph(`<w:pPr><w:jc w:val="center"/><w:rPr><w:ins w:id="1"/><w:i/></w:rPr></w:pPr>`);
  setParagraphText(empty, "New");
  expect(paragraphText(empty)).toBe("New");
  expect(Array.from(empty.children, (child) => child.localName)).toEqual(["pPr", "r"]);
  expect(empty.lastElementChild?.getElementsByTagNameNS(W, "i")).toHaveLength(1);
  expect(empty.lastElementChild?.getElementsByTagNameNS(W, "ins")).toHaveLength(0);

  const onlyTab = paragraph("<w:r><w:tab/></w:r>");
  setParagraphText(onlyTab, "x\u2003y");
  expect(paragraphText(onlyTab)).toBe("x\u2003y");

  expect(paragraphText(paragraph(`${run("Figure")}<w:r><w:drawing/></w:r>`))).toBeNull();
});

test("text read back from the editor drops what browsers add", () => {
  const box = document.createElement("p");
  box.innerHTML = "a\u00a0b<br>";
  expect(editedText(box, "a")).toBe("a b");
  expect(editedText(box, "a\u00a0b\n")).toBe("a\u00a0b\n");
});

test("a Word file keeps its other parts when it is saved", async () => {
  const data = await pack({
    "_rels/.rels": rels([["r1", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body><w:p>${run("Old")}</w:p></w:body></w:document>`,
    "word/media/image1.png": "picture",
  });
  const file = await openDocx(data);
  const marked = await JSZip.loadAsync((await file.marked(null)).data);
  expect(await marked.file("word/document.xml")!.async("string")).toContain('w:name="infraplot-paragraph-0"');
  setParagraphText(file.paragraphs[0]!, "New & improved");
  const saved = await JSZip.loadAsync(await file.bytes());
  const xml = await saved.file("word/document.xml")!.async("string");
  expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8" standalone="yes"\?>/);
  expect(xml).toContain("New &amp; improved");
  expect(xml).not.toContain("infraplot-paragraph");
  expect(await saved.file("word/media/image1.png")!.async("string")).toBe("picture");
});

test("an Excel file is read, edited and read again", async () => {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const data = await pack({
    "_rels/.rels": rels([["r1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `<workbook ${S} xmlns:r="${REL}"><sheets><sheet name="Hidden" sheetId="1" state="hidden" r:id="s1"/><sheet name="Servers" sheetId="2" r:id="s2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels([["s1", "worksheet", "worksheets/sheet1.xml"], ["s2", "worksheet", "worksheets/sheet2.xml"], ["s3", "sharedStrings", "sharedStrings.xml"], ["s4", "styles", "styles.xml"]]),
    "xl/sharedStrings.xml": `<sst ${S}><si><t>Name</t></si><si><r><t>db</t></r><r><t>01</t></r></si></sst>`,
    "xl/styles.xml": `<styleSheet ${S}><fonts><font/><font><b/></font></fonts><cellXfs><xf numFmtId="0" fontId="1"/><xf numFmtId="14" fontId="0"/><xf numFmtId="3" fontId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet ${S}><sheetData/></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" s="2"><v>12500</v></c></row><row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46387</v></c><c r="C3"><f>C1*2</f><v>25000</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells><tableParts/></worksheet>`,
    "xl/worksheets/_rels/sheet2.xml.rels": rels([["t1", "table", "../tables/table1.xml"]]),
    "xl/tables/table1.xml": `<table ${S} ref="A1:B3"/>`,
  });
  const file = await openXlsx(data);
  expect(file.sheets.map((sheet) => sheet.name)).toEqual(["Servers"]);
  const { cells, spans, covered } = file.sheets[0]!;
  expect(cells.get("1:1")).toMatchObject({ text: "Name", bold: true, locked: "header" });
  expect(cells.get("1:3")).toMatchObject({ text: "12,500", raw: "12500", locked: "" });
  expect(cells.get("3:1")).toMatchObject({ text: "db01", locked: "" });
  expect(cells.get("3:2")).toMatchObject({ text: "31/12/2026", locked: "date" });
  expect(cells.get("3:3")).toMatchObject({ text: "25000", locked: "formula" });
  expect(spans.get("1:1")).toEqual({ rows: 1, columns: 2 });
  expect(covered.has("1:2")).toBe(true);

  const bytes = await file.bytes(new Map([[0, new Map([
    ["1:3", "300"], ["3:1", "007"], [cellKey(2, 2), "new"], [cellKey(3, 4), "42"], [cellKey(5, 1), "0912"],
  ])]]));
  const again = (await openXlsx(bytes)).sheets[0]!.cells;
  expect(again.get("1:3")).toMatchObject({ raw: "300", numeric: true });
  expect(again.get("3:1")).toMatchObject({ text: "007", numeric: false });
  expect(again.get("2:2")).toMatchObject({ text: "new" });
  expect(again.get("3:4")).toMatchObject({ text: "42", numeric: true });
  expect(again.get("5:1")).toMatchObject({ text: "0912", numeric: false });
  const saved = await JSZip.loadAsync(bytes);
  const sheet = await saved.file("xl/worksheets/sheet2.xml")!.async("string");
  expect(Array.from(sheet.matchAll(/<row r="(\d+)"/g), (m) => m[1])).toEqual(["1", "2", "3", "5"]);
  expect(await saved.file("xl/workbook.xml")!.async("string")).toContain('</sheets><calcPr fullCalcOnLoad="1"/>');
});
