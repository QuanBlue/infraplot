/** The renderer reads some of Word's rules differently. These corrections bring its page closer to Word's. */

/** Stands for a border Word draws as a thick and a thin line, which the renderer knows only as one line. */
const PAIR_COLOR = "010101";
const PAIR_BORDER = /^(thinThick|thickThin)/;

/** Works on the copy that is drawn, never on the document itself. */
export function markPairedBorders(source: Document) {
  const ns = source.documentElement.namespaceURI;
  for (const list of ["tblBorders", "tcBorders"]) {
    for (const borders of Array.from(source.getElementsByTagNameNS(ns, list))) {
      for (const side of Array.from(borders.children)) {
        const color = side.getAttributeNS(ns, "color");
        if (!PAIR_BORDER.test(side.getAttributeNS(ns, "val") ?? "") || (color && color !== "auto" && color !== "000000")) continue;
        const prefix = side.prefix ? `${side.prefix}:` : "";
        side.setAttributeNS(ns, `${prefix}color`, PAIR_COLOR);
        side.removeAttributeNS(ns, "themeColor");
      }
    }
  }
}

/** Word's line spacing counts from the height of the font, CSS from its size. Common fonts are about this much taller. */
const FONT_HEIGHT = 1.15;
const lineHeight = (value: string) => String(Math.round(Number(value) * FONT_HEIGHT * 1000) / 1000);

/**
 * Table styles give way to paragraph styles, those to numbering and character styles.
 * The renderer gives them all the same weight, so here a class repeated is a class that wins.
 */
export const orderStyles = (css: string) => css
  .replace(/(^|[\s,}])(p|span)\.(docx[-_][^\s,:{.]+)/g, (_, before: string, target: string, name: string) =>
    `${before}${target}${`.${name}`.repeat(target === "span" || name.startsWith("docx-num") ? 3 : 2)}`)
  .replace(/(line-height:\s*)(\d+(?:\.\d+)?)(?=\s*[;}])/g, (_, property: string, value: string) => property + lineHeight(value));

const SIDES = [["Top", "0", 1], ["Bottom", "0", -1], ["Left", "x", 1], ["Right", "x", -1]] as const;

export function matchWord(root: HTMLElement, styles: HTMLElement) {
  const sheets = Array.from(styles.querySelectorAll("style"));
  // A paragraph that names no style has the default one, not just the document's fallback font.
  const usual = sheets.map((sheet) => /\.docx p, p\.(docx_[^\s,:{.]+)/.exec(sheet.textContent ?? "")?.[1]).find(Boolean);
  for (const sheet of sheets) sheet.textContent = orderStyles(sheet.textContent ?? "");
  if (usual) {
    root.querySelectorAll("p").forEach((paragraph) => {
      if (!Array.from(paragraph.classList).some((name) => name.startsWith("docx_"))) paragraph.classList.add(usual);
    });
  }
  root.querySelectorAll<HTMLElement>("[style*='line-height']").forEach((el) => {
    if (/^\d+(\.\d+)?$/.test(el.style.lineHeight)) el.style.lineHeight = lineHeight(el.style.lineHeight);
  });
  // Word makes a line as high as its text; here it is never lower than the paragraph's own size would make it.
  root.querySelectorAll("p").forEach((paragraph) => {
    const spans = Array.from(paragraph.querySelectorAll<HTMLElement>("span:not([id])"));
    const written = spans.filter((span) => Array.from(span.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue));
    const sizes = (written.length ? written : spans).map((span) => /^([\d.]+)pt$/.exec(span.style.fontSize)?.[1]);
    if (sizes.length && sizes.every(Boolean)) paragraph.style.fontSize = `${Math.max(...sizes.map(Number))}pt`;
  });
  // A floating table with no room for text beside it has the text below it.
  root.querySelectorAll<HTMLElement>("article > table").forEach((table) => {
    if (!table.style.float) return;
    const page = table.closest<HTMLElement>("section")?.style;
    const width = Array.from(table.querySelectorAll<HTMLElement>(":scope > colgroup > col")).reduce((sum, col) => sum + (Number.parseFloat(col.style.width) || 0), 0);
    const room = Number.parseFloat(page?.width ?? "") - Number.parseFloat(page?.paddingLeft ?? "") - Number.parseFloat(page?.paddingRight ?? "");
    if (!(width < room * 0.7)) table.style.float = "none";
  });
  const paired = (el: HTMLElement | null | undefined, side: (typeof SIDES)[number][0]) => el?.style[`border${side}Color`] === "rgb(1, 1, 1)";
  root.querySelectorAll<HTMLElement>("table, td").forEach((el) => {
    const table = el.matches("td") ? el.closest("table") : null;
    const lines = SIDES.filter(([side]) => paired(el, side) && !paired(table, side)).flatMap(([, axis, sign]) =>
      // The gap is painted over the thin line.
      [2, 3].map((at) => `inset ${axis === "x" ? `${at * sign}px 0` : `0 ${at * sign}px`} 0 ${at === 2 ? "#fff" : "#000"}`));
    // The first shadow is on top, so every gap comes before every line.
    if (lines.length) el.style.boxShadow = lines.sort((a, b) => Number(b.endsWith("#fff")) - Number(a.endsWith("#fff"))).join(", ");
  });
}
