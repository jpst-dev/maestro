import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CornerDownRight, Layers, Play } from "lucide-react";
import { actions, blankRule, replacesGlobal, resolveEffect, triggers, whereText, type Rule } from "../lib/rulePolicy";
import { feedbackLimits } from "../lib/feedback";
import { EDITION } from "../lib/edition";
import type { MeproFlow } from "../lib/mepro";
import type { Automation } from "../lib/automations";
import type { Agenda } from "../lib/useRoutineSchedule";
import { BackIcon, HistoryIcon, PlusIcon } from "./Icons";
import { CustomRuleRow, type CustomProps } from "./CustomRules";
import { AutomationRow, InlineConfirm, MODES, useSaving } from "./AutomationRow";
import { AgendaRow } from "./RoutineSchedule";
import { examples } from "./RuleEditor";
import { Meaning, Recent, TRIGGER, type Entry } from "./AutomationList";

type Props = {
  entry: Entry; quota?: ReactNode; custom?: CustomProps; agenda?: Agenda; held: boolean;
  back: () => void; edit: (rule: Rule) => void; select: (rule: Rule) => void;
  onLast: () => void; onSave: (rule: Automation, mode: MeproFlow) => Promise<void>;
};

function GlobalMode({ rule, held, onSave, onPrepare }: Pick<Props, "held" | "onSave"> & { rule: Automation; onPrepare: () => void }) {
  const [pending, ask] = useState<MeproFlow>();
  const saving = useSaving();
  const save = async (mode: MeproFlow) => {
    if (await saving.run(() => onSave(rule, mode), "Não foi possível salvar o modo.")) ask(undefined);
  };
  const proposed = pending ?? rule.mode;
  const status = rule.id === "status";
  const detail = proposed === "off" ? (pending ? "O padrão ficará desligado. As exceções ativas continuarão valendo." : "O padrão está desligado. As exceções ativas continuam valendo.")
    : proposed === "auto" ? rule.impact
    : status ? "Confira o card e o destino antes de autorizar a mudança de etapa."
    : "Em Precisa de você, confira o pedido e a sessão antes de enviar ao Claude.";
  return <AutomationRow pending={pending} onCancel={() => ask(undefined)} id={rule.id} title={rule.title}
    detail={detail} disabled={rule.disabled} modes={["off", "ask", "auto"]} mode={rule.mode}
    busy={saving.busy} onMode={mode => { onPrepare(); saving.setError(""); ask(mode); }} menu={[]}>
    {pending ? <InlineConfirm label={"Alterar modo de " + rule.title} action={pending === "auto" ? "Ativar modo automático" : "Aplicar mudança"}
      busy={saving.busy} error={saving.error} onYes={() => void save(pending)} onNo={() => { ask(undefined); saving.setError(""); }}>
      <strong>{rule.title} · {MODES[rule.mode]} → {MODES[pending]}</strong>
      <p>Todos os projetos. {detail}</p>
      <p>As exceções mantêm seu modo. Os demais assuntos não mudam.</p>
      {pending === "auto" && <p>{status
        ? "O Maestro poderá alterar o status no ME.PRO sem perguntar. Casos que exigem confirmação continuam manuais."
        : `Pendências atuais podem ser enviadas ao Claude e consumir tokens. ${feedbackLimits(EDITION.mepro)} Sessões pausadas continuam pausadas.`}</p>}
      {held && <p>As automações estão pausadas. Nada roda até você retomar.</p>}
    </InlineConfirm> : saving.error && <p role="alert">{saving.error}</p>}
  </AutomationRow>;
}

/** Test only the local policy, with fictitious events and no remote identity. */
function Sample({ entry, custom, held }: Pick<Props,"entry" | "held"> & { custom: CustomProps }) {
  const [index, choose] = useState(0);
  const sample = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    sample.current?.querySelector("select")?.focus({ preventScroll: true });
    sample.current?.scrollIntoView({ block: "nearest" });
  }, []);
  if (entry.kind === "report") return null;
  const rule = entry.kind === "general" ? entry.exceptions[0] ?? blankRule(TRIGGER[entry.value.id]) : entry.value;
  const events = examples(rule, custom.projects);
  const event = events[index];
  const trigger = event.trigger;
  const mode = trigger === "taskFlow" ? custom.settings.meproFlow : custom.settings.feedbackModes[
    trigger === "ci" || trigger === "conflict" || trigger === "qa" ? trigger : "comments"];
  const result = resolveEffect(event, (custom.controller.book?.rules ?? []).map(r => ({ ...r, remoteIds: [] })), mode === "ask" ? "button" : mode);
  const project = custom.projects.find(p => p.id === event.projectId);
  const blocked = !custom.controller.book || !project || result.kind === "check";
  const match = !blocked && !held && result.kind === "ask" ? result.rule : undefined;
  return <div className="auto-example" ref={sample}>
    <label>Cenário fictício
      <select value={index} onChange={e => choose(Number(e.target.value))}>
        {events.map((x,i) => <option key={x.key} value={i}>{x.key} · {project?.name ?? "Projeto indisponível"} · {x.branch}{EDITION.mepro && x.pdd ? " · " + x.pdd : ""}</option>)}
      </select>
    </label>
    <div role="status">
      <h3>{held ? "Pausa geral ativa" : blocked ? "Conferir o alcance" : match ? "Exceção · " + match.name : "Padrão · " + MODES[mode === "button" ? "ask" : mode]}</h3>
      {entry.kind === "own" && !held && !blocked && match?.id !== rule.id && <p>{rule.mode === "off" ? "Regra desligada." : "O exemplo não atende a esta regra."}</p>}
      <p>{held ? "Nenhuma automação será executada durante a pausa." : blocked ? "Não foi possível determinar o alcance."
        : match ? actions[match.action] + ". Confira a decisão antes de prosseguir."
        : mode === "off" ? "O padrão não age neste evento."
        : mode === "auto" ? "O padrão automático se aplica se as demais condições forem atendidas." : "Você decide antes de prosseguir."}</p>
      {match?.instructions && <p>“{match.instructions}”</p>}
      <small>Configuração salva · Sem consulta, envio, histórico ou tokens.</small>
    </div>
  </div>;
}

export function AutomationDetail({ entry, quota, back, edit, select, custom, agenda, held, onLast, onSave }: Props) {
  const [testing, test] = useState(false);
  const { name, icon: Icon, mode, at } = entry;
  const own = entry.kind === "own" ? entry.value : undefined;
  const exception = own && replacesGlobal(own.trigger);
  const tester = <button className={"btn btn-small " + (exception ? "btn-quiet" : "btn-ghost")} aria-expanded={testing}
    onClick={() => test(!testing)}><Play size={14} />{testing ? "Fechar teste" : "Testar com exemplo"}</button>;
  const context = [entry.scope, entry.condition].filter(Boolean).join(" · ");
  return <section className="auto-pane" aria-label={name} onKeyDown={e => {
    if (testing && e.key === "Escape" && !e.defaultPrevented && !e.repeat) {
      e.preventDefault();
      test(false);
      e.currentTarget.querySelector<HTMLElement>('button[aria-expanded="true"]')?.focus();
    }
  }}>
    {!exception && <div className="auto-pane-bar">
      <button type="button" className="btn btn-small btn-quiet auto-back" onClick={back}><BackIcon />Lista</button>
      <Meaning mode={mode} />
    </div>}
    <div className="auto-content" data-exception={exception || undefined}>
      {exception ? <div className="auto-exception-title">
        <button type="button" className="btn btn-small btn-ghost auto-back" aria-label="Lista" data-tip="Lista" onClick={back}><BackIcon /></button>
        <h2 tabIndex={-1}>{name}</h2>
        <Meaning mode={mode} />
      </div> : <h2 tabIndex={-1}><Icon />{name}</h2>}
      {exception ? <dl className="auto-pairs">
        <div><dt>Quando</dt><dd>{triggers[own.trigger][0]}</dd></div>
        <div><dt>Onde</dt><dd>{context}</dd></div>
        <div><dt>Ação</dt><dd>{entry.action}{own.instructions && <p>{own.instructions}</p>}</dd></div>
      </dl> : <>
        <p>{entry.kind === "general" ? entry.value.title : own ? triggers[own.trigger][0] : entry.action}</p>
        <div className="auto-context"><Layers />{context}
          {entry.kind !== "own" && <button className="link-btn" onClick={onLast}><HistoryIcon />{at ? <Recent at={at} /> : "Ver atividade"}</button>}
        </div>
      </>}
      {entry.kind === "general" && <>
        <div className="auto-block"><h3>Modo padrão</h3>
          <GlobalMode rule={entry.value} held={held} onSave={onSave} onPrepare={() => test(false)} />
        </div>
        <div className="auto-block"><h3>Exceções por projeto</h3>
          {entry.exceptions.map(r => <button className="auto-exception" key={r.id} onClick={() => select(r)}>
            <CornerDownRight /><span><b>{r.name}</b><small>{[...r.projectIds.map(id => custom?.projects.find(p => p.id === id)?.name ?? "Projeto indisponível"), whereText(r.where)].filter(Boolean).join(" · ")}</small></span>
            <Meaning mode={r.mode} /><ChevronRight />
          </button>)}
          {!entry.exceptions.length && <p>{custom && !custom.controller.book ? "Confira a conexão para consultar as exceções." : "Todos os projetos seguem o padrão."}</p>}
        </div>
        {custom && <div className="auto-block auto-tools">
          {tester}<button className="link-btn" onClick={() => edit(blankRule(TRIGGER[entry.value.id]))}><PlusIcon />Criar exceção</button>
        </div>}
      </>}
      {own && custom && <div className={exception ? undefined : "auto-block"}>
        {!exception && <h3>Modo da regra</h3>}
        <CustomRuleRow {...custom} rule={own} held={held} onEdit={edit} onPrepare={() => test(false)} tools={exception ? tester : undefined} />
        {own.action === "privateReview" && custom.schedule && <p role="status">{custom.schedule}</p>}
      </div>}
      {entry.kind === "report" && agenda && <div className="auto-block"><h3>Agendamento</h3>
        <AgendaRow job={entry.value} agenda={agenda} onLast={onLast} /></div>}
      {quota}
      {testing && custom && <Sample entry={entry} custom={custom} held={held} />}
    </div>
  </section>;
}
