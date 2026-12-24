import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "./diagnostics";
import { confirmScope, type RuleBook } from "./automationApi";
import type { ReviewBatch } from "./incomingReviews";
import { dueJobs, localZone, reminderDue, type Blocked, type Output, type Plan, type Proposal, type Scheduled } from "./routineSchedule";
import { EDITION } from "./edition";
import type { Project } from "../types";

const call=<T,>(op:string,args:object={})=>invoke<T>("routine_agenda",{cmd:{op,zone:localZone(),...args}});
const messages:Record<string,string>={
  busy:"A agenda está em uso. Confira de novo em instantes.", storage:"Não foi possível ler ou salvar a agenda. Preserve os arquivos routines-*.json e .lock na pasta de dados do ME.Maestro e confira as permissões.",
  denied:"Confira a conexão com o ME.PRO.",changed:"O fuso, a origem ou o modelo mudou. Confira os filtros e crie a agenda novamente.",
  duplicate:"Já existe uma agenda para esse recorte e horário ou o limite de dez agendas foi atingido.",
};
export const scheduleMessage=(e:unknown)=>messages[String(e)] ?? "Não foi possível confirmar a agenda. Atualize o relatório.";
export const states:Record<string,string>={ready:"Agendado", running:"Em execução ou interrompido", done:"Concluído",
  failed:"Falha na execução", timeout:"Tempo de leitura esgotado", interrupted:"Execução interrompida", partial:"Parcial", incomplete:"Leitura incompleta", limited:"Limite de leituras", expired:"Consulta expirada",
  changed:"Origem alterada", denied:"Acesso recusado", dismissed:"Dispensado",ask:"Aguardando você",limit:"Cota diária atingida",busy:"Executor ocupado"};
export const scopeOf=(plan:Plan)=>plan.request.kind==="myHygiene" ? plan.request.projectCodes.join(", ") : plan.request.selection.team;
export const triggers={time:"Horário local", status:"Mudança de status",review:"Pedido de revisão"};
export function useRoutineSchedule(connected:boolean,account:number,book:RuleBook|undefined,batches:ReviewBatch[],projects:Project[],preferences:string,held:boolean){
  const pause=useRef(held);
  pause.current=held;
  const enabled=EDITION.mepro && connected;
  const identity=useMemo(()=>({enabled,account,base:book?.base,user:book?.userId}),[enabled,account,book?.base,book?.userId]);
  const live=useRef(identity);
  live.current=identity;
  const [snapshot,set]=useState<{identity:typeof identity;jobs:Scheduled[];blocked:Blocked[];outputs:Record<string,Output>}>();
  const [error,fail]=useState("");
  const jobs=snapshot?.identity===identity?snapshot.jobs:[];
  const outputs=snapshot?.identity===identity?snapshot.outputs:{};
  const current=useRef(jobs);
  current.current=jobs;
  const running=useRef(new Set<string>());
  const [busy,setBusy]=useState(new Set<string>());
  const [executed,show]=useState("");
  const [actionError,warn]=useState<{id:string;message:string}>();
  const retryList=useRef(false);
  const sequence=useRef(0);
  const refresh=async()=>{
    const ticket=++sequence.current;
    let rows:(Scheduled|Blocked)[];
    try {rows=await call<(Scheduled|Blocked)[]>("list");}
    catch(e){
      if(ticket!==sequence.current || live.current!==identity)return;
      retryList.current=e==="busy";
      throw e;
    }
    if(ticket!==sequence.current || live.current!==identity)return;
    retryList.current=false;
    fail("");
    const next=rows.filter((row):row is Scheduled=>!("blocked" in row));
    const blocked=rows.filter((row):row is Blocked=>"blocked" in row);
    current.current=next;
    set(prev=>({identity,jobs:next,blocked,outputs:prev?.identity===identity?Object.fromEntries(next.flatMap(j=>
      !j.suspended && prev.outputs[j.id] && (j.state==="done" || j.state==="partial") ? [[j.id,prev.outputs[j.id]]] : [])):{} }));
  };
  const reportError=(reason:unknown)=>{
    if(live.current!==identity)return;
    fail(scheduleMessage(reason));
    if(reason==="denied" || reason==="storage")set(undefined);
  };
  const perform=async(job:Scheduled|Blocked,op:"tick"|"dismiss"|"stop"|"execute",waiting?:Map<string,number>)=>{
    if(live.current!==identity || !enabled || (op!=="stop" && running.current.has(job.id)))return;
    const row=document.getElementById("proposal-"+job.id);
    const focused=row?.contains(document.activeElement);
    if(focused)row?.focus();
    running.current.add(job.id);
    setBusy(new Set(running.current));
    warn(prev=>prev?.id===job.id?undefined:prev);
    if(op==="execute")show(job.id);
    else if(op==="dismiss")show("");
    try{
      const output=await call<Output|null>(op,{id:job.id,pending:"pending" in job?job.pending:null});
      waiting?.delete(job.id);
      if(live.current!==identity)return;
      if(output?.facts) set(prev=>prev?.identity===identity && prev.jobs.some(j=>j.id===job.id)
        ? {...prev,outputs:{...prev.outputs,[job.id]:output}} : prev);
      await refresh();
    }catch(e){
      // Only lease contention can defer a timed start. Never replay an accepted run.
      if(e!=="busy")waiting?.delete(job.id);
      reportError(e);
      if(live.current===identity){
        if(op==="execute" || op==="dismiss")warn({id:job.id,message:scheduleMessage(e)});
        if(e==="changed")void refresh().catch(reportError);
      }
    }finally{
      running.current.delete(job.id);
      setBusy(new Set(running.current));
      if(focused)requestAnimationFrame(()=>{
        if(live.current!==identity || (document.activeElement!==document.body && document.activeElement!==row))return;
        const item=document.getElementById("proposal-"+job.id) ?? document.getElementById("receipt-"+job.id);
        (item?.querySelector("button") ?? document.querySelector<HTMLButtonElement>('.inbox-item[aria-current="true"]') ?? document.querySelector<HTMLButtonElement>(".nav-attention"))?.focus();
      });
    }
  };
  useEffect(()=>{
    fail("");
    warn(undefined);
    show("");
    if(!enabled)return;
    void refresh().catch(reportError);
    const waiting=new Map<string,number>();
    let last=Date.now(),zone=localZone();
    const timer=window.setInterval(()=>{
      if(live.current!==identity)return;
      const now=new Date();
      const previous=last;
      last=now.getTime();
      if(retryList.current || zone!==localZone()){
        zone=localZone();
        void refresh().catch(reportError);
      }
      // Pausado: o relógio continua andando, então o que venceu na pausa não roda ao retomar.
      if(pause.current)return;
      for(const job of dueJobs(current.current,now,previous,running.current,waiting))void perform(job,"tick",waiting);
    },15000);
    return ()=>window.clearInterval(timer);
  },[identity,preferences]);

  const [alerts,notify]=useState<Proposal[]>([]);
  const active=book?.rules.filter(r=>r.trigger==="weekday" && r.mode==="ask") ?? [];
  const keyOf=(id:string,version:number)=>[book?.base,book?.userId,id,version].join("/");
  const valid=active.map(r=>keyOf(r.id,r.version));
  useEffect(()=>{
    if(!book || !active.length)return;
    const waiting=new Map<string,number>();
    const checking=new Set<string>();
    let last=Date.now(),disposed=false;
    const timer=window.setInterval(()=>{
      const now=new Date();
      if(pause.current){last=now.getTime();return;}
      for(const rule of active.filter(r=>reminderDue(r,now,last,waiting) && !checking.has(r.id))){
        const id=keyOf(rule.id,rule.version);
        checking.add(rule.id);
        void (async()=>{
          if(!await confirmScope(book,rule) || disposed)return;
          const slot=waiting.get(rule.id);
          if(slot===undefined || Date.now()<slot || Date.now()-slot>120_000)return;
          const claimed=await invoke<boolean>("claim_reminder",{id:rule.id,time:rule.localTime});
          waiting.delete(rule.id);
          if(!claimed || disposed)return;
          const detail=rule.localTime+" · "+projects.filter(p=>rule.projectIds.includes(p.id)).map(p=>p.name).join(", ");
          notify(prev=>[...prev.filter(a=>a.id!==id),{id,at:Date.now(),title:rule.name,detail,dismiss:()=>notify(rows=>rows.filter(a=>a.id!==id))}]);
        })().catch(reportError).finally(()=>checking.delete(rule.id));
      }
      last=now.getTime();
    },15000);
    return ()=>{disposed=true;window.clearInterval(timer);};
  },[book,projects]);
  const proposals:Proposal[]=[...alerts.filter(a=>valid.includes(a.id)),...jobs.filter(j=>j.pending && !j.suspended).map(job=>({
    busy:busy.has(job.id),failure:actionError?.id===job.id?actionError.message:job.state==="ask"?undefined:states[job.state],
    id:job.id,at:job.at,title:"Meus cards · "+scopeOf(job.plan),detail:triggers[job.plan.trigger]+" · "+(job.plan.writing?"Claude "+(job.plan.writing.model||"padrão")+" · Pode consumir tokens":"Sem modelo")+" · Leitura do ME.PRO. Resultado em Automações.",
    dismiss:()=>void perform(job,"dismiss"),run:()=>void perform(job,"execute")
  }))];
  const sources=batches.flatMap(b=>b.scope && b.localProjectIds.length && b.state==="complete" && b.scope.userId===book?.userId
    ? [{name:projects.find(p=>p.id===b.localProjectIds[0])?.name,project:b.localProjectIds[0],remote:b.scope.projectId,user:b.scope.userId,base:book.base}]:[]);
  const receipt=jobs.find(j=>j.id===executed && !busy.has(j.id) && !j.pending && !j.suspended);
  const blocked=snapshot?.identity===identity?snapshot.blocked:[];
  return {jobs,blocked,error,outputs,proposals,sources,receipt,closeReceipt:()=>show(""),stop:(job:Scheduled|Blocked)=>perform(job,"stop"),
    retry:()=>{fail("");if(enabled)void refresh().catch(reportError);},
    add:async(plan:Plan,revision:string)=>{
      if(!enabled || live.current!==identity)throw "denied";
      await call("add",{plan,revision});
      await refresh();
    },
  };
}
export type Agenda=ReturnType<typeof useRoutineSchedule>;
