import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, upload } from "../api/client";
import type { Attachment } from "../api/types";
import { date, fileSize } from "../lib/format";
import { ActionButton, Button, ErrorMessage } from "./ui";

/** Files kept with a server or a device. */
export function Attachments({ parent, editable }: { parent: `server_id=${string}` | `asset_id=${string}`; editable: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const files = useQuery({
    queryKey: ["attachments", parent],
    queryFn: () => api<Attachment[]>("GET", `/attachments?${parent}`),
  });
  const [error, setError] = useState<unknown>(null);
  const [sending, setSending] = useState("");
  const send = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setSending(file.name);
    try {
      await upload(`/attachments?${parent}&name=${encodeURIComponent(file.name)}`, file);
      await files.refetch();
    } catch (failure) {
      setError(failure);
    } finally {
      setSending("");
      if (input.current) input.current.value = "";
    }
  };
  return (
    <section>
      <div className="cluster pb-1">
        <h3 className="flex-1">File đính kèm</h3>
        {editable && (
          <>
            <input
              ref={input}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-label="Chọn file đính kèm"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.docx,.xlsx"
              onChange={(event) => send(event.target.files?.[0])}
            />
            <Button small disabled={!!sending} onClick={() => input.current?.click()}>
              {sending ? "Đang tải lên…" : "Thêm file"}
            </Button>
          </>
        )}
      </div>
      <ErrorMessage error={error ?? files.error} />
      {files.data?.map((file) => (
        <div key={file.id} className="swap cluster border-b border-border py-1.5">
          <a className="link min-w-0 flex-1 truncate" href={`/api/v1/attachments/${file.id}`} download={file.name}>
            {file.name}
          </a>
          <span className="text-muted">
            {fileSize(file.size)}, {date(file.created_at)}
          </span>
          {editable && (
            <ActionButton
              small
              variant="quiet"
              ask={`Xóa ${file.name}?`}
              action={async () => {
                await api("DELETE", `/attachments/${file.id}`);
                await files.refetch();
              }}
            >
              Xóa
            </ActionButton>
          )}
        </div>
      ))}
      {files.data?.length === 0 && <p className="text-muted">Chưa có file. Tối đa 10 MB mỗi file: PDF, ảnh, Word, Excel, văn bản.</p>}
    </section>
  );
}
