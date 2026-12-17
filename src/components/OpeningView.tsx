import type { Session } from "../types";
import type { OpeningStep } from "../lib/opening";
import { useNow } from "../lib/useNow";

const MARK: Record<OpeningStep["state"], string> = { wait: "○", run: "", done: "✓", error: "!" };

/** Aba que ainda está abrindo: cada etapa com o estado e, a que roda, os segundos. */
export function OpeningView({ session, projectName, onRetry, onClose }: { session: Session; projectName?: string; onRetry: () => void; onClose: () => void }) {
  const now = useNow(1000);
  const o = session.opening;
  if (!o) return null;
  return (
    <div className="opening" role="status" aria-live="polite">
      <div className="opening-card">
        <p className="muted small">
          {[projectName, session.card?.key ?? session.work?.key].filter(Boolean).join(" · ")}
        </p>
        <h2>{o.error ? "Não deu para abrir a tarefa" : "Preparando a tarefa"}</h2>
        <ol className="opening-steps">
          {o.steps.map((s) => (
            <li key={s.key} data-state={s.state}>
              <span className="opening-mark" aria-hidden="true">
                {s.state === "run" ? <span className="prep-spinner" /> : MARK[s.state]}
              </span>
              <span className="opening-text">
                {s.label}
                {s.detail && <span className={s.state === "error" ? "opening-detail opening-error" : "opening-detail mono"}>{s.detail}</span>}
              </span>
              {s.state === "run" && s.at && <span className="muted small">{Math.max(0, Math.round((now - s.at) / 1000))} s</span>}
            </li>
          ))}
        </ol>
        {o.error ? (
          <>
            <p className="muted small">
              {o.steps.some((s) => s.key === "mepro" && s.state === "done")
                ? "Tentar de novo refaz o que faltou: a tarefa já criada no ME.PRO é reusada, não duplicada."
                : "Tentar de novo refaz as etapas que faltaram."}
            </p>
            <div className="opening-actions">
              <button type="button" className="btn btn-primary btn-small" onClick={onClose}>
                Fechar aba
              </button>
              <button type="button" className="btn btn-accent btn-small" onClick={onRetry}>
                Tentar de novo
              </button>
            </div>
          </>
        ) : (
          <p className="muted small">Você pode usar outras abas enquanto isso.</p>
        )}
      </div>
    </div>
  );
}
