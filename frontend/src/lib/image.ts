import { toCanvas } from "html-to-image";
import { saveFile } from "../api/client";
import { getLang, tx } from "./i18n";
import type { Box } from "./map";

const MARGIN = 40;
const HEADER = 64;
/** Browsers refuse canvases beyond roughly this many pixels per side. */
const MAX_SIDE = 8000;

/** Draws the whole map, not only the visible part, with its name and date on top. */
async function draw(viewport: HTMLElement, box: Box, title: string) {
  const width = box.width + 2 * MARGIN;
  const height = box.height + 2 * MARGIN;
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height + HEADER));
  const style = getComputedStyle(viewport);
  const color = (name: string) => style.getPropertyValue(`--color-${name}`).trim();
  const map = await toCanvas(viewport, {
    width,
    height,
    pixelRatio: scale,
    backgroundColor: color("canvas"),
    style: { width: `${width}px`, height: `${height}px`, transform: `translate(${MARGIN - box.x}px, ${MARGIN - box.y}px)` },
    // Selection handles and moving dots belong to the screen, not the drawing.
    filter: (node) => !(node instanceof Element && node.classList.contains("screen-only")),
  });
  const canvas = document.createElement("canvas");
  canvas.width = map.width;
  canvas.height = map.height + HEADER * scale;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(tx("Trình duyệt không tạo được ảnh.", "The browser could not create an image."));
  context.fillStyle = color("surface");
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.fillStyle = color("text");
  context.font = `600 18px ${style.fontFamily}`;
  context.fillText(title, MARGIN, 30);
  context.fillStyle = color("text-muted");
  context.font = `12px ${style.fontFamily}`;
  const today = new Date().toLocaleDateString(getLang() === "en" ? "en-US" : "vi-VN");
  context.fillText(tx(`Xuất ngày ${today}`, `Exported on ${today}`), MARGIN, 50);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(map, 0, HEADER * scale);
  return { canvas, width, height: height + HEADER };
}

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(tx("Trình duyệt không tạo được ảnh.", "The browser could not create an image.")))),
      type,
      0.95,
    ),
  );

export async function exportMap(viewport: HTMLElement, box: Box, title: string, format: "png" | "pdf") {
  const { canvas, width, height } = await draw(viewport, box, title);
  const name = `${title.replace(/[\\/:*?"<>|]/g, " ")}.${format}`;
  if (format === "png") return saveFile(await toBlob(canvas, "image/png"), name);
  const jpeg = new Uint8Array(await (await toBlob(canvas, "image/jpeg")).arrayBuffer());
  saveFile(imagePdf(jpeg, canvas.width, canvas.height, (width * 72) / 96, (height * 72) / 96), name);
}

/** A PDF with one page that shows one JPEG, which needs only five objects. */
export function imagePdf(jpeg: Uint8Array<ArrayBuffer>, pixelsWide: number, pixelsHigh: number, width: number, height: number) {
  const [w, h] = [width.toFixed(2), height.toFixed(2)];
  const content = `q ${w} 0 0 ${h} 0 0 cm /Map Do Q`;
  const parts: (string | Uint8Array<ArrayBuffer>)[] = [];
  const offsets: number[] = [];
  let size = 0;
  const add = (part: string | Uint8Array<ArrayBuffer>) => {
    parts.push(part);
    size += part.length;
  };
  const object = (...body: (string | Uint8Array<ArrayBuffer>)[]) => {
    offsets.push(size);
    add(`${offsets.length} 0 obj\n`);
    body.forEach(add);
    add("\nendobj\n");
  };
  add("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /XObject << /Map 5 0 R >> >> >>`);
  object(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  object(
    `<< /Type /XObject /Subtype /Image /Width ${pixelsWide} /Height ${pixelsHigh} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    jpeg,
    "\nendstream",
  );
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  const start = size;
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}
