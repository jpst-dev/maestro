import { ask } from "@tauri-apps/plugin-dialog";
import type { Session } from "../types";
import { latestLimits, limitNow, limitTip, usageLevel } from "../lib/attention";
import { installQuestion, installUpdate, updateLabel, useUpdate } from "../lib/update";
import { useNow } from "../lib/useNow";
import { GearIcon, UpdateIcon } from "./Icons";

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
    return [{ def, pct, level: usageLevel(pct), tip: limitTip(def.name, l, limits.receivedAt) }];
  });
}

export function StatusBar({ sessions, onSettings, settingsOpen, beforeInstall }: { sessions: Session[]; onSettings: () => void; settingsOpen?: boolean; beforeInstall?: (install: () => void) => void }) {
  useNow(); // Os limites podem reiniciar sem outra leitura da sessão.
  const update = useUpdate();
  const label = updateLabel(update);
  const working = sessions.filter((s) => s.status === "working").length;
  const install = async () => {
    const info = update.kind === "available" || update.kind === "error" ? update.info : undefined;
    if (!info) return;
    const ok = await ask(installQuestion(info, working), { title: `Atualizar para ${info.version}`, kind: "info", okLabel: "Atualizar e reiniciar", cancelLabel: "Agora não" });
    if (ok) await installUpdate(info);
  };
  const updateTip = update.kind === "error" ? `${update.message}\nClique para tentar de novo.` : update.kind === "available" ? (update.info.notes ?? "Instala a versão nova e reinicia o app") : undefined;
  return (
    <footer className="statusbar" aria-label="Status do Maestro">
      <button type="button" className="icon-btn" aria-label="Configurações" aria-pressed={settingsOpen} data-tip="Configurações" data-tip-side="above-start"
        onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }} onClick={onSettings}>
        <GearIcon />
      </button>
      {usageLimits(sessions).map((it) => (
        <span key={it.def.key} className="statusbar-usage" data-level={it.level} data-tip={it.tip} data-tip-side="above-start" tabIndex={0} role="img" aria-label={it.tip}>
          <span>{it.def.label}</span>
          <span className="usage-bar" aria-hidden="true"><span style={{ width: `${it.pct}%` }} /></span>
          <span className="usage-limit-value">{Math.round(it.pct)}%</span>
        </span>
      ))}
      {label && (
        <button type="button" className="statusbar-update" data-state={update.kind} disabled={update.kind === "installing"}
          data-tip={updateTip} data-tip-side="above-start" onClick={() => beforeInstall ? beforeInstall(install) : void install()}>
          <UpdateIcon />
          {label}
        </button>
      )}
      <span className="statusbar-working">
        {working > 0 && <span className="meter" aria-hidden="true"><i /><i /><i /></span>}
        {working} trabalhando
      </span>
    </footer>
  );
}
