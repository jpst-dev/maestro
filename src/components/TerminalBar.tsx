import type { Session } from "../types";
import { isCodex } from "../lib/codex";
import { shortcutLabel } from "../lib/shortcuts";
import { ChatIcon, PlusIcon, TerminalIcon } from "./Icons";

type Props = {
  session: Session;
  onNew: () => void;
  onMode: (mode: "chat" | "terminal") => void;
  onAgent: boolean;
};

/** Controles da faixa central. Os shells são abas independentes do modo do agente. */
export function TerminalBar({ session, onNew, onMode, onAgent }: Props) {
  if (session.opening) return null;
  return (
    <>
      {session.kind !== "maestro" && (
        <button type="button" className="icon-btn" aria-label="Novo terminal" data-tip="Novo terminal na pasta da tarefa (Ctrl+Shift+`)" onClick={onNew}>
          <PlusIcon />
        </button>
      )}
      <span className="spacer" />
      {!isCodex(session) && (
        <div className="agent-modes" role="group" aria-label="Modo do agente" onKeyDown={e => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const [chat, terminal] = e.currentTarget.querySelectorAll("button");
          (e.target === chat ? terminal : chat).focus();
        }}>
          {(["chat", "terminal"] as const).map(mode => {
            const label = mode === "chat" ? "Chat" : "Terminal";
            return (
              <button type="button" key={mode} className="icon-btn" data-tab={mode} aria-label={label}
                data-tip={`${label} (${shortcutLabel("M")})`} aria-pressed={onAgent && (session.view === "chat" ? "chat" : "terminal") === mode}
                onClick={() => onMode(mode)}>
                {mode === "chat" ? <ChatIcon /> : <TerminalIcon />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
