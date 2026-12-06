const base = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, "aria-hidden": true } as const;

export const PlusIcon = () => (
  <svg {...base}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

export const CloseIcon = () => (
  <svg {...base} width={12} height={12}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const FolderIcon = () => (
  <svg {...base}>
    <path d="M2 4.5h4l1.5 1.5H14v6.5H2z" />
  </svg>
);

export const EditIcon = () => (
  <svg {...base} width={14} height={14}>
    <path d="M10.5 2.5l3 3L6 13H3v-3z" />
  </svg>
);

export const GearIcon = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="2" />
    <path
      strokeLinejoin="round"
      d="M6.9 1.5h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9 1.4-1.2V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7z"
    />
  </svg>
);

export const CodeIcon = () => (
  <svg {...base}>
    <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />
  </svg>
);

export const FilesIcon = () => (
  <svg {...base}>
    <path d="M4 2h5l3 3v9H4zM9 2v3h3" />
  </svg>
);

export const ChangesIcon = () => (
  <svg {...base}>
    <circle cx="4.5" cy="4" r="1.5" />
    <circle cx="4.5" cy="12" r="1.5" />
    <circle cx="11.5" cy="6" r="1.5" />
    <path d="M4.5 5.5v5M11.5 7.5c0 2-2 2.5-5.5 3.5" />
  </svg>
);

export const SearchIcon = () => (
  <svg {...base}>
    <circle cx="7" cy="7" r="4" />
    <path d="M10 10l3.5 3.5" />
  </svg>
);

export const ExpandIcon = () => (
  <svg {...base}>
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9" />
  </svg>
);

export const ShrinkIcon = () => (
  <svg {...base}>
    <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L14 2M6.5 9.5L2 14" />
  </svg>
);

export const MoreIcon = () => (
  <svg {...base} fill="currentColor" stroke="none">
    <circle cx="3.5" cy="8" r="1.3" />
    <circle cx="8" cy="8" r="1.3" />
    <circle cx="12.5" cy="8" r="1.3" />
  </svg>
);

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg {...base} width={14} height={14} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform 120ms" }}>
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export const TrashIcon = () => (
  <svg {...base} width={14} height={14}>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9" />
  </svg>
);

export const CopyIcon = () => (
  <svg {...base} width={14} height={14}>
    <path d="M5.5 5.5h7v8h-7zM3.5 10.5v-8h7" />
  </svg>
);

export const LinkIcon = () => (
  <svg {...base} width={14} height={14}>
    <path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" />
  </svg>
);

export const RefreshIcon = () => (
  <svg {...base}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 2.5v3h-3" />
  </svg>
);

/** Coluna lateral direita: recolher (seta para fora) ou mostrar (seta para dentro). */
export const SidePanelIcon = ({ open }: { open: boolean }) => (
  <svg {...base}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M10 2.5v11" />
    <path d={open ? "M5 6.2 6.8 8 5 9.8" : "M6.8 6.2 5 8l1.8 1.8"} />
  </svg>
);
