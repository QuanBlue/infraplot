import JSZip from "jszip";
import { expect, test } from "vitest";
import { openDocx } from "./docx";
import { matchWord, orderStyles } from "./docxView";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (type: string, target: string) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${OFFICE}/${type}" Target="${target}"/></Relationships>`;

async function sample() {
  const zip = new JSZip();
  zip.file("_rels/.rels", rels("officeDocument", "word/document.xml"));
  zip.file("word/_rels/document.xml.rels", rels("styles", "styles.xml"));
  zip.file("word/styles.xml", `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:rPr><w:rFonts w:ascii="Courier New"/></w:rPr></w:style></w:styles>`);
  zip.file("word/document.xml", `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblBorders>
    <w:top w:val="thinThickSmallGap" w:sz="24" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:color="auto"/>
    <w:left w:val="thickThinSmallGap" w:sz="24" w:color="FF0000"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>
    <w:tr><w:tc><w:p><w:r><w:t>Plain</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr><w:r><w:t>Styled</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array" });
}

test("a Word page keeps its default font and thick and thin frames, and the file itself is left alone", async () => {
  const file = await openDocx(await sample());
  const root = document.createElement("div");
  const styles = document.createElement("div");
  const { renderAsync } = await import("docx-preview");
  await renderAsync((await file.marked(new Set())).data, root, styles, { ignoreFonts: true });
  matchWord(root, styles);

  const [plain, styled] = Array.from(root.querySelectorAll("p"));
  expect(plain?.classList.contains("docx_normal")).toBe(true);
  expect(styled?.classList.contains("docx_normal")).toBe(false);
  expect(styles.textContent).toContain("docx_normal.docx_normal");
  const shadow = root.querySelector("td")?.style.boxShadow;
  expect(shadow).toContain("0px 2px");
  expect(shadow).not.toContain("2px 0px");

  const saved = await JSZip.loadAsync(await file.bytes());
  const xml = await saved.file("word/document.xml")?.async("string");
  expect(xml).toContain('w:val="thinThickSmallGap" w:sz="24" w:color="auto"');
  expect(xml).not.toContain("010101");
});

test("character styles win over paragraph styles, and line spacing follows the font's height", () => {
  const css = orderStyles("p.docx_body { line-height: 1.5; }\nspan.docx_strong { color: red; }\np.docx_exact { line-height: 12.00pt; }");
  expect(css).toContain("p.docx_body.docx_body { line-height: 1.725; }");
  expect(css).toContain("span.docx_strong.docx_strong.docx_strong {");
  expect(css).toContain("line-height: 12.00pt;");
});
