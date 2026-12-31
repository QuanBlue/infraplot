import { useState } from "react";
import { api } from "../api/client";
import { useAccounts } from "../api/queries";
import { matches } from "../lib/format";
import { useI18n, useT } from "../lib/i18n";
import { roleLabels } from "../lib/labels";
import { useMe } from "../me";
import { Icon } from "./Icon";
import { SearchInput } from "./SearchInput";
import { toast } from "./toast";
import { Button, Dialog, ErrorMessage, Loaded } from "./ui";

/** A full reload drops everything the previous account could see from memory. */
const reload = () => window.location.assign("/");

export async function startViewAs(userId: string) {
  await api("POST", "/auth/view-as", { user_id: userId });
  reload();
}

export async function endViewAs() {
  try {
    await api("DELETE", "/auth/view-as");
    reload();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
  }
}

/** Stays on every page, so nobody forgets whose view this is. */
export function ViewAsBanner() {
  const { lang, t } = useI18n();
  const { user, viewer } = useMe();
  if (!viewer) return null;
  return (
    <div role="status" className="view-as-banner">
      <Icon name="eye" size={16} className="flex-none" />
      <span className="min-w-0 flex-1">
        {t("Đang xem bằng tài khoản ", "Viewing as ")}
        <b>{user.name}</b> ({roleLabels(lang)[user.role][0]}).{" "}
        {t("Chỉ xem, không sửa được.", "View only, nothing can be changed.")}
      </span>
      <Button small onClick={() => void endViewAs()}>{t("Thoát", "Exit")}</Button>
    </div>
  );
}

export function ViewAsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { lang } = useI18n();
  const { user } = useMe();
  const accounts = useAccounts();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const roles = roleLabels(lang);
  const start = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await startViewAs(id);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <Dialog title={t("Xem bằng tài khoản khác", "View as another account")} onClose={onClose} dirty={false}>
      <div className="flex flex-col gap-3">
        <p className="text-muted">
          {t(
            "Ứng dụng sẽ hiện đúng menu, dự án và nút mà người đó thấy. Bạn chỉ xem được, không sửa được gì.",
            "The app shows exactly the menus, projects and buttons that person sees. You can look, but not change anything.",
          )}
        </p>
        <SearchInput aria-label={t("Tìm tài khoản", "Search accounts")} placeholder={t("Tìm tên, tài khoản, vai trò", "Search name, account or role")} value={query} onSearch={setQuery} autoFocus />
        <ErrorMessage error={error} />
        <Loaded query={accounts}>
          {(rows) => {
            const found = rows.filter((row) => row.id !== user.id && row.active && matches(query, row.name, row.username, row.email, roles[row.role][0]));
            return found.length ? (
              <ul className="view-as-list">
                {found.map((row) => (
                  <li key={row.id}>
                    <button type="button" disabled={busy} onClick={() => void start(row.id)}>
                      <span className="min-w-0 flex-1">
                        <b className="block truncate">{row.name}</b>
                        <span className="block truncate text-[12px] text-muted">{row.username} · {row.email}</span>
                      </span>
                      <span className="tag flex-none">{roles[row.role][0]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-muted">{t("Không có tài khoản nào phù hợp.", "No matching accounts.")}</p>;
          }}
        </Loaded>
      </div>
    </Dialog>
  );
}
