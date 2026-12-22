import { expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest } from "./board";
import { baseNotice, baseScope, conflictAutomation, baseBatches } from "./baseNotice";
import { activationIssue, templateRule } from "./rulePolicy";
import { reviewGeneration } from "./reviewSchedule";

const task: Session = { id:"a", projectId:"p", title:"Task", cwd:"repo", branch:"fix", taskBase:{branch:"fix",target:"main"}, status:"idle" };
const headSha = "a".repeat(40), baseSha = "b".repeat(40);
const summary = { base:"develop", baseRef:"refs/remotes/origin/develop", branch:"fix", counted:true,
  headSha, baseSha, remoteSha:baseSha, ahead:1, behind:2, files:[] };
const mr: ChangeRequest = { provider:"gitlab", number:3, headSha, state:"open", targetBranch:"develop",
  gitlab:{role:"self", accountId:7, instance:"https://gl", project:"g/repo", projectId:17, iid:3,
    branch:"fix", targetBranch:"develop", headSha, mergeCommitSha:null},
  draft:false, title:"", webUrl:"", ci:"none", conflict:false, blocker:null, review:"pending", approvedBy:[], comments:0 };
const rule = { ...templateRule("base"), id:"r", version:1, mode:"auto" as const, projectIds:["p"], remoteIds:[17] };
const book = {base:"https://gl", userId:7, version:1, rules:[rule]};

it("polls automatic tasks together and asks only when the corresponding summary is visible", () => {
  const tasks = [task, {...task,id:"b"}, {...task,id:"c",kind:"maestro" as const}];
  const states = {a:{cr:mr},b:{cr:null},c:{cr:null}};
  const ask = {...book,rules:[{...rule,mode:"ask" as const}]};
  expect(baseBatches(book,tasks,states,null)[0].probes.map(p=>p.id)).toEqual(["a","b"]);
  expect(baseBatches(ask,tasks,states,null)).toEqual([]);
  expect(baseBatches(ask,tasks,states,"b")[0].probes.map(p=>p.id)).toEqual(["b"]);
  expect(baseBatches(book,tasks,{a:{error:"offline"}},null)).toEqual([]);
  expect(baseBatches(book,tasks,{a:{cr:{...mr,state:"merged"}}},null)).toEqual([]);
  expect(baseBatches({...book,rules:[]},tasks,states,"b")).toEqual([]);
});

it("develop_not_main prefers the own MR, or the explicit task base without an MR", () => {
  expect(baseNotice(task, summary, mr)).toMatchObject({kind:"behind", target:"develop", pending:true});
  expect(baseNotice({...task,taskBase:{branch:"fix",target:"develop"}}, {...summary,behind:0}, null).kind).toBe("current");
  expect(baseNotice({...task,taskBase:undefined}, summary, null).kind).toBe("unknown");
});
it("does not apply an explicit task base to another checkout after a branch switch", () => {
  const switched = {...task,branch:"reused"};
  expect(baseScope(book,switched,{cr:null})?.target).toBeFalsy();
  expect(baseNotice(switched,{...summary,branch:"reused",base:"main",baseRef:"refs/remotes/origin/main"},null).kind).toBe("unknown");
});

it("distinguishes the first pending MR lookup from errors, a detached checkout and an absent MR", () => {
  const pending = (state: Parameters<typeof baseScope>[2], checkedAt?:number) =>
    baseScope(book,task,state,checkedAt)?.lookupPending;
  expect(pending(undefined)).toBe(true);
  expect(pending({loading:true})).toBe(true);
  expect(pending({error:"offline"})).toBe(false);
  expect(pending({cr:null})).toBe(false);
  expect(pending(undefined,1)).toBe(false);
  expect(baseScope(book,{...task,branch:null},undefined)?.lookupPending).toBe(false);
});

it("keeps an inconclusive summary with two target filters and no destination", () => {
  const rules = ["develop","main"].map(target=>({...rule,id:target,where:{target}}));
  const missing = {...task,branch:null};
  expect(baseScope({...book,rules},missing,undefined)?.target).toBe("");
  expect(baseBatches({...book,rules},[missing],{},missing.id)).toHaveLength(0);
});
it("stale_tracking_ref, detached_head and failed counts never report current", () => {
  for (const patch of [{remoteSha:headSha},{remoteSha:null},{baseRef:"refs/heads/develop"},{branch:null},
    {branch:"changed"},{counted:false},{headSha:"bad"},{behind:-1},{base:"main"}]) {
    expect(baseNotice(task,{...summary,behind:0,...patch},mr)).toMatchObject({
      kind:"unknown", label:"Não foi possível conferir a base", pending:false,
    });
  }
});
it("new_base_once keys by account, task, project, target, base commit and reason", () => {
  const first = baseNotice(task,summary,mr);
  const seen = new Set([first.key!]);
  expect(baseNotice(task,summary,mr,seen).pending).toBe(false);
  expect(baseNotice(task,summary,{...mr,conflict:true},seen)).toMatchObject({kind:"conflict",pending:true});
  expect(baseNotice(task,summary,mr,seen,"another account").pending).toBe(true);
  const conflict = baseNotice(task,summary,{...mr,conflict:true});
  expect(baseNotice(task,summary,{...mr,conflict:true},new Set([conflict.key!]))).toMatchObject({pending:false});
  for (const patch of [{projectId:"q"},{id:"b"}]) expect(baseNotice({...task,...patch},summary,mr,seen).pending).toBe(true);
  expect(baseNotice(task,{...summary,baseSha:headSha,remoteSha:headSha},mr,seen).pending).toBe(true);
  expect(baseNotice(task,{...summary,headSha:"c".repeat(40)},mr,seen).pending).toBe(false);
  expect(baseNotice(task,{...summary,base:"main",baseRef:"refs/remotes/origin/main"},null,seen).pending).toBe(true);
});
it("does not create a stale notice but retains a confirmed lower bound on the same checkout", () => {
  const stale = {...summary,counted:false,behind:0,remoteSha:"c".repeat(40)};
  expect(baseNotice(task,stale,mr)).toMatchObject({kind:"unknown",pending:false,stale:true});
  const previous = baseNotice(task,summary,mr);
  const delayed = baseNotice(task,stale,mr,undefined,"",summary);
  expect(delayed).toMatchObject({kind:"unknown",pending:true,key:previous.key,stale:true});
  expect(delayed.label).toContain("pelo menos 2 commits atrás de develop");
  expect(baseNotice(task,stale,mr,new Set([previous.key!]),"",summary).pending).toBe(false);
  for (const patch of [{headSha:"d".repeat(40)},{branch:null},{baseSha:headSha},{behind:0}])
    expect(baseNotice(task,stale,mr,undefined,"",{...summary,...patch}).pending).toBe(false);
});

it("rejects unknown author, wrong account, closed MR, stale conflict, and mismatched folder", () => {
  expect(baseScope(book,task,{cr:mr})?.target).toBe("develop");
  expect(baseScope(book,task,{cr:null})?.target).toBe("main");
  expect(baseScope(book,task,{error:"offline"})?.target).toBeFalsy();
  expect(baseScope(book,task,{cr:mr, readOnly:true})).toBeUndefined();
  for (const patch of [{role:"other" as const},{role:"unknown" as const},{accountId:8},{projectId:18},{branch:"x"},{instance:"https://other"}])
    expect(baseScope(book,task,{cr:{...mr,gitlab:{...mr.gitlab!,...patch}}})).toBeUndefined();
  for (const state of ["merged","closed"] as const) expect(baseScope(book,task,{cr:{...mr,state}})).toBeUndefined();
  expect(baseNotice(task,{...summary,headSha:baseSha},{...mr,conflict:true}).kind).toBe("unknown");
  expect(baseScope({...book,baseRemotes:{alias:17}},{...task,projectId:"alias"},{cr:null})?.target).toBe("main");
  expect(baseScope({...book,rules:[{...rule,where:{target:"other"}}]},task,{cr:mr})).toBeUndefined();
});
it("enables only notices without ME.PRO, feedback or a private review generation", () => {
  const caps = {gitlab:true,me:false,mepro:false,reviewProjects:[]};
  expect(activationIssue(rule,caps)).toBeUndefined();
  expect(activationIssue({...rule,mode:"ask"},caps)).toBeUndefined();
  expect(activationIssue({...rule,action:"sessionRequest",mode:"ask",instructions:"Check"},caps)).toBeTruthy();
  expect(reviewGeneration(book)).toBe(reviewGeneration({...book,rules:[]}));
  const conflict = {...mr,conflict:true};
  expect(conflictAutomation(book,task,conflict,"auto")).toBe(true);
  expect(conflictAutomation(book,{...task,automation:{paused:true,keys:[],count:0}},conflict,"auto")).toBe(false);
  expect(conflictAutomation({...book,rules:[{...rule,mode:"ask",trigger:"conflict"}]},task,conflict,"auto")).toBe(false);
});
