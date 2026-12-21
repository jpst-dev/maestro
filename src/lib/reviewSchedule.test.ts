import { expect, it } from "vitest";
import { activationIssue, blankRule, overlaps } from "./rulePolicy";
import { reviewPollIds } from "./ruleRuntime";
import { reviewProfile, scheduleSummary, liveReviewCards, preservesReviewQueue, scheduleError, reviewGeneration } from "./reviewSchedule";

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
