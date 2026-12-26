import { expect, test, vi } from "vitest";
import { xlsxToCsv } from "./xlsx";

// Minimal one-sheet archive with controllable directory metadata.
function workbook(xml: string, options: { count?: number; size?: number; compressed?: Uint8Array } = {}) {
  const name = new TextEncoder().encode("xl/worksheets/sheet1.xml");
  const plain = new TextEncoder().encode(xml);
  const data = options.compressed ?? plain;
  const directory = 30 + name.length + data.length;
  const end = directory + 46 + name.length;
  const bytes = new Uint8Array(end + 22);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(26, name.length, true);
  bytes.set(name, 30);
  bytes.set(data, 30 + name.length);
  view.setUint32(directory, 0x02014b50, true);
  view.setUint16(directory + 10, options.compressed ? 8 : 0, true);
  view.setUint32(directory + 20, data.length, true);
  view.setUint32(directory + 24, options.size ?? plain.length, true);
  view.setUint16(directory + 28, name.length, true);
  bytes.set(name, directory + 46);
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 10, options.count ?? 1, true);
  view.setUint32(end + 16, directory, true);
  return Object.assign(new File([bytes], "test.xlsx"), { arrayBuffer: async () => bytes.buffer });
}

test("rejects oversized uploads before reading and limits ZIP expansion", async () => {
  const file = workbook("");
  Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 + 1 });
  const read = vi.spyOn(file, "arrayBuffer");
  await expect(xlsxToCsv(file)).rejects.toThrow("10 MB");
  expect(read).not.toHaveBeenCalled();
  await expect(xlsxToCsv(workbook("", { count: 201 }))).rejects.toThrow("Too many entries");
  await expect(xlsxToCsv(workbook("", { size: 25 * 1024 * 1024 + 1 }))).rejects.toThrow("25 MB");
});

test("enforces the declared byte limit while inflating", async () => {
  const xml = "<worksheet><row><c><v>42</v></c></row></worksheet>";
  const stream = new Response(xml).body!.pipeThrough(new CompressionStream("deflate-raw"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  await expect(xlsxToCsv(workbook(xml, { compressed }))).resolves.toBe("42");
  await expect(xlsxToCsv(workbook(xml, { compressed, size: 1 }))).rejects.toThrow("entry size");
});

test("bounds rows, sparse column references and implicit columns", async () => {
  const row = (cells: string) => workbook("<worksheet><row>" + cells + "</row></worksheet>");
  await expect(xlsxToCsv(row('<c r="CV1"><v>7</v></c>'))).resolves.toBe(",".repeat(99) + "7");
  for (const ref of ["CW1", "ZZZZZZZZZZ1", "1A", "-1", "A0"]) {
    await expect(xlsxToCsv(row('<c r="' + ref + '"/>'))).rejects.toThrow();
  }
  await expect(xlsxToCsv(row('<c r="CV1"/><c/>'))).rejects.toThrow("100 columns");
  await expect(xlsxToCsv(row("<c/>".repeat(101)))).rejects.toThrow("100 columns");
  const many = workbook("<worksheet>" + "<row/>".repeat(5501) + "</worksheet>");
  await expect(xlsxToCsv(many)).rejects.toThrow("5,500 rows");
});
