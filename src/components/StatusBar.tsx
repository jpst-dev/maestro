import type { Session } from "../types";
import { latestLimits, limitNow, limitTip, resetLabel, usageLevel } from "../lib/attention";
import { useEffect } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { GearIcon, UpdateIcon } from "./Icons";
import { CHECK_EVERY_MS, checkUpdate, installQuestion, installUpdate, updateLabel, useUpdate } from "../lib/update";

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
  const update = useUpdate();
  const label = updateLabel(update);
  // Procura em silêncio logo depois de abrir e a cada 6 h.
  useEffect(() => {
    const first = setTimeout(() => void checkUpdate(true), 5000);
    const every = setInterval(() => void checkUpdate(true), CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, []);
  const install = async () => {
    const info = update.kind === "available" || update.kind === "error" ? update.info : undefined;
    if (!info) return;
    const ok = await ask(installQuestion(info, working), { title: `Atualizar para ${info.version}`, kind: "info", okLabel: "Atualizar e reiniciar", cancelLabel: "Agora não" });
    if (ok) await installUpdate(info);
  };
  return (
    <footer className="statusbar">
      <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="above-start" onClick={onSettings}>
        <GearIcon />
      </button>
      {items.length > 0 && (
        <>
          <span className="statusbar-sep" aria-hidden="true" />
          <span className="statusbar-group" aria-label="Uso do plano">
            {items.map((it) => (
              <span key={it.def.key} className="statusbar-usage" data-level={it.level} data-tip={it.tip} data-tip-side="above-start" tabIndex={0} role="img" aria-label={it.tip}>
                <span>{it.def.label}</span>
                <span className="usage-bar" aria-hidden="true">
                  <span style={{ width: `${it.pct}%` }} />
                </span>
                <span className="usage-limit-value">{Math.round(it.pct)}%</span>
                {/* O reinício só importa quando o uso aperta; fora disso fica na dica. */}
                {it.reset && it.level !== "ok" && <span className="statusbar-reset">· {it.reset}</span>}
              </span>
            ))}
          </span>
        </>
      )}
      <span className="spacer" />
      {label && (
        <button
          type="button"
          className="statusbar-update"
          data-state={update.kind}
          disabled={update.kind === "installing"}
          data-tip={update.kind === "error" ? `${update.message}\nClique para tentar de novo.` : update.kind === "available" ? (update.info.notes ?? "Instala a versão nova e reinicia o app") : undefined}
          data-tip-side="above-end"
          onClick={() => void install()}
        >
          <UpdateIcon />
          {label}
        </button>
      )}
      {working > 0 && (
        <span className="statusbar-item">
          <span className="meter" aria-hidden="true"><i /><i /><i /></span>
          {working} trabalhando
        </span>
      )}
    </footer>
  );
}
