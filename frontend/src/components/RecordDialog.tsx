import type { ReactNode } from "react";
import { api } from "../api/client";
import { type Saved, useRefresh } from "../api/queries";
import { useT } from "../lib/i18n";
import { toast } from "./toast";
import { Button, Dialog, Form } from "./ui";
import { useUndoDelete } from "./undoDelete";

/** Create, change and delete for the simple lists, which all share one API shape. */
export function RecordDialog<T extends object>({
  path,
  title,
  record,
  onClose,
  toInput,
  children,
}: {
  path: string;
  title: string;
  record: Saved<T> | null;
  onClose: () => void;
  toInput: (values: Record<string, string>) => T;
  children: ReactNode;
}) {
  const t = useT();
  const refresh = useRefresh();
  const remove = useUndoDelete();
  const { name, cidr } = (record ?? {}) as { name?: string; cidr?: string };
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        submit={t("Lưu", "Save")}
        actions={<Button onClick={onClose}>{t("Hủy", "Cancel")}</Button>}
        onSubmit={async (values) => {
          const input = toInput(values);
          if (record) await api("PATCH", `/${path}/${record.id}`, { ...input, version: record.version });
          else await api("POST", `/${path}`, input);
          await refresh();
          toast(t("Đã lưu", "Saved"));
          onClose();
        }}
      >
        {children}
      </Form>
      {record && (
        <div className="border-t border-border pt-3.5">
          <Button
            variant="danger"
            onClick={() => {
              remove({ id: record.id, path: `/${path}/${record.id}?version=${record.version}`, name: name || cidr || t("mục này", "this item") });
              onClose();
            }}
          >
            {t("Xóa", "Delete")}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
