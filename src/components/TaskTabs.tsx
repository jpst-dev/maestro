import type { KeyboardEvent, ReactNode } from "react";
import { cycleTab, type CenterTab } from "../lib/centerTabs";
import type { NextAction } from "../lib/nextAction";
import { shortcutLabel } from "../lib/shortcuts";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import { BrowserIcon, ConversationIcon, DiffIcon, SidePanelIcon, TerminalIcon } from "./Icons";

type Props = {
  tabs: CenterTab[];
  active: CenterTab;
  /** A aba do maestro não é um repositório: "Arquivos" no lugar de "Alterações". */
  filesOnly?: boolean;
  /** Arquivos alterados desde o último commit. */
  changes: number;
  /** Arquivos abertos no editor com texto não salvo. */
  unsaved: number;
  onSelect: (tab: CenterTab) => void;
  action: NextAction | null;
  onAction: (action: NextAction) => void;
  detailsOpen: boolean;
  onDetails: () => void;
  menu: MenuItem[];
  /** Avisos do app (o que espera a pessoa, token vencendo). */
  children?: ReactNode;
};

/** Abas da tarefa e, à direita, o próximo passo, os Detalhes e o menu. */
export function TaskTabs({ tabs, active, filesOnly, changes, unsaved, onSelect, action, onAction, detailsOpen, onDetails, menu, children }: Props) {
  const TAB: Record<CenterTab, [string, () => ReactNode]> = {
    chat: ["Conversa", ConversationIcon],
    changes: [filesOnly ? "Arquivos" : "Alterações", DiffIcon],
    terminal: ["Terminal", TerminalIcon],
    browser: ["Navegador", BrowserIcon],
  };
  // As setas só andam entre as abas; Enter ou espaço abre. Abrir já põe o foco na conversa ou no terminal.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab as CenterTab | undefined;
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${cycleTab(tabs, from ?? active, step)}"]`)?.focus();
  };
  return (
    <div className="task-tabs">
      <div role="tablist" aria-label="Abas da tarefa" onKeyDown={onKey}>
        {tabs.map((tab) => {
          const [label, Icon] = TAB[tab];
          const dirty = tab === "changes" && unsaved > 0;
          return (
            <button key={tab} type="button" role="tab" className="task-tab" data-tab={tab} aria-selected={active === tab} tabIndex={active === tab ? 0 : -1} onClick={() => onSelect(tab)} data-tip={dirty ? `${unsaved === 1 ? "1 arquivo não salvo" : `${unsaved} arquivos não salvos`} no editor` : undefined}>
              <Icon />
              <span>{label}</span>
              {tab === "changes" && changes > 0 && <span className="task-tab-count">{changes}</span>}
              {dirty && <span className="tab-dirty" role="img" aria-label="Alterações não salvas" />}
            </button>
          );
        })}
      </div>
      <div className="task-actions">
        {children}
        {action && (
          <button type="button" className={`btn btn-small ${action.urgent ? "btn-attention" : action.id === "archive" ? "btn-ghost" : "btn-accent"}`} onClick={() => onAction(action)}>
            {action.label}
          </button>
        )}
        <button type="button" className="btn btn-quiet btn-small task-details-btn" aria-pressed={detailsOpen} aria-label="Detalhes" onClick={onDetails} data-tip={`${detailsOpen ? "Recolher" : "Mostrar"} os detalhes (${shortcutLabel("O")})`}>
          <SidePanelIcon open={detailsOpen} />
          <span>Detalhes</span>
        </button>
        <ActionMenu label="Opções da tarefa" tip="Mais opções" buttonClass="icon-btn" items={menu} />
      </div>
    </div>
  );
}
