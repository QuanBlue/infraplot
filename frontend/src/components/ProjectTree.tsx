import { Folder, FolderOpen } from "lucide-react";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import "./projectTree.css";

export function TreeToggle({ open, onClick, children }: {
  open: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const FolderIcon = open ? FolderOpen : Folder;
  return (
    <button type="button" className="project-tree-toggle" aria-expanded={open} onClick={onClick}>
      <Icon name={open ? "down" : "right"} size={14} />
      <FolderIcon aria-hidden="true" size={17} strokeWidth={1.75} />
      {children}
    </button>
  );
}

const avatarColors = ["#89b7ef", "#bca0e9", "#8bc9b5", "#ed9fb4", "#ecc488", "#86c4d5"];

export function TreeAvatar({ name }: { name: string }) {
  const letters = Array.from(name.normalize("NFC"));
  const hash = letters.reduce((value, letter) => (value * 31 + letter.codePointAt(0)!) >>> 0, 0);
  return (
    <span
      aria-hidden="true"
      className="project-tree-avatar"
      style={{ backgroundColor: `color-mix(in srgb, ${avatarColors[hash % avatarColors.length]} 28%, var(--color-surface))` }}
    >
      {letters[0]?.toUpperCase()}
    </span>
  );
}

export function TreeBranch({ last }: { last: boolean }) {
  return <span aria-hidden="true" className={`project-tree-branch${last ? " is-last" : ""}`} />;
}

export function TreeCount({ icon, value, label }: { icon: IconName; value: number; label: string }) {
  return (
    <span className="project-tree-count" title={label}>
      <Icon name={icon} size={15} />
      <span aria-hidden="true">{value}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
