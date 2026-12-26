/** Minimal browser-native .xlsx (first worksheet) to UTF-8 CSV converter using DecompressionStream. */

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 25 * 1024 * 1024;
const MAX_ENTRIES = 200;
const MAX_ROWS = 5500;
const MAX_COLUMNS = 100;

export function checkImportSize(file: File) {
  if (file.size > MAX_FILE_BYTES) throw new Error("Import files must be 10 MB or smaller.");
}

const escapeCell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

function colIndex(ref: string): number {
  const letters = /^([A-Za-z]{1,2})[1-9]\d*$/.exec(ref)?.[1]?.toUpperCase();
  if (!letters) throw new Error("Invalid worksheet cell reference.");
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  if (index > MAX_COLUMNS) throw new Error("Worksheet exceeds 100 columns.");
  return index - 1;
}

// Bound actual output as it arrives, even if the ZIP directory understates its size.
async function inflateRaw(data: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array> {
  const stream = new Response(data).body!.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.byteLength > size - offset) {
      await reader.cancel();
      throw new Error("Invalid .xlsx entry size.");
    }
    output.set(value, offset);
    offset += value.byteLength;
  }
  if (offset !== size) throw new Error("Incomplete .xlsx entry.");
  return output;
}

async function readZipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // Locate End of Central Directory record (signature 0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid .xlsx file (missing ZIP directory).");

  const cdCount = view.getUint16(eocd + 10, true);
  if (cdCount > MAX_ENTRIES) throw new Error("Too many entries in .xlsx file.");
  let remaining = MAX_EXPANDED_BYTES;
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, Uint8Array>();

  for (let i = 0; i < cdCount; i++) {
    if (offset + 46 > eocd || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("Invalid .xlsx directory.");
    }
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    if (size > remaining) throw new Error("Expanded .xlsx file exceeds 25 MB.");
    remaining -= size;
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (name !== "xl/sharedStrings.xml" && !name.startsWith("xl/worksheets/sheet")) continue;
    if (localOffset + 30 > eocd || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error("Invalid .xlsx entry.");
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > eocd || (method === 0 && size !== compSize)) {
      throw new Error("Invalid .xlsx entry size.");
    }
    const slice = bytes.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      entries.set(name, slice);
    } else if (method === 8) {
      entries.set(name, await inflateRaw(slice, size));
    } else {
      throw new Error("Unsupported .xlsx compression.");
    }
  }
  return entries;
}

export async function xlsxToCsv(file: File): Promise<string> {
  checkImportSize(file);
  const entries = await readZipEntries(await file.arrayBuffer());
  const decoder = new TextDecoder("utf-8");
  const parser = new DOMParser();
  const parseXml = (bytes: Uint8Array) => {
    const xml = decoder.decode(bytes);
    if (xml.includes("<!DOCTYPE")) throw new Error("Unexpected XML document type.");
    const doc = parser.parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Invalid .xlsx XML.");
    return doc;
  };

  const sharedStrings: string[] = [];
  const ssBytes = entries.get("xl/sharedStrings.xml");
  if (ssBytes) {
    const doc = parseXml(ssBytes);
    for (const si of Array.from(doc.getElementsByTagName("si"))) {
      const texts = Array.from(si.getElementsByTagName("t")).map((t) => t.textContent ?? "");
      sharedStrings.push(texts.join(""));
    }
  }

  const sheetBytes =
    entries.get("xl/worksheets/sheet1.xml") ??
    Array.from(entries.entries())
      .filter(([k]) => k.startsWith("xl/worksheets/sheet"))
      .sort(([a], [b]) => a.localeCompare(b))[0]?.[1];
  if (!sheetBytes) throw new Error("No worksheet found inside the .xlsx file.");

  const sheetDoc = parseXml(sheetBytes);
  const lines: string[] = [];
  let maxCols = 0;
  const rows: string[][] = [];

  const rowElements = sheetDoc.getElementsByTagName("row");
  if (rowElements.length > MAX_ROWS) throw new Error("Worksheet exceeds 5,500 rows.");
  let remainingText = MAX_EXPANDED_BYTES;
  for (const rowEl of rowElements) {
    const cells: string[] = [];
    const cellElements = rowEl.getElementsByTagName("c");
    if (cellElements.length > MAX_COLUMNS) throw new Error("Worksheet exceeds 100 columns.");
    for (const cellEl of cellElements) {
      const ref = cellEl.getAttribute("r");
      const idx = ref === null ? cells.length : colIndex(ref);
      if (idx >= MAX_COLUMNS) throw new Error("Worksheet exceeds 100 columns.");
      const type = cellEl.getAttribute("t");
      let value = "";
      if (type === "s") {
        const rawIdx = Number(cellEl.getElementsByTagName("v")[0]?.textContent ?? "");
        value = sharedStrings[rawIdx] ?? "";
      } else if (type === "inlineStr") {
        value = Array.from(cellEl.getElementsByTagName("t"))
          .map((t) => t.textContent ?? "")
          .join("");
      } else {
        value = cellEl.getElementsByTagName("v")[0]?.textContent ?? "";
      }
      // Many cells can reference the same large shared string.
      remainingText -= value.length;
      if (remainingText < 0) throw new Error("Worksheet text is too large.");
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    if (cells.some((c) => c.trim() !== "")) {
      maxCols = Math.max(maxCols, cells.length);
      rows.push(cells);
    }
  }

  for (const row of rows) {
    while (row.length < maxCols) row.push("");
    lines.push(row.map(escapeCell).join(","));
  }
  return lines.join("\r\n");
}
