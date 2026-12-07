// Ícones do app: todos vêm do Lucide (lucide.dev), com o mesmo traço e grade.
// Os nomes daqui são os usados no app; para um ícone novo, escolha em
// https://lucide.dev/icons e exporte aqui, sem desenhar SVG à mão.
import {
  Check,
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
  Settings,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";

const STROKE = 1.75;

const make = (Icon: LucideIcon, size = 16) => () => <Icon size={size} strokeWidth={STROKE} aria-hidden="true" />;

export const PlusIcon = make(Plus);
export const CloseIcon = make(X, 12);
export const FolderIcon = make(Folder);
export const EditIcon = make(Pencil, 14);
export const GearIcon = make(Settings);
export const CodeIcon = make(Code);
export const FilesIcon = make(Files);
export const ChangesIcon = make(GitCompare);
export const SearchIcon = make(Search);
export const ExpandIcon = make(Maximize2);
export const ShrinkIcon = make(Minimize2);
export const MoreIcon = make(Ellipsis);
export const TrashIcon = make(Trash2, 14);
export const CopyIcon = make(Copy, 14);
export const LinkIcon = make(ExternalLink, 14);
export const RefreshIcon = make(RotateCw);
export const CommentIcon = make(MessageSquare, 12);
export const CheckIcon = make(Check, 14);
export const DropdownIcon = make(ChevronDown, 14);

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
