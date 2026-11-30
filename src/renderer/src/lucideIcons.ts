// Lucide icons by name: a repository's or organization's icon, a run script's. The whole set is about 1.4 MB, too much
// for the startup bundle, so the icons Foreman suggests and offers first are here at once (every one in
// shared/repoIcons.ts and the run-script picker's, kept in step by tests/lucideIcons.test.ts) and the rest load the
// first time a name outside them is drawn, or the icon picker searches (lucideIconSet.ts).
import { useSyncExternalStore } from 'react'
import {
  AnchorIcon, AtomIcon, BellIcon, BlocksIcon, BookOpenIcon, BookmarkIcon, BotIcon, BoxIcon, BracesIcon, BrainIcon,
  BriefcaseIcon, BugIcon, CalculatorIcon, CalendarIcon, CameraIcon, ChartLineIcon, CloudIcon, CodeIcon, CoffeeIcon, CogIcon,
  CompassIcon, ContainerIcon, CpuIcon, DatabaseIcon, DnaIcon, DumbbellIcon, EighthNoteIcon, FeatherIcon, FileCodeIcon, FilmIcon,
  FlameIcon, FlaskConicalIcon, FolderIcon, Gamepad2Icon, GaugeIcon, GiftIcon, GitBranchIcon, GlobeIcon, GraduationCapIcon, HammerIcon,
  HeadphonesIcon, HeartIcon, HouseIcon, ImageIcon, KeyIcon, KeyboardIcon, LandmarkIcon, LanguagesIcon, LaptopIcon, LayersIcon,
  LeafIcon, LibraryIcon, LightbulbIcon, LockIcon, MailIcon, MapIcon, MegaphoneIcon, MessageSquareIcon, MicIcon, MicroscopeIcon,
  MonitorIcon, MountainIcon, NetworkIcon, NewspaperIcon, NotebookIcon, PackageIcon, PaintbrushIcon, PaletteIcon, PenToolIcon, PiggyBankIcon,
  PlaneIcon, PlayIcon, PuzzleIcon, ReceiptIcon, RocketIcon, ScaleIcon, SearchIcon, SendIcon, ServerIcon, ShieldIcon,
  ShoppingCartIcon, SmartphoneIcon, SparklesIcon, SproutIcon, SquareTerminalIcon, StarIcon, StethoscopeIcon, StoreIcon, SunIcon, TargetIcon,
  TelescopeIcon, TerminalIcon, TestTubeIcon, TrophyIcon, TruckIcon, UserIcon, UsersIcon, UtensilsIcon, VideoIcon, WalletIcon,
  WebhookIcon, WorkflowIcon, WrenchIcon, ZapIcon,
  type LucideIcon
} from 'lucide-react'

/** Ready at once, without the whole set. */
export const COMMON_ICONS: Readonly<Record<string, LucideIcon>> = {
  Anchor: AnchorIcon, Atom: AtomIcon, Bell: BellIcon, Blocks: BlocksIcon, BookOpen: BookOpenIcon, Bookmark: BookmarkIcon, Bot: BotIcon, Box: BoxIcon,
  Braces: BracesIcon, Brain: BrainIcon, Briefcase: BriefcaseIcon, Bug: BugIcon, Calculator: CalculatorIcon, Calendar: CalendarIcon, Camera: CameraIcon, ChartLine: ChartLineIcon,
  Cloud: CloudIcon, Code: CodeIcon, Coffee: CoffeeIcon, Cog: CogIcon, Compass: CompassIcon, Container: ContainerIcon, Cpu: CpuIcon, Database: DatabaseIcon,
  Dna: DnaIcon, Dumbbell: DumbbellIcon, EighthNote: EighthNoteIcon, Feather: FeatherIcon, FileCode: FileCodeIcon, Film: FilmIcon, Flame: FlameIcon, FlaskConical: FlaskConicalIcon,
  Folder: FolderIcon, Gamepad2: Gamepad2Icon, Gauge: GaugeIcon, Gift: GiftIcon, GitBranch: GitBranchIcon, Globe: GlobeIcon, GraduationCap: GraduationCapIcon, Hammer: HammerIcon,
  Headphones: HeadphonesIcon, Heart: HeartIcon, House: HouseIcon, Image: ImageIcon, Key: KeyIcon, Keyboard: KeyboardIcon, Landmark: LandmarkIcon, Languages: LanguagesIcon,
  Laptop: LaptopIcon, Layers: LayersIcon, Leaf: LeafIcon, Library: LibraryIcon, Lightbulb: LightbulbIcon, Lock: LockIcon, Mail: MailIcon, Map: MapIcon,
  Megaphone: MegaphoneIcon, MessageSquare: MessageSquareIcon, Mic: MicIcon, Microscope: MicroscopeIcon, Monitor: MonitorIcon, Mountain: MountainIcon, Network: NetworkIcon, Newspaper: NewspaperIcon,
  Notebook: NotebookIcon, Package: PackageIcon, Paintbrush: PaintbrushIcon, Palette: PaletteIcon, PenTool: PenToolIcon, PiggyBank: PiggyBankIcon, Plane: PlaneIcon, Play: PlayIcon,
  Puzzle: PuzzleIcon, Receipt: ReceiptIcon, Rocket: RocketIcon, Scale: ScaleIcon, Search: SearchIcon, Send: SendIcon, Server: ServerIcon, Shield: ShieldIcon,
  ShoppingCart: ShoppingCartIcon, Smartphone: SmartphoneIcon, Sparkles: SparklesIcon, Sprout: SproutIcon, SquareTerminal: SquareTerminalIcon, Star: StarIcon, Stethoscope: StethoscopeIcon, Store: StoreIcon,
  Sun: SunIcon, Target: TargetIcon, Telescope: TelescopeIcon, Terminal: TerminalIcon, TestTube: TestTubeIcon, Trophy: TrophyIcon, Truck: TruckIcon, User: UserIcon,
  Users: UsersIcon, Utensils: UtensilsIcon, Video: VideoIcon, Wallet: WalletIcon, Webhook: WebhookIcon, Workflow: WorkflowIcon, Wrench: WrenchIcon, Zap: ZapIcon
}

let all: Readonly<Record<string, LucideIcon>> | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

/** Bring in every Lucide icon (once; later calls share the first). A failed load may be tried again. */
export function loadLucideIcons(): Promise<void> {
  loading ??= import('./lucideIconSet').then(
    (m) => {
      all = m.ICONS
      for (const listener of listeners) listener()
    },
    (err: unknown) => {
      loading = null
      console.error('Could not load the icons:', err)
    }
  )
  return loading
}

/** An own entry only: a name such as "constructor" isn't an icon. */
function own(map: Readonly<Record<string, LucideIcon>>, key: string): LucideIcon | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined
}

/** PascalCase ("GitBranch") as given, else from kebab-case ("git-branch"). */
function pascal(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('')
}

/** Whether the whole set is here: until then a name outside COMMON_ICONS can't be told from one Lucide lacks. */
export function lucideIconsLoaded(): boolean {
  return all !== null
}

/**
 * A Lucide icon by name: PascalCase ("SquareTerminal") or kebab-case ("square-terminal"). One outside COMMON_ICONS is
 * undefined until the whole set has loaded (this starts it); a component uses useLucideIcon to be drawn again then.
 */
export function lucideIcon(name: string | undefined): LucideIcon | undefined {
  if (!name) return undefined
  const known = own(COMMON_ICONS, name) ?? own(COMMON_ICONS, pascal(name))
  if (known) return known
  if (!all) {
    void loadLucideIcons()
    return undefined
  }
  return own(all, name) ?? own(all, pascal(name))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Every icon by name, loading them; null until they're in. The component is drawn again once they are. */
export function useLucideIconSet(): Readonly<Record<string, LucideIcon>> | null {
  const set = useSyncExternalStore(subscribe, () => all)
  if (!set) void loadLucideIcons()
  return set
}

/** lucideIcon in a component: drawn again once the whole set has loaded, if the name needed it. */
export function useLucideIcon(name: string | undefined): LucideIcon | undefined {
  useSyncExternalStore(subscribe, () => all)
  return lucideIcon(name)
}
