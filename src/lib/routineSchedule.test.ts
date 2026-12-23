import { describe, expect, it } from "vitest";
import { activationIssue, blankRule } from "./rulePolicy";
import { dueJobs, scheduleCost, type Plan, type Scheduled, localZone, nextSlot, reminderDue, weekdays } from "./routineSchedule";

describe("routine clock",()=>{
  const now=new Date(2026,11,18,9,5);
  it("skips elapsed times and respects selected days",()=>{
    expect(nextSlot(now,weekdays,"09:00")).toEqual(new Date(2026,11,21,9));
    expect(nextSlot(now,[6],"09:00")).toEqual(new Date(2026,11,19,9));
    expect(nextSlot(now,[],"09:00")).toBeNull();
  });
  it("keeps only crossed, unclaimed slots for two minutes",()=>{
    const rule={...blankRule("weekday"),id:"r",localTime:"09:05",zone:localZone(),mode:"ask" as const};
    const pending=new Map<string,number>();
    const slot=now.getTime();
    let last=slot-10000;
    for(const delay of [5000,35000,65000,95000]){
      expect(reminderDue(rule,new Date(slot+delay),last,pending)).toBe(true);
      last=slot+delay;
    }
    expect(reminderDue(rule,new Date(slot+120001),last,pending)).toBe(false);
    expect(pending.size).toBe(0);
    expect(reminderDue(rule,new Date(slot+65000),slot+60000,pending)).toBe(false);
  });
  it("allows only a confirmed local weekday and skips missed ticks",()=>{
    const rule={...blankRule("weekday"),name:"Check",projectIds:["p"],localTime:"09:05",zone:localZone(),mode:"ask" as const};
    expect(activationIssue(rule,{gitlab:true,me:false,mepro:false,reviewProjects:[]})).toBeUndefined();
    expect(reminderDue(rule,now,now.getTime()-15000)).toBe(true);
    expect(reminderDue({...rule,zone:"Other"},now,now.getTime()-15000)).toBe(false);
    for(const gap of [60000,60001,120000]){
      const previous=now.getTime()-1000;
      expect(reminderDue(rule,new Date(previous+gap),previous)).toBe(true);
    }
    expect(reminderDue(rule,new Date(now.getTime()+61000),now.getTime()+500)).toBe(false);
    expect(reminderDue(rule,now,now.getTime()-600000)).toBe(false);
    expect(reminderDue(rule,now,0)).toBe(false);
    expect(reminderDue(rule,new Date(2026,11,19,9,5),new Date(2026,11,19,9,4,55).getTime())).toBe(false);
  });
});

it("staggers checks without delaying timed jobs at 60 s intervals",()=>{
  const now=new Date(2026,11,21,9,1,0);
  const plan:Plan={trigger:"time",time:"09:00",zone:localZone(),days:[1],mode:"ask",request:{kind:"myHygiene",projectCodes:["X"],types:{mode:"exclude",values:[]}}};
  const timed:Scheduled={id:"t",at:0,state:"ready",checked:0,plan};
  const watch:Scheduled={...timed,id:"a",plan:{...timed.plan,trigger:"status"}};
  const other={...watch,id:"b"};
  const jobs=[watch,other,timed];
  expect(dueJobs(jobs,now,now.getTime()-60001,new Set()).map(j=>j.id)).toEqual(["a","b","t"]);
  expect(dueJobs(jobs,now,now.getTime()-600000,new Set(["a"])).map(j=>j.id)).toEqual(["b"]);
  expect(dueJobs([{...timed,suspended:"model"}],now,now.getTime()-60001,new Set())).toEqual([]);
  expect(scheduleCost("status",3,true,"ask")).toMatch(/3 leituras a cada 5 min.*36 por hora.*9/);
  expect(scheduleCost("time",3,false,"ask")).not.toMatch(/5 min/);
});

it("covers ten monitors in five background ticks and staggers foreground reads",()=>{
  const start=new Date(2026,11,21,9).getTime();
  const jobs:Scheduled[]=Array.from({length:10},(_,i)=>({
    id:String(i),at:0,checked:0,state:"ready",
    plan:{trigger:i%2?"status":"review",time:"",zone:localZone(),days:[],mode:"ask",
      request:{kind:"myHygiene",projectCodes:["X"],types:{mode:"exclude",values:[]}}}
  }));
  expect(dueJobs(jobs,new Date(start),start-15000,new Set())).toHaveLength(1);
  for(let i=0;i<25;i++){
    const at=start+i*60000;
    const due=dueJobs(jobs,new Date(at),at-60000,new Set());
    expect(due).toHaveLength(2);
    for(const job of due){
      if(job.checked)expect(at-job.checked).toBe(300000);
      job.checked=at;
    }
    if(i===4)expect(jobs.every(j=>j.checked>0)).toBe(true);
  }
});
