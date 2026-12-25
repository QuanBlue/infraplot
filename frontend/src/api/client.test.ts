import { afterEach, expect, test, vi } from "vitest";
import { ApiError, api } from "./client";

const reply = (body: string | null, status: number) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

afterEach(() => vi.unstubAllGlobals());

test("a successful reply without a body is not an error", async () => {
  for (const status of [201, 204]) {
    reply(null, status);
    await expect(api("POST", "/anything", {})).resolves.toBeUndefined();
  }
});

test("a reply with a body is parsed", async () => {
  reply('{"id":"1"}', 201);
  await expect(api("POST", "/anything")).resolves.toEqual({ id: "1" });
});

test("errors keep the field they belong to", async () => {
  reply('{"code":"invalid","message":"Sai IP","field":"address"}', 422);
  const error = await api("POST", "/anything").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 422, field: "address", message: "Sai IP" });
});
