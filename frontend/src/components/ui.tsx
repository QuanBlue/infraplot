import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ChangeEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type BlockerFunction, Link, UNSAFE_DataRouterContext, useBlocker } from "react-router";
import { ApiError } from "../api/client";
import { copyText } from "../lib/clipboard";
import { number } from "../lib/format";
import { useI18n, useLang, useT } from "../lib/i18n";
import type { Tone } from "../lib/labels";
import { DialogContext } from "./dialogEdits";
import { Dropdown, type DropdownOption, optionsFromChildren } from "./Dropdown";
import { Icon, type IconName, Logo } from "./Icon";

export { Dropdown, type DropdownOption };
import { Skeleton, type SkeletonShape } from "./Skeleton";
import { Toaster, toast } from "./toast";

const variants = {
  primary: "btn btn--primary",
  secondary: "btn",
  quiet: "btn btn--quiet",
  danger: "btn btn--danger",
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof variants;
  dialogCancel?: boolean;
  small?: boolean;
  active?: boolean;
};

export function Button({ dialogCancel, variant = "secondary", small, active, className = "", ...props }: ButtonProps) {
  const dialog = useContext(DialogContext);
  // Only intercept user dismissals. Save handlers call onClose directly.
  const cancel = dialog && (dialogCancel || props.onClick === dialog.close);
  return (
    <button
      type="button"
      aria-pressed={active}
      {...props}
      onClick={cancel ? dialog.requestClose : props.onClick}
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
  const t = useT();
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
      <div role="alertdialog" aria-label={t("Xác nhận", "Confirm")} className="swap flex basis-full flex-col gap-2 rounded-lg border border-border bg-subtle/70 p-2.5">
        <p className="text-[12.5px] font-medium text-text">{ask}</p>
        <div className="cluster">
          <Button {...props} autoFocus disabled={busy} onClick={run}>
            {busy ? t("Đang xử lý…", "Processing…") : children}
          </Button>
          <Button small={props.small} onClick={() => setAsking(false)}>{t("Hủy", "Cancel")}</Button>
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
  const t = useT();
  if (!error) return null;
  return (
    <p role="alert" className="notice notice--error">
      {error instanceof Error ? error.message : t("Đã có lỗi xảy ra.", "Something went wrong.")}
    </p>
  );
}

/** The error of the surrounding form, so each field can show the part that concerns it. */
export const FormError = createContext<ApiError | null>(null);

type FormProps = {
  children: ReactNode;
  submit: string;
  /** Call saved before a successful submit navigates in the same tick. */
  onSubmit: (values: Record<string, string>, saved: () => void) => Promise<unknown>;
  actions?: ReactNode;
  danger?: boolean;
};

/** Collects values by field name and shows API errors next to the field that caused them. */
export function Form({ children, submit, onSubmit, actions, danger }: FormProps) {
  const t = useT();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dialog = useContext(DialogContext);

  const fieldError = error instanceof ApiError && error.field ? error : null;
  const known = fieldError && form.current?.elements.namedItem(fieldError.field ?? "");

  return (
    <form
      ref={form}
      className="flex flex-col gap-3.5"
      onSubmit={async (event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        const values: Record<string, string> = {};
        for (const [name, value] of new FormData(event.currentTarget)) values[name] = String(value);
        setBusy(true);
        setError(null);
        try {
          let committed = false;
          const saved = () => {
            if (!committed) dialog?.saved();
            committed = true;
          };
          await onSubmit(values, saved);
          saved();
        } catch (failure) {
          setError(failure);
        } finally {
          setBusy(false);
        }
      }}
    >
      {!known && <ErrorMessage error={error} />}
      <FormError value={known ? fieldError : null}>{children}</FormError>
      <div className="cluster form-actions">
        <Button type="submit" variant={danger ? "danger" : "primary"} disabled={busy}>
          {busy ? t("Đang xử lý…", "Processing…") : submit}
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
  const t = useT();
  return (
    <label htmlFor={id}>
      {label}
      {required && <span className="font-normal text-muted"> {t("(bắt buộc)", "(required)")}</span>}
    </label>
  );
}

function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  const action = visible ? t("Ẩn mật khẩu", "Hide password") : t("Hiện mật khẩu", "Show password");
  return (
    <div className="password">
      <input {...props} type={visible ? "text" : "password"} spellCheck={false} autoCapitalize="none" />
      <button type="button" aria-label={action} aria-controls={props.id} title={action} onClick={() => setVisible(!visible)}>
        <Icon name={visible ? "eyeOff" : "eye"} size={16} />
      </button>
    </div>
  );
}

export function Field({ label, name, hint, className = "", ...props }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const field = useField(name, hint);
  const input = { ...props, ...field.props, className: `input ${className}` };
  return (
    <div className="form-field">
      <Label id={field.id} label={label} required={props.required} />
      {props.type === "password" ? <PasswordInput {...input} /> : <input {...input} />}
      {field.note}
    </div>
  );
}

/** The sign-in name of a new account. The server checks the same rules. */
export function UsernameField() {
  const t = useT();
  return (
    <Field
      label={t("Tên đăng nhập", "Username")}
      name="username"
      hint={t("Chữ không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang.", "Letters, numbers, dots, underscores, or hyphens.")}
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      maxLength={64}
      required
    />
  );
}

const OTP_LENGTH = 6;
const OTP_INDICES = [0, 1, 2, 3, 4, 5] as const;

export function OtpField({
  label,
  name = "code",
  hint,
  autoSubmit = true,
  autoFocus = true,
}: {
  label: string;
  name?: string;
  hint?: ReactNode;
  autoSubmit?: boolean;
  autoFocus?: boolean;
}) {
  const t = useT();
  const field = useField(name, hint);
  const [digits, setDigits] = useState<string[]>(() => Array(OTP_LENGTH).fill(""));
  const boxes = useRef<Array<HTMLInputElement | null>>([]);
  const hidden = useRef<HTMLInputElement>(null);

  const commit = (next: string[], focusIndex?: number) => {
    setDigits(next);
    const code = next.join("");
    if (hidden.current) hidden.current.value = code;
    if (focusIndex !== undefined) {
      boxes.current[Math.max(0, Math.min(OTP_LENGTH - 1, focusIndex))]?.focus();
    }
    if (autoSubmit && code.length === OTP_LENGTH && /^\d{6}$/.test(code)) {
      hidden.current?.form?.requestSubmit();
    }
  };

  const handleChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, "");
    if (!clean) {
      const next = [...digits];
      next[index] = "";
      commit(next);
      return;
    }
    if (clean.length === 1) {
      const next = [...digits];
      next[index] = clean;
      commit(next, index < OTP_LENGTH - 1 ? index + 1 : index);
      return;
    }
    const start = clean.length >= OTP_LENGTH ? 0 : index;
    const next = [...digits];
    for (let offset = 0; offset < clean.length && start + offset < OTP_LENGTH; offset++) {
      next[start + offset] = clean[offset] ?? "";
    }
    const target = Math.min(OTP_LENGTH - 1, start + clean.length);
    commit(next, target);
  };

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Backspace") {
      if (digits[index]) {
        event.preventDefault();
        const next = [...digits];
        next[index] = "";
        commit(next, index);
      } else if (index > 0) {
        event.preventDefault();
        const next = [...digits];
        next[index - 1] = "";
        commit(next, index - 1);
      }
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      boxes.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < OTP_LENGTH - 1) {
      event.preventDefault();
      boxes.current[index + 1]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      boxes.current[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      boxes.current[OTP_LENGTH - 1]?.focus();
    }
  };

  const handlePaste = (index: number, event: React.ClipboardEvent<HTMLInputElement>) => {
    const clean = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, OTP_LENGTH);
    if (!clean) return;
    event.preventDefault();
    const start = clean.length >= OTP_LENGTH ? 0 : index;
    const next = [...digits];
    for (let offset = 0; offset < clean.length && start + offset < OTP_LENGTH; offset++) {
      next[start + offset] = clean[offset] ?? "";
    }
    const target = Math.min(OTP_LENGTH - 1, start + clean.length);
    commit(next, target);
  };

  return (
    <div className="form-field">
      <label htmlFor={field.id}>{label}</label>
      <input ref={hidden} type="hidden" name={name} value={digits.join("")} />
      <div className="otp-boxes" role="group" aria-label={label}>
        {OTP_INDICES.map((i) => {
          const val = digits[i] ?? "";
          return (
            <input
              key={i}
              ref={(el) => {
                boxes.current[i] = el;
              }}
              id={i === 0 ? field.id : undefined}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={OTP_LENGTH}
              value={val}
              autoFocus={autoFocus && i === 0}
              data-autofocus={autoFocus && i === 0 ? "true" : undefined}
              aria-invalid={field.props["aria-invalid"]}
              aria-describedby={field.props["aria-describedby"]}
              aria-label={t(`Chữ số ${i + 1} trên 6`, `Digit ${i + 1} of 6`)}
              className={`otp-box ${val ? "is-filled" : ""}`}
              onChange={(event) => handleChange(i, event.currentTarget.value)}
              onKeyDown={(event) => handleKeyDown(i, event)}
              onPaste={(event) => handlePaste(i, event)}
              onFocus={(event) => event.currentTarget.select()}
            />
          );
        })}
      </div>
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

export function SelectField({ label, name, hint, children, value, defaultValue, onChange, disabled, required, className = "" }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const field = useField(name, hint);
  const options = useMemo(() => optionsFromChildren(children), [children]);
  return (
    <div className="form-field">
      <Label id={field.id} label={label} required={required} />
      <Dropdown
        id={field.id}
        name={name}
        options={options}
        value={value !== undefined ? String(value) : undefined}
        defaultValue={defaultValue !== undefined ? String(defaultValue) : undefined}
        disabled={disabled}
        required={required}
        className={className}
        aria-invalid={field.props["aria-invalid"]}
        aria-describedby={field.props["aria-describedby"]}
        onChange={(next) => {
          onChange?.({ target: { value: next }, currentTarget: { value: next } } as ChangeEvent<HTMLSelectElement>);
        }}
      />
      {field.note}
    </div>
  );
}

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
function controlValue(field: Control) {
  return field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)
    ? String(field.checked) : field.value;
}

export function Dialog({
  title, onClose, children, wide, className = "", dirty, draft,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  /** Override automatic tracking for confirmations or fully controlled editors. */
  dirty?: boolean;
  /** Additional serializable values changed by buttons or custom editors. */
  draft?: unknown;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [baseline, setBaseline] = useState(() => JSON.stringify(draft));
  const initial = useRef(new Map<Element | string, string>());
  const modified = useRef(new Set<Element | string>());
  const [changed, setChanged] = useState(false);
  const { guard, modal, release } = useUnsavedGuard({ dirty: dirty ?? (changed || baseline !== JSON.stringify(draft)) });
  const requestClose = () => guard(onClose);
  const capture = (el: HTMLDialogElement) => {
    el.querySelectorAll<Control>("form input, form textarea, form select").forEach((field) => {
      if (field.closest("dialog") === el) initial.current.set(field, controlValue(field));
    });
  };
  const saved = () => {
    release();
    modified.current.clear();
    initial.current.clear();
    if (dialog.current) capture(dialog.current);
    setBaseline(JSON.stringify(draft));
    setChanged(false);
  };
  const change = (key: Element | string, before: string, after: string) => {
    if (dirty !== undefined) return;
    if (!initial.current.has(key)) initial.current.set(key, before);
    if (initial.current.get(key) === after) modified.current.delete(key);
    else modified.current.add(key);
    setChanged(modified.current.size > 0);
  };
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const previous = document.activeElement;
    if (dirty === undefined) capture(el);
    el.showModal();
    el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (el.open) el.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <DialogContext value={{ close: onClose, requestClose, saved, change }}>
      <dialog
        ref={dialog}
        aria-labelledby={id}
        onChangeCapture={(event) => {
          const field = event.target;
          if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)
            || field.closest("form")?.closest("dialog") !== event.currentTarget || field.closest("dialog") !== event.currentTarget
            || field.matches('[type="search"], [role="combobox"], [data-filter]')) return;
          const before = field instanceof HTMLSelectElement ? field.querySelector("option[selected]")?.getAttribute("value") ?? ""
            : field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type) ? String(field.defaultChecked)
            : field.defaultValue;
          change(field, before, controlValue(field));
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          requestClose();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || (event.target as Element).closest("dialog") !== event.currentTarget) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) requestClose();
        }}
        onClose={(event) => {
          // Browsers can force a close after consecutive cancel requests.
          if (event.target !== event.currentTarget || event.currentTarget.open) return;
          event.currentTarget.showModal();
          requestClose();
        }}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && event.button === 0) requestClose();
        }}
        className={`sheet ${wide ? "sheet--wide" : ""} ${className}`}
      >
        <div className="flex min-h-0 flex-[1_1_auto] flex-col" onMouseDown={(event) => event.stopPropagation()}>
          <div className="sheet__head flex items-start gap-2">
            <h2 id={id} className="flex-1 !text-[17px]">{title}</h2>
            <IconButton label={t("Đóng", "Close")} className="-mt-1 -mr-2" onClick={requestClose}>
              <Icon name="close" />
            </IconButton>
          </div>
          <div className="sheet__body flex min-h-0 flex-col gap-3.5">{children}</div>
        </div>
        <Toaster inDialog />
      </dialog>
      {modal}
    </DialogContext>
  );
}

export function CopyButton({ value, small, text, field }: { value: string; small?: boolean; text?: string; field?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const denied = t("Trình duyệt không cho chép. Hãy chọn và chép bằng tay.", "Clipboard access denied. Please select and copy manually.");
  const label = copied ? t("Đã chép", "Copied") : text ?? (field ? t(`Sao chép ${field}`, `Copy ${field}`) : t("Sao chép", "Copy"));
  return (
    <Button
      small={small}
      variant="quiet"
      className="!px-1.5"
      aria-label={label}
      title={label}
      onClick={async () => {
        if (!(await copyText(value))) return toast(denied);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
        toast(value.length > 40 ? t("Đã chép", "Copied") : t(`Đã chép ${value}`, `Copied ${value}`));
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={14} className={copied ? "text-ok" : "text-muted"} />
      {text && label}
    </Button>
  );
}

/** A value shown only once, such as a one-time password. */
export function Secret({ value }: { value: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const denied = t("Trình duyệt không cho chép. Hãy chọn và chép bằng tay.", "Clipboard access denied. Please select and copy manually.");
  return (
    <div className="flex items-start gap-2">
      <code className="mono flex-1 rounded-sm border border-border bg-subtle px-3 py-1.5 break-all whitespace-pre-wrap select-all">
        {value}
      </code>
      <Button
        onClick={async () => {
          const done = await copyText(value);
          setCopied(done);
          if (!done) toast(denied);
        }}
      >
        {copied ? t("Đã chép", "Copied") : t("Chép", "Copy")}
      </Button>
    </div>
  );
}

const TONES: Record<Tone, string> = { ok: "status", warn: "status status--warn", error: "status is-error", off: "status status--off" };

/** Always a shape next to words, so the meaning does not depend on colour. */
export function Status({ tone, live, icon, children }: { icon?: IconName; tone: Tone; live?: boolean; children: ReactNode }) {
  return (
    <span className={`${TONES[tone]} ${live && tone === "ok" ? "status--live" : ""}`}>
      {icon ? <Icon name={icon} size={15} className="flex-none !text-current" /> : <i />}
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
  items: [key: T, label: ReactNode, count?: number][];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<CSSProperties>({});
  const labels = items.map(([, name, count]) => `${String(name)}:${count ?? ""}`).join();
  useLayoutEffect(() => {
    const place = () => {
      const tab = list.current?.querySelector<HTMLElement>(".is-active");
      if (tab) setLine({ width: tab.offsetWidth, transform: `translate(${tab.offsetLeft}px, ${tab.offsetTop + tab.offsetHeight - (list.current?.offsetHeight ?? 0) + 1}px)` });
    };
    place();
    const watch = new ResizeObserver(place);
    if (list.current) watch.observe(list.current);
    return () => watch.disconnect();
  }, [value, labels]);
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
      {items.map(([key, name, count]) => (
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
          {count !== undefined && <span className="tab-count">{count}</span>}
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
  actions,
  onClose,
  children,
  width = 320,
}: {
  label: string;
  title: ReactNode;
  status?: ReactNode;
  /** Buttons that stay in the pinned header, on one row with the status. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const t = useT();
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <aside className="panel quick-panel flex flex-none flex-col" aria-label={label} style={{ width }}>
      <div className="quick-panel__head">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="!text-[17px] !leading-6 [overflow-wrap:anywhere]">{title}</h2>
            {!actions && status}
          </div>
          <IconButton label={t("Đóng", "Close")} className="-mt-1 -mr-2" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        </div>
        {actions && (
          <div className="cluster mt-2">
            {status}
            <div className="cluster ml-auto">{actions}</div>
          </div>
        )}
      </div>
      <div className="quick-panel__body flex flex-col gap-4">{children}</div>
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

/** The Monolith IP brand mark pulsing gently, centred in whatever space is waiting. */
export function Loading() {
  const t = useT();
  return (
    <div role="status" className="loading">
      <span className="loading-mark">
        <Logo size={42} animated />
      </span>
      <span>{t("Đang tải…", "Loading…")}</span>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <b>{title}</b>
      {children && <div className="flex max-w-[420px] flex-col items-center gap-3 text-muted">{children}</div>}
    </div>
  );
}

/** What a list shows before it has rows: loading, failed, or the rows themselves. */
export function Loaded<T>({
  query,
  skeleton,
  children,
}: {
  query: { data: T | undefined; error: unknown; isPending: boolean; refetch: () => unknown };
  /** Shows the outline of the page while it loads. Without it, the logo. */
  skeleton?: SkeletonShape;
  children: (data: T) => ReactNode;
}) {
  const t = useT();
  if (query.data !== undefined) return children(query.data);
  if (query.isPending) return skeleton ? <Skeleton shape={skeleton} /> : <Loading />;
  const { error } = query;
  if (error instanceof ApiError && error.status === 403) {
    return (
      <Empty title={t("Bạn chưa có quyền xem mục này", "You don't have permission to view this")}>
        {t("Nhờ quản trị viên cấp quyền nếu bạn cần dùng.", "Ask an administrator to grant access if you need it.")}
      </Empty>
    );
  }
  if (error instanceof ApiError && error.status === 404) {
    return (
      <Empty title={t("Không tìm thấy", "Not found")}>
        {t("Mục này không tồn tại, hoặc bạn không có quyền xem.", "This item doesn't exist, or you don't have access to it.")}
      </Empty>
    );
  }
  return (
    <Empty title={t("Chưa tải được dữ liệu", "Could not load data")}>
      <span>
        {error instanceof Error ? error.message : t("Máy chủ không phản hồi.", "The server did not respond.")}{" "}
        {t("Dữ liệu của bạn không bị mất.", "Your data is safe.")}
      </span>
      <Button variant="primary" onClick={() => query.refetch()}>
        {t("Thử lại", "Retry")}
      </Button>
    </Empty>
  );
}

/** Counts to the new number when a total changes while on screen. */
export function Count({ value }: { value: number }) {
  useLang();
  const [shown, setShown] = useState(value);
  const last = useRef(value);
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
  return <b className="tabular-nums">{number(shown)}</b>;
}

/** Compact VI / EN toggle for public screens and toolbars. */
export function LangSwitch({ className = "", small = true }: { className?: string; small?: boolean }) {
  const { lang, setLang, t } = useI18n();
  return (
    <Button
      variant="quiet"
      small={small}
      className={`mono ${className}`}
      aria-label={t("Chuyển sang tiếng Anh", "Switch to Vietnamese")}
      title={t("Chuyển sang tiếng Anh (EN)", "Switch to Vietnamese (VI)")}
      onClick={() => setLang(lang === "vi" ? "en" : "vi")}
    >
      <Icon name="globe" size={14} />
      <span>{lang === "vi" ? "VI" : "EN"}</span>
    </Button>
  );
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

export function ExportMenu({
  onExport,
  disabled,
  variant = "secondary",
  label,
  busy: externalBusy,
}: {
  onExport: (format: "xlsx" | "csv") => Promise<unknown> | void;
  disabled?: boolean;
  variant?: "secondary" | "primary";
  label?: string;
  busy?: string | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [internalBusy, setInternalBusy] = useState(false);
  const isBusy = !!externalBusy || internalBusy;
  const run = async (format: "xlsx" | "csv") => {
    setOpen(false);
    setInternalBusy(true);
    try {
      await onExport(format);
    } finally {
      setInternalBusy(false);
    }
  };
  return (
    <div className="relative inline-flex">
      <Button
        variant={variant}
        disabled={disabled || isBusy}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((was) => !was)}
      >
        <Icon name="download" size={14} />
        <span>{isBusy ? t("Đang xuất…", "Exporting…") : label ?? "Export"}</span>
        <Icon name="down" size={13} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </Button>
      <Popover label={t("Chọn định dạng xuất", "Choose export format")} open={open} onClose={() => setOpen(false)} className="top-[calc(100%+6px)] right-0 w-[184px]">
        <button type="button" className="export-menu-item" onClick={() => void run("xlsx")}>
          <span className="export-menu-item__title">Excel</span>
          <span className="export-menu-item__ext">.xlsx</span>
        </button>
        <button type="button" className="export-menu-item" onClick={() => void run("csv")}>
          <span className="export-menu-item__title">CSV</span>
          <span className="export-menu-item__ext">.csv</span>
        </button>
      </Popover>
    </div>
  );
}

export const DEFAULT_PAGE_SIZES = [10, 15, 25, 50, 100] as const;

export function usePagination<T>(items: T[], defaultSize = 25, control?: {
  page: number; pageSize: number; setPage: (page: number) => void; setPageSize: (size: number) => void;
}) {
  const [localPage, setPage] = useState(0);
  const [localSize, setPageSize] = useState(defaultSize);
  const pageSize = control?.pageSize ?? localSize;
  const page = control?.page ?? localPage;
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pages - 1);
  const start = safePage * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page: safePage,
    pages,
    pageSize,
    total,
    start,
    end: Math.min(start + pageSize, total),
    setPage: control?.setPage ?? setPage,
    setPageSize: control?.setPageSize ?? ((next: number) => {
      setPageSize(next);
      setPage(0);
    }),
  };
}

export function Pagination({
  page,
  pages,
  pageSize,
  total,
  start,
  end,
  onPage,
  onPageSize,
  unit,
  extra,
}: {
  page: number;
  pages: number;
  pageSize: number;
  total: number;
  start: number;
  end: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  unit?: string;
  extra?: ReactNode;
}) {
  const t = useT();
  const label = unit ?? t("mục", "items");
  return (
    <div className="pagination-bar">
      <span className="text-muted tabular-nums">
        {total > 0
          ? t(`Đang hiện ${number(start + 1)}–${number(end)} / ${number(total)} ${label}`, `Showing ${number(start + 1)}–${number(end)} of ${number(total)} ${label}`)
          : t(`0 ${label}`, `0 ${label}`)}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {extra}
        <label className="flex items-center gap-1.5 text-[12px] text-muted">
          <span>{t("Hiển thị", "Rows")}</span>
          <DialogContext value={null}>
            <Dropdown
              compact
              className="!w-[68px]"
              aria-label={t("Số dòng mỗi trang", "Rows per page")}
              value={String(pageSize)}
              options={DEFAULT_PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
              onChange={(next) => onPageSize(Number(next))}
            />
          </DialogContext>
        </label>
        {pages > 1 && (
          <div className="flex items-center gap-1">
            <Button
              small
              className="!w-7 !px-0"
              aria-label={t("Trang trước", "Previous page")}
              title={t("Trang trước", "Previous page")}
              disabled={page === 0}
              onClick={() => onPage(page - 1)}
            >
              <Icon name="right" size={14} className="rotate-180" />
            </Button>
            <span className="px-1.5 text-[12px] text-muted tabular-nums">
              {page + 1}/{pages}
            </span>
            <Button
              small
              className="!w-7 !px-0"
              aria-label={t("Trang sau", "Next page")}
              title={t("Trang sau", "Next page")}
              disabled={page >= pages - 1}
              onClick={() => onPage(page + 1)}
            >
              <Icon name="right" size={14} />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// React Router supports one blocker per router. The latest dirty editor owns
// navigation while mounted, including a dialog opened above a dirty panel.
const owners = new WeakMap<object, Map<string, () => void>>();
export const PreserveEditor = createContext<BlockerFunction | null>(null);
function NavigationGuard({ enabled, children, fallback }: {
  fallback: ReactNode;
  enabled: () => boolean;
  children: (stay: () => void, proceed: () => void) => ReactNode;
}) {
  const preservesEditor = useContext(PreserveEditor);
  const blocker = useBlocker((navigation) => enabled() && !preservesEditor?.(navigation));
  return blocker.state === "blocked" ? children(blocker.reset, blocker.proceed) : fallback;
}

function GuardOwner(props: Parameters<typeof NavigationGuard>[0]) {
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const id = useId();
  const subscribe = useMemo(() => (notify: () => void) => {
    if (!router) return () => {};
    const stack = owners.get(router) ?? new Map<string, () => void>();
    owners.set(router, stack);
    stack.set(id, notify);
    stack.forEach((update) => update());
    return () => {
      stack.delete(id);
      stack.forEach((update) => update());
    };
  }, [router, id]);
  const active = useSyncExternalStore(subscribe, () =>
    !!router && Array.from(owners.get(router)?.keys() ?? []).at(-1) === id);
  return active ? <NavigationGuard {...props} /> : props.fallback;
}

export function useUnsavedGuard({ dirty, onSave, onDiscard }: {
  dirty: boolean;
  onSave?: () => Promise<boolean>;
  onDiscard?: () => void;
}) {
  const t = useT();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  // A successful request can navigate synchronously, before React commits.
  const released = useRef(false);
  useLayoutEffect(() => { released.current = false; }, [dirty]);
  const release = () => { released.current = true; };
  const enabled = () => !released.current;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (released.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const guard = (action: () => void) => {
    if (dirty && enabled()) setPending(() => action);
    else action();
  };

  const prompt = (stay: () => void, proceed: () => void) => (
    <Dialog title={t("Có thay đổi chưa lưu", "Unsaved changes")} onClose={stay} dirty={false}>
      <p className="text-muted">
        {onSave ? t(
          "Bạn đang chỉnh sửa thông tin nhưng chưa lưu. Bạn muốn lưu trước khi rời đi hay bỏ các thay đổi?",
          "You have unsaved edits. Would you like to save before leaving or discard your changes?",
        ) : t("Bạn có muốn bỏ các thay đổi chưa lưu?", "Discard your unsaved changes?")}
      </p>
      <div className="flex flex-wrap justify-end gap-2 pt-2">
        <Button data-autofocus disabled={saving} onClick={stay}>{t("Ở lại", "Stay")}</Button>
        <Button variant="danger" disabled={saving} onClick={() => {
          onDiscard?.();
          proceed();
        }}>{t("Bỏ thay đổi", "Discard")}</Button>
        {onSave && (
          <Button variant="primary" disabled={saving} onClick={async () => {
            setSaving(true);
            try {
              if (await onSave()) proceed();
            } finally {
              setSaving(false);
            }
          }}>
            {saving ? t("Đang lưu…", "Saving…") : t("Lưu & tiếp tục", "Save & continue")}
          </Button>
        )}
      </div>
    </Dialog>
  );

  const local = pending && prompt(() => setPending(null), () => {
    setPending(null);
    release();
    pending();
  });
  const modal = dirty ? (
    <GuardOwner enabled={enabled} fallback={local}>
      {(stay, proceed) => prompt(
        () => { setPending(null); stay(); },
        () => { setPending(null); proceed(); },
      )}
    </GuardOwner>
  ) : local;
  return { guard, modal, release };
}

export type SortState<K extends string = string> = { key: K; dir: "asc" | "desc" } | null;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/\d+)?$/;

function compareValues(a: string | number | boolean | null | undefined, b: string | number | boolean | null | undefined): number {
  const emptyA = a === null || a === undefined || a === "";
  const emptyB = b === null || b === undefined || b === "";
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const sa = String(a);
  const sb = String(b);
  const ma = IPV4.exec(sa);
  const mb = IPV4.exec(sb);
  if (ma && mb) {
    for (let i = 1; i <= 4; i++) {
      const diff = Number(ma[i]) - Number(mb[i]);
      if (diff !== 0) return diff;
    }
  }
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: "base" });
}

export function useSort<T, K extends string>(
  items: readonly T[],
  accessor: (item: T, key: K) => string | number | boolean | null | undefined,
  initial: SortState<K> = null,
  control?: { sort: SortState<K>; onSort: (sort: SortState<K>) => void },
) {
  const [localSort, setSort] = useState<SortState<K>>(initial);
  const sort = control ? control.sort : localSort;
  const toggle = (key: K) => {
    const next = (prev: SortState<K>): SortState<K> => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    };
    if (control) control.onSort(next(sort));
    else setSort(next);
  };
  const sorted = useMemo(() => {
    if (!sort) return [...items];
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...items].sort((x, y) => {
      const ax = accessor(x, sort.key);
      const ay = accessor(y, sort.key);
      const emptyX = ax === null || ax === undefined || ax === "";
      const emptyY = ay === null || ay === undefined || ay === "";
      if (emptyX && emptyY) return 0;
      if (emptyX) return 1;
      if (emptyY) return -1;
      return compareValues(ax, ay) * dir;
    });
  }, [items, sort, accessor]);
  return { sorted, sort, toggle };
}

export function SortTh<K extends string>({
  col,
  sort,
  onSort,
  className = "",
  children,
}: {
  col: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  className?: string;
  children: ReactNode;
}) {
  const active = sort?.key === col ? sort.dir : null;
  return (
    <th className={className} aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : "none"}>
      <button type="button" className={`sort-th ${active ? "is-active" : ""}`} onClick={() => onSort(col)}>
        <span className="truncate">{children}</span>
        <span className="sort-th__arrows" aria-hidden="true">
          <Icon name="up" size={11} className={active === "desc" ? "rotate-180" : ""} />
        </span>
      </button>
    </th>
  );
}

export type CrumbItem = { label: string; to?: string };

let currentCrumbs: readonly CrumbItem[] = [];
const crumbListeners = new Set<() => void>();
const notifyCrumbs = () => {
  for (const fn of crumbListeners) fn();
};

export function useTopbarCrumbs(): readonly CrumbItem[] {
  return useSyncExternalStore(
    (cb) => {
      crumbListeners.add(cb);
      return () => crumbListeners.delete(cb);
    },
    () => currentCrumbs,
  );
}

/** Publishes page breadcrumbs into the Shell topbar (saving vertical page space). */
export function Breadcrumb({ items }: { items: readonly CrumbItem[] }) {
  const key = items.map((i) => `${i.label}|${i.to ?? ""}`).join("\0");
  useEffect(() => {
    currentCrumbs = items;
    notifyCrumbs();
    return () => {
      currentCrumbs = [];
      notifyCrumbs();
    };
  }, [key]);
  return null;
}

export function TopbarBreadcrumb({ items }: { items: readonly CrumbItem[] }) {
  if (!items.length) return null;
  return (
    <nav className="app-crumb" aria-label="Breadcrumb">
      {items.map((item, idx) => {
        const last = idx === items.length - 1;
        return (
          <span key={`${item.label}-${idx}`} className="app-crumb__seg">
            {idx > 0 && <Icon name="right" size={13} className="app-crumb__sep" />}
            {item.to && !last ? (
              <Link to={item.to} className="app-crumb__link">
                {item.label}
              </Link>
            ) : (
              <span className="app-crumb__cur">{item.label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}

