import { Fragment, type ReactNode } from "react";
import { CopyButton } from "../components/ui";

/** Strict DOM-based HTML sanitizer for read-only WikiHub page previews. */
const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "u", "s", "del", "mark", "code", "pre",
  "ul", "ol", "li", "blockquote", "a", "img",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "div", "span", "details", "summary", "sup", "sub",
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title", "target", "rel"]),
  img: new Set(["src", "alt", "title"]),
  th: new Set(["colspan", "rowspan"]),
  td: new Set(["colspan", "rowspan"]),
  code: new Set(["class"]),
  pre: new Set(["class"]),
};

function safeUrl(raw: string, base?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = base ? new URL(trimmed, base) : new URL(trimmed, "https://example.invalid");
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) {
      return base && trimmed.startsWith("/") ? parsed.toString() : trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeWikiHtml(rawHtml: string, publicBaseUrl?: string): string {
  if (!rawHtml.trim()) return "";
  if (typeof DOMParser === "undefined") {
    return rawHtml.replace(/<[^>]+>/g, "");
  }
  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  const cleanNode = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (["script", "style", "iframe", "object", "embed", "form", "input", "textarea", "button"].includes(tag)) {
          el.remove();
          continue;
        }
        if (!ALLOWED_TAGS.has(tag)) {
          while (el.firstChild) node.insertBefore(el.firstChild, el);
          el.remove();
          cleanNode(node);
          return;
        }
        const allowed = ALLOWED_ATTRS[tag] ?? new Set<string>();
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (!allowed.has(name) || name.startsWith("on")) {
            el.removeAttribute(attr.name);
            continue;
          }
          if (name === "href" || name === "src") {
            const safe = safeUrl(attr.value, publicBaseUrl);
            if (!safe) {
              el.removeAttribute(attr.name);
            } else {
              el.setAttribute(attr.name, safe);
            }
          }
        }
        if (tag === "a" && el.getAttribute("href")) {
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener noreferrer");
        }
        cleanNode(el);
      } else if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
      }
    }
  };
  cleanNode(doc.body);
  return doc.body.innerHTML;
}

/** Inline Markdown formatting (bold, italic, inline code, links). */
function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\(([^)]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(<Fragment key={key++}>{text.slice(last, match.index)}</Fragment>);
    const token = match[0];
    if (token.startsWith("`")) {
      out.push(
        <code key={key++} className="mono rounded bg-subtle px-1.5 py-0.5 text-[12px] text-text">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      out.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*")) {
      out.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("[")) {
      const label = match[2] ?? "";
      const href = safeUrl(match[3] ?? "");
      if (href) {
        out.push(
          <a key={key++} href={href} target="_blank" rel="noopener noreferrer" className="link">
            {label}
          </a>,
        );
      } else {
        out.push(<Fragment key={key++}>{label}</Fragment>);
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  return out;
}

/** Clean, safe Markdown renderer with copy buttons on fenced code blocks. */
export function MarkdownView({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) i++;
      const codeText = codeLines.join("\n");
      blocks.push(
        <div key={key++} className="overflow-hidden rounded-lg border border-border bg-subtle">
          <div className="flex items-center justify-between border-b border-border/80 bg-surface/60 px-3 py-1 text-[11px] text-muted">
            <span className="mono uppercase">{lang || "code"}</span>
            <CopyButton small value={codeText} />
          </div>
          <pre className="mono m-0 overflow-x-auto p-3 text-[12.5px] leading-relaxed text-text">
            <code>{codeText}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={key++} className="border-border" />);
      i++;
      continue;
    }

    // Headings
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1]!.length;
      const body = renderInline(heading[2]!);
      if (level === 1) blocks.push(<h1 key={key++} className="mt-2 !text-[19px] font-semibold text-text">{body}</h1>);
      else if (level === 2) blocks.push(<h2 key={key++} className="mt-2 border-b border-border/60 pb-1 !text-[16px] font-semibold text-text">{body}</h2>);
      else if (level === 3) blocks.push(<h3 key={key++} className="mt-1.5 !text-[14.5px] font-semibold text-text">{body}</h3>);
      else blocks.push(<h4 key={key++} className="mt-1 !text-[13.5px] font-semibold text-text">{body}</h4>);
      i++;
      continue;
    }

    // Blockquote / callout
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="rounded-r-md border-l-3 border-accent bg-accent-soft/35 px-3.5 py-2 text-[13.5px] text-text"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx} className={idx > 0 ? "mt-1" : ""}>
              {renderInline(ql)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Markdown table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")
    ) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim());
      const headers = parseRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) {
        bodyRows.push(parseRow(lines[i] ?? ""));
        i++;
      }
      blocks.push(
        <div key={key++} className="overflow-x-auto rounded-lg border border-border">
          <table className="table !m-0">
            <thead>
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="!whitespace-normal">
                      {renderInline(row[cIdx] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list or task checklist
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: { checked?: boolean; text: string }[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
        const rawItem = (lines[i] ?? "").trim().replace(/^[-*+]\s+/, "");
        const task = /^\[(x|X| )\]\s+(.*)$/.exec(rawItem);
        if (task) items.push({ checked: task[1]!.toLowerCase() === "x", text: task[2]! });
        else items.push({ text: rawItem });
        i++;
      }
      blocks.push(
        <ul key={key++} className="flex flex-col gap-1 pl-5 text-[13.5px] leading-relaxed list-disc">
          {items.map((item, idx) =>
            item.checked !== undefined ? (
              <li key={idx} className="list-none -ml-5 flex items-start gap-2">
                <input type="checkbox" checked={item.checked} readOnly className="checkbox mt-1" />
                <span className={item.checked ? "line-through text-muted" : ""}>{renderInline(item.text)}</span>
              </li>
            ) : (
              <li key={idx}>{renderInline(item.text)}</li>
            ),
          )}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={key++} className="flex flex-col gap-1 pl-5 text-[13.5px] leading-relaxed list-decimal">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() &&
      !(lines[i] ?? "").trim().startsWith("#") &&
      !(lines[i] ?? "").trim().startsWith("```") &&
      !(lines[i] ?? "").trim().startsWith(">") &&
      !/^[-*+]\s+/.test((lines[i] ?? "").trim()) &&
      !/^\d+\.\s+/.test((lines[i] ?? "").trim())
    ) {
      paraLines.push((lines[i] ?? "").trim());
      i++;
    }
    blocks.push(
      <p key={key++} className="text-[13.5px] leading-relaxed text-text">
        {renderInline(paraLines.join(" "))}
      </p>,
    );
  }

  return <div className="flex flex-col gap-3">{blocks}</div>;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

/** Simple LCS line diff for revision history comparison. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  if (a.length * b.length > 250_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: "del", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array.from<number>({ length: n + 1 }).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i]! });
      i++;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j++;
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++]! });
  while (j < n) out.push({ kind: "add", text: b[j++]! });
  return out;
}
