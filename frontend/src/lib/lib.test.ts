import { afterEach, describe as group, expect, test } from "vitest";
import { ago, date, fileSize, matches } from "./format";
import { getLang, setLang, tx } from "./i18n";
import { contains, format, parse, range } from "./ip";
import { serverStatuses } from "./labels";
import { edgeText, freeSpot, labelPoint, newNode, routeBetween, sized } from "./map";
import { PRESETS, keep, reportPresets, show } from "./report";

afterEach(() => setLang("vi"));

group("format", () => {
  test("plain dates never shift by a time zone", () => {
    expect(date("2026-12-31")).toBe("31/12/2026");
    expect(date(null)).toBe("");
  });
  test("recent times read as today or yesterday", () => {
    const now = new Date(2026, 11, 25, 10, 0);
    expect(ago(new Date(2026, 11, 25, 9, 5).toISOString(), now)).toBe("09:05");
    expect(ago(new Date(2026, 11, 24, 23, 59).toISOString(), now)).toBe("Hôm qua");
    expect(ago(new Date(2026, 11, 20).toISOString(), now)).toBe("20/12/2026");
    expect(ago(null, now)).toBe("Chưa có");
  });
  test("search ignores Vietnamese marks and word order", () => {
    expect(matches("tran ha", "Trần Thu Hà")).toBe(true);
    expect(matches("đỗ", "Do Khanh Linh")).toBe(true);
    expect(matches("ha 10.20", "Trần Thu Hà", "10.20.0.1")).toBe(true);
    expect(matches("long", "Trần Thu Hà")).toBe(false);
    expect(matches("", null)).toBe(true);
  });
  test("file sizes", () => {
    expect(fileSize(900)).toBe("900 B");
    expect(fileSize(1536)).toBe("1,5 KB");
  });
});

group("ip", () => {
  test("round trip, and rejects broken addresses", () => {
    expect(format(parse("192.168.255.1") ?? 0)).toBe("192.168.255.1");
    expect(parse("256.1.1.1")).toBeNull();
    expect(parse("10.0.0")).toBeNull();
  });
  test("usable addresses leave out network and broadcast", () => {
    const lan = range("10.20.20.0/24");
    expect(lan && format(lan.first)).toBe("10.20.20.1");
    expect(lan?.usable).toBe(254);
    expect(range("10.0.0.4/31")?.usable).toBe(2);
    expect(range("10.0.0.4/32")?.usable).toBe(1);
  });
  test("membership works above 127.x, where signed numbers go negative", () => {
    expect(contains("192.168.10.0/24", "192.168.10.200")).toBe(true);
    expect(contains("192.168.10.0/24", "192.168.11.1")).toBe(false);
    expect(contains("0.0.0.0/0", "203.0.113.9")).toBe(true);
  });
});

group("report preview", () => {
  test("filters accept stored values and the words people see", () => {
    const row = { status: "active", owner: null };
    expect(show("status", "active")).toBe("Đang chạy");
    expect(keep({ field: "status", operator: "is", value: "active" }, row)).toBe(true);
    expect(keep({ field: "status", operator: "is", value: "đang chạy" }, row)).toBe(true);
    expect(keep({ field: "status", operator: "is_not", value: "active" }, row)).toBe(false);
    expect(keep({ field: "owner", operator: "empty", value: "" }, row)).toBe(true);
    expect(keep({ field: "owner", operator: "not_empty", value: "" }, row)).toBe(false);
  });
  test("ready-made reports have unique names", () => {
    expect(new Set(PRESETS.map((preset) => preset.name)).size).toBe(PRESETS.length);
    expect(new Set(reportPresets("en").map((preset) => preset.name)).size).toBe(PRESETS.length);
  });
});

group("i18n", () => {
  test("switches between Vietnamese and English and updates document lang", () => {
    expect(getLang()).toBe("vi");
    expect(tx("Xin chào", "Hello")).toBe("Xin chào");
    expect(serverStatuses().active[0]).toBe("Đang chạy");
    expect(show("status", "active")).toBe("Đang chạy");

    setLang("en");
    expect(getLang()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(tx("Xin chào", "Hello")).toBe("Hello");
    expect(serverStatuses().active[0]).toBe("Active");
    expect(show("status", "active")).toBe("Active");
    expect(ago(null)).toBe("None");
    expect(fileSize(1536)).toBe("1.5 KB");

    const now = new Date(2026, 11, 25, 10, 0);
    expect(ago(new Date(2026, 11, 24, 23, 59).toISOString(), now)).toBe("Yesterday");
  });
});

group("server map", () => {
  test("a new block never covers another one", () => {
    const nodes = [newNode("server", -80, -40), newNode("server", 80, -40), newNode("zone", -400, -400)];
    const size = sized(newNode("vpn", 0, 0));
    const spot = freeSpot(size, { x: 0, y: 0 }, nodes);
    for (const box of nodes.slice(0, 2).map(sized)) {
      const apart = spot.x >= box.x + box.width || spot.x + size.width <= box.x || spot.y >= box.y + box.height || spot.y + size.height <= box.y;
      expect(apart).toBe(true);
    }
    expect(freeSpot(size, { x: 64, y: 32 }, [])).toEqual({ x: 0, y: 0 });
  });
  test("lines start and end on the sides that face each other", () => {
    const from = { x: 0, y: 0, width: 100, height: 50 };
    const path = routeBetween(from, { x: 300, y: 100, width: 100, height: 50 });
    expect(path[0]).toEqual([100, 25]);
    expect(path.at(-1)).toEqual([300, 125]);
    expect(labelPoint(path)).toEqual([250, 125]);
    expect(routeBetween(from, { x: 0, y: 200, width: 100, height: 50 })[0]).toEqual([50, 50]);
  });
  test("edge labels format source port, target port, optional protocol, and legacy note", () => {
    expect(edgeText({ source_port: "443", target_port: "8080", protocol: "HTTPS", label: "", both_ways: false })).toBe("HTTPS 443 → 8080");
    expect(edgeText({ source_port: "443", target_port: "8080", protocol: "", label: "", both_ways: true })).toBe("443 ↔ 8080");
    expect(edgeText({ source_port: "", target_port: "5432", protocol: "TCP", label: "", both_ways: false })).toBe("TCP → 5432");
    expect(edgeText({ source_port: "8080", target_port: "", protocol: "", label: "", both_ways: false })).toBe("8080 →");
    expect(edgeText({ source_port: "", target_port: "", protocol: "", label: "5432", both_ways: false })).toBe("5432");
    expect(edgeText({ source_port: "443", target_port: "8080", protocol: "HTTP", label: "proxy", both_ways: false })).toBe("HTTP 443 → 8080 · proxy");
  });
});
