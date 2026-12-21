// Ícones do app: todos vêm do Lucide (lucide.dev), com o mesmo traço e grade.
// Os nomes daqui são os usados no app; para um ícone novo, escolha em
// https://lucide.dev/icons e exporte aqui, sem desenhar SVG à mão.
import {
  ChartNoAxesColumn, LockKeyhole, Workflow,
  ArrowUp,
  Columns3,
  Rows3,
  Archive,
  ArrowLeft,
  ArrowRight,
  Asterisk,
  Bot,
  Check,
  CircleHelp,
  FilePen,
  FilePenLine,
  Hand,
  Flag,
  ThumbsUp,
  LoaderCircle,
  ShieldAlert,
  ShieldCheck,
  FileText,
  CircleArrowDown,
  Globe,
  ListChecks,
  Keyboard,
  List,
  CircleCheck,
  CircleAlert,
  CircleDashed,
  CircleX,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Ticket,
  ListTodo,
  MessagesSquare,
  Info,
  Plug,
  Square,
  SquareTerminal,
  Wrench,
  ChevronDown,
  Code,
  Copy,
  Ellipsis,
  ExternalLink,
  Files,
  Folder,
  GitCompare,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  RotateCw,
  Search,
  SquareKanban,
  SquarePen,
  Settings,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";

const STROKE = 1.75;

const make = (Icon: LucideIcon, size = 16) => () => <Icon size={size} strokeWidth={STROKE} aria-hidden="true" />;

export const PlusIcon = make(Plus);
export const GroupLanesIcon = make(Columns3, 14);
export const GroupRowsIcon = make(Rows3, 14);
export const AgentIcon = make(Bot);
export const CloseIcon = make(X, 12);
export const FolderIcon = make(Folder);
export const EditIcon = make(Pencil, 14);
export const GearIcon = make(Settings);
export const CodeIcon = make(Code);
export const FilesIcon = make(Files);
export const ChangesIcon = make(GitCompare);
export const SearchIcon = make(Search);
export const NewTaskIcon = make(SquarePen);
export const AutomationIcon = make(Workflow);
export const BoardIcon = make(SquareKanban);
export const AttentionIcon = make(CircleHelp);
export const ExpandIcon = make(Maximize2);
export const ShrinkIcon = make(Minimize2);
export const MoreIcon = make(Ellipsis);
export const TrashIcon = make(Trash2, 14);
export const CopyIcon = make(Copy, 14);
export const LinkIcon = make(ExternalLink, 14);
export const RefreshIcon = make(RotateCw);
export const CommentIcon = make(MessageSquare, 12);
/** Faixa "N comentários a resolver" do cartão. */
export const ThreadIcon = make(MessageSquare, 14);
export const CheckIcon = make(Check, 14);
export const DropdownIcon = make(ChevronDown, 14);
export const TerminalIcon = make(SquareTerminal);
export const ChatIcon = make(MessagesSquare);
export const SendIcon = make(ArrowUp);
export const StopIcon = make(Square, 12);
export const TodoIcon = make(ListTodo, 14);
export const ClaudeIcon = make(Asterisk);
export const ReportIcon = make(ChartNoAxesColumn, 16);
export const PrivateIcon = make(LockKeyhole, 13);
export const SummaryIcon = make(List);
export const BrowserIcon = make(Globe);
export const IntegrationsIcon = make(Plug);
export const InfoIcon = make(Info);
export const KeyboardIcon = make(Keyboard);
export const BackIcon = make(ArrowLeft, 14);
export const ForwardIcon = make(ArrowRight, 14);
export const PassIcon = make(CircleCheck, 14);
export const FailIcon = make(CircleX, 14);
export const RunningIcon = make(CircleDot, 14);
export const PullRequestIcon = make(GitPullRequest, 14);
export const BranchIcon = make(GitBranch, 14);
export const CardIcon = make(Ticket, 14);
export const FileIcon = make(FileText, 14);
export const UpdateIcon = make(CircleArrowDown, 14);
/** Estados da verificação do ambiente (tela de primeiro uso). */
export const OkIcon = make(CircleCheck, 18);
export const WarnIcon = make(CircleAlert, 18);
export const MissingIcon = make(CircleX, 18);
export const OptionalIcon = make(CircleDashed, 18);

/** Ícone de cada tipo de ferramenta na conversa. */
const TOOL_ICONS = {
  search: Search,
  read: FileText,
  edit: FilePen,
  run: SquareTerminal,
  web: Globe,
  agent: Bot,
  todo: ListChecks,
  mcp: Plug,
  plan: ListChecks,
  question: CircleHelp,
  tool: Wrench,
} as const;
export const ToolIcon = ({ kind }: { kind: keyof typeof TOOL_ICONS }) => {
  const Icon = TOOL_ICONS[kind];
  return <Icon size={14} strokeWidth={STROKE} aria-hidden="true" />;
};

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <ChevronDown
    size={14}
    strokeWidth={STROKE}
    aria-hidden="true"
    style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform 120ms" }}
  />
);

/** Coluna lateral direita: recolher ou mostrar. */
export const SidePanelIcon = ({ open }: { open: boolean }) => {
  const Icon = open ? PanelRightClose : PanelRightOpen;
  return <Icon size={16} strokeWidth={STROKE} aria-hidden="true" />;
};

/** Barra lateral esquerda: recolher ou mostrar. */
export const SidebarIcon = ({ open }: { open: boolean }) => {
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  return <Icon size={16} strokeWidth={STROKE} aria-hidden="true" />;
};

/** Ícone de cada modo de permissão (menu de modo do chat). */
const MODE_ICONS: Record<string, LucideIcon> = {
  default: Hand,
  acceptEdits: FilePenLine,
  plan: ListChecks,
  auto: ShieldCheck,
  bypassPermissions: ShieldAlert,
};
export const ModeIcon = ({ mode }: { mode: string | null }) => {
  const Icon = MODE_ICONS[mode ?? "default"] ?? Hand;
  return <Icon size={16} strokeWidth={STROKE} aria-hidden="true" />;
};
export const ArchiveIcon = make(Archive, 14);
// Sinais do cartão do Quadro (pílulas de 20 px) e motivo de "Precisa de você".
export const FlagIcon = make(Flag, 14);
export const AlertIcon = make(CircleAlert, 14);
export const SignalPrIcon = make(GitPullRequest, 12);
export const SignalPassIcon = make(CircleCheck, 12);
export const SignalFailIcon = make(CircleX, 12);
export const SignalRunIcon = make(LoaderCircle, 12);
export const SignalApprovedIcon = make(ThumbsUp, 12);
