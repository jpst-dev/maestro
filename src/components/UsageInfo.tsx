import type { Session } from "../types";
import { ModelMenu } from "./ModelMenu";
import { codexEffortLabel, isCodex } from "../lib/codex";

/** Modelo e esforço (com troca), subagentes e ferramenta da sessão. O contexto fica na aba Resumo. */
/** `chat`: a visão chat já mostra o modelo no campo de mensagem; aqui não repete. */
export function SessionMeta({ session, onCommand, chat }: { session: Session; onCommand: (command: string) => void; chat?: boolean }) {
  const bits: string[] = [];
  const busy = session.status === "working" || session.status === "input";
  if (session.subagents) bits.push(session.subagents === 1 ? "1 subagente" : `${session.subagents} subagentes`);
  if (busy && session.tool) bits.push(session.status === "input" ? `aprovar ${session.tool}` : `usando ${session.tool}`);
  return (
    <div className="session-meta">
      {session.status === "error" && session.error && <span className="session-error" title={session.error}>{session.error}</span>}
      <span className="session-meta-line">
        {bits.length > 0 && <span className="muted small" data-waiting={session.status === "input" || undefined} title={bits.join(" · ")}>{bits.join(" · ")}</span>}
        {isCodex(session) ? (
          // O Codex troca modelo e esforço no próprio terminal (/model).
          <span className="muted small" data-tip="Aba do Codex. Troque modelo e esforço no terminal, com /model.">
            {["Codex", session.usage?.model ?? session.launch?.model, codexEffortLabel(session.usage?.effort ?? session.launch?.effort)].filter(Boolean).join(" · ")}
          </span>
        ) : (
          !chat && session.status !== "exited" && <ModelMenu session={session} onCommand={onCommand} />
        )}
      </span>
    </div>
  );
}
