import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cardUrl } from "../lib/source";
import type { FixedReport, ReportItem, ReportResult } from "../lib/teamReport";
import { BackIcon, ForwardIcon, LinkIcon } from "./Icons";

type Props = {
  result: ReportResult;
  request: FixedReport;
  meproUrl?: string;
  onGroup: (group: "stage" | "assignee") => void;
  onAttention: () => void;
  busy?: boolean;
};

const count = (n: number, one: string, many: string) => n + " " + (n === 1 ? one : many);

function Item({ item, meproUrl }: { item: ReportItem; meproUrl?: string }) {
  const details = [item.group && "Agrupador", item.stage === "Sem classificação" ? item.status : item.stage,
    item.noTeam && "Sem time", item.noSprint && "Sem sprint",
    item.aged && count(item.days!, "dia", "dias") + " sem atualização"].filter(Boolean);
  return <div className="report-item">
    <div><button type="button" className="report-link mono" aria-label={"Abrir " + item.key + " no ME.PRO"}
      onClick={() => void openUrl(cardUrl(item.key, meproUrl))}>{item.key}<LinkIcon /></button>
      {item.blocked && <strong>Impedimento</strong>}</div>
    <span>{item.title}</span>
    <small title={[item.project, item.status, item.parent].filter(Boolean).join(" · ")}>{details.join(" · ")}</small>
  </div>;
}

export function RoutineReport({ result: r, request, meproUrl, onGroup, onAttention, busy }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const daily = request.kind === "sprint";
  const mine = request.kind === "myHygiene";
  const people = !mine && request.groupBy === "assignee";
  const group = r.groups.find(g => g.name === selected);
  const maximum = Math.max(1, ...r.groups.map(g => g.items.length));
  const warnings = (mine ? [[r.unknownTeam, "time"], [r.unknownSprint, "sprint"]] as const :
    [[r.unknownBlock, "impedimento"], [r.unknownDate, "última atualização"]] as const)
    .filter(([n]) => n).map(([n, field]) => field + " em " + count(n, "card", "cards"));
  const partial = warnings.length > 0 && !r.signals.length;
  const signals = mine
    ? [r.unknownTeam && !r.noTeam.length ? "Time não verificável" : r.noTeam.length + " sem time",
       r.unknownSprint && !r.noSprint.length ? "Sprint não verificável" : r.noSprint.length + " em andamento sem sprint"]
    : [r.unknownBlock && !r.blocked.length ? "Impedimento não verificável" : count(r.blocked.length, "impedimento", "impedimentos"),
       r.unknownDate && !r.aged.length ? "Data não verificável" : r.aged.length + " sem atualização há " +
         count(request.staleDays, "dia", "dias") + " ou mais"];
  const items = group?.items ?? r.signals;
  return <div className="report-result">
    {r.sprintMisses.length > 0 && <div className="report-sprint-warning" role="status">
      {r.sprintMisses.map(({ project, sprint }) => <div key={project}>
        Nenhum card de <b>{project}</b> na sprint “{sprint}”. Confira o nome nos filtros.
      </div>)}
    </div>}
    <div className="report-summary">
      {!daily && partial ? <div>Verificação parcial</div> : <div><b>{daily ? r.work.length : r.signals.length}</b>
        {daily ? r.work.length === 1 ? "item de trabalho" : "itens de trabalho" :
          r.signals.length === 1 ? "card sinalizado" : "cards sinalizados"}</div>}
      <span>{daily ? count(r.selected, "card na sprint", "cards na sprint") : signals.join(" · ")}</span>
    </div>
    <div className="report-columns">
      <div>
        {mine ? <h3>Por etapa</h3> : <div className="report-group">
          <button type="button" aria-pressed={!people} disabled={busy} onClick={() => people && onGroup("stage")}>Por etapa</button>
          <button type="button" aria-pressed={people} disabled={busy} aria-label="Agrupar por responsável"
            onClick={() => !people && onGroup("assignee")}>Por responsável</button>
        </div>}
        {r.groups.map(g => <button key={g.name} type="button" className="report-bar" aria-pressed={g === group}
          onClick={() => setSelected(g === group ? null : g.name)}>
          <span>{g.name}</span>
          {!people && <i><i style={{ width: (g.items.length * 100 / maximum) + "%" }} /></i>}
          <b>{g.items.length}</b>
        </button>)}
        {!r.groups.length && <p>{r.selected ? "Nenhum sinal confirmado." : "Nenhum card na seleção."}</p>}
      </div>
      <div className="report-list">
        {group ? <button className="report-link" type="button" onClick={() => setSelected(null)}><BackIcon />{group.name}</button> :
          <h3>{daily ? "Para a daily" : "Cards sinalizados"}</h3>}
        {items.map(item => <Item key={item.key} item={item} meproUrl={meproUrl} />)}
        {!items.length && <p>{warnings.length ? "Não foi possível conferir todos os critérios." : "Nenhum sinal na seleção."}</p>}
        {daily && !group && <button type="button" className="report-link" disabled={busy} onClick={onAttention}>Ver todos os sinais<ForwardIcon /></button>}
      </div>
    </div>
    {r.omittedSprints > 0 && <p className="report-caveat">
      Fora da seleção · {count(r.omittedSprints, "card sem sprint visível", "cards sem sprint visível")}. Total conferido no ME.PRO.
    </p>}
    {r.localProjectCounts && <p className="report-caveat">O ME.PRO confirmou o total geral. Os totais por projeto foram calculados localmente.</p>}
    {!!warnings.length && <p className="report-caveat">Não foi possível verificar {warnings.join(" e ")}.</p>}
    <details className="report-method">
      <summary>Como foi calculado · {count(r.total, "card consultado", "cards consultados")}</summary>
      <p>{mine ? "Meus abertos nos projetos selecionados, sem limite de data." :
        "Abertos do time. Pais com filhos na seleção agrupam o trabalho e mantêm seus próprios sinais."}</p>
      <p>{request.types.mode === "include" ? "Somente" : "Excluindo"} {request.types.values.join(", ") || "nenhum tipo"}.</p>
      {Object.entries(r.projects).map(([code, p]) => <p key={code}><b>{code}</b> · {p.total} na consulta
        {!mine && <> · {p.selected} na seleção · {count(p.work, "item de trabalho", "itens de trabalho")}</>}</p>)}
      {!mine && <p>{signals.join(" · ")}. Tempo sem atualização não indica bloqueio.</p>}
      <p>Um card com dois sinais aparece uma vez. Campos indisponíveis ficam fora da contagem do critério.</p>
    </details>
  </div>;
}
