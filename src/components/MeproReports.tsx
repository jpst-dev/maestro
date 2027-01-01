import { ScheduleButton } from "./RoutineSchedule";
import type { Agenda } from "../lib/useRoutineSchedule";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { EDITION } from "../lib/edition";
import { ReportError, runFixedReport } from "../lib/reportApi";
import { buildTeamReport, reportKey, type FixedReport, type TeamSnapshot, type ReportResult } from "../lib/teamReport";
import { GrantIcon, RefreshIcon } from "./Icons";
import { clearReportFilters, codes, loadFilters, requestFor, saveFilters, type ReportDraft } from "../lib/reportFilters";
import { ReportFilters } from "./ReportFilters";
import { verifiedFacts } from "../lib/routines";
import { RoutineEditor } from "./RoutineEditor";
import { RoutineReport } from "./RoutineReport";

const reports = {
  sprint: ["Resumo da sprint", "Resumo da sprint"],
  attention: ["Impedimentos", "Impedimentos e itens sem atualização"],
  myHygiene: ["Meus cards", "Higiene dos meus cards"],
};
type Kind = keyof typeof reports;
type Grouping = "stage" | "assignee";
type Props = {
  agenda?:Agenda; startSchedule?:boolean; startRoutine?: boolean; startKind?: Kind; model?: string; effort?: string;
  onResult: (kind: Kind, state: "Concluído" | "Parcial" | "Falha") => void;
  meproUrl?: string;
  connected: boolean;
  previous?: ReportDraft;
  remember?: (s: ReportDraft) => void;
};
type Estimate = { id: string; reads: number; completed: number };
type Reading = { request: FixedReport; data: TeamSnapshot; result: ReportResult };

export function MeproReports({ agenda, startSchedule, startRoutine, startKind = "sprint", model = "", effort = "", onResult, meproUrl, connected, previous, remember }: Props) {
  const [pendingRoutine, setPendingRoutine] = useState(startRoutine);
  const [pendingSchedule,setPendingSchedule]=useState(startSchedule);
  const [kind, setKind] = useState<Kind>(startSchedule?"myHygiene":startKind);
  const [drafts, setDrafts] = useState<ReportDraft>(() => previous ?? { team:loadFilters(false), mine:loadFilters(true) });
  // Os filtros voltam ao reabrir a página, mesmo sem gerar.
  useEffect(() => { remember?.(drafts); }, [drafts]);
  const [reading, setReading] = useState<Reading | null>(null);
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filterVersion, resetFilters] = useState(0);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [failure, setFailure] = useState("");
  const active = useRef<ReturnType<typeof runFixedReport> | null>(null);
  const cache = useRef<Reading | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [editing]);
  useLayoutEffect(() => {
    // Gerar, Atualizar e Cancelar deixam a árvore ao trocar de estado.
    if (!first.current && (document.activeElement === document.body || document.activeElement?.closest("[hidden]"))) {
      (cancelButton.current ?? heading.current)?.focus();
    }
    first.current = false;
  }, [busy, editing, reading]);
  useEffect(() => {
    if (!EDITION.mepro) return;
    const stop = listen<Estimate>("mepro://report-estimate", ({ payload }) => {
      if (active.current?.id === payload.id) setEstimate(payload);
    });
    return () => {
      active.current?.cancel();
      active.current = null;
      void stop.then(off => off()).catch(() => {});
    };
  }, []);
  if (!EDITION.mepro) return null;
  const personal = kind === "myHygiene";
  const section = personal ? "mine" : "team";
  const scope = drafts[section];
  const names = reading && reading.request.kind !== "myHygiene" && reading.request.groupBy === "assignee";
  const draft = requestFor(kind, scope);
  const stop = () => {
    active.current?.cancel();
    active.current = null;
    setBusy(false);
  };
  const show = (request: FixedReport, data: TeamSnapshot) => {
    const result = buildTeamReport(data, request, Date.now());
    const next = { request, result, data };
    // A leitura nominal substitui a autorização anterior, mas não deve ficar no cache.
    cache.current = request.kind === "myHygiene" || request.groupBy === "stage" ? next : null;
    setReading(next);
    if (!result.sprintMisses.length && (request.kind === "myHygiene" || request.selection.sprint.kind === "selected")) {
      saveFilters(scope, personal);
    }
    setEditing(false);
    setFailure("");
    return result;
  };
  const reuse = (request: FixedReport) => {
    const last = cache.current;
    if (!last || reportKey(last.request) !== reportKey(request) || Date.now() - last.data.checkedAt >= 120_000) return false;
    show(request, last.data);
    return true;
  };
  const deny = () => {
    stop();
    cache.current = null;
    clearReportFilters();
    resetFilters(version => version + 1);
    const empty = { team:{ ...loadFilters(false), team:"", projects:"", sprints:{} }, mine:{ ...loadFilters(true), projects:"" } };
    setDrafts(empty);
    setReading(null);
    setEditing(true);
    setFailure(new ReportError("denied").message);
  };
  const run = async (request: FixedReport, refresh = false) => {
    if (active.current || !connected) return;
    if (!refresh && reuse(request)) return;
    if (refresh) cache.current = null;
    if (names && request.kind !== "myHygiene" && request.groupBy === "stage") setReading(null);
    setEstimate(null);
    setBusy(true);
    setFailure("");
    const call = runFixedReport(request);
    active.current = call;
    try {
      const data = await call.promise;
      if (active.current !== call) return;
      const result = show(request, data);
      onResult(request.kind, result.sprintMisses.length ? "Parcial" : "Concluído");
    } catch (error) {
      if (active.current !== call) return;
      onResult(request.kind, "Falha");
      const denied = error instanceof ReportError && error.code === "denied";
      if (denied) { active.current = null; deny(); return; }
      if (names && request.kind !== "myHygiene" && request.groupBy === "stage") setEditing(true);
      const text = error instanceof Error ? error.message : "Confira a seleção e tente novamente.";
      setFailure("Resultado incompleto. " + text);
    } finally {
      if (active.current === call) { active.current = null; setBusy(false); }
    }
  };
  const choose = (target: Kind) => {
    stop();
    setKind(target);
    setReading(null);
    setFailure("");
    setEditing(true);
    const request = requestFor(target, scope);
    if (target !== "myHygiene" && !personal && request && !editing && !failure) reuse(request);
  };
  const cancel = () => {
    stop();
    setFailure("");
    if (!reading) setEditing(true);
  };
  const changeGroup = (group: Grouping) => {
    const request = requestFor(kind, scope, group);
    if (request) void run(request);
  };
  const projects = codes(scope);
  const includeSprint = !personal && (kind === "sprint" || !scope.all);
  const source = [personal ? "Meus abertos" : scope.team, projects.join(", "), includeSprint
    ? [...new Set(projects.map(p => scope.sprints[p]))].join(", ") : !personal ? "Todas as sprints" : null].filter(Boolean).join(" · ");
  const receipt = reading?.data.routine;
  const facts = connected && !failure && reading && verifiedFacts(reading.result, personal, receipt?.facts);
  const inPreview = import.meta.env.DEV && typeof location !== "undefined" && location.pathname === "/dev/preview.html";
  return <section className="report-page" aria-label="Relatórios do ME.PRO" onKeyDown={e => {
    // Esc cancela a leitura em curso; parado, sai da página como nas outras.
    if (e.key === "Escape" && busy) { e.preventDefault(); e.stopPropagation(); cancel(); }
  }}>
    <div className="report-scroll" key={kind} ref={scroll}>
      <div className="segmented segmented-sm report-kinds" role="group" aria-label="Relatório">
        {(Object.keys(reports) as Kind[]).map(k => <button key={k} type="button" aria-pressed={k === kind}
          aria-label={reports[k][1]} onClick={() => { if (k !== kind) choose(k); }}>{reports[k][0]}</button>)}
      </div>
      <div className="report-workspace">
      <div className="report-controls">
      <div className="report-title">
        <div><h2 tabIndex={-1} ref={heading}>{reports[kind][1]}</h2>
          <p>{editing ? personal ? "Meus cards abertos, inclusive sem time ou sprint. Sem limite de data."
            : "Veja os cards abertos do time no ME.PRO."
            : source}</p>
        </div>
        {!editing && !busy && <div className="report-actions">
          {agenda && facts && receipt && reading && <ScheduleButton initial={pendingSchedule} opened={()=>setPendingSchedule(false)} agenda={agenda} scope={source} request={reading.request}
            model={model} effort={effort} revision={receipt.revision} reads={reading.data.readCount}/>}
          {facts && receipt && reading && <RoutineEditor key={JSON.stringify([receipt.revision, model, effort])}
            initial={pendingRoutine} opened={() => setPendingRoutine(false)}
            readCount={reading.data.readCount} facts={facts} result={reading.result} title={reports[kind][1]} revision={receipt.revision}
            scope={source + " · " + new Date(reading.data.checkedAt).toLocaleTimeString("pt-BR")}
            model={model} effort={effort} denied={deny} />}
          <button type="button" className="btn btn-ghost btn-small" onClick={() => { setEditing(true); setReading(null); setFailure(""); }}>Filtros</button>
          <button type="button" className="btn btn-primary btn-small" onClick={() => void run(reading?.request ?? draft!, true)}><RefreshIcon />Atualizar</button>
        </div>}
      </div>
      {pendingSchedule && editing && <p className="report-hint">Confira os filtros e gere o relatório para escolher os dias e o horário. Esta leitura não usa o Claude.</p>}
      {pendingSchedule && !editing && !busy && !facts && <p className="report-hint">Para agendar, é preciso conferir uma leitura completa com itens.</p>}
      {pendingRoutine && editing && <p className="report-hint">Gere o relatório para abrir o editor de redação. Esta consulta não usa o Claude.</p>}
      {pendingRoutine && !editing && !busy && !facts && <p className="report-hint">A redação precisa de uma leitura completa com itens. Confira os filtros e atualize.</p>}
      {failure && <div role="alert" className="report-notice">{failure}
        {reading && " Exibindo a última leitura completa. Atualize o relatório com sucesso para liberar a redação."}</div>}
      {!connected ? <p className="report-notice">Conecte o ME.PRO nas Configurações para gerar o relatório.</p> :
        <div hidden={!editing}><ReportFilters key={filterVersion} scope={scope} personal={personal} attention={kind === "attention"}
          busy={busy} retry={!!failure} ready={!!draft} denied={deny}
          change={next => setDrafts(current => ({ ...current, [section]: next }))}
          submit={() => { if (draft) void run(draft, !!failure); }} /></div>}
      {busy && <div className="report-submit" role="status">
        {!estimate ? "Conferindo o ME.PRO…" : estimate.completed >= estimate.reads ? "Conferindo os campos dos cards…" :
          (estimate.completed === 1 ? "1 leitura concluída" : estimate.completed + " leituras concluídas") +
            " · Pelo menos " + estimate.reads + " no total."}
        <button className="btn btn-ghost" type="button" ref={cancelButton} onClick={cancel}>Cancelar</button>
      </div>}
      </div>
      <div className="report-preview">
        <h3><GrantIcon />Resultado privado</h3>
        {editing && !busy && <p>As contagens aparecem aqui quando você gera o relatório.</p>}
      {!editing && reading && <RoutineReport key={reading.data.checkedAt + String(names)} result={reading.result}
        request={reading.request} meproUrl={meproUrl} onGroup={changeGroup} onAttention={() => choose("attention")} busy={busy} />}
      </div>
      </div>
    </div>
    <footer>{reading ? "Leitura às " + new Date(reading.data.checkedAt).toLocaleTimeString("pt-BR") : "Consulta manual"}
      <span>{inPreview ? "Dados fictícios" : "Piloto"} · Contagens locais · Somente leitura</span></footer>
  </section>;
}
