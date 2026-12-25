import type { ReactNode } from "react";
import { api } from "../api/client";
import { type Saved, useRefresh } from "../api/queries";
import { toast } from "./toast";
import { ActionButton, Button, Dialog, Form } from "./ui";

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
  const refresh = useRefresh();
  const done = async (text: string) => {
    await refresh();
    toast(text);
    onClose();
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        submit="Lưu"
        actions={<Button onClick={onClose}>Hủy</Button>}
        onSubmit={async (values) => {
          const input = toInput(values);
          if (record) await api("PATCH", `/${path}/${record.id}`, { ...input, version: record.version });
          else await api("POST", `/${path}`, input);
          await done("Đã lưu");
        }}
      >
        {children}
      </Form>
      {record && (
        <div className="border-t border-border pt-3.5">
          <ActionButton
            variant="danger"
            ask="Xóa hẳn mục này?"
            action={async () => {
              await api("DELETE", `/${path}/${record.id}?version=${record.version}`);
              await done("Đã xóa");
            }}
          >
            Xóa
          </ActionButton>
        </div>
      )}
    </Dialog>
  );
}
