import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, upload } from "../api/client";
import type { Attachment } from "../api/types";
import { date, fileSize } from "../lib/format";
import { useI18n } from "../lib/i18n";
import { attachmentCategories } from "../lib/labels";
import { Button, Dropdown, ErrorMessage } from "./ui";
import { useKept, useUndoDelete } from "./undoDelete";

export function Attachments({ parent, editable, showCategory }: {
  parent: `server_id=${string}` | `asset_id=${string}` | `vulnerability_id=${string}`;
  editable: boolean;
  showCategory?: boolean;
}) {
  const { lang, t } = useI18n();
  const categories = attachmentCategories(lang);
  const [category, setCategory] = useState("general");
  const input = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const files = useKept(useQuery({
    queryKey: ["attachments", parent],
    queryFn: () => api<Attachment[]>("GET", `/attachments?${parent}`),
  }));
  const remove = useUndoDelete();
  const [error, setError] = useState<unknown>(null);
  const [sending, setSending] = useState("");
  const refreshFiles = () => {
    if (parent.startsWith("vulnerability_id=")) {
      // The list and detail both include attachment_count.
      void client.invalidateQueries({ queryKey: ["vulnerabilities"] });
      void client.invalidateQueries({ queryKey: ["vulnerability", parent.slice("vulnerability_id=".length)] });
    }
    return files.refetch();
  };
  const send = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setSending(file.name);
    try {
      const suffix = showCategory ? `&category=${encodeURIComponent(category)}` : "";
      await upload(`/attachments?${parent}&name=${encodeURIComponent(file.name)}${suffix}`, file);
      await refreshFiles();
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
        <h3 className="flex-1">{t("File đính kèm", "Attachments")}</h3>
        {editable && (
          <>
            <input
              ref={input}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-label={t("Chọn file đính kèm", "Choose attachment")}
              accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.docx,.xlsx"
              onChange={(event) => send(event.target.files?.[0])}
            />
            {showCategory && (
              <Dropdown
                compact
                className="!w-auto"
                aria-label={t("Loại file đính kèm", "Attachment category")}
                value={category}
                options={Object.entries(categories).map(([value, label]) => ({ value, label }))}
                disabled={!!sending}
                onChange={setCategory}
              />
            )}
            <Button small disabled={!!sending} onClick={() => input.current?.click()}>
              {sending ? t("Đang tải lên…", "Uploading…") : t("Thêm file", "Add file")}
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
          {showCategory && <span className="tag">{categories[file.category] ?? file.category}</span>}
          <span className="text-muted">
            {fileSize(file.size)}, {date(file.created_at)}
          </span>
          {editable && (
            <Button
              small
              variant="quiet"
              aria-label={t(`Xóa ${file.name}`, `Delete ${file.name}`)}
              onClick={() => remove({ id: file.id, path: `/attachments/${file.id}`, name: file.name })}
            >
              {t("Xóa", "Delete")}
            </Button>
          )}
        </div>
      ))}
      {files.data?.length === 0 && (
        <p className="text-muted">
          {t(
            "Chưa có file. Tối đa 10 MB mỗi file: PDF, ảnh, Word, Excel, văn bản.",
            "No files yet. Up to 10 MB per file: PDF, images, Word, Excel, text.",
          )}
        </p>
      )}
    </section>
  );
}
