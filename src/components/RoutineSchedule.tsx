import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { scheduleCost, type Blocked, localZone, nextLabel, weekdays, type Plan, type Scheduled } from "../lib/routineSchedule";
import { scopeOf, states, scheduleMessage, triggers, type Agenda } from "../lib/useRoutineSchedule";
import type { FixedReport } from "../lib/teamReport";
import { exampleDrafts } from "../lib/routines";
import { AutomationIcon, CloseIcon, PrivateIcon } from "./Icons";

type Props={initial?:boolean;opened?:()=>void;agenda:Agenda; revision:string;request:FixedReport;model:string;effort:string;reads?:number;scope:string};
export function ScheduleButton(props:Props){
  const [open,show]=useState(!!props.initial);
  useEffect(()=>{if(props.initial)props.opened?.();},[]);
  const ref=useRef<HTMLButtonElement>(null);
  return <><button className="btn btn-ghost btn-small" ref={ref} onClick={()=>show(true)} aria-haspopup="dialog">
    <AutomationIcon/>Agendar</button>
    {open && <ScheduleDialog {...props} close={()=>{show(false);ref.current?.focus();}}/>}</>;
}
function ScheduleDialog({agenda,revision,request,model,effort,reads,scope,close:onClose}:Props & {close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const close=()=>{dialog.current?.close();onClose();};
  const [trigger,when]=useState<Plan["trigger"]>("time");
  const [time,at]=useState("09:00");
  const [days,choose]=useState(weekdays);
  const [mode,setMode]=useState<Plan["mode"]>("ask");
  const [write,allow]=useState(false);
  const [instructions,edit]=useState(exampleDrafts[0].text);
  const [project,select]=useState(agenda.sources[0]?.project);
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState("");
  const [saved,done]=useState(false);
  const zone=localZone();
  const team=request.kind!=="myHygiene";
  const source=trigger==="review"?agenda.sources.find(s=>s.project===project):undefined;
  const plan:Plan={trigger,time:trigger==="time"?time:"09:00",zone,days:trigger==="time"?days:weekdays,mode,request,source:source && {base:source.base,project:source.project,user:source.user,remote:source.remote},writing:write?{model,effort,instructions:instructions.trim()}:undefined};
  const cost=scheduleCost(trigger,reads,write,mode);
  const next=trigger==="time"?nextLabel(days,time,zone):"A cada 5 minutos · "+triggers[trigger];
  useEffect(()=>{dialog.current?.showModal();},[]);
  useEffect(()=>{if(saved)dialog.current?.querySelector<HTMLButtonElement>(".btn-accent")?.focus();},[saved]);
  const save=async()=>{
    if(busy || team)return;
    setBusy(true);
    try{await agenda.add(plan,revision);done(true);}
    catch(e){fail(scheduleMessage(e));}
    finally{setBusy(false);}
  };
  return <dialog ref={dialog} className="dialog auto-dialog agenda-editor" aria-labelledby="schedule-heading"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <div className="agenda-head"><AutomationIcon/><h2 id="schedule-heading">{saved?"Agenda ativada":team?"Simular agendamento":"Agendar meus cards"}</h2>
      <span className="spacer"/><button aria-label="Fechar" disabled={busy} className="icon-btn" onClick={close}><CloseIcon/></button></div>
    <div className="agenda-scroll">
      <p className="agenda-scope">{scope} · {request.types.mode==="exclude"?"Exceto":"Tipos"} {request.types.values.join(", ")||"nenhum"}</p>
      {team && <p className="report-notice">Prévia do time. A ativação aguarda a conferência de três dailies. Nada será salvo ou executado.</p>}
      {!saved && <>
        <label>Quando
          <select value={trigger} onChange={e=>when(e.target.value as Plan["trigger"])}>
            <option value="time">Em dias e horário definidos</option>
            <option value="status">Quando mudar o status de um card aberto comigo</option>
            <option value="review" disabled={!agenda.sources.length}>Ao receber um pedido de revisão{!agenda.sources.length?" · consulte Para você revisar":""}</option>
          </select>
        </label>
        {trigger==="time"?<>
          <div className="agenda-days" role="group" aria-label="Dias da semana">{[1,2,3,4,5,6,0].map(day=>
            <button key={day} aria-pressed={days.includes(day)} onClick={()=>choose(days.includes(day)?days.filter(d=>d!==day):[...days,day])}>
              {["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"][day]}</button>)}</div>
          <div className="agenda-head"><input aria-label="Hora local" type="time" value={time} onChange={e=>at(e.target.value)}/><span>{zone.replace(/_/g," ")}</span></div>
        </>:<>
          {trigger==="review" && <select aria-label="Projeto do GitLab" value={project} onChange={e=>select(e.target.value)}>
            {agenda.sources.map(s=><option key={s.project} value={s.project}>{s.name} · GitLab #{s.remote}</option>)}</select>}
          <p>A primeira consulta cria a referência. Mudanças da mesma consulta geram uma única ocorrência. {trigger==="status"?"Apenas mudanças entre cards que continuam abertos com você. Conclusões e saídas da lista ficam de fora. O acompanhamento usa leituras mesmo em Perguntar.":"A consulta usa o GitLab. O relatório inclui apenas os dados dos seus cards."}</p>
        </>}
        <div className="agenda-modes">{(["ask","auto"] as const).map(m=><button key={m} aria-pressed={mode===m} onClick={()=>setMode(m)}>
          <strong>{m==="ask"?"Perguntar":"Automático"}</strong><small>{m==="ask"?"Decidir no Precisa de você":"Gerar em privado"}</small></button>)}</div>
        <label className="agenda-check"><input type="checkbox" checked={write} onChange={e=>allow(e.target.checked)}/>Incluir redação do Claude</label>
        {write && <><textarea aria-label="Instruções para redação" maxLength={1200} value={instructions} onChange={e=>edit(e.target.value)}/>
          <p>Claude {model||"padrão"} · Esforço {effort||"padrão"}. Envia apenas estas instruções e contagens. Pode consumir tokens. {mode==="auto"?"Até três usos automáticos por dia, incluindo revisões. O excedente pede confirmação manual.":""}</p></>}
      </>}
      <div className="agenda-next"><strong>{next}</strong><span>{cost} · {write?"Com redação":"Sem modelo"}</span>
        <span>Somente com o Maestro aberto. Horários perdidos são pulados.</span>
        <span>Os filtros e as instruções ficam salvos neste computador.</span>
        <span>Resultado privado em Automações até fechar o app. Nenhuma publicação.</span></div>
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="dialog-actions">{!saved && !team && <button className="btn btn-ghost" disabled={busy} onClick={close}>Cancelar</button>}
      <button className="btn btn-accent" disabled={busy || (!team && ((trigger==="time" && (!time || !days.length)) || (trigger==="review" && !source) || (write && !instructions.trim())))}
        onClick={saved||team?close:()=>void save()}>{saved?"Concluir":team?"Fechar prévia":busy?"Salvando…":write?"Autorizar redação e ativar":"Ativar agenda"}</button></div>
  </dialog>;
}

export function AgendaList({agenda}:{agenda:Agenda}){
  const [confirm,select]=useState<Scheduled|Blocked>();
  const heading=useRef<HTMLHeadingElement>(null);
  const restore=useRef("");
  useLayoutEffect(()=>{
    if(!confirm && restore.current){
      document.getElementById(restore.current)?.focus();
      restore.current="";
    }
  },[confirm]);
  const closeConfirmation=(entry:Scheduled|Blocked,remove=false)=>{
    if(remove){
      const target=agenda.jobs.length+agenda.blocked.length>1 ? heading.current : document.getElementById("global-rules");
      target?.focus();
      void agenda.stop(entry);
    }else restore.current="stop-"+entry.id;
    select(undefined);
  };
  const reasons={model:"o modelo ou esforço mudou",project:"confira a conta e o projeto do GitLab",zone:"o fuso mudou",source:"confira a origem no ME.PRO"};
  return <>
    {agenda.error && <p role="alert">{agenda.error} <button className="report-link" onClick={agenda.retry}>Conferir</button></p>}
    {(agenda.jobs.length>0 || agenda.blocked.length>0) && <div className="auto-heading"><h2 tabIndex={-1} ref={heading}>Relatórios agendados</h2><span><PrivateIcon/> Privados</span></div>}
    {agenda.blocked.map((item,index)=><div key={item.id} className="agenda-row" role="alert">
      Agenda bloqueada {index+1} · Não foi possível verificar a autorização. Os dados foram ocultados.
      {confirm?.id===item.id ? <div className="agenda-next">Remover só esta configuração local? Essa ação não pode ser desfeita.
        <div><button className="btn btn-ghost" autoFocus onClick={()=>closeConfirmation(item)}>Cancelar</button>
          <button className="btn btn-primary" onClick={()=>closeConfirmation(item,true)}>Confirmar remoção</button></div>
      </div> : <button className="btn btn-ghost btn-small" id={"stop-"+item.id} onClick={()=>select(item)}>Remover agenda bloqueada</button>}
    </div>)}
    {!!agenda.jobs.length && <div className="auto-list">{agenda.jobs.map(job=>{
        const plan=job.plan;
        const output=agenda.outputs[job.id];
        const reason=job.suspended ?? (plan.zone!==localZone()?"zone":null);
        const when=reason?"Suspensa · "+reasons[reason]:plan.trigger==="time"?nextLabel(plan.days,plan.time,plan.zone):triggers[plan.trigger]+" · 5 min";
        return <div key={job.id} className="agenda-row">
          <div className="custom-rule"><div><strong>Meus cards · {scopeOf(plan)}</strong>
            <small>{when} · {plan.writing?"Com Claude":"Sem modelo"}</small></div>
            <span data-mode={plan.mode} className="auto-mode">{plan.mode==="auto"?"Automático":"Perguntar"}</span>
            <button className="btn btn-ghost btn-small" id={"stop-"+job.id} onClick={()=>select(job)}>Desligar</button></div>
          <small>{reason?"Desligue e agende de novo para confirmar as mudanças.":states[job.state]}{!reason && job.at>0?" · "+new Date(job.at).toLocaleString("pt-BR"):""}</small>
          <details id={"result-"+job.id}><summary>{output?"Ver resultado privado":"Ver configuração"}</summary>
            <p>{plan.request.types.mode==="exclude"?"Exceto":"Tipos"} {plan.request.types.values.join(", ")||"nenhum"} · {plan.zone} {plan.trigger==="time" && "· "+plan.days.map(d=>["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"][d]).join(", ")+" às "+plan.time}
              {plan.source && " · GitLab #"+plan.source.remote}</p>
            {plan.writing && <p>Claude {plan.writing.model||"padrão"} · {plan.writing.instructions}</p>}
            {output && <div className="agenda-counts">{Object.entries(output.facts).map(([name,n])=><span key={name}>{name} <strong>{n}</strong></span>)}</div>}
            {output?.brief?.lines.map(l=><p key={l.source}><strong>{l.source}</strong> · {l.text}</p>)}
            {!!output?.brief?.omitted && <p>{output.brief.omitted} sugestões omitidas.</p>}
          </details>
          {confirm?.id===job.id && <div className="agenda-next">Desligar remove o agendamento e o resultado desta tela. Tokens já usados continuam contando.
            <div><button className="btn btn-ghost" autoFocus onClick={()=>closeConfirmation(job)}>Cancelar</button>{" "}
            <button className="btn btn-primary" onClick={()=>closeConfirmation(job,true)}>Desligar e remover</button></div></div>}
        </div>;
      })}</div>}
  </>;
}
