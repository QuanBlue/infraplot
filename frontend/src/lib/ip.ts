/** Small IPv4 helpers for drawing address ranges. The server does the real checks. */
export function parse(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const byte = /^\d{1,3}$/.test(part) ? Number(part) : 256;
    if (byte > 255) return null;
    value = value * 256 + byte;
  }
  return value;
}

export const format = (value: number) =>
  [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

/** First and last address, and how many can be given to machines. */
export function range(cidr: string) {
  const [address = "", bits = ""] = cidr.split("/");
  const start = parse(address);
  const size = 2 ** (32 - Number(bits));
  if (start === null || !Number.isInteger(size)) return null;
  const edges = size > 2 ? 1 : 0;
  return { first: start + edges, last: start + size - 1 - edges, usable: size - 2 * edges };
}

export function contains(cidr: string, address: string) {
  const inside = range(cidr);
  const value = parse(address);
  return !!inside && value !== null && value >= inside.first && value <= inside.last;
}
