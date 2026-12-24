import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { filterActivity, lastTimes, type Activity, type ActivityFilter, type Automation } from "../lib/automations";
import { pulse, type AutomationPause } from "../lib/automationPause";
import { EDITION } from "../lib/edition";
import { feedbackLimits } from "../lib/feedback";
import type { MeproFlow } from "../lib/mepro";
import { blankRule, groups, type Rule, type Trigger } from "../lib/rulePolicy";
import { scopeOf, type Agenda } from "../lib/useRoutineSchedule";
import { ActionMenu } from "./ActionMenu";
import { AutomationRow, InlineConfirm, useSaving } from "./AutomationRow";
import { CustomRuleRow, type CustomProps } from "./CustomRules";
import { AutomationIcon, BellIcon, CloseIcon, ForwardIcon, GrantIcon, HistoryIcon, PauseIcon, PlayIcon, PlusIcon, ReportIcon, TriggerIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
import { AgendaRow, BlockedAgenda } from "./RoutineSchedule";
import { RuleEditor } from "./RuleEditor";

export type AutomationsTab = "rules" | "reports" | "activity";
type Target = NonNullable<Activity["target"]>;
type Row = Activity & { location?: string };
export type AutomationsProps = {
  tab: AutomationsTab;
  onTab: (tab: AutomationsTab) => void;
  /** Barra lateral recolhida. */
  railOnly: boolean;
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

const TRIGGER: Record<Automation["id"], Trigger> = { comments: "comment", ci: "ci", qa: "qa", status: "taskFlow" };
const dayMonth = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Regra geral do app. Desligada e Perguntar valem na hora; Automática confirma o efeito antes. */
function GlobalRow({ rule, held, last, onLast, onSave, onCopy }: {
  rule: Automation; held: boolean; last?: number; onLast: () => void; onSave: AutomationsProps["onSave"]; onCopy?: () => void;
}) {
  const [asking, ask] = useState(false);
  const saving = useSaving();
  const save = async (mode: MeproFlow) => {
    if (await saving.run(() => onSave(rule, mode), "Não foi possível salvar o modo. Confira as configurações e tente novamente.")) ask(false);
  };
  return (
    <AutomationRow id={rule.id} icon={<TriggerIcon kind={TRIGGER[rule.id]} />} title={rule.title} detail={`${rule.detail} · ${rule.scope}`}
      scope={rule.shared && <span className="muted">{rule.shared}</span>} disabled={rule.disabled}
      last={last} onLast={onLast} modes={["off", "ask", "auto"]} mode={rule.mode} busy={saving.busy}
      onMode={(mode) => { saving.setError(""); if (mode === "auto") ask(true); else void save(mode); }}
      menu={[
        { icon: <HistoryIcon />, label: "Ver atividade", onClick: onLast },
        ...(onCopy ? [{ icon: <PlusIcon />, label: "Criar regra para um projeto", note: "Vale no lugar desta, só onde você escolher", onClick: onCopy }] : []),
      ]}>
      {asking ? (
        <InlineConfirm label={"Ligar no automático: " + rule.title} action="Ligar no automático" busy={saving.busy} error={saving.error}
          onYes={() => void save("auto")} onNo={() => { ask(false); saving.setError(""); }}>
          <p>{rule.impact}</p>
          <p>{rule.key === "feedbackMode"
            ? `Pendências atuais podem ser enviadas ao Claude e consumir tokens. ${feedbackLimits(EDITION.mepro)} Sessões pausadas continuam pausadas.`
            : "O Maestro poderá alterar o status no ME.PRO sem perguntar. Casos que exigem confirmação continuam manuais."}</p>
          {held && <p>As automações estão pausadas: nada roda até você retomar.</p>}
        </InlineConfirm>
      ) : saving.error ? <p role="alert">{saving.error}</p> : null}
    </AutomationRow>
  );
}

/** Uso automático do Claude no dia: um limite só, somando análises e redações. */
function Quota({ used }: { used: number }) {
  return (
    <span className="auto-quota" data-tip="Limite somado de análises e redações automáticas">
      Uso automático do Claude hoje {[0, 1, 2].map((n) => <i key={n} data-on={used > n || undefined} aria-hidden="true" />)} {used} de 3
    </span>
  );
}

function ActivityList({ rows, source, sourceName, onSource, onOpen }: {
  rows: Row[]; source: string | null; sourceName: string; onSource: (id: string | null) => void; onOpen: (target: Target) => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [limit, setLimit] = useState(50);
  const today = new Date().toDateString();
  const shown = filterActivity(rows, filter, source);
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
              {date.toDateString() !== today && <small>{dayMonth.format(date)}</small>}
            </time>
            <span className="auto-event-what">{title}{location && <small title={location}>{location}</small>}</span>
            <span data-tone={waiting ? "attention" : failed ? "danger" : undefined}>{state}</span>{target ? <ForwardIcon /> : <span />}
          </>;
          return target
            ? <button className="auto-event" key={i} type="button" onClick={() => onOpen(target)}>{content}</button>
            : <div key={i} className="auto-event">{content}</div>;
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

/** Automações: o que o app faz por você, os relatórios e o que já aconteceu. */
export function Automations({ tab, onTab, railOnly, hidden, custom, rules, agenda, pause, activity, reports, create, onCreate, onReport, onSave, onOpen, request = "MR" }: AutomationsProps) {
  const [editor, setEditor] = useState<Rule>();
  const [source, setSource] = useState<string | null>(null);
  const [visited, visit] = useState(tab === "reports");
  const returnTo = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLElement>(null);
  const book = custom?.controller.book;
  const own = book?.rules ?? [];
  const jobs = agenda?.jobs ?? [];
  const blocked = agenda?.blocked ?? [];
  const last = lastTimes(activity);

  const edit = (rule: Rule) => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditor(rule);
  };
  const closeEditor = () => {
    setEditor(undefined);
    requestAnimationFrame(() => (returnTo.current?.isConnected ? returnTo.current : page.current?.querySelector<HTMLElement>(".rule-new"))?.focus());
  };
  useEffect(() => {
    if (!create) return;
    onCreate?.();
    edit(blankRule());
  }, [create]);
  useEffect(() => { if (tab === "reports") visit(true); }, [tab]);

  const on = rules.filter((r) => r.mode !== "off" && !r.disabled).length + own.filter((r) => r.mode !== "off").length + jobs.filter((j) => !j.suspended).length;
  const spends = own.some((r) => r.mode === "auto" && r.action === "privateReview") || jobs.some((j) => j.plan.mode === "auto" && j.plan.writing);
  const state = pulse({ on, paused: pause.paused, resend: rules.some((r) => r.key === "feedbackMode" && r.mode === "auto") });
  const waiting = activity.filter((r) => r.waiting).length;
  const tabs: [AutomationsTab, string, number][] = [["rules", "Automações", on], ...(EDITION.mepro ? [["reports", "Relatórios", 0] as [AutomationsTab, string, number]] : []), ["activity", "Atividade", waiting]];
  const cur = tab === "reports" && !EDITION.mepro ? "rules" : tab;
  const seeActivity = (id: string) => { setSource(id); onTab("activity"); };
  const sourceName = rules.find((r) => r.id === source)?.title ?? jobs.filter((j) => j.id === source).map((j) => "Relatório Meus cards · " + scopeOf(j.plan))[0] ?? "Outra automação";

  // As setas andam entre as abas; Enter ou espaço abre.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
    all[(all.indexOf(e.target as HTMLElement) + step + all.length) % all.length]?.focus();
  };

  const customRow = (rule: Rule) => <CustomRuleRow key={rule.id} rule={rule} onEdit={edit} held={pause.held} {...custom!} />;
  const section = ([id, name, triggers]: (typeof groups)[number]) => {
    const rows = [
      ...rules.filter((r) => r.group === id).map((r) => (
        <GlobalRow key={r.id} rule={r} held={pause.held} last={last[r.id]} onLast={() => seeActivity(r.id)} onSave={onSave}
          onCopy={custom ? () => edit(blankRule(TRIGGER[r.id])) : undefined} />
      )),
      ...own.filter((r) => triggers.includes(r.trigger)).map(customRow),
      ...(id === "time" ? [
        ...blocked.map((item, i) => <BlockedAgenda key={item.id} item={item} index={i + 1} agenda={agenda!} />),
        ...jobs.map((job) => <AgendaRow key={job.id} job={job} agenda={agenda!} onLast={() => seeActivity(job.id)} />),
      ] : []),
    ];
    const seen = [...rules.filter((r) => r.group === id), ...(id === "time" ? jobs : [])].some((r) => last[r.id]);
    if (id === "card" && !EDITION.mepro && !rows.length) return null;
    return (
      <section key={id} aria-label={name}>
        <header className="auto-group"><h2 tabIndex={-1}>{id === "mr" ? `Nos meus ${EDITION.mepro ? "MRs" : request === "PR" ? "PRs" : "PRs e MRs"}` : name}</h2>{rows.length > 0 && seen && <span aria-hidden="true">Última vez</span>}</header>
        {id === "review" && custom?.schedule && <p className="auto-status" role="status">{custom.schedule}</p>}
        {id === "time" && agenda?.error && <p className="auto-status" role="alert">{agenda.error} <button type="button" className="link-btn" onClick={agenda.retry}>Conferir</button></p>}
        {rows.length ? rows : <p className="auto-empty">Nada por aqui ainda.</p>}
      </section>
    );
  };

  return (
    <section className="list-page automations" aria-label="Automações" ref={page} style={hidden ? { display: "none" } : undefined}>
      <PageHeader title="Automações" railOnly={railOnly} />
      <div className="task-tabs">
        <div role="tablist" aria-label="Abas de Automações" onKeyDown={onKey}>
          {tabs.map(([id, name, n]) => (
            <button key={id} type="button" role="tab" className="task-tab" aria-selected={cur === id} tabIndex={cur === id ? 0 : -1} onClick={() => { setSource(null); onTab(id); }}>
              <span>{name}</span>{n > 0 && <span className="task-tab-count">{n}</span>}
            </button>
          ))}
        </div>
        <div className="task-actions">
          {(custom || reports) && <ActionMenu label="Nova automação" tip="" buttonClass="btn btn-primary btn-small rule-new" items={[
            ...(custom ? [{ icon: <AutomationIcon />, label: "Montar uma regra", note: "Quando algo acontecer, faça isto", onClick: () => edit(blankRule()) }] : []),
            ...(EDITION.mepro ? [
              { icon: <ReportIcon />, label: "Agendar um relatório", note: reports ? "Meus cards, no dia e na hora que quiser" : "Conecte o ME.PRO nas Configurações", disabled: !reports, onClick: () => onReport("schedule") },
              { icon: <ReportIcon />, label: "Redigir um relatório", note: "O Claude escreve com as suas instruções", disabled: !reports, onClick: () => onReport("write") },
            ] : []),
            ...(custom ? [{ icon: <BellIcon />, label: "Criar um lembrete", note: "Em dias úteis, na hora marcada", onClick: () => edit(blankRule("weekday")) }] : []),
          ]}><PlusIcon />Nova automação</ActionMenu>}
        </div>
      </div>
      {cur === "rules" && (
        <div className="auto-scroll">
          <div className="auto-body" data-paused={pause.paused || undefined}>
            <div className="auto-pulse" data-paused={pause.held || undefined}>
              <span className="auto-dot" data-on={(!pause.held && on > 0) || undefined} aria-hidden="true" />
              <p role="status"><strong>{state.title}</strong> <span>{state.note}</span></p>
              <span className="spacer" />
              {pause.used !== null && (pause.used > 0 || spends) && <Quota used={pause.used} />}
              {pause.paused !== undefined && (
                <button type="button" className={`btn btn-small auto-pause ${pause.paused ? "btn-accent" : "btn-primary"}`} disabled={pause.busy} onClick={() => void pause.set(!pause.paused)}
                  data-tip={pause.paused ? undefined : "O que você pedir com um clique continua funcionando"}>
                  {pause.paused ? <PlayIcon /> : <PauseIcon />}{pause.paused ? "Retomar" : "Pausar tudo"}
                </button>
              )}
            </div>
            {pause.error && <p role="alert">{pause.error} <button type="button" className="link-btn" onClick={() => void pause.read()}>Conferir de novo</button></p>}
            {custom?.controller.error && <p role="alert">{custom.controller.error} <button type="button" className="link-btn" onClick={custom.controller.reload}>Recarregar</button></p>}
            {groups.map(section)}
            <p className="auto-note"><GrantIcon />Arquivar, limpar pastas e publicar uma revisão sempre pedem sua confirmação, em qualquer modo.</p>
          </div>
        </div>
      )}
      {EDITION.mepro && (visited || cur === "reports") && (
        <div className="auto-reports" style={cur === "reports" ? undefined : { display: "none" }}>
          {reports ?? <p className="auto-empty">Conecte o ME.PRO nas Configurações para consultar os relatórios.</p>}
        </div>
      )}
      {cur === "activity" && <div className="auto-scroll"><ActivityList rows={activity} source={source} sourceName={sourceName} onSource={setSource} onOpen={onOpen} /></div>}
      {editor && custom && <RuleEditor initial={editor} projects={custom.projects} profiles={custom.settings.agentProfiles} caps={custom.caps} onSave={custom.controller.saveDefinition} onClose={closeEditor} />}
    </section>
  );
}
