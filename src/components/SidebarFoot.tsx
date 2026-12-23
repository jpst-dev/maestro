import { ask } from "@tauri-apps/plugin-dialog";
import type { Session } from "../types";
import { latestLimits, limitNow, limitTip, usageLevel } from "../lib/attention";
import { installQuestion, installUpdate, updateLabel, useUpdate } from "../lib/update";
import { GearIcon, UpdateIcon } from "./Icons";

const LIMITS = [
  { key: "fiveHour", label: "5 h", name: "Limite de 5 horas" },
  { key: "sevenDay", label: "Sem.", name: "Limite semanal" },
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

/** Pé da lateral: atualização pronta, uso do plano e Configurações. No trilho, só os ícones. */
export function SidebarFoot({ sessions, rail, onSettings }: { sessions: Session[]; rail?: boolean; onSettings: () => void }) {
  const update = useUpdate();
  const label = updateLabel(update);
  const install = async () => {
    const info = update.kind === "available" || update.kind === "error" ? update.info : undefined;
    if (!info) return;
    const working = sessions.filter((s) => s.status === "working").length;
    const ok = await ask(installQuestion(info, working), { title: `Atualizar para ${info.version}`, kind: "info", okLabel: "Atualizar e reiniciar", cancelLabel: "Agora não" });
    if (ok) await installUpdate(info);
  };
  const updateTip = update.kind === "error" ? `${update.message}\nClique para tentar de novo.` : update.kind === "available" ? (update.info.notes ?? "Instala a versão nova e reinicia o app") : undefined;
  return (
    <div className="sidebar-foot">
      {label && (
        <button type="button" className={rail ? "icon-btn sidebar-update" : "sidebar-update"} data-state={update.kind} disabled={update.kind === "installing"} aria-label={rail ? label : undefined}
          data-tip={rail ? [label, updateTip].filter(Boolean).join("\n") : updateTip} data-tip-side={rail ? "right" : "above-start"} onClick={() => void install()}>
          <UpdateIcon />
          {!rail && label}
        </button>
      )}
      <div className="sidebar-foot-row">
        {!rail && usageLimits(sessions).map((it) => (
          <span key={it.def.key} className="sidebar-usage" data-level={it.level} data-tip={it.tip} data-tip-side="above-start" tabIndex={0} role="img" aria-label={it.tip}>
            <span>{it.def.label}</span>
            <span className="usage-bar" aria-hidden="true"><span style={{ width: `${it.pct}%` }} /></span>
            <span className="usage-limit-value">{Math.round(it.pct)}%</span>
          </span>
        ))}
        <button type="button" className="icon-btn sidebar-settings" aria-label="Configurações" data-tip="Configurações" data-tip-side={rail ? "right" : "above-start"} onClick={onSettings}>
          <GearIcon />
        </button>
      </div>
    </div>
  );
}
