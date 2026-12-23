import type { Session } from "../types";
import { agentName, isCodex } from "../lib/codex";
import { CloseIcon, PlusIcon } from "./Icons";

type Props = {
  session: Session;
  shells: number[];
  /** Terminal na tela (null = o do agente). */
  active: number | null;
  onSelect: (shell: number | null) => void;
  onClose: (shell: number) => void;
  onNew: () => void;
};

/** Terminais da tarefa, dentro da aba Terminal: o do agente e os abertos pelo "+". */
export function TerminalBar({ session, shells, active, onSelect, onClose, onNew }: Props) {
  return (
    <div className="terminal-bar">
      <div className="terminal-list" role="group" aria-label="Terminais da tarefa">
        <button type="button" aria-pressed={active == null} onClick={() => onSelect(null)}>
          {session.kind === "maestro" ? "Maestro" : agentName(session)}
        </button>
        {shells.map((n) => (
          <span key={n} className="terminal-item" data-selected={active === n || undefined}>
            <button type="button" aria-pressed={active === n} onClick={() => onSelect(n)}>Terminal {n}</button>
            <button type="button" className="icon-btn" aria-label={`Fechar Terminal ${n}`} data-tip="Fechar" onClick={() => onClose(n)}>
              <CloseIcon />
            </button>
          </span>
        ))}
      </div>
      <button type="button" className="icon-btn" aria-label="Novo terminal" data-tip="Novo terminal na pasta da tarefa (Ctrl+Shift+`)" onClick={onNew}>
        <PlusIcon />
      </button>
      <span className="spacer" />
      {active == null && !isCodex(session) && <span className="muted small terminal-hint">A mesma sessão da Conversa</span>}
    </div>
  );
}
