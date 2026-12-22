import { reviewLinkRow, reviewDraftRow, type IncomingReview } from "./incomingReviews";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "./diagnostics";
import { expect, it, vi } from "vitest";
import { activationIssue, blankRule, overlaps } from "./rulePolicy";
import { reviewPollIds } from "./ruleRuntime";
import { pollReviewRules, reviewProfile, scheduleSummary, liveReviewCards, preservesReviewQueue, scheduleError, reviewGeneration } from "./reviewSchedule";

const caps={ me:true, gitlab:true, mepro:true, reviewProjects:["a"] };
const rule={...blankRule("reviewRequested"), id:"r", name:"Revisar", projectIds:["a"], profileId:"review", action:"privateReview" as const };
it("allows only private reviews with a verified project and supported conditions",()=>{
  expect(activationIssue(rule,caps)).toBeUndefined();
  expect(activationIssue({...rule,where:{prefix:"fix/",author:"ana"}},caps)).toBeUndefined();
  for (const change of [{profileId:"qa"},{comparePrevious:true},{where:{label:"qa"}},{projectIds:["b"]}]) {
    expect(activationIssue({...rule,...change},caps)).toBeTruthy();
  }
  expect(overlaps(rule,{...rule,trigger:"newRevision"})).toBe(false);
});
it("uses the selected review profile and falls back to the saved model",()=>{
  const entry={id:"review",name:"Revisar",model:"",effort:"high",instructions:"Testar"};
  expect(reviewProfile({agentProfiles:[entry],model:"sonnet",effort:"low"})).toEqual({id:"review",model:"sonnet",effort:"high",instructions:"Testar"});
  expect(reviewProfile({agentProfiles:[],model:"",effort:""})).toBeNull();
});
it("includes active scoped rules only and leaves the quota to Rust",()=>{
  const book={base:"https://git.example",version:1,userId:7,rules:[{...rule,mode:"auto" as const,remoteIds:[101]}]};
  expect(reviewPollIds(book,["a"])).toEqual(["a"]);
  expect(reviewPollIds(book,[])).toEqual([]);
  expect(scheduleSummary({used:3,baseline:false,manual:1,finished:0,failed:0})).toMatch(/3 de 3.*manual/);
  expect(scheduleSummary({used:0,baseline:true,manual:0,finished:0,failed:0})).toMatch(/anteriores/);
});

it("drops a removed, ambiguous, stale or disconnected card before polling",()=>{
  const row={id:"mr",stale:false,cardMatch:{state:"linked" as const,keys:["PI-1"]}};
  expect(liveReviewCards([row],true)).toEqual({mr:"PI-1"});
  expect(liveReviewCards([row],false)).toEqual({});
  expect(liveReviewCards([{...row,stale:true}],true)).toEqual({});
  for(const state of ["none","suggested","ambiguous"] as const) {
    expect(liveReviewCards([{...row,cardMatch:{state,keys:["PI-1"]}}],true)).toEqual({});
  }
});

it("preserves automatic results across unrelated edits and invalidates them on pause",()=>{
  const active={...rule,mode:"auto" as const,remoteIds:[101]};
  const book={base:"https://git.example",version:1,userId:7,rules:[active]};
  expect(reviewGeneration(book)).toBe(reviewGeneration({...book,version:2,rules:[active,blankRule()]}));
  expect(reviewGeneration(book)).not.toBe(reviewGeneration({...book,version:2,rules:[rule]}));
  expect(reviewGeneration(book)).not.toBe(reviewGeneration({...book,userId:8}));
  expect(scheduleError("consent_changed")).toMatch(/perfil.*ative de novo/i);
  expect(scheduleError("busy")).toMatch(/agenda/);
  expect(preservesReviewQueue("busy")).toBe(true);
  expect(preservesReviewQueue("storage")).toBe(true);
  expect(preservesReviewQueue("denied")).toBe(false);
  expect(scheduleError("storage")).toMatch(/agenda/);
  expect(scheduleError("clock")).toMatch(/data/);
});

it("identifies manual events held back by an incomplete rule without charging quota",()=>{
  const status=scheduleSummary({used:0,baseline:false,manual:1,finished:1,failed:1,uncovered:1});
  expect(status).toMatch(/0 de 3.*manual.*projetos.*regra/);
  expect(status).not.toMatch(/anteriores/);
});

it("retains only a compatible manual choice across a push, never the draft",()=>{
  const scope={edition:"me" as const,instance:"https://git.example",userId:7,projectId:17};
  const link={scope,reviewId:"mr",localProjectIds:["a"],sourceBranch:"feature",targetBranch:"main",title:"Title"};
  const row={...link,id:"mr",revision:"v2"} as unknown as IncomingReview;
  const batch={scope,localProjectIds:["a"],rows:[row],checkedAt:1,state:"complete" as const};
  expect(reviewLinkRow(link,[batch])).toBe(row);
  expect(reviewDraftRow({...link,revision:"v1"},[batch])).toBe("discard");
  for(const change of [{sourceBranch:"new"},{targetBranch:"other"},{title:"new"},{id:"other"},
    {scope:{...scope,userId:8}},{scope:{...scope,projectId:18}}]){
    expect(reviewLinkRow(link,[{...batch,rows:[{...row,...change}]}])).toBe("discard");
  }
  expect(reviewLinkRow(link,[{...batch,state:"stale"}])).toBe("suspended");
});

vi.mock("@tauri-apps/api/event",()=>({listen:vi.fn()}));
vi.mock("./diagnostics",()=>({invoke:vi.fn()}));

it("takes the automatic listing boundary after subscription and skips superseded work",async()=>{
  const book={base:"https://git.example",userId:7,version:1,rules:[]};
  const stop=vi.fn();
  vi.mocked(listen).mockResolvedValue(stop);
  vi.mocked(invoke).mockResolvedValue(null);
  for(const valid of [false,true]){
    const start=vi.fn(()=>valid);
    const result=pollReviewRules(book,{},vi.fn(),start);
    expect(start).not.toHaveBeenCalled();
    await expect(result).resolves.toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(valid?1:0);
    expect(stop).toHaveBeenCalledTimes(valid?2:1);
  }
});
