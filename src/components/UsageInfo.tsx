import type { Session } from "../types";

/** Subagentes, ferramenta e erro da sessão. Modelo e esforço ficam na aba da sessão; o contexto, na aba Resumo. */
export function SessionMeta({ session }: { session: Session }) {
  const bits: string[] = [];
  const busy = session.status === "working" || session.status === "input";
  if (session.subagents) bits.push(session.subagents === 1 ? "1 subagente" : `${session.subagents} subagentes`);
  if (busy && session.tool) bits.push(session.status === "input" ? `aprovar ${session.tool}` : `usando ${session.tool}`);
  if (!bits.length && !(session.status === "error" && session.error)) return null;
  return (
    <div className="session-meta">
      {session.status === "error" && session.error && <span className="session-error" title={session.error}>{session.error}</span>}
      {bits.length > 0 && (
        <span className="session-meta-line">
          <span className="muted small" data-waiting={session.status === "input" || undefined} title={bits.join(" · ")}>{bits.join(" · ")}</span>
        </span>
      )}
    </div>
  );
}
