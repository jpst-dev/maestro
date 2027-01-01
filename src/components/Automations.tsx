import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { filterActivity, lastTimes, type Activity, type ActivityFilter, type Automation } from "../lib/automations";
import { pulse, type AutomationPause } from "../lib/automationPause";
import { EDITION } from "../lib/edition";
import { AutomationList, ruleEntries, TRIGGER, type Bucket, type Entry } from "./AutomationList";
import { AutomationDetail } from "./AutomationDetail";
import type { MeproFlow } from "../lib/mepro";
import { blankRule, type Rule, type Trigger } from "../lib/rulePolicy";
import type { Agenda } from "../lib/useRoutineSchedule";
import { CalendarDays, GitPullRequest } from "lucide-react";
import { fallbackMode, type CustomProps } from "./CustomRules";
import { BellIcon, CloseIcon, ForwardIcon, GrantIcon, PauseIcon, PlayIcon, PlusIcon, ReportIcon, TriggerIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
import { BlockedAgenda } from "./RoutineSchedule";
import { RuleEditor } from "./RuleEditor";

export type AutomationsTab = "rules" | "reports" | "activity";
type Target = NonNullable<Activity["target"]>;
type Row = Activity & { location?: string };
export type AutomationsProps = {
  requestedResult?: string;
  onResultShown?: () => void;
  tab: AutomationsTab;
  onTab: (tab: AutomationsTab) => void;
  /** Barra lateral recolhida. */
  railOnly: boolean;
  savingStatus?: ReactNode;
  /** Uma revisão aberta por cima. */
  hidden?: boolean;
  custom?: CustomProps;
  rules: Automation[];
  agenda?: Agenda;
  pause: AutomationPause;
  activity: Row[];
  /** "PR", "MR" ou os dois, como nas outras páginas. */
  request?: string;
  /** Relatórios do ME.PRO; sem conexão, vem vazio. Fica montado depois da primeira visita. */
  reports?: ReactNode;
  /** Pedido de fora da página para montar uma regra (Ctrl+K). */
  create?: boolean;
  onCreate?: () => void;
  onReport: (intent: "schedule" | "write") => void;
  onSave: (rule: Automation, mode: MeproFlow) => Promise<void>;
  onOpen: (target: Target) => void;
};

const dayMonth = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Uso automático do Claude no dia: um limite só, somando análises e redações. */
function Quota({ used }: { used: number }) {
  return (
    <span className="auto-quota" data-tip="Limite somado de análises e redações automáticas">
      Uso automático do Claude hoje {[0, 1, 2].map((n) => <i key={n} data-on={used > n || undefined} aria-hidden="true" />)} {used} de 3
    </span>
  );
}

const rowsForIcons: Partial<Record<string, Trigger>> = TRIGGER;

function ActivityList({ rows, source, sourceName, onSource, onOpen }: {
  rows: Row[]; source: string | null; sourceName: string; onSource: (id: string | null) => void; onOpen: (target: Target) => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [limit, setLimit] = useState(50);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const shown = filterActivity(rows, filter, source);
  const occurrences = new Map<string, number>();
  return (
    <div className="auto-body">
      <div className="auto-filters" role="group" aria-label="Filtrar a atividade">
        {([["all", "Tudo"], ["waiting", "Aguardando você"], ["failed", "Falhas"]] as [ActivityFilter, string][]).map(([id, name]) => (
          <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={filter === id} onClick={() => setFilter(id)}>{name} <span>{filterActivity(rows, id, source).length}</span></button>
        ))}
        {source && <button type="button" className="btn btn-quiet btn-small" aria-pressed="true" aria-label={`Tirar o filtro ${sourceName}`} onClick={() => onSource(null)}><span className="auto-source">{sourceName}</span><CloseIcon /></button>}
      </div>
      <div>
        {!shown.length && <p className="auto-empty">{rows.length ? "Nada com esse filtro." : "Nenhuma atividade para mostrar."}</p>}
        {shown.slice(0, limit).map(({ at, title, location, target, state, waiting, failed }, i) => {
          const date = new Date(at);
          const content = <>
            <time title={date.toLocaleString("pt-BR")}>
              {time.format(date)}
              {date.toDateString() !== today.toDateString() && <small>{dayMonth.format(date)}</small>}
            </time>
            <span className="auto-event-icon">{target && "review" in target ? <GitPullRequest size={16} /> : target && "session" in target ? <TriggerIcon kind={rowsForIcons[shown[i].source ?? ""] ?? "comment"} /> : <CalendarDays size={16} />}</span>
            <span className="auto-event-what">{title}{location && <small title={location}>{location}</small>}</span>
            <span data-tone={waiting ? "attention" : failed ? "danger" : "complete"}>{state}</span>{target ? <ForwardIcon /> : <span />}
          </>;
          const day = date.toDateString();
          const first = !i || day !== new Date(shown[i - 1].at).toDateString();
          const key = JSON.stringify([at, title, target, shown[i].source, state]);
          const occurrence = occurrences.get(key) ?? 0;
          occurrences.set(key, occurrence + 1);
          return <Fragment key={key + occurrence}>
            {first && <h3>{day === today.toDateString() ? "Hoje" : day === yesterday.toDateString() ? "Ontem" : date.toLocaleDateString("pt-BR")}</h3>}
            {target
            ? <button className="auto-event" type="button" onClick={() => onOpen(target)}>{content}</button>
            : <div className="auto-event">{content}</div>}
          </Fragment>;
        })}
        {shown.length > limit && <button type="button" className="btn btn-quiet btn-small auto-more" onClick={() => setLimit(limit + 50)}>Mostrar mais</button>}
      </div>
      <p className="auto-note">
        As entregas vêm do histórico das sessões. {EDITION.mepro
          ? "Revisões abertas e relatórios gerados só aparecem para a conexão atual, desde que o Maestro foi aberto."
          : "Só aparecem revisões abertas na conexão atual desde que o Maestro foi aberto."}
      </p>
    </div>
  );
}

/** A pending choice depends on its own mode and scope, never on an unrelated preference. */
export function decisionKey(entry: Entry, custom: CustomProps | undefined, held: boolean) {
  const book = custom?.controller.book;
  const fallback = custom && entry.kind === "own" && entry.exception ? fallbackMode(entry.value, custom.settings) : undefined;
  const scope = custom?.projects.map(({ id, name, path }) => [id, name, path]);
  return JSON.stringify([
    entry.key, entry.mode, fallback, entry.kind === "general" ? entry.value.disabled : undefined,
    book?.base, book?.userId, book?.version, scope, custom?.caps, custom?.settings.agentProfiles, held,
  ]);
}

export function Automations({ tab, onTab, railOnly, savingStatus, hidden, custom, rules, agenda, pause, activity, reports, create, onCreate, onReport, onSave, onOpen, request = "MR", requestedResult, onResultShown }: AutomationsProps) {
  const [editor, setEditor] = useState<{ rule: Rule; owner: string }>();
  const [selection, setSelection] = useState<{ key: string; bucket: Bucket; owner: string }>();
  const listScroll = useRef(0);
  const [source, setSource] = useState<string | null>(null);
  const [visited, visit] = useState(tab === "reports");
  const returnTo = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLElement>(null);
  const book = custom?.controller.book;
  const owner = JSON.stringify([book?.base, book?.userId]);
  const own = book?.rules ?? [];
  const jobs = agenda?.jobs ?? [];
  const blocked = agenda?.blocked ?? [];
  const last = lastTimes(activity);
  const cur = tab === "reports" && !EDITION.mepro ? "rules" : tab;
  const tabs: [AutomationsTab, string][] = [["rules", "Regras"]];
  if (EDITION.mepro) tabs.push(["reports", "Relatórios"]);
  tabs.push(["activity", "Atividade"]);
  const waiting = activity.filter(r => r.waiting).length;
  const spends = own.some(r => r.mode === "auto" && r.action === "privateReview") || jobs.some(j => j.plan.mode === "auto" && j.plan.writing);
  const state = pulse({ on: 0, paused: pause.paused, resend: rules.some(r => r.id !== "status" && r.mode === "auto") });
  const entries = ruleEntries(rules, own, jobs, custom?.projects ?? [], last, request);
  const current = selection?.owner === owner ? entries.find(e => e.key === selection.key) : undefined;
  const list = () => page.current?.querySelector<HTMLElement>(".auto-list");
  const tabTarget = useRef<AutomationsTab | null>(null);
  const editorReturn = useRef<{ saved?: Rule; previous: Rule[] } | null>(null);
  const open = (entry: Entry) => {
    if (!current) listScroll.current = list()?.scrollTop ?? 0;
    setSelection({ key: entry.key, bucket: entry.bucket, owner });
  };
  useLayoutEffect(() => {
    if (!current || hidden || cur !== "rules") return;
    page.current?.querySelector<HTMLElement>(".auto-back")?.focus();
    list()?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
  }, [current?.key]);
  const restore = useRef<typeof selection>(undefined);
  const back = () => {
    restore.current = selection;
    setSelection(undefined);
  };
  useLayoutEffect(() => {
    const origin = restore.current;
    restore.current = undefined;
    const host = list();
    if (!origin || !host || selection) return;
    host.scrollTop = listScroll.current;
    const item = document.getElementById("entry-" + origin.key);
    (item ?? document.getElementById("group-" + origin.bucket))?.focus();
  }, [selection]);
  useLayoutEffect(() => { if (selection && !current) back(); }, [selection, current?.key]);
  const edit = (rule: Rule) => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditor({ rule, owner });
  };
  const closeEditor = (saved?: Rule) => {
    editorReturn.current = { saved, previous: own };
    setEditor(undefined);
    if (saved) setSelection(undefined);
  };
  useLayoutEffect(() => {
    if (editor) return;
    const closed = editorReturn.current;
    editorReturn.current = null;
    if (tabTarget.current === cur) {
      tabTarget.current = null;
      page.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus();
      return;
    }
    if (!closed) return;
    const { saved, previous } = closed;
    const id = saved && (saved.id || own.find(r => !previous.some(old => old.id === r.id) && r.name === saved.name.trim())?.id);
    const savedEntry = id && document.getElementById("entry-own-" + id);
    const origin = returnTo.current;
    if (savedEntry) savedEntry.focus();
    else if (origin?.isConnected && origin.getClientRects().length) origin.focus();
    else page.current?.querySelector<HTMLElement>(".auto-back, .rule-new")?.focus();
  });
  const switchTab = (target: AutomationsTab) => {
    tabTarget.current = target;
    onTab(target);
  };
  useEffect(() => {
    if (!create) return;
    onCreate?.();
    edit(blankRule());
  }, [create]);
  useEffect(() => { if (tab === "reports") visit(true); }, [tab]);
  useEffect(() => { if (editor && editor.owner !== owner) closeEditor(); }, [owner]);
  useLayoutEffect(() => {
    if (!requestedResult || hidden || cur !== "rules") return;
    const entry = entries.find(e => e.kind === "report" && e.value.id === requestedResult);
    if (entry && entry !== current) {
      setSelection({ key: entry.key, bucket: "agenda", owner });
      return;
    }
    const details = document.getElementById("result-" + requestedResult);
    if (details instanceof HTMLDetailsElement && agenda?.outputs[requestedResult]) {
      details.open = true;
      details.querySelector("summary")?.focus();
    } else document.getElementById("group-agenda")?.focus();
    onResultShown?.();
  }, [requestedResult, current?.key, hidden, cur]);

  const seeActivity = (id: string) => {
    setSource(id);
    switchTab("activity");
  };
  const sourceName = rules.find(r => r.id === source)?.title ?? (jobs.some(j => j.id === source) ? "Relatório de Meus cards" : "Outra automação");
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
    all[(all.indexOf(e.target as HTMLElement) + step + all.length) % all.length]?.focus();
  };
  const toolbar = (leave?: (next: () => void) => void) => <>
    <div className="task-tabs">
      <div role="tablist" aria-label="Abas de Automações" onKeyDown={onKey}>
        {tabs.map(([id, name]) => (
          <button key={id} type="button" role="tab" className="task-tab" aria-selected={cur === id} tabIndex={cur === id ? 0 : -1}
            onClick={() => {
              const go = () => { setSource(null); setSelection(undefined); switchTab(id); };
              if (leave) leave(go); else go();
            }}>
            <span>{name}</span>{id === "activity" && waiting > 0 && <span className="task-tab-count" aria-label={waiting + " aguardando você"}>{waiting}</span>}
          </button>
        ))}
      </div>
      <div className="task-actions">
        <button type="button" className={`btn btn-small auto-pause ${pause.paused ? "btn-accent" : "btn-ghost"}`}
          onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
          disabled={pause.busy || pause.paused === undefined} onClick={() => void pause.set(!pause.paused)}
          data-tip={pause.paused ? undefined : "O que você pedir com um clique continua funcionando"}>
          {pause.paused ? <PlayIcon /> : <PauseIcon />}{pause.paused ? "Retomar" : "Pausar tudo"}
        </button>
        {custom && cur === "rules" && !leave && !(current?.kind === "own" && current.exception) && <button type="button" className="btn btn-accent btn-small rule-new"
          onClick={() => edit(blankRule())}><PlusIcon />Nova regra</button>}
      </div>
    </div>
    {pause.held && <div className="auto-pulse" role="status"><PauseIcon /><strong>{state.title}</strong> {state.note} Os cliques manuais continuam disponíveis.</div>}
    {pause.error && <p className="auto-status" role="alert">{pause.error} <button type="button" className="link-btn" onClick={() => void pause.read()}>Conferir de novo</button></p>}
  </>;

  const quota = pause.used !== null && (pause.used > 0 || spends) && <Quota used={pause.used} />;
  const agendaLinks = <>
    {blocked.map((item, i) => <BlockedAgenda key={item.id} item={item} index={i + 1} agenda={agenda!} />)}
    <div className="auto-links">
      {custom && <button className="link-btn" onClick={() => edit(blankRule("weekday"))}><BellIcon />Criar um lembrete</button>}
      {EDITION.mepro && <>
        <button className="link-btn" disabled={!reports} onClick={() => onReport("schedule")}><ReportIcon />Agendar um relatório</button>
        <button className="link-btn" disabled={!reports} onClick={() => onReport("write")}>Redigir um relatório</button>
        {!reports && <small>Conecte o ME.PRO nas Configurações.</small>}
      </>}
    </div>
  </>;

  return <section className="list-page automations" aria-label="Automações" ref={page} style={hidden ? { display: "none" } : undefined}>
    <PageHeader title="Automações" railOnly={railOnly}>{savingStatus}</PageHeader>
    <div className="workspace-frame">
      {toolbar()}
      {cur === "rules" && <>
        {custom?.controller.error && <p className="auto-status" role="alert">{custom.controller.error} <button type="button" className="link-btn" onClick={custom.controller.reload}>Recarregar</button></p>}
        {agenda?.error && <p className="auto-status" role="alert">{agenda.error} <button type="button" className="link-btn" onClick={agenda.retry}>Conferir</button></p>}
        <div className="auto-workspace" data-selected={!!current || undefined} onKeyDown={e => {
          if (current && e.key === "Escape" && !e.repeat && !e.defaultPrevented && !(e.target as Element).closest("select, input, textarea, .popover")) {
            e.preventDefault();
            back();
          }
        }}>
          <AutomationList entries={entries} current={current} select={open} agenda={agendaLinks} blocked={blocked.length}
            footer={<>
              {!current && quota}
              <p className="auto-note"><GrantIcon />Arquivar, limpar pastas e publicar uma revisão sempre pedem sua confirmação, em qualquer modo.</p>
            </>} />
          {current && <AutomationDetail key={decisionKey(current, custom, pause.held)}
            entry={current} quota={quota} custom={custom} agenda={agenda} held={pause.held} back={back} edit={edit}
            select={rule => { const target = entries.find(e => e.kind === "own" && e.value === rule); if (target) open(target); }}
            onLast={() => seeActivity(current.value.id)} onSave={onSave} />}
        </div>
      </>}
      {EDITION.mepro && (visited || cur === "reports") && <div className="auto-reports" style={cur === "reports" ? undefined : { display: "none" }}>
        {reports ?? <p className="auto-empty">Conecte o ME.PRO nas Configurações para consultar os relatórios.</p>}
      </div>}
      {cur === "activity" && <div className="auto-scroll"><ActivityList rows={activity} source={source} sourceName={sourceName} onSource={setSource} onOpen={onOpen} /></div>}
      {editor && editor.owner === owner && custom && <RuleEditor key={editor.rule.id || "new"} initial={editor.rule}
        toolbar={toolbar} held={pause.held} projects={custom.projects} profiles={custom.settings.agentProfiles}
        caps={custom.caps} onSave={custom.controller.saveDefinition} onClose={closeEditor} />}
    </div>
  </section>;
}
