import { expect, it } from "vitest";
import type { Session } from "../types";
import { templateRule } from "./rulePolicy";
import { EDITION } from "./edition";
import { handledInAnotherSession, mergedSuggestion, mergePoll, feedbackPolicy, taskPolicy, reviewPollIds } from "./ruleRuntime";

const s:Session={id:"s",projectId:"a",title:"A",status:"finished",branch:"fix/login",cwd:"x"};
const cr={accountId:7,projectId:17,role:"self" as const,instance:"https://gitlab.example",branch:s.branch!};
const rule={...templateRule("comment"),id:"1",mode:"ask" as const,version:1,projectIds:["a"],remoteIds:[17]};
const book={version:1,base:cr.instance,userId:7,rules:[rule]};
const fb={kind:"comments" as const,key:"comments:x"};
it("protects ownership, project and account on the shared path",()=>{
  expect(feedbackPolicy(book,s,cr,fb,"auto").kind).toBe("ask");
  expect(feedbackPolicy(book,s,{...cr,accountId:8},fb,"auto").kind).toBe("check");
  expect(feedbackPolicy(book,s,{...cr,role:"other"},fb,"auto").kind).toBe("check");
  expect(feedbackPolicy(book,{...s,projectId:"b"},{...cr,projectId:20},fb,"auto").kind).toBe("legacy");
  expect(feedbackPolicy(book,{...s,feedback:{key:fb.key,at:1}},cr,fb,"auto").kind).toBe("skip");
  expect(feedbackPolicy(undefined,s,cr,fb,"auto").kind).toBe("check");
});
it("does not reopen the same occurrence or bypass the status flow",()=>{
  const scoped={...book,rules:[{ ...rule,trigger:"taskFlow" as const,action:"transition" as const,where:{status:"In Review"} }]};
  expect(taskPolicy(scoped,s,cr,"In Review").kind).toBe("ask");
  expect(taskPolicy(scoped,s,cr,"To Do").kind).toBe("legacy");
  expect(taskPolicy(scoped,s,cr,undefined).kind).toBe("check");
});
it("polls only enabled projects still explicitly selected",()=>{
  const review={...rule,trigger:"reviewRequested" as const,action:"notify" as const};
  expect(reviewPollIds({...book,rules:[review]},["a","b"])).toEqual(["a"]);
  expect(reviewPollIds({...book,rules:[review]},["b"])).toEqual([]);
  expect(reviewPollIds({...book,rules:[{...review,mode:"off"}]},["a"])).toEqual([]);
});

it("only replaces the requested scopes and rejects a new identity", () => {
  const scope = { edition: EDITION.id, instance: book.base, userId: 7, projectId: 17 };
  const a = { scope, localProjectIds: ["a"], state:"complete" as const, rows:[], checkedAt:10 };
  const b = { ...a, localProjectIds:["b"], scope:{ ...scope, projectId:18 } };
  const other = { ...a, scope:{...scope,userId:8} };
  expect(mergePoll([a,b], [{...a,checkedAt:20}], book, [rule])).toEqual([b,{...a,checkedAt:20}]);
  expect(mergePoll([a,b], [other], book, [rule]).map(batch=>batch.state)).toEqual(["complete","denied"]);
  expect(mergePoll([a,b], [], book, [rule])[1].state).toBe("denied");
  const denied={ ...a,scope:null,state:"denied" as const,rows:[],checkedAt:null };
  const both=[{...rule,projectIds:["a","b"],remoteIds:[17,18]}];
  expect(mergePoll([a,b],[denied,b],book,both)).toEqual([denied,b]);
  expect(mergePoll([a,b],[{...denied,localProjectIds:["c"]},b],book,both)).toHaveLength(1);
});

it("only suggests cleanup for a merged MR with verified ownership", () => {
  const custom = { ...rule, trigger:"merged" as const, instructions:"", action:"suggestArchive" as const };
  const scoped = { ...book, rules:[custom] };
  expect(mergedSuggestion(scoped, s, cr, "merged")).toBe(custom);
  expect(mergedSuggestion(scoped, s, cr, "open")).toBeUndefined();
  expect(mergedSuggestion(scoped, s, { ...cr, role:"other" }, "merged")).toBeUndefined();
  expect(mergedSuggestion(scoped, s, undefined, "merged")).toBeUndefined();
});

it("deduplicates an occurrence across two folders of the same project only", () => {
  const other = { ...s, id:"b", projectId:"b", automation:{keys:[fb.key],count:0} };
  const sessions = [s,other];
  expect(handledInAnotherSession(sessions, s, fb, () => cr)).toBe(true);
  expect(handledInAnotherSession(sessions, s, fb, x => ({...cr,projectId:x.id==="s"?17:18}))).toBe(false);
  expect(handledInAnotherSession(sessions, s, fb, x => ({...cr,accountId:x.id==="s"?7:8}))).toBe(false);
});

it("checks identity only for a local match or an alias on the same instance", () => {
  const other = {...s, projectId:"b"};
  const foreign = {...cr, role:"other" as const, projectId:18};
  expect(feedbackPolicy(book,other,foreign,fb,"auto").kind).toBe("legacy");
  expect(feedbackPolicy(book,other,{...cr,instance:"https://another.example"},fb,"auto").kind).toBe("legacy");
  expect(feedbackPolicy(book,other,{...cr,role:"other"},fb,"auto").kind).toBe("check");
  expect(feedbackPolicy(book,other,cr,fb,"auto").kind).toBe("ask");
  expect(feedbackPolicy(book,s,foreign,fb,"auto").kind).toBe("check");
});

it("inherits QA and status rules from the same origin before the MR is available", () => {
  const alias = { ...s, projectId:"b" };
  const qa = { ...rule, trigger:"qa" as const };
  const task = {...rule, trigger:"taskFlow" as const,action:"transition" as const,instructions:""};
  const active = { ...book, rules:[qa,task], cardRemotes:{a:17,b:17,other:0,unknown:null} };
  const back = {kind:"mepro" as const,key:"mepro:PI-2:1"};
  expect(feedbackPolicy(active,alias,undefined,back,"auto").kind).toBe("ask");
  expect(taskPolicy(active,alias,undefined,"To Do").kind).toBe("ask");
  expect(taskPolicy(active,{...alias,projectId:"other"},undefined,"To Do").kind).toBe("legacy");
  expect(taskPolicy(active,{...alias,projectId:"unknown"},undefined,"To Do").kind).toBe("check");
  expect(taskPolicy(active,alias,{...cr,projectId:19},"To Do").kind).toBe("check");
});

it("keeps QA with the session while an automatic review is running",()=>{
  const review={...templateRule("reviewRequested"),action:"privateReview" as const,profileId:"review",
    id:"2",mode:"auto" as const,version:1,projectIds:["a"],remoteIds:[17]};
  const active={...book,rules:[review]};
  expect(feedbackPolicy(active,s,cr,{kind:"mepro",key:"qa:x"},"auto")).toEqual({kind:"legacy",mode:"auto"});
  expect(reviewPollIds(active,["a"])).toEqual(["a"]);
});
