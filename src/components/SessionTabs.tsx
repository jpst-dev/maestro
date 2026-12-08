import { useEffect, useRef } from "react";
import type { Session } from "../types";
import { lookOf, statusLabel } from "../lib/attention";
import { displayTitle } from "../lib/projects";
import type { FileTab } from "./code/CodePanel";
import { ClaudeIcon, CloseIcon, FileIcon, PlusIcon, TerminalIcon } from "./Icons";
import { StatusIcon } from "./StatusBadge";

/** Aba do centro da sessão: o Claude, um terminal comum ou um arquivo. */
export type CenterTab = "claude" | `sh:${number}` | `file:${string}`;

type Props = {
  session: Session;
  /** Nome do projeto da sessão: a etiqueta [projeto] some do título, a faixa já mostra. */
  projectName?: string;
  shells: number[];
  files: FileTab[];
  active: CenterTab;
  onSelect: (tab: CenterTab) => void;
  onClose: (tab: CenterTab) => void;
  onPin: (path: string) => void;
  onNewTerminal: () => void;
};

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Abas da sessão, como num navegador: o Claude primeiro, depois os terminais
 * abertos pelo "+" e os arquivos abertos pela coluna da direita.
 */
export function SessionTabs({ session, projectName, shells, files, active, onSelect, onClose, onPin, onNewTerminal }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  // Roda do mouse rola as abas na horizontal.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // Botão do meio fecha a aba, como no navegador.
  const middle = (tab: CenterTab) => (e: React.MouseEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      onClose(tab);
    }
  };

  return (
    <div className="tabs" role="tablist" aria-label="Abas da sessão" ref={listRef}>
      <div className="tab" data-selected={active === "claude"}>
        <button
          type="button"
          role="tab"
          aria-selected={active === "claude"}
          className="tab-main"
          title={[session.title, session.summary].filter(Boolean).join("\n")}
          onClick={() => onSelect("claude")}
        >
          <span className="tab-claude"><ClaudeIcon /></span>
          <span className="tab-text">
            <span className="tab-title">{session.kind === "maestro" ? session.title : displayTitle(session.title, session.card?.key, projectName)}</span>
          </span>
          <StatusIcon look={lookOf(session)} label={statusLabel(session)} />
        </button>
      </div>
      {shells.map((n, i) => {
        const tab: CenterTab = `sh:${n}`;
        const label = shells.length > 1 ? `Terminal ${i + 1}` : "Terminal";
        return (
          <div key={tab} className="tab" data-selected={active === tab} onMouseDown={middle(tab)}>
            <button type="button" role="tab" aria-selected={active === tab} className="tab-main" onClick={() => onSelect(tab)}>
              <TerminalIcon />
              <span className="tab-title">{label}</span>
            </button>
            <button type="button" className="icon-btn" aria-label={`Fechar ${label}`} onClick={() => onClose(tab)}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
      {files.map((f) => {
        const tab: CenterTab = `file:${f.path}`;
        const name = baseName(f.path);
        return (
          <div key={tab} className="tab" data-selected={active === tab} data-preview={f.preview || undefined} onMouseDown={middle(tab)}>
            <button
              type="button"
              role="tab"
              aria-selected={active === tab}
              className="tab-main"
              title={f.preview ? `${f.path}\nPrévia: abrir outro arquivo troca esta aba. Clique duas vezes para fixar.` : f.path}
              onClick={() => onSelect(tab)}
              onDoubleClick={() => onPin(f.path)}
            >
              <FileIcon />
              <span className="tab-title">{name}</span>
              {f.dirty && <span className="tab-dirty" aria-label="Alterações não salvas" />}
            </button>
            <button type="button" className="icon-btn" aria-label={`Fechar ${name}`} onClick={() => onClose(tab)}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="icon-btn tabs-new"
        aria-label="Novo terminal"
        data-tip={`Novo terminal na pasta da sessão (Ctrl+Shift+\`)`}
        onClick={onNewTerminal}
      >
        <PlusIcon />
      </button>
    </div>
  );
}

/** Próxima (ou anterior) aba na ordem da barra. */
export function cycleTab(order: CenterTab[], active: CenterTab, step: 1 | -1): CenterTab {
  const i = Math.max(0, order.indexOf(active));
  return order[(i + step + order.length) % order.length] ?? "claude";
}

