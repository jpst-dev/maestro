import type { Session } from "../types";
import { latestLimits, limitNow, limitTip, resetLabel, usageLevel } from "../lib/attention";
import { GearIcon } from "./Icons";

const LIMITS = [
  { key: "fiveHour", label: "5 h", name: "Limite de 5 horas" },
  { key: "sevenDay", label: "Semana", name: "Limite semanal" },
] as const;

/** Os limites do plano que a statusLine já mandou, com o uso de agora. */
function usageLimits(sessions: Session[]) {
  const limits = latestLimits(sessions);
  if (!limits) return [];
  return LIMITS.flatMap((def) => {
    const l = limits[def.key];
    if (!l) return [];
    const { pct } = limitNow(l);
    return [{ def, pct, level: usageLevel(pct), reset: resetLabel(l.resetsAt), tip: limitTip(def.name, l, limits.receivedAt) }];
  });
}

/** Faixa de status de ponta a ponta, embaixo do app: Configurações, uso do plano
 *  (5 h e semana, com o reinício) e, à direita, quantas sessões estão trabalhando.
 *  O modelo da aba fica no cabeçalho da sessão, onde dá para trocar. */
export function StatusBar({ sessions, onSettings }: { sessions: Session[]; onSettings: () => void }) {
  const items = usageLimits(sessions);
  const working = sessions.filter((s) => s.status === "working").length;
  return (
    <footer className="statusbar">
      <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="above-start" onClick={onSettings}>
        <GearIcon />
      </button>
      {items.length > 0 && (
        <>
          <span className="statusbar-sep" aria-hidden="true" />
          <span className="statusbar-group" aria-label="Uso do plano">
            <span>Uso do plano</span>
            {items.map((it) => (
              <span key={it.def.key} className="statusbar-usage" data-level={it.level} data-tip={it.tip} data-tip-side="above-start" tabIndex={0} role="img" aria-label={it.tip}>
                <span>{it.def.label}</span>
                <span className="usage-bar" aria-hidden="true">
                  <span style={{ width: `${it.pct}%` }} />
                </span>
                <span className="usage-limit-value">{Math.round(it.pct)}%</span>
                {it.reset && <span className="statusbar-reset">· {it.reset}</span>}
              </span>
            ))}
          </span>
        </>
      )}
      <span className="spacer" />
      {working > 0 && (
        <span className="statusbar-item">
          <span className="statusbar-dot" aria-hidden="true" />
          {working} trabalhando
        </span>
      )}
    </footer>
  );
}
