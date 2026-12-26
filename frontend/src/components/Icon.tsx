import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowUp,
  AtSign,
  Bell,
  BookOpen,
  Boxes,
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
  FolderKanban,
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
  Pencil,
  Phone,
  Plus,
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
  menu: PanelLeft,
  panelRight: PanelRight,
  home: LayoutDashboard,
  server: Server,
  globe: Globe,
  folder: FolderKanban,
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
  balance: Network,
  zone: SquareDashed,
  note: StickyNote,
  undo: Undo2,
  redo: Redo2,
  eye: Eye,
  eyeOff: EyeOff,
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

/** Two servers and the line between them, or the custom icon set by Super Admin. */
export function Logo({ size = 20 }: { size?: number }) {
  const { icon_version } = useSyncExternalStore(subscribeAppearance, getAppearance);
  if (icon_version > 0) {
    return (
      <img
        src={`/api/settings/icon?v=${icon_version}`}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className="flex-none rounded-[6px] object-cover"
      />
    );
  }
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32" className="flex-none">
      <rect width="32" height="32" rx="6" fill="var(--color-chrome-primary)" />
      <path d="M10 10h12v12" fill="none" stroke="var(--color-on-chrome-primary)" strokeWidth="2.2" />
      <rect x="6" y="6" width="8" height="8" rx="1.5" fill="var(--color-on-chrome-primary)" />
      <rect x="18" y="18" width="8" height="8" rx="1.5" fill="var(--color-on-chrome-primary)" />
    </svg>
  );
}
