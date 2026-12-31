import {
  Activity,
  CalendarX,
  CalendarClock,
  CalendarCheck,
  ShieldX,
  ShieldAlert,
  ShieldCheck,
  Clock,
  CirclePause,
  CircleX,
  CircleCheck,
  AlertTriangle,
  Archive,
  ArrowUp,
  AtSign,
  Bell,
  BookOpen,
  Boxes,
  BrickWallFire,
  Briefcase,
  Building2,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudLightning,
  Copy,
  CopyPlus,
  Cpu,
  CreditCard,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileBarChart2,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  GraduationCap,
  HardDrive,
  Info,
  KeyRound,
  Layers,
  LayoutDashboard,
  Link2,
  List,
  Lock,
  LogOut,
  Mail,
  Map as MapIcon,
  Monitor,
  Moon,
  Network,
  Package,
  PanelLeft,
  PanelRight,
  Maximize2,
  Minimize2,
  Pencil,
  Phone,
  Plus,
  Radar,
  Redo2,
  RotateCcw,
  Router as RouterIcon,
  Save,
  Search,
  Server,
  Settings,
  Shield,
  ShoppingCart,
  SlidersHorizontal,
  SquareDashed,
  StickyNote,
  Sun,
  Terminal,
  Trash2,
  Truck,
  Undo2,
  Upload,
  Users,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { useSyncExternalStore } from "react";
import { getAppearance, subscribeAppearance } from "../lib/appearance";

const ICONS = {
  calendarX: CalendarX,
  calendarClock: CalendarClock,
  calendarCheck: CalendarCheck,
  shieldX: ShieldX,
  shieldAlert: ShieldAlert,
  shieldCheck: ShieldCheck,
  clock: Clock,
  circlePause: CirclePause,
  circleX: CircleX,
  circleCheck: CircleCheck,
  menu: PanelLeft,
  panelRight: PanelRight,
  home: LayoutDashboard,
  server: Server,
  globe: Globe,
  folder: FolderKanban,
  file: FileText,
  directory: Folder,
  directoryOpen: FolderOpen,
  directoryPlus: FolderPlus,
  screen: Monitor,
  report: FileBarChart2,
  user: Users,
  list: List,
  gear: Settings,
  search: Search,
  plus: Plus,
  close: X,
  down: ChevronDown,
  right: ChevronRight,
  up: ArrowUp,
  lock: Lock,
  key: KeyRound,
  info: Info,
  sliders: SlidersHorizontal,
  bell: Bell,
  shield: Shield,
  firewall: BrickWallFire,
  monitor: Radar,
  balance: Network,
  zone: SquareDashed,
  note: StickyNote,
  undo: Undo2,
  redo: Redo2,
  eye: Eye,
  eyeOff: EyeOff,
  maximize: Maximize2,
  minimize: Minimize2,
  warning: AlertTriangle,
  moon: Moon,
  sun: Sun,
  logout: LogOut,
  copy: Copy,
  check: Check,
  edit: Pencil,
  duplicate: CopyPlus,
  trash: Trash2,
  download: Download,
  upload: Upload,
  map: MapIcon,
  camera: Camera,
  save: Save,
  database: Database,
  cache: Zap,
  queue: Workflow,
  storage: HardDrive,
  cluster: Boxes,
  router: RouterIcon,
  cloud: Cloud,
  cloudflare: CloudLightning,
  domain: AtSign,
  activity: Activity,
  externalLink: ExternalLink,
  git: GitBranch,
  docs: BookOpen,
  link: Link2,
  archive: Archive,
  restore: RotateCcw,
  briefcase: Briefcase,
  building: Building2,
  cpu: Cpu,
  creditCard: CreditCard,
  graduation: GraduationCap,
  layers: Layers,
  mail: Mail,
  package: Package,
  phone: Phone,
  cart: ShoppingCart,
  terminal: Terminal,
  truck: Truck,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 15, className = "" }: { name: IconName; size?: number; className?: string }) {
  const Glyph = ICONS[name];
  return <Glyph className={`icon ${className}`} aria-hidden="true" size={size} strokeWidth={1.75} />;
}

/** Monolith IP frameless brand mark, or the custom icon set by Super Admin. */
export function Logo({ size = 20, animated = false }: { size?: number; animated?: boolean }) {
  const { icon_version } = useSyncExternalStore(subscribeAppearance, getAppearance);
  if (icon_version > 0) {
    return (
      <img
        src={`/api/v1/settings/icon?v=${icon_version}`}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className={`flex-none rounded-md object-cover ${animated ? "loading-custom" : ""}`}
      />
    );
  }
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      className={`flex-none ${animated ? "loading-logo" : ""}`}
    >
      <rect
        className={animated ? "loading-ip-pillar" : undefined}
        x="6"
        y="6"
        width="6.5"
        height="24"
        rx="2"
        fill="currentColor"
      />
      <path
        className={animated ? "loading-ip-head" : undefined}
        d="M16 6H23.5C27.9 6 31.5 9.6 31.5 14C31.5 18.4 27.9 22 23.5 22H16V16.2H23.2C24.5 16.2 25.5 15.2 25.5 14C25.5 12.8 24.5 11.8 23.2 11.8H16V6Z"
        fill="var(--logo-accent, var(--color-accent))"
      />
      <rect
        className={animated ? "loading-ip-foot" : undefined}
        x="16"
        y="25"
        width="6.5"
        height="5"
        rx="1.5"
        fill="var(--logo-accent, var(--color-accent))"
        fillOpacity="0.6"
      />
    </svg>
  );
}
