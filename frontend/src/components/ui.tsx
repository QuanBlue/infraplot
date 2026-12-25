import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError } from "../api/client";
import type { Tone } from "../lib/labels";
import { Icon } from "./Icon";
import { toast } from "./toast";

const variants = {
  primary: "btn btn--primary",
  secondary: "btn",
  quiet: "btn btn--quiet",
  danger: "btn btn--danger",
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof variants;
  small?: boolean;
  active?: boolean;
};

export function Button({ variant = "secondary", small, active, className = "", ...props }: ButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...props}
      className={`${variants[variant]} ${small ? "btn--small" : ""} ${active ? "is-active" : ""} ${className}`}
    />
  );
}

export function IconButton({ label, children, ...props }: ButtonProps & { label: string }) {
  return (
    <Button variant="quiet" aria-label={label} title={label} {...props} className={`!p-0 ${props.className ?? ""}`}>
      {children}
    </Button>
  );
}

/** Runs one request from a button and shows its error right below. */
export function ActionButton({
  action,
  ask,
  children,
  ...props
}: Omit<ButtonProps, "onClick"> & { action: () => Promise<unknown>; ask?: string }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  if (asking) {
    return (
      <div role="alertdialog" aria-label="Xác nhận" className="swap flex flex-col gap-2">
        <p>{ask}</p>
        <div className="cluster">
          <Button {...props} autoFocus disabled={busy} onClick={run}>
            {busy ? "Đang xử lý…" : children}
          </Button>
          <Button onClick={() => setAsking(false)}>Hủy</Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <Button {...props} disabled={busy || props.disabled} onClick={ask ? () => setAsking(true) : run}>
        {children}
      </Button>
      {!!error && <ErrorMessage error={error} />}
    </>
  );
}

export function ErrorMessage({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="notice notice--error">
      {error instanceof Error ? error.message : "Đã có lỗi xảy ra."}
    </p>
  );
}

/** The error of the surrounding form, so each field can show the part that concerns it. */
export const FormError = createContext<ApiError | null>(null);

type FormProps = {
  children: ReactNode;
  submit: string;
  onSubmit: (values: Record<string, string>) => Promise<unknown>;
  actions?: ReactNode;
  danger?: boolean;
};

/** Collects values by field name and shows API errors next to the field that caused them. */
export function Form({ children, submit, onSubmit, actions, danger }: FormProps) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const fieldError = error instanceof ApiError && error.field ? error : null;
  const known = fieldError && form.current?.elements.namedItem(fieldError.field ?? "");

  return (
    <form
      ref={form}
      className="flex flex-col gap-3.5"
      onSubmit={async (event) => {
        event.preventDefault();
        const values: Record<string, string> = {};
        for (const [name, value] of new FormData(event.currentTarget)) values[name] = String(value);
        setBusy(true);
        setError(null);
        try {
          await onSubmit(values);
        } catch (failure) {
          setError(failure);
        } finally {
          setBusy(false);
        }
      }}
    >
      {!known && <ErrorMessage error={error} />}
      <FormError value={known ? fieldError : null}>{children}</FormError>
      <div className="cluster">
        <Button type="submit" variant={danger ? "danger" : "primary"} disabled={busy}>
          {busy ? "Đang xử lý…" : submit}
        </Button>
        {actions}
      </div>
    </form>
  );
}

export function useField(name: string, hint?: ReactNode) {
  const id = useId();
  const error = useContext(FormError);
  const message = error?.field === name ? error.message : null;
  const note = message ?? hint;
  return {
    id,
    note: note && (
      <span id={`${id}-note`} role={message ? "alert" : undefined} className={message ? "field-error" : "text-muted"}>
        {message && <Icon name="warning" size={12} />}
        {note}
      </span>
    ),
    props: {
      id,
      name,
      "aria-invalid": message ? true : undefined,
      "aria-describedby": note ? `${id}-note` : undefined,
    },
  };
}

type FieldProps = { label: string; name: string; hint?: ReactNode };

function Label({ id, label, required }: { id: string; label: string; required?: boolean }) {
  return (
    <label htmlFor={id}>
      {label}
      {required && <span className="font-normal text-muted"> (bắt buộc)</span>}
    </label>
  );
}

export function Field({ label, name, hint, className = "", ...props }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const field = useField(name, hint);
  return (
    <div className="form-field">
      <Label id={field.id} label={label} required={props.required} />
      <input {...props} {...field.props} className={`input ${className}`} />
      {field.note}
    </div>
  );
}

export function TextField({ label, name, hint, ...props }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const field = useField(name, hint);
  return (
    <div className="form-field">
      <Label id={field.id} label={label} required={props.required} />
      <textarea {...props} {...field.props} className="input" />
      {field.note}
    </div>
  );
}

export function SelectField({ label, name, hint, ...props }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const field = useField(name, hint);
  return (
    <div className="form-field">
      <Label id={field.id} label={label} required={props.required} />
      <select {...props} {...field.props} className="input" />
      {field.note}
    </div>
  );
}

/** Modal built on the native element, which handles focus and the Escape key. */
export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onClose={onClose}
      onMouseDown={(event) => event.target === event.currentTarget && dialog.current?.close()}
      className={`sheet ${wide ? "sheet--wide" : ""}`}
    >
      <div className="flex flex-col gap-3.5" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start gap-2">
          <h2 id={id} className="flex-1 !text-[17px]">
            {title}
          </h2>
          <IconButton label="Đóng" className="-mt-1 -mr-2" onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </IconButton>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function CopyButton({ value, small }: { value: string; small?: boolean }) {
  return (
    <Button
      small={small}
      onClick={() =>
        navigator.clipboard
          ? navigator.clipboard.writeText(value).then(
              () => toast(value.length > 40 ? "Đã chép" : `Đã chép ${value}`),
              () => toast("Trình duyệt không cho chép. Hãy chọn và chép bằng tay."),
            )
          : toast("Trình duyệt không cho chép. Hãy chọn và chép bằng tay.")
      }
    >
      Chép
    </Button>
  );
}

/** A value shown only once, such as a one-time password. */
export function Secret({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <code className="mono flex-1 rounded-[3px] border border-border bg-subtle px-3 py-1.5 break-all whitespace-pre-wrap select-all">
        {value}
      </code>
      <Button
        onClick={() =>
          navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? "Đã chép" : "Chép"}
      </Button>
    </div>
  );
}

const TONES: Record<Tone, string> = { ok: "status", warn: "status status--warn", error: "status is-error", off: "status status--off" };

/** Always a shape next to words, so the meaning does not depend on colour. */
export function Status({ tone, live, children }: { tone: Tone; live?: boolean; children: ReactNode }) {
  return (
    <span className={`${TONES[tone]} ${live && tone === "ok" ? "status--live" : ""}`}>
      <i />
      {children}
    </span>
  );
}

/** Tabs whose underline glides to the chosen one. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: [T, ReactNode][];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<CSSProperties>({});
  const counts = items.map((item) => String(item[1])).join();
  useLayoutEffect(() => {
    const place = () => {
      const tab = list.current?.querySelector<HTMLElement>(".is-active");
      if (tab) setLine({ width: tab.offsetWidth, transform: `translate(${tab.offsetLeft}px, ${tab.offsetTop + tab.offsetHeight - (list.current?.offsetHeight ?? 0) + 1}px)` });
    };
    place();
    const watch = new ResizeObserver(place);
    if (list.current) watch.observe(list.current);
    return () => watch.disconnect();
  }, [value, counts]);
  return (
    <div
      ref={list}
      className="tabs"
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        const index = items.findIndex(([key]) => key === value);
        const next = items[(index + step + items.length) % items.length];
        if (next) onChange(next[0]);
        requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(".is-active")?.focus());
      }}
    >
      {items.map(([key, name]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={key === value}
          tabIndex={key === value ? 0 : -1}
          className={`tab ${key === value ? "is-active" : ""}`}
          onClick={() => onChange(key)}
        >
          {name}
        </button>
      ))}
      <span className="tab-line" style={line} />
    </div>
  );
}

export function Panel({ children, className = "", ...props }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <section {...props} className={`panel flex min-w-0 flex-[1_1_0] flex-col gap-3.5 p-4 ${className}`}>
      {children}
    </section>
  );
}

/** Details beside a list. Escape closes it; on phones it covers the screen. */
export function QuickPanel({
  label,
  title,
  status,
  onClose,
  children,
  width = 320,
}: {
  label: string;
  title: ReactNode;
  status?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <aside className="panel quick-panel flex flex-none flex-col gap-4 p-4" aria-label={label} style={{ width }}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="!text-[17px] !leading-6 [overflow-wrap:anywhere]">{title}</h2>
          {status}
        </div>
        <IconButton label="Đóng" className="-mt-1 -mr-2" onClick={onClose}>
          <Icon name="close" />
        </IconButton>
      </div>
      {children}
    </aside>
  );
}

export function Row({ label, children, mono }: { label: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div className="field-row">
      <span>{label}</span>
      <span className={`[overflow-wrap:anywhere] ${mono ? "mono" : ""}`}>{children || "–"}</span>
    </div>
  );
}

export function Loading({ rows = 8, label = "Đang tải" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="grid h-[33px] grid-cols-[2fr_1fr_1.5fr_1fr] items-center gap-6 border-b border-border">
          {[70, 80, 55, 60].map((width, cell) => (
            <span key={cell} className="skeleton" style={{ width: `${width - ((row * 7 + cell * 11) % 25)}%`, "--i": row } as CSSProperties} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="enter flex flex-col items-center gap-2 px-6 py-12 text-center">
      <b>{title}</b>
      {children && <div className="flex max-w-[420px] flex-col items-center gap-3 text-muted">{children}</div>}
    </div>
  );
}

/** What a list shows before it has rows: loading, failed, or the rows themselves. */
export function Loaded<T>({
  query,
  children,
}: {
  query: { data: T | undefined; error: unknown; isPending: boolean; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.isPending) return <Loading />;
  const { error } = query;
  if (error instanceof ApiError && error.status === 403) {
    return <Empty title="Bạn chưa có quyền xem mục này">Nhờ quản trị viên cấp quyền nếu bạn cần dùng.</Empty>;
  }
  if (error instanceof ApiError && error.status === 404) {
    return <Empty title="Không tìm thấy">Mục này không tồn tại, hoặc bạn không có quyền xem.</Empty>;
  }
  return (
    <Empty title="Chưa tải được dữ liệu">
      <span>{error instanceof Error ? error.message : "Máy chủ không phản hồi."} Dữ liệu của bạn không bị mất.</span>
      <Button variant="primary" onClick={() => query.refetch()}>
        Thử lại
      </Button>
    </Empty>
  );
}

/** Counts up to a number once, so a changed total catches the eye. */
export function Count({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const from = last.current;
    last.current = value;
    if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(value);
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const progress = Math.min((now - start) / 500, 1);
      setShown(Math.round(from + (value - from) * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <b className="tabular-nums">{shown.toLocaleString("vi-VN")}</b>;
}

export function Popover({ label, open, onClose, children, className = "" }: { label: string; open: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      // The button that opened it toggles by itself.
      if (!box.current?.parentElement?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={box} role="group" aria-label={label} className={`popover ${className}`}>
      {children}
    </div>
  );
}

/** CSS order for staggered entrances. */
export const order = (index: number) => ({ "--i": index }) as CSSProperties;
