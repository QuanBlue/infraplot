import { tx } from "../lib/i18n";
import type { ErrorBody, ExportRequest, ProjectDocFile } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | null;

  constructor(status: number, body: ErrorBody) {
    super(body.code === "invalid_domain"
      ? tx("Nhập tên miền hợp lệ (vd: api.company.vn) hoặc URL HTTP/HTTPS.", "Enter a valid domain name (e.g. api.company.vn) or HTTP/HTTPS URL.")
      : body.code === "view_only"
        ? tx("Đang xem bằng tài khoản khác nên không thể thay đổi hay mở dữ liệu bảo mật.", "You are viewing as another account, so nothing can be changed or revealed.")
        : body.message);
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

let waitingDeletes: () => Promise<void> | undefined = () => undefined;
/** Set once by components/undoDelete.ts, which holds deletes back while they can be undone. */
export const holdDeletes = (flush: typeof waitingDeletes) => {
  waitingDeletes = flush;
};
/** Sends deletes that are still waiting. Every write below does this first; call it before a raw fetch that writes. */
export const flushDeletes = () => waitingDeletes();

async function send(method: string, path: string, body?: BodyInit, type?: string) {
  const waiting = method === "GET" ? undefined : flushDeletes();
  if (waiting) await waiting;
  return request(method, path, { headers: type ? { "Content-Type": type } : undefined, body });
}

/** Sends one held-back delete. It outlives the page, so closing the tab does not drop it. */
export const deleteNow = (path: string) => request("DELETE", path, { keepalive: true });

async function request(method: string, path: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { method, ...init });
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

export async function download(path: string): Promise<ArrayBuffer> {
  return (await send("GET", path)).arrayBuffer();
}

/** Saves edited contents over a document file. The server refuses when `version` is no longer the latest. */
export async function replaceFile(id: string, version: number, body: Blob): Promise<ProjectDocFile> {
  return (await send("PUT", `/doc-files/${id}?version=${version}`, body, "application/octet-stream")).json();
}

export async function upload(path: string, file: File) {
  await send("POST", path, file, "application/octet-stream");
}
