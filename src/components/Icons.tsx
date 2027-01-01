// Ícones do app: todos vêm do Lucide (lucide.dev), com o mesmo traço e grade.
// Os nomes daqui são os usados no app; para um ícone novo, escolha em
// https://lucide.dev/icons e exporte aqui, sem desenhar SVG à mão.
import {
  ClipboardList,
  Cpu, LifeBuoy, Paperclip, UserRound,
  ChartNoAxesColumn, ChartNoAxesGantt, FileCode2, LockKeyhole, Workflow,
  BookOpen,
  Bell,
  Eye,
  FlaskConical,
  GitMerge,
  Inbox,
  TriangleAlert,
  Bug,
  FileDiff,
  Layers,
  Link2,
  ArrowDown,
  ArrowUp,
  Palette,
  Archive,
  ArrowLeft,
  ArrowRight,
  Asterisk,
  Bot,
  Check,
  CircleHelp,
  Circle,
  MessageCircleQuestionMark,
  ShieldQuestionMark,
  FilePen,
  FilePenLine,
  Hand,
  LoaderCircle,
  ShieldAlert,
  ShieldCheck,
  Send,
  FileText,
  CircleArrowDown,
  Globe,
  Monitor, Smartphone, Tablet,
  ListChecks,
  Keyboard,
  List,
  CircleCheck,
  CircleAlert,
  CircleDashed,
  CircleX,
  Clock,
  CircleDot,
  GitBranch, GitCommitHorizontal, CloudOff,
  GitPullRequest,
  Ticket,
  ListTodo,
  MessagesSquare,
  Plug,
  Square,
  SquareTerminal,
  Wrench,
  LocateFixed, ChevronsDownUp, ChevronsUpDown,
  ChevronDown,
  ChevronUp,
  Code,
  Copy,
  Ellipsis,
  ExternalLink,
  Files,
  Folder,
  FolderOpen,
  GitCompare,
  Maximize2,
  MessageSquare,
  MessageSquareText,
  MessageSquareReply,
  MessageSquareQuote,
  Quote,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Search,
  SquareKanban,
  Kanban, Activity, CirclePause, CodeXml,
  Columns2, WrapText, ArrowUpRight, Reply, SlidersHorizontal, MessageSquarePlus, SquarePen,
  Settings,
  Trash2,
  X,
  type LucideIcon,
  Undo2, CornerDownRight,
} from "lucide-react";

const STROKE = 1.75;

const make = (Icon: LucideIcon, size = 16) => () => <Icon size={size} strokeWidth={STROKE} aria-hidden="true" />;

export const ThemeIcon = make(Palette);
export const PlusIcon = make(Plus);
export const AgentIcon = make(Bot);
export const CloseIcon = make(X, 12);
export const FolderIcon = make(Folder);
export const SidebarQuestionIcon = make(MessageCircleQuestionMark, 14);
export const SidebarPermissionIcon = make(ShieldQuestionMark, 14);
export const SidebarReadyIcon = make(Circle, 14);
export const FolderOpenIcon = make(FolderOpen, 14);
export const TaskIcon = make(ClipboardList, 14);
export const EditIcon = make(Pencil, 14);
export const GearIcon = make(Settings);
export const CodeIcon = make(Code);
export const FilesIcon = make(Files);
export const ChangesIcon = make(GitCompare);
export const SearchIcon = make(Search);
export const CompareIcon = make(Columns2);
export const WrapIcon = make(WrapText);
export const OpenCenterIcon = make(ArrowUpRight, 14);
export const AddCommentIcon = make(MessageSquarePlus, 14);
export const NewTaskIcon = make(SquarePen);
export const AutomationIcon = make(Workflow);
export const BoardIcon = make(SquareKanban);
export const TaskBoardIcon = make(Kanban);
export const TaskCodeIcon = make(CodeXml);
export const TaskActivityIcon = make(Activity, 15);
export const TaskPausedIcon = make(CirclePause, 15);
export const AttentionIcon = make(CircleHelp);
export const ExpandIcon = make(Maximize2);
export const ShrinkIcon = make(Minimize2);
export const MoreIcon = make(Ellipsis);
export const TrashIcon = make(Trash2, 14);
export const CopyIcon = make(Copy, 14);
export const LinkIcon = make(ExternalLink, 14);
export const ChainIcon = make(Link2, 14);
export const RefreshIcon = make(RotateCw);
export const NoteIcon = make(MessageSquareText, 14);
export const CommentIcon = make(MessageSquare, 12);
export const CiteIcon = make(Quote, 12);
export const QuoteIcon = make(MessageSquareQuote, 14);
/** Faixa "N comentários a resolver" do cartão. */
export const ThreadIcon = make(MessageSquare, 14);
export const ReplyIcon = make(Reply, 14);
export const TuneIcon = make(SlidersHorizontal, 14);
export const CheckIcon = make(Check, 14);
// O que é cada coisa: sempre o mesmo desenho para PDD, Bug e história.
export const PddIcon = make(Layers, 14);
/** Pedidos prontos do Maestro. */
export const AsksIcon = make(ListChecks, 15);
/** O que fica embaixo da linha de cima: tarefa de uma história, contexto enviado. */
export const NestIcon = make(CornerDownRight, 14);
export const BugIcon = make(Bug, 14);
export const StoryIcon = make(BookOpen, 14);
// Em que etapa o card está.
export const StageBackIcon = make(Undo2);
export const StageTodoIcon = make(CircleDashed);
export const StageDevIcon = make(Code);
export const StageReviewIcon = make(GitPullRequest);
export const StageReadyIcon = make(GitMerge);
export const StageQaIcon = make(FlaskConical);
export const StageDoneIcon = make(Check);
// Abas da tarefa.
export const ConversationIcon = make(MessageSquare);
export const DiffIcon = make(FileDiff);
export const FindingsIcon = make(ListChecks);
export const ProgressIcon = make(ChartNoAxesGantt);
export const SourceFileIcon = make(FileCode2);
export const LocateIcon = make(LocateFixed);
export const FoldGroupsIcon = make(ChevronsDownUp);
export const UnfoldGroupsIcon = make(ChevronsUpDown);
export const DropdownIcon = make(ChevronDown, 14);
export const CollapseUpIcon = make(ChevronUp, 14);
export const TerminalIcon = make(SquareTerminal);
export const EndIcon = make(ArrowDown, 14);
export const ChatIcon = make(MessagesSquare);
export const SendIcon = make(ArrowUp);
/** Recado que um agente mandou a outra tarefa. */
export const OutboxIcon = make(Send, 14);
export const BellIcon = make(Bell, 14);
export const GrantIcon = make(ShieldCheck, 14);
export const StopIcon = make(Square, 12);
export const TodoIcon = make(ListTodo, 14);
export const ClaudeIcon = make(Asterisk);
export const PauseIcon = make(Pause, 14);
export const PlayIcon = make(Play, 14);
export const HistoryIcon = make(Clock, 14);
export const ReportIcon = make(ChartNoAxesColumn, 16);
export const EvidenceIcon = make(FlaskConical, 14);
export const PrivateIcon = make(LockKeyhole, 13);

/*
 * Marcas dos agentes na aba da sessão. Exceção à regra do Lucide: são os logos
 * das ferramentas, só para identificá-las. Desenhos do Lobe Icons
 * (@lobehub/icons-static-svg, licença MIT, https://github.com/lobehub/lobe-icons);
 * no Codex, sem o quadrado branco de fundo. Claude Code © Anthropic, Codex © OpenAI.
 */
export function ClaudeCodeMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        fill="#D97757"
        d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"
      />
    </svg>
  );
}

export function CodexMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="2.6 2.6 18.8 18.8" aria-hidden="true">
      <defs>
        <linearGradient id="maestro-codex-mark" gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
          <stop stopColor="#B1A7FF" />
          <stop offset=".5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
      </defs>
      <path
        fill="url(#maestro-codex-mark)"
        d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
      />
    </svg>
  );
}
export const SummaryIcon = make(List);
export const BrowserIcon = make(Globe);
export const ScreenIcon = make(Monitor, 14);
export const PhoneIcon = make(Smartphone, 14);
export const TabletIcon = make(Tablet, 14);
export const IntegrationsIcon = make(Plug);
export const AgentsIcon = make(Cpu);
export const PromptsIcon = make(FileText);
export const SupportIcon = make(LifeBuoy);
export const KeyboardIcon = make(Keyboard);
export const BackIcon = make(ArrowLeft, 14);
export const ForwardIcon = make(ArrowRight, 14);
export const PassIcon = make(CircleCheck, 14);
export const FailIcon = make(CircleX, 14);
export const RunningIcon = make(CircleDot, 14);
export const PullRequestIcon = make(GitPullRequest, 14);
export const CommitIcon = make(GitCommitHorizontal, 16);
export const CloudOffIcon = make(CloudOff, 16);
export const BranchIcon = make(GitBranch, 14);
export const CardIcon = make(Ticket, 14);
export const CardNavIcon = make(Ticket);
export const AttachIcon = make(Paperclip, 14);
export const ModelIcon = make(Cpu, 14);
export const ProfileIcon = make(UserRound, 14);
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
/** Precisa de você: cada tipo de pendência tem sempre o mesmo desenho. */
export const InboxNavIcon = make(Inbox);
const INBOX_ICONS = {
  permission: ShieldCheck,
  question: CircleHelp,
  error: CircleAlert,
  qa: FlaskConical,
  failed: TriangleAlert,
  comments: MessageSquare,
  conflict: GitMerge,
  base: GitBranch,
  files: Files,
  review: Eye,
  reminder: Bell,
  result: CircleCheck,
  opinion: MessagesSquare,
} as const;
export const InboxIcon = ({ kind }: { kind: keyof typeof INBOX_ICONS }) => {
  const Icon = INBOX_ICONS[kind];
  return <Icon size={16} strokeWidth={STROKE} aria-hidden="true" />;
};

/** Automações: o que dispara cada regra. */
const TRIGGER_ICONS = {
  comment: MessageSquareReply, ci: TriangleAlert, conflict: GitMerge, base: GitBranch, merged: GitPullRequest,
  qa: FlaskConical, cardChanged: Ticket, taskFlow: SquareKanban,
  reviewRequested: Eye, newRevision: RotateCw, weekday: Bell, report: ChartNoAxesColumn,
} as const;
export const TriggerIcon = ({ kind }: { kind: keyof typeof TRIGGER_ICONS }) => {
  const Icon = TRIGGER_ICONS[kind];
  return <Icon size={16} strokeWidth={STROKE} aria-hidden="true" />;
};

/** Situação do build e da revisão nas listas de MRs e de cards. */
const CELL_ICONS = { passed: CircleCheck, failed: TriangleAlert, running: LoaderCircle, waiting: Clock, comments: MessageSquare, review: Eye, merged: GitMerge } as const;
export const CellIcon = ({ kind }: { kind: keyof typeof CELL_ICONS }) => {
  const Icon = CELL_ICONS[kind];
  return <Icon size={14} strokeWidth={STROKE} aria-hidden="true" />;
};
