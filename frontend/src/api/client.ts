import { tx } from "../lib/i18n";
import type { ErrorBody, ExportRequest } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | null;

  constructor(status: number, body: ErrorBody) {
    super(body.message);
    this.status = status;
    this.code = body.code;
    this.field = body.field;
  }
}

const offline = (): ErrorBody => ({
  code: "network",
  message: tx("Không kết nối được tới máy chủ. Hãy thử lại.", "Unable to reach the server. Please try again."),
  field: null,
});

async function send(method: string, path: string, body?: BodyInit, type?: string) {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: type ? { "Content-Type": type } : undefined,
      body,
    });
  } catch {
    throw new ApiError(0, offline());
  }
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as ErrorBody | null;
    throw new ApiError(
      response.status,
      error ?? { code: "unknown", message: tx(`Máy chủ trả về lỗi ${response.status}.`, `Server returned error ${response.status}.`), field: null },
    );
  }
  return response;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const json = body === undefined ? undefined : JSON.stringify(body);
  const response = await send(method, path, json, json && "application/json");
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export function saveFile(data: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

export async function exportReport(request: ExportRequest, name: string) {
  const response = await send("POST", "/reports/export", JSON.stringify(request), "application/json");
  const day = new Date().toLocaleDateString("sv");
  saveFile(await response.blob(), `${name.replace(/[\\/:*?"<>|]/g, " ")} ${day}.${request.format}`);
}

export async function upload(path: string, file: File) {
  await send("POST", path, file, "application/octet-stream");
}
