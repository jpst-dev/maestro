import type { Session } from "../types";
import { usageLevel } from "../lib/attention";
import { ModelMenu } from "./ModelMenu";

function Meter({ pct, label, title }: { pct: number; label: string; title: string }) {
  const rounded = Math.round(pct);
  return (
    <span className="meter" data-level={usageLevel(pct)} title={title}>
      <span className="meter-label">{label}</span>
      <span className="meter-bar" aria-hidden="true">
        <span style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </span>
      <span className="meter-value">{rounded}%</span>
    </span>
  );
}

/** Modelo e esforço (com troca), contexto, subagentes e ferramenta da sessão. */
/** `chat`: a visão chat já mostra modelo e contexto no campo de mensagem; aqui não repete. */
export function SessionMeta({ session, onCommand, chat }: { session: Session; onCommand: (command: string) => void; chat?: boolean }) {
  const u = session.usage;
  const bits: string[] = [];
  const busy = session.status === "working" || session.status === "input";
  if (session.subagents) bits.push(session.subagents === 1 ? "1 subagente" : `${session.subagents} subagentes`);
  if (busy && session.tool) bits.push(session.status === "input" ? `aprovar ${session.tool}` : `usando ${session.tool}`);
  return (
    <div className="session-meta">
      {session.status === "error" && session.error && <span className="session-error">{session.error}</span>}
      <span className="session-meta-line">
        {bits.length > 0 && <span className="muted small">{bits.join(" · ")}</span>}
        {!chat && session.status !== "exited" && <ModelMenu session={session} onCommand={onCommand} />}
      </span>
      {!chat && u?.contextPercent != null && (
        <Meter pct={u.contextPercent} label="contexto" title="Contexto usado até a compactação automática" />
      )}
    </div>
  );
}
