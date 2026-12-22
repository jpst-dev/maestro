import { AgendaList } from "./RoutineSchedule";
import type { Agenda } from "../lib/useRoutineSchedule";
import { useEffect, useRef, useState } from "react";
import type { Activity, Automation } from "../lib/automations";
import { CustomRules, type CustomProps } from "./CustomRules";
import { feedbackLimits } from "../lib/feedback";
import { EDITION } from "../lib/edition";
import type { MeproFlow } from "../lib/mepro";
import { BackIcon, CardIcon, ForwardIcon, ReportIcon, ThreadIcon, BranchIcon } from "./Icons";

type Target = NonNullable<Activity["target"]>;
type Props = {
  custom?: CustomProps;
  rules: Automation[];
  reportsAvailable: boolean;
  agenda?: Agenda;
  activity: (Activity & { location?: string })[];
  onSave: (rule: Automation, mode: MeproFlow) => Promise<void>;
  onBack: () => void;
  onReports: () => void;
  onRoutine?: (schedule?:boolean) => void;
  onOpen: (target: Target) => void;
};
const icons = { comments: ThreadIcon, qa: CardIcon, status: BranchIcon };
const modes = { ask: "Perguntar", auto: "Automático", off: "Desligado" };
const dayMonth = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

export function Automations({ agenda, custom, rules, reportsAvailable, activity, onSave, onBack, onReports, onRoutine, onOpen }: Props) {
  const back = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [editing, edit] = useState<Automation["id"] | null>(null);
  const today = new Date().toDateString();
  const selected = rules.find(row => row.id === editing);
  useEffect(() => { back.current?.focus(); }, []);

  return <section className="automations" aria-label="Automações">
    <header>
      <button type="button" className="report-link" onClick={onBack} ref={back}><BackIcon />Voltar</button>
      <span className="muted">/</span><h1>Automações</h1>
    </header>
    <div className="auto-scroll">
      <div className="auto-body">
        {custom && <CustomRules key={custom.controller.book?.base + ":" + custom.controller.book?.userId} {...custom}
          onRoutine={EDITION.mepro && reportsAvailable ? onRoutine : undefined}/>}
        {agenda && <AgendaList agenda={agenda}/>}
        <div className="auto-heading"><h2 id="global-rules" tabIndex={-1}>Regras globais</h2><span>Todos os projetos</span></div>
        <div className="auto-list">
          {rules.map(row => {
            const Icon = icons[row.id];
            return <button key={row.id} type="button" className="auto-rule" onClick={() => edit(row.id)}
              disabled={!!row.disabled} aria-haspopup="dialog">
              <Icon />
              <span><strong>{row.title}</strong><small>{row.disabled ?? row.detail}</small></span>
              <span className="auto-mode" data-mode={row.disabled ? "off" : row.mode}>{row.disabled ? "Indisponível" : modes[row.mode]}</span>
              <ForwardIcon />
            </button>;
          })}
        </div>
        {EDITION.mepro && <button type="button" className="auto-rule auto-reports" onClick={onReports} disabled={!reportsAvailable}>
          <ReportIcon />
          <span><strong>Relatórios do ME.PRO</strong><small>{reportsAvailable
            ? "Sprint, impedimentos e meus cards · Redação opcional" : "Conecte o ME.PRO nas Configurações."}</small></span>
          <span>Consultar ou agendar</span><ForwardIcon />
        </button>}
        <div className="auto-heading"><h2>Atividade recente</h2>
          {activity.length > 5 && <button type="button" className="report-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Mostrar menos" : "Ver histórico"}
          </button>}
        </div>
        <p className="muted small">
          As entregas vêm do histórico das sessões. {EDITION.mepro
            ? "Revisões abertas e relatórios gerados só aparecem para a conexão atual, desde que o Maestro foi aberto."
            : "Só aparecem revisões abertas na conexão atual desde que o Maestro foi aberto."}
        </p>
        {!activity.length && <p className="muted">Nenhuma atividade para mostrar.</p>}
        {(expanded ? activity : activity.slice(0, 5)).map(({ at, title, location, target, state }, i) => {
          const date = new Date(at);
          const content = <>
            <time title={date.toLocaleString("pt-BR")}>
              {time.format(date)}
              {date.toDateString() !== today && <small>{dayMonth.format(date)}</small>}
            </time>
            <span>{title}{location && <small>{location}</small>}</span>
            <span>{state}</span>{target && <ForwardIcon />}
          </>;
          return target
            ? <button className="auto-event" key={i} type="button" onClick={() => onOpen(target)}>{content}</button>
            : <div key={i} className="auto-event">{content}</div>;
        })}
      </div>
    </div>
    {selected && <ModeDialog rule={selected} onSave={onSave} close={() => edit(null)} />}
  </section>;
}

function ModeDialog({ rule, onSave, close }: { rule: Automation; onSave: Props["onSave"]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState(rule.mode);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const feedback = rule.key === "feedbackMode";
  useEffect(() => { dialog.current?.showModal(); }, []);
  const save = async () => {
    if (saving || mode === rule.mode || rule.disabled) return;
    setSaving(true);
    try {
      await onSave(rule, mode);
      dialog.current?.close();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return <dialog ref={dialog} className="dialog auto-dialog" aria-labelledby="auto-title"
    onCancel={e => { if (saving) e.preventDefault(); }} onClose={close}>
    <h2 id="auto-title">{rule.title}</h2>
    <p><strong>{rule.scope}</strong>{feedback && " · Modo compartilhado"}</p>
    <p className="muted">{rule.impact}</p>
    <div className="segmented" role="group" aria-label="Modo">
      {(Object.keys(modes) as MeproFlow[]).map(value =>
        <button key={value} type="button" aria-pressed={mode === value} disabled={saving}
          onClick={() => setMode(value)}>{modes[value]}</button>)}
    </div>
    <p aria-live="polite">{rule.disabled ?? (feedback
      ? mode === "off" ? "O Maestro deixa de oferecer o envio desses avisos à sessão."
        : mode === "ask" ? "Você decide quando enviar cada pedido à sessão."
        : `Pendências atuais podem ser enviadas ao Claude e consumir tokens. ${feedbackLimits(EDITION.mepro)} Sessões pausadas continuam pausadas.`
      : mode === "off" ? "O Maestro deixa de propor ou aplicar essas mudanças de status."
        : mode === "ask" ? "Você confirma cada mudança de status antes do envio ao ME.PRO."
        : "O Maestro poderá alterar o status no ME.PRO sem perguntar. Casos que exigem confirmação continuam manuais.")}</p>
    {failed && <p role="alert">Não foi possível salvar o modo. Confira as configurações e tente novamente.</p>}
    <div className="dialog-actions">
      <button type="button" className="btn" disabled={saving} onClick={() => dialog.current?.close()}>Cancelar</button>
      <button type="button" className="btn btn-primary" disabled={!!rule.disabled || mode === rule.mode || saving} onClick={() => void save()}>
        {saving ? "Salvando…" : mode === "auto" ? "Ativar automático" : "Salvar"}
      </button>
    </div>
  </dialog>;
}
