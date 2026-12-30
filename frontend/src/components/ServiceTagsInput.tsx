import { useRef, useState } from "react";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";
import { useField } from "./ui";

const COMMON = [
  "HAProxy", "Keepalived", "Nginx", "Apache", "Caddy", "Traefik", "MariaDB", "MySQL", "PostgreSQL",
  "MongoDB", "Redis", "Memcached", "ClickHouse", "Apache Doris", "Oracle", "SQL Server", "Kafka",
  "RabbitMQ", "Elasticsearch", "OpenSearch", "MinIO", "Docker", "Kubernetes", "Prometheus", "Grafana",
  "Loki", "Zabbix", "Wazuh", "Jenkins", "GitLab Runner", "Ansible", "Vault", "Keycloak", "Node.js",
  "Java", "Python", "PHP-FPM", "Go", "Tomcat", "WireGuard", "OpenVPN", "BIND DNS",
];

const split = (value: string) => value.split(/[;,\r\n]/).map((name) => name.trim()).filter(Boolean);

export function ServiceTags({ value, limit }: { value: string; limit?: number }) {
  const names = split(value);
  const visible = names.slice(0, limit);
  return (
    <span className={limit ? "flex flex-wrap gap-1 py-1" : "flex flex-wrap justify-end gap-1"} title={value}>
      {visible.map((name) => (
        <span key={name} className={limit ? "tag max-w-full !px-1.5 !text-[11px] !leading-4" : "tag max-w-full !whitespace-normal [overflow-wrap:anywhere]"}>
          <span className={limit ? "truncate" : ""}>{name}</span>
        </span>
      ))}
      {visible.length < names.length && <span className="tag !px-1 !text-[11px] !leading-4">+{names.length - visible.length}</span>}
    </span>
  );
}

export function ServiceTagsInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const field = useField("services");
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const names = split(value);
  const selected = new Set(names.map((name) => name.toLowerCase()));
  const needle = query.trim().toLowerCase();
  const suggestions = COMMON.filter((name) => !selected.has(name.toLowerCase()) && name.toLowerCase().includes(needle))
    .sort((a, b) => a.toLowerCase().indexOf(needle) - b.toLowerCase().indexOf(needle))
    .slice(0, 6);
  const show = open && suggestions.length > 0;
  const listId = `${field.id}-list`;

  function add(raw: string) {
    const next = [...names];
    const seen = new Set(selected);
    for (const name of split(raw)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(name);
    }
    if (next.length !== names.length) onChange(next.join(", "));
    setQuery("");
    setActive(-1);
  }

  function remove(name: string) {
    onChange(names.filter((item) => item !== name).join(", "));
    setActive(-1);
    input.current?.focus();
  }

  return (
    <div className="form-field">
      <label htmlFor={field.id}>{t("Dịch vụ đang chạy", "Running services")}</label>
      <div className="relative">
        <div className="input flex !h-auto min-h-[34px] flex-wrap items-center gap-1.5 !border-field-border !bg-surface !py-1 focus-within:!border-accent">
          {names.map((name) => (
            <span key={name} className="tag max-w-full gap-1">
              <span className="truncate" title={name}>{name}</span>
              <button
                type="button"
                aria-label={t(`Xóa ${name}`, `Remove ${name}`)}
                className="cursor-pointer !text-muted hover:!text-text"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => remove(name)}
              >×</button>
            </span>
          ))}
          <input
            {...field.props}
            ref={input}
            className="min-w-0 flex-[1_1_180px] bg-transparent !outline-none"
            placeholder={t("Nhập tên và nhấn Enter hoặc dấu phẩy", "Type a name and press Enter or comma")}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={show}
            aria-controls={show ? listId : undefined}
            aria-activedescendant={show && active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            value={query}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              add(query);
              setOpen(false);
            }}
            onChange={(event) => {
              const text = event.target.value;
              setOpen(true);
              setActive(-1);
              if (/[;,]/.test(text)) add(text);
              else setQuery(text);
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (!/[;,\r\n]/.test(text)) return;
              event.preventDefault();
              const { selectionStart, selectionEnd } = event.currentTarget;
              add(query.slice(0, selectionStart ?? 0) + text + query.slice(selectionEnd ?? 0));
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const { key } = event;
              if (key === "Enter" || key === "," || key === ";") {
                event.preventDefault();
                add(key === "Enter" && show ? suggestions[active] ?? query : query);
              } else if (key === "Backspace" && !query && names.length) {
                event.preventDefault();
                remove(names[names.length - 1]!);
              } else if (key === "Escape") {
                setQuery("");
                setOpen(false);
                setActive(-1);
              } else if ((key === "ArrowDown" || key === "ArrowUp") && suggestions.length) {
                event.preventDefault();
                setOpen(true);
                const count = suggestions.length;
                setActive(key === "ArrowDown" ? (active + 1) % count : (active <= 0 ? count : active) - 1);
              }
            }}
          />
          <Icon name="down" size={14} className={`dd-trigger__chev pointer-events-none ml-auto flex-none ${show ? "is-open" : ""}`} />
        </div>
        {show && (
          <div id={listId} className="dd-menu !absolute inset-x-0 top-full mt-1 flex flex-wrap gap-1" role="listbox">
            {suggestions.map((name, index) => (
              <button
                key={name}
                id={`${listId}-${index}`}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active === index}
                className={`dd-opt !w-auto hover:!bg-hover ${active === index ? "is-active" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(name)}
              >{name}</button>
            ))}
          </div>
        )}
      </div>
      {field.note}
    </div>
  );
}
