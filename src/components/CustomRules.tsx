import { nextLabel, weekdays } from "../lib/routineSchedule";
import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import type { Settings } from "../lib/storage";
import type { RuleController } from "../lib/automationApi";
import { actions, activationIssue, blankRule, duplicateRule, fields, overlaps, triggers, type Field, type Rule, type RuleCaps } from "../lib/rulePolicy";
import { EFFORTS } from "../lib/model";
import { reviewProfile } from "../lib/reviewSchedule";
import { RuleEditor } from "./RuleEditor";
import { AutomationIcon, CopyIcon, EditIcon, ForwardIcon, PlusIcon, ReportIcon, TrashIcon } from "./Icons";

export type CustomProps = { schedule?:string; projects:Project[]; settings:Settings; controller:RuleController; caps:RuleCaps };
type Pending = { rule:Rule; op:"delete"|"activate"|"pause" };
const verb = { activate:"Ativar", pause:"Desligar", delete:"Excluir" };

function Confirmation({ pending:{rule,op}, settings, projects, controller, caps, close }:CustomProps & {pending:Pending;close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [error,fail]=useState("");
  const [busy,setBusy]=useState(false);
  useEffect(()=>{ref.current?.showModal();},[]);
  const base=rule.trigger==="base";
  const [baseAuto,setBaseAuto]=useState(false);
  const automatic=rule.action==="privateReview";
  const profile=reviewProfile(settings);
  const apply=async()=>{
    setBusy(true);
    try {
      if (op==="activate" && base && baseAuto) {
        await controller.mutate({op:"activateBaseAuto",id:rule.id});
      } else if (op==="activate" && automatic) {
        if (!profile) throw "Confira o perfil Revisar em Configurações.";
        await controller.mutate({op:"activateAuto",id:rule.id,profile});
      } else await controller.mutate({op,id:rule.id});
      close();
    } catch(e) {
      fail(typeof e==="string"?e:"Não foi possível confirmar. Recarregue as regras.");
      setBusy(false);
    }
  };
  const mode=rule.trigger==="taskFlow"?settings.meproFlow:settings.feedbackMode;
  const merged=rule.trigger==="merged";
  const review=rule.trigger==="reviewRequested" || rule.trigger==="newRevision";
  return <dialog ref={ref} className={"dialog auto-dialog"+(automatic?" review-consent":"")} aria-labelledby="rule-confirm-title" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <h2 id="rule-confirm-title">{verb[op]} “{rule.name}”?</h2>
    <p>{rule.projectIds.map(id=>projects.find(p=>p.id===id)?.name ?? "Projeto removido").join(", ")} · {triggers[rule.trigger][0]}</p>
    <p>{Object.entries(rule.where).map(([key,value])=>fields[key as Field]+" = "+value).join(" e ") || "Sem condições adicionais"}</p>
    {op==="delete" ? <p>Remove esta regra local. O histórico das sessões será preservado.</p>
      : base ? op==="activate" ? <>
        <label>Modo de execução
          <select aria-label="Modo de execução" disabled={busy} value={baseAuto?"auto":"ask"} onChange={e=>setBaseAuto(e.target.value==="auto")}>
            <option value="ask">Perguntar</option><option value="auto">Automático</option>
          </select>
        </label>
        <p>O GitLab confirma a conta e as pastas do mesmo projeto remoto. Vale o destino do seu MR aberto ou a base explícita da tarefa sem MR.</p>
        <p>{baseAuto ? "Com o app aberto, confere a cada 5 minutos. Avisa em Tarefas e em Precisa de você quando a base mudar ou surgir conflito. Um commit seu não repete o aviso." : "Ao abrir o Resumo, sugere atualizar a branch se houver atraso ou conflito."}</p>
        <p>A decisão fica nos Detalhes. Sem modelo, comandos ou push por esta regra. O tratamento de conflitos já configurado continua valendo.</p>
      </> : <p>Remove os avisos desta regra. O tratamento de conflitos já configurado continua valendo.</p>
      : rule.trigger==="weekday" ? <p>{op==="activate" ? "Lembrar no Precisa de você em dias úteis às "+rule.localTime+" · "+rule.zone+". O app precisa estar aberto. O GitLab confirma os projetos. Sem modelo ou envio à sessão." : "Remove o lembrete e interrompe novos avisos."}</p>
      : op==="activate" && automatic ? <>
        <div className="review-limit">
          <strong>Até 3 usos automáticos de modelo por dia</strong>
          <small>Limite compartilhado com redações, projetos e contas nesta edição. Cada início pode consumir tokens. O excedente fica para revisão manual.</small>
        </div>
        <p>Com o Maestro aberto, o GitLab será consultado a cada 5 minutos. {rule.trigger==="newRevision"
          ? "Só novas versões de MRs já analisados entram na regra. Se o GitLab retirar sua aprovação após um push, confira o MR manualmente."
          : "Só novos pedidos entram na regra."} Pedidos existentes ao ativar ou reabrir o app ficam de fora.</p>
        <p>O Claude recebe os trechos do diff e as instruções.{caps.me && (rule.trigger==="newRevision"
          ? " A descrição do ME.PRO exige autorização do projeto e vínculo confirmado na revisão desde a abertura do Maestro."
          : " Pedidos novos são analisados sem a descrição do ME.PRO.")} Os resultados ficam na revisão privada. Nada é publicado.</p>
        <details><summary>Perfil Revisar · {profile?.model || "Modelo padrão"} · {EFFORTS.find(e=>e.level===profile?.effort)?.label || "Esforço padrão"}</summary>
          <p>{profile?.instructions || "Sem instruções de perfil."}</p>
          {rule.instructions && <p>{rule.instructions}</p>}
        </details>
      </> : op==="activate" ? <>
        <p>O GitLab vai conferir a conta e os repositórios. A regra vale também para pastas do mesmo projeto remoto.</p>
        {(rule.trigger==="qa" || rule.trigger==="taskFlow") &&
          <p>Para reconhecer outras pastas antes de carregar o MR, o Maestro compara localmente as origens Git dos projetos cadastrados.</p>}
        <p>{review ? "Enquanto o Maestro estiver aberto, consultar os pedidos a cada 5 minutos. Analisar só com seu clique." :
          merged ? "Mostra uma sugestão no cartão do MR mergeado. Arquivar e limpar continua exigindo sua confirmação." :
          "Para ocorrências compatíveis, inclusive pendências atuais, esta regra substitui o modo global. Nenhuma ação será enviada sem seu clique."}</p>
        <p><strong>Perguntar · {actions[rule.action]}</strong></p>
        {rule.instructions && <p>{rule.instructions}</p>}
      </> : <p>{automatic ? "Interrompe novas análises e pede o cancelamento da atual. Tokens já consumidos continuam contando." : review ? "Interrompe a consulta desta regra. A consulta pela página Tarefas continua disponível."
        : merged ? "Remove a sugestão do cartão. A ação de arquivar continua disponível." : "Volta a valer o modo global " + (mode==="off"?"Desligado.":mode==="auto" ?
          rule.trigger==="taskFlow"?"Automático. Cards podem mudar de status sem confirmação.":"Automático. Pendências podem ir ao Claude e gerar push." : "Perguntar.")}</p>}
    {op==="pause" && !base && !review && rule.trigger!=="weekday" && rule.trigger!=="taskFlow" && caps.me &&
      <p>O coordenador do PDD não recebe de novo os eventos já filtrados por esta regra.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="dialog-actions">
      <button className="btn" disabled={busy} onClick={close}>Cancelar</button>
      <button className="btn btn-primary" disabled={busy} onClick={()=>void apply()}>{busy?"Aguarde…":verb[op]}</button>
    </div>
  </dialog>;
}

function CreationChoice({rule,routine,schedule,close}:{schedule:()=>void;rule:()=>void; routine:()=>void; close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal();},[]);
  return <dialog ref={ref} className="dialog auto-dialog" aria-labelledby="new-automation"
    onCancel={e=>{e.preventDefault();close();}}>
    <h2 id="new-automation">Nova automação</h2>
    <div className="auto-list">
      <button className="auto-rule" aria-label="Montar uma regra" onClick={rule}>
        <AutomationIcon /><span><strong>Montar uma regra</strong><small>Escolha um evento, condições e uma ação por projeto.</small></span><ForwardIcon />
      </button>
      <button className="auto-rule" aria-label="Agendar relatório" onClick={schedule}>
        <ReportIcon /><span><strong>Agendar relatório</strong><small>Escolha quando consultar meus cards. Redação opcional.</small></span><ForwardIcon />
      </button>
      <button className="auto-rule" aria-label="Descrever uma rotina" onClick={routine}>
        <ReportIcon /><span><strong>Descrever uma rotina</strong><small>Gere um relatório do ME.PRO e personalize a redação. Sob demanda.</small></span><ForwardIcon />
      </button>
    </div>
    <div className="dialog-actions"><button className="btn btn-ghost" onClick={close}>Cancelar</button></div>
  </dialog>;
}

export function CustomRules(props:CustomProps & {onRoutine?:(schedule?:boolean)=>void}) {
  const [choosing,choose]=useState(false);
  const {controller,projects,settings,caps}=props;
  const {book}=controller;
  const [editor,edit]=useState<Rule>();
  const [pending,confirm]=useState<Pending>();
  const [warning,warn]=useState("");
  const last=useRef<HTMLElement|null>(null);
  const remember=()=>{ last.current=document.activeElement instanceof HTMLElement ? document.activeElement:null; warn(""); };
  const close=()=>{
    choose(false);edit(undefined);confirm(undefined);
    requestAnimationFrame(()=> (last.current?.isConnected ? last.current : document.querySelector<HTMLElement>(".rule-new"))?.focus());
  };
  const change=(rule:Rule,op:Pending["op"])=>{
    remember();
    if (op==="activate") {
      const reason=activationIssue(rule,caps);
      const conflict=book?.rules.find(other=>other.mode!=="off" && overlaps(rule,other));
      if (reason || conflict) { warn(reason ?? "O alcance se sobrepõe à regra “"+conflict!.name+"”. Altere as condições ou desligue uma delas.");return; }
    }
    confirm({rule,op});
  };
  return <>
    <div className="auto-heading"><h2>Minhas regras</h2>
      <button type="button" className="btn btn-accent btn-small rule-new" onClick={()=>{remember();if(props.onRoutine)choose(true);else edit(blankRule());}}><PlusIcon />Nova automação</button>
    </div>
    {controller.error && <p role="alert">{controller.error} <button className="report-link" onClick={controller.reload}>Recarregar</button></p>}
    {props.schedule && <p className="review-schedule" role="status">{props.schedule}</p>}
    {warning && <p role="alert">{warning}</p>}
    {!book?.rules.length && !controller.error && <p className="muted">Monte uma regra por projeto e teste com exemplos antes de ativar.</p>}
    {book?.rules.map(rule=>{
      const active=rule.mode!=="off";
      const summary=rule.projectIds.map(id=>projects.find(p=>p.id===id)?.name ?? "Projeto removido").join(", ");
      return <div key={rule.id} className="custom-rule">
        <div><strong>{rule.name}</strong><small>{summary} · {triggers[rule.trigger][0]} · {rule.trigger==="weekday"?nextLabel(weekdays,rule.localTime,rule.zone??""):rule.trigger==="base" && rule.mode==="ask"?"Sugerir nos Detalhes":actions[rule.action]}</small></div>
        <span className="auto-mode" data-mode={rule.mode}>{rule.mode==="auto"?"Automático":active?"Perguntar":"Desligado"}</span>
        <div className="rule-tools">
          <button className="icon-btn" data-tip="Duplicar desligada" aria-label={"Duplicar "+rule.name} onClick={()=>{remember();edit(duplicateRule(rule));}}><CopyIcon /></button>
          {!active && <>
            <button className="icon-btn" aria-label={"Editar "+rule.name} onClick={()=>{remember();edit(rule);}}><EditIcon /></button>
            <button className="icon-btn" aria-label={"Excluir "+rule.name} onClick={()=>change(rule,"delete")}><TrashIcon /></button>
          </>}
          <button className="btn btn-primary btn-small" onClick={()=>change(rule,active?"pause":"activate")}>{active?"Desligar":"Ativar"}</button>
        </div>
      </div>;
    })}
    {choosing && props.onRoutine && <CreationChoice rule={()=>{choose(false);edit(blankRule());}}
      schedule={()=>{choose(false);props.onRoutine?.(true);}}
      routine={()=>{choose(false);props.onRoutine?.();}} close={close}/>}
    {editor && <RuleEditor initial={editor} projects={projects} profiles={settings.agentProfiles} caps={caps} onSave={controller.saveDefinition} onClose={close}/>}
    {pending && <Confirmation {...props} pending={pending} close={close}/>}
  </>;
}
