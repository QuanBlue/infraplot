import JSZip from "jszip";
import { expect, test } from "vitest";
import { editableParagraphs, editedParagraph, openDocx, setParagraphText } from "./docx";
import { finishPages } from "./docxPages";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string, properties = "") => `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${inner}</w:p>`;
const LAST = "<w:r><w:lastRenderedPageBreak/></w:r>";
const HARD = `<w:r><w:br w:type="page"/></w:r>`;
const cell = (inner: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${inner}</w:tc>`;
const row = (cells: string[], heading = false) => `<w:tr>${heading ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`;
const table = (rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.join("")}</w:tbl>`;
const size = `<w:pgSz w:w="11909" w:h="16834"/>`;
const field = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${t("69")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

async function open(body: string, last = `<w:sectPr>${size}</w:sectPr>`) {
  const zip = new JSZip();
  zip.file("_rels/.rels", `<Relationships xmlns="${PACKAGE}"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="${PACKAGE}"><Relationship Id="f1" Type="${OFFICE}/footer" Target="footer1.xml"/><Relationship Id="s1" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`);
  zip.file("word/footer1.xml", `<w:ftr xmlns:w="${W}"><w:p>${field}</w:p></w:ftr>`);
  zip.file("word/styles.xml", `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Chapter"><w:name w:val="Chapter"/><w:pPr><w:keepNext/><w:pageBreakBefore/></w:pPr></w:style></w:styles>`);
  zip.file("word/document.xml", `<w:document xmlns:w="${W}" xmlns:r="${OFFICE}"><w:body>${body}${last}</w:body></w:document>`);
  return openDocx(await zip.generateAsync({ type: "uint8array" }));
}
async function draw(file: Awaited<ReturnType<typeof open>>, more = new Set<number>()) {
  const root = document.createElement("div");
  const { renderAsync } = await import("docx-preview");
  const { data, numbers } = await file.marked(more);
  await renderAsync(data, root, document.createElement("div"), { ignoreFonts: true, ignoreLastRenderedPageBreak: false });
  finishPages(root, numbers);
  const pages = Array.from(root.querySelectorAll("section.docx"));
  return { root, pages, text: pages.map((page) => Array.from(page.querySelectorAll("article"), (el) => el.textContent).join("")) };
}

test("pages begin where Word began them, and a break noted twice counts once", async () => {
  const { text } = await draw(await open(
    p(t("A")) + p(LAST + t("B")) + p(HARD) + p(LAST + t("C")) + p("", `<w:sectPr>${size}</w:sectPr>`) + p("") + p(LAST + t("D"))
    + p(t("E"), `<w:pStyle w:val="Chapter"/>`) + p(t("F")),
  ));
  expect(text).toEqual(["A", "B", "C", "D", "EF"]);
});

test("a table is cut between rows and inside a row, and repeats its heading", async () => {
  const merged = (kind: string) => `<w:vMerge${kind && ` w:val="${kind}"`}/>`;
  const { pages, text } = await draw(await open(table([
    row([cell(p(t("H1"))), cell(p(t("H2")))], true),
    row([cell(p(t("a")), merged("restart")), cell(p(t("1")))]),
    row([cell(p(""), merged("")), cell(p(LAST + t("2")))]),
    row([cell(p(t("b"))), cell(p(t("3")) + p(LAST + t("4")))]),
    // Word notes the page of the row above again here.
    row([cell(p(LAST + t("c"))), cell(p(t("5")))]),
  ])));
  expect(text).toEqual(["H1H2a1", "H1H22b3", "H1H24c5"]);
  expect(Array.from(pages[1]!.querySelectorAll("tr"), (el) => el.querySelectorAll("td").length)).toEqual([2, 2, 2]);
  expect(pages[1]!.querySelectorAll("td")[2]!.style.display).toBe("");
});

test("pages can be added where the text does not fit", async () => {
  const file = await open(p(t("A")) + p(t("B")) + table([
    row([cell(p(t("x"))), cell(p(t("1")))]), row([cell(p("")), cell(p(t("2")))]), row([cell(p(t("z"))), cell(p(t("3")))]),
  ]));
  expect(file.paged).toBe(false);
  expect((await draw(file)).text).toEqual(["ABx12z3"]);
  expect((await draw(file, new Set([1, 4, 6]))).text).toEqual(["A", "Bx1", "2", "z3"]);
  // A break the writer put in a table still counts when others are added.
  const own = await open(table([row([cell(p(t("a")))]), row([cell(p(HARD + t("b")))]), row([cell(p(t("c")))])]));
  expect((await draw(own, new Set([2]))).text).toEqual(["a", "b", "c"]);
});

test("footers carry over to later sections with the right page number", async () => {
  const { pages } = await draw(await open(
    p(t("A"), `<w:sectPr><w:footerReference w:type="default" r:id="f1"/>${size}</w:sectPr>`) + p(t("B")) + p(LAST + t("C")),
    `<w:sectPr>${size}<w:pgNumType w:start="5"/></w:sectPr>`,
  ));
  expect(pages.map((page) => page.querySelector("footer")?.textContent)).toEqual(["1", "5", "6"]);
});

test("a paragraph that runs over a page is still edited as one, and the file keeps its own breaks", async () => {
  const file = await open(p(t("One ") + LAST + t("two")));
  const { root, text } = await draw(file);
  expect(text).toEqual(["One ", "two"]);
  const shown = editableParagraphs(root, file);
  expect(shown.size).toBe(2);
  const [, second] = Array.from(shown.keys());
  expect(second!.classList.contains("continued")).toBe(true);
  second!.textContent = "three";
  const entry = shown.get(second!)!;
  setParagraphText(entry.source, editedParagraph(entry));
  const saved = await JSZip.loadAsync(await file.bytes());
  const xml = await saved.file("word/document.xml")!.async("string");
  expect(xml).toContain("three");
  expect(xml.match(/lastRenderedPageBreak/g)).toHaveLength(1);
  expect(xml).not.toContain("infraplot");
  expect(await saved.file("word/footer1.xml")!.async("string")).toContain(">69<");
  expect(await saved.file("word/styles.xml")!.async("string")).toContain("pageBreakBefore");
});

test("hidden paragraphs still count, and one that only ends a section is not numbered", async () => {
  const list = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>`;
  const { root } = await draw(await open(
    p("", `${list}<w:rPr><w:vanish/></w:rPr>`) + p(t("A"), list) + p("", `${list}<w:sectPr>${size}</w:sectPr>`) + p("", `<w:rPr><w:sz w:val="16"/></w:rPr>`) + p(t("B"), list),
  ));
  const shown = Array.from(root.querySelectorAll("p"));
  expect(shown.map((el) => el.classList.contains("vanished"))).toEqual([true, false, false, false, false]);
  expect(shown.map((el) => el.className.includes("docx-num-3-0"))).toEqual([true, true, false, false, true]);
  expect(shown[3]!.querySelector<HTMLElement>("span:not([id])")?.style.fontSize).toBe("8pt");
});
