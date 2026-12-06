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
