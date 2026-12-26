import { Icon, type IconName } from "./Icon";

export const PROJECT_ICONS: ReadonlyArray<{ id: IconName; label: string }> = [
  { id: "folder", label: "Folder" },
  { id: "server", label: "Server" },
  { id: "database", label: "Database" },
  { id: "cloud", label: "Cloud" },
  { id: "globe", label: "Web" },
  { id: "terminal", label: "DevOps" },
  { id: "layers", label: "Platform" },
  { id: "cpu", label: "Compute" },
  { id: "shield", label: "Security" },
  { id: "cart", label: "Commerce" },
  { id: "creditCard", label: "Finance" },
  { id: "mail", label: "Mail" },
  { id: "phone", label: "Telecom" },
  { id: "truck", label: "Logistics" },
  { id: "package", label: "Warehouse" },
  { id: "building", label: "Enterprise" },
  { id: "briefcase", label: "Business" },
  { id: "graduation", label: "Education" },
];

export const PROJECT_COLORS: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#52525b", label: "Slate" },
  { hex: "#2563eb", label: "Blue" },
  { hex: "#4f46e5", label: "Indigo" },
  { hex: "#7c3aed", label: "Violet" },
  { hex: "#0d9488", label: "Teal" },
  { hex: "#059669", label: "Emerald" },
  { hex: "#d97706", label: "Amber" },
  { hex: "#e11d48", label: "Rose" },
];

export const LINK_KIND_ICONS: Record<string, IconName> = {
  git: "git",
  docs: "docs",
  app: "globe",
  monitoring: "activity",
  other: "link",
};

const VALID_ICON_SET = new Set<string>(PROJECT_ICONS.map((i) => i.id));

type ProjectVisual = {
  icon_name?: string | null;
  icon_color?: string | null;
  icon_data?: string | null;
};

const SIZES = {
  xs: { box: 20, icon: 12, radius: 5 },
  sm: { box: 26, icon: 14, radius: 7 },
  md: { box: 36, icon: 18, radius: 9 },
  lg: { box: 48, icon: 22, radius: 12 },
} as const;

export function ProjectIcon({
  project,
  size = "sm",
  className = "",
}: {
  project: ProjectVisual;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const { box, icon, radius } = SIZES[size];
  if (project.icon_data) {
    return (
      <span
        className={`proj-icon proj-icon--img ${className}`}
        style={{ width: box, height: box, borderRadius: radius }}
        aria-hidden="true"
      >
        <img src={project.icon_data} alt="" className="size-full object-cover" />
      </span>
    );
  }
  const name = (project.icon_name && VALID_ICON_SET.has(project.icon_name) ? project.icon_name : "folder") as IconName;
  const color = project.icon_color || undefined;
  return (
    <span
      className={`proj-icon ${className}`}
      style={{
        width: box,
        height: box,
        borderRadius: radius,
        ...(color
          ? {
              color,
              backgroundColor: `color-mix(in srgb, ${color} 12%, var(--color-surface))`,
              borderColor: `color-mix(in srgb, ${color} 26%, transparent)`,
            }
          : undefined),
      }}
      aria-hidden="true"
    >
      <Icon name={name} size={icon} />
    </span>
  );
}
