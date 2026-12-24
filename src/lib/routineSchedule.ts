import type { Rule } from "./rulePolicy";
import type { FixedReport } from "./teamReport";
import type { Brief, Facts } from "./routines";

export const weekdays=[1,2,3,4,5];
export const localZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone || "";
export function nextSlot(now:Date, days:number[], time:string) {
  const [hour,minute]=time.split(":").map(Number);
  for(let offset=0;offset<=7;offset++){
    const date=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset,hour,minute);
    if(date>now && date.getHours()===hour && date.getMinutes()===minute && days.includes(date.getDay())) return date;
  }
  return null;
}
export function nextLabel(days:number[],time:string,zone:string) {
  if(zone!==localZone()) return "Fuso alterado · confirme novamente";
  const next=nextSlot(new Date(),days,time);
  return next ? next.toLocaleString("pt-BR",{weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) : "Escolha dias e hora";
}
// Allow throttled background ticks only when they cross today's slot.
// Never replay missed minutes on startup, wake or a DST jump.
function slotDue(now:Date,last:number,time:string,id:string,waiting?:Map<string,number>) {
  const gap=now.getTime()-last;
  const [hour,minute]=time.split(":").map(Number);
  const slot=new Date(now.getFullYear(),now.getMonth(),now.getDate(),hour,minute);
  const at=slot.getTime();
  if(gap<=0 || gap>120_000 || slot.getHours()!==hour || slot.getMinutes()!==minute ||
    at>now.getTime() || now.getTime()-at>120_000){
    waiting?.delete(id);
    return false;
  }
  // Only a crossing opens a retry window. A new app instance has none.
  if(last>=at)return waiting?.get(id)===at;
  waiting?.set(id,at);
  return true;
}
export function reminderDue(rule:Rule,now:Date,last:number,waiting?:Map<string,number>) {
  return rule.trigger==="weekday" && rule.mode==="ask" && rule.zone===localZone() &&
    weekdays.includes(now.getDay()) && slotDue(now,last,rule.localTime,rule.id,waiting);
}

export type Source = { project:string; remote:number; base:string; user:number };
export type Plan = {
  trigger:"time"|"status"|"review"; time:string; days:number[]; zone:string; mode:"ask"|"auto";
  writing?:{instructions:string;model:string;effort:string}; source?:Source; request:FixedReport;
};
export type Scheduled = {suspended?:"zone"|"source"|"model"|"project"|null;id:string;plan:Plan;pending?:string|null;state:string;at:number;last?:number;checked:number};
export type Output = {facts:Facts;brief?:Brief};
export type Proposal = {/** Quando passou a esperar a pessoa. */at:number;busy?:boolean;failure?:string;id:string; title:string; detail:string; run?:()=>void; dismiss:()=>void};

export type Blocked={id:string;blocked:true};
export function dueJobs(jobs:Scheduled[],now:Date,last:number,running:Set<string>,waiting?:Map<string,number>){
  const day=now.getFullYear()*10000+(now.getMonth()+1)*100+now.getDate();
  const ready=jobs.filter(j=>!running.has(j.id) && !j.suspended && j.plan.zone===localZone());
  // Stagger background queries. A timed delivery never waits behind a poll.
  const capacity=now.getTime()-last>30000?2:1;
  const watch=ready.filter(j=>j.plan.trigger!=="time" && now.getTime()-j.checked>=295000)
    .sort((a,b)=>a.checked-b.checked).slice(0,capacity);
  return ready.filter(j=>watch.includes(j) || (j.plan.trigger==="time" && (j.last??0)<day &&
    j.plan.days.includes(now.getDay()) && slotDue(now,last,j.plan.time,j.id,waiting)));
}

export function scheduleCost(trigger:Plan["trigger"],reads:number|undefined,write:boolean,mode:Plan["mode"]){
  if(!reads)return trigger==="status"?"Consulta o ME.PRO a cada 5 min":"Consome leituras do ME.PRO";
  const count=reads*(write?3:1);
  if(trigger!=="status")return "Cerca de "+count+" leituras por execução";
  const extra=mode==="auto"?count-reads:count;
  return "Cerca de "+reads+" leituras a cada 5 min ("+reads*12+" por hora)"+
    (extra?" e "+extra+" a mais por execução":"");
}
