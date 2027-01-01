import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** O diálogo nativo contém o teclado e devolve o foco à ação que o abriu. */
export function SettingsSheet({ title, icon, open, onClose, children }: {
  title: string;
  icon?: ReactNode;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!open) return;
    dialog.showModal();
    const first = dialog.querySelector<HTMLElement>("input:not([disabled]), textarea, select, [data-initial-focus]");
    first?.focus({ preventScroll: true });
    dialog.scrollTop = 0;
    return () => dialog.close();
  }, [open]);

  return (
    <dialog ref={ref} className="dialog settings-sheet" aria-label={title}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onKeyDown={e => {
        if (e.repeat && (e.key === "Enter" || e.key === "Escape") && !(e.target instanceof HTMLTextAreaElement)) e.preventDefault();
      }}
      onClick={e => {
        if (e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) onClose();
      }}>
      <header>{icon}<h2>{title}</h2>
        <button type="button" className="icon-btn" aria-label={"Fechar: " + title} onClick={onClose}><X size={17} /></button>
      </header>
      {children}
    </dialog>
  );
}
