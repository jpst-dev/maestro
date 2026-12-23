import { beginReviewListing } from "./reviewConversation";
import type { RuleBook } from "./automationApi";
import type { Rule } from "./rulePolicy";
import type { IncomingReview, ReviewBatch, ReviewChange } from "./incomingReviews";
import { expect, it } from "vitest";
import type { Session } from "../types";
import { templateRule } from "./rulePolicy";
import { EDITION } from "./edition";
import { preparePoll, reviewRefresh, strongerFailure, handledInAnotherSession, mergedSuggestion, feedbackPolicy, taskPolicy, reviewPollIds } from "./ruleRuntime";

const mergePoll=(previous:ReviewBatch[],next:ReviewBatch[],book:RuleBook,rules:Rule[],changes?:ReviewChange[])=>
  preparePoll(next,book,rules)(previous,changes);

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
  expect(mergePoll([a,b], [other], book, [rule]).map(batch=>batch.state)).toEqual(["denied"]);
  expect(mergePoll([a,b], [], book, [rule])[1]).toMatchObject({state:"error",scope:null,rows:[]});
  const denied={ ...a,scope:null,state:"denied" as const,rows:[],checkedAt:null };
  const pending={...denied,state:"error" as const,localProjectIds:["a","b"]};
  expect(mergePoll([pending],[a],book,[rule])).toEqual([{...pending,localProjectIds:["b"]},a]);
  const both=[{...rule,projectIds:["a","b"],remoteIds:[17,18]}];
  expect(mergePoll([a,b],[denied,b],book,both)).toEqual([denied,b]);
  const old={...b,checkedAt:1};
  const changes=[{kind:"remove" as const,id:"a/1"},{kind:"complete" as const,id:"b/1",revision:"v1",done:true}];
  expect(mergePoll([a,b],[denied,old],book,both,changes)).toEqual([denied,old]);
  expect(mergePoll([a,b],[a,old],book,both,changes)).toEqual([a,old]);
  const row={id:"b/1",revision:"v1",scope:b.scope,done:true,attention:null} as IncomingReview;
  const prior={...b,rows:[row]};
  const removed={...a,rows:[{...row,id:"a/1",scope:a.scope}]};
  for(const rows of [[],[{...row,revision:"v2"}],[{...row,revision:null}]]){
    const result=mergePoll([a,prior],[removed,{...b,rows}],book,both,changes);
    expect(result.flatMap(batch=>batch.rows)).toEqual(rows);
  }
  const detached={...b,scope:{...b.scope,projectId:19}};
  const lost=mergePoll([a,prior],[removed,detached],book,both,changes);
  expect(lost.find(batch=>batch.localProjectIds.includes("b"))).toMatchObject({loss:"binding",rows:[]});
  const outdated={...b,rows:[{...row,done:false}]};
  expect(mergePoll([a,prior],[removed,outdated],book,both,changes).flatMap(batch=>batch.rows)).toEqual([row]);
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

it("separates a failed review check from a confirmed refusal in a multi-project rule",()=>{
  const both=[{...rule,projectIds:["a","b"],remoteIds:[17,18]}];
  const failure={scope:null,localProjectIds:["a"],state:"denied" as const,rows:[],checkedAt:null};
  const uncertain={...failure,localProjectIds:["b"],state:"error" as const};
  expect(mergePoll([], [failure,uncertain],book,both)).toEqual([failure,uncertain]);
  expect(mergePoll([], [failure],book,both).map(b=>b.state)).toEqual(["denied","error"]);
});

it("invalidates the entire account when a poll observes a different user, even outside the rule",()=>{
  const a={scope:{edition:EDITION.id,instance:book.base,userId:7,projectId:17},localProjectIds:["a"],state:"complete" as const,rows:[],checkedAt:1};
  const b={...a,scope:{...a.scope,projectId:18},localProjectIds:["b"]};
  for(const next of [{...a,scope:{...a.scope,userId:8}},
    {...a,scope:null,state:"denied" as const,loss:"account" as const}]) {
    const result=mergePoll([a,b],[next],book,[rule]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({state:"denied",loss:"account",scope:null,rows:[]});
    expect(result[0].localProjectIds.sort()).toEqual(["a","b"]);
    const recovered=mergePoll(result,[a],book,[rule]);
    for(const batches of [recovered,mergePoll(recovered,[a],book,[rule])]){
      expect(batches.some(b=>b.loss==="account")).toBe(false);
      expect(batches).toEqual([expect.objectContaining({state:"denied",localProjectIds:["b"],rows:[]}),a]);
    }
  }
});

it("separates account evidence from rows invalidated by completion, removal or recovery",()=>{
  expect(reviewRefresh(3,4,3,true)).toBe("obsolete");
  expect(reviewRefresh(3,4,-1,false)).toBe("obsolete");
  expect(reviewRefresh(3,3,3,false)).toBe("identity");
  expect(reviewRefresh(3,3,3,true)).toBe("identity");
  expect(reviewRefresh(3,3,2,true)).toBe("reconcile");
  expect(reviewRefresh(3,3,2,false)).toBe("all");
});

it("never weakens proven account loss when another operation fails",()=>{
  const account={state:"denied" as const,loss:"account" as const,localProjectIds:["a"],scope:null,rows:[],checkedAt:null};
  const transient={...account,state:"error" as const,loss:"credential" as const};
  expect(strongerFailure([account],transient)).toEqual([account]);
  expect(strongerFailure([transient],account)).toEqual([account]);
  expect(strongerFailure([],transient)).toEqual([transient]);
});

it("merges a local removal and cleanup with verified copies and new independent rows",()=>{
  const scope={edition:EDITION.id,instance:book.base,userId:7,projectId:17};
  const row={id:"a/1",localProjectIds:["a"],revision:"v1",scope,automatic:{partial:true}} as IncomingReview;
  const removed={...row,id:"a/2"},fresh={...row,id:"a/3"};
  const a={scope,localProjectIds:["a"],state:"complete" as const,rows:[row,removed,fresh],checkedAt:20};
  const previous=[{...a,localProjectIds:["a","b"],rows:[row],checkedAt:10}];
  const changes=[{kind:"remove" as const,id:removed.id},{kind:"clear" as const,id:row.id,revision:"v1"}];
  const both=[{...rule,projectIds:["a","b"],remoteIds:[17,17]}];
  for(const loss of ["binding","lookup",undefined] as const){
    const b={scope:null,localProjectIds:["b"],state:loss?"denied" as const:"error" as const,loss,rows:[],checkedAt:null};
    for(const next of [[a,b],[b,a]]){
      const result=mergePoll(previous,next,book,both,changes);
      expect(result.flatMap(batch=>batch.rows)).toEqual([{...row,automatic:undefined},fresh]);
      expect(result.find(batch=>batch.scope)?.localProjectIds).toEqual(["a"]);
    }
    const scoped={...b,scope,loss:undefined,state:"error" as const};
    for(const next of [[scoped,a],[a,scoped]]){
      expect(mergePoll(previous,next,book,both,changes).flatMap(batch=>batch.rows)).toEqual([{...row,automatic:undefined},fresh]);
    }
    expect(mergePoll(previous,[a,{...b,scope,state:"denied"}],book,both,changes).flatMap(batch=>batch.rows)).toEqual([]);
  }
});

it("only the accepted part of this rule listing supersedes pending refusals",()=>{
  const scope={edition:EDITION.id,instance:book.base,userId:7,projectId:17};
  const a={scope,localProjectIds:["a"],state:"complete" as const,rows:[],checkedAt:1};
  const b={...a,scope:{...scope,projectId:18},localProjectIds:["b"]};
  const both=[{...rule,projectIds:["a","b"],remoteIds:[17,18]}];
  const check=(next:ReviewBatch[],rules=both)=>{
    const first={scope,id:"a/1",projectConfirmed:false};
    const second={scope:b.scope,id:"b/1",projectConfirmed:false};
    const reads=new Set([first,second]);
    const listing=beginReviewListing(reads);
    const newer={...first};
    reads.add(newer);
    const merge=preparePoll(next,book,rules,listing);
    const remaining=[...reads];
    // React can replay an updater. Confirmation must have happened before it runs.
    const result=merge([a,b]);
    expect(merge([a,b])).toEqual(result);
    expect([...reads]).toEqual(remaining);
    expect(reads.has(newer)).toBe(true);
    return [reads.has(first),reads.has(second)];
  };
  expect(check([a,b])).toEqual([false,false]);
  expect(check([a],[rule])).toEqual([false,true]);
  expect(check([a,{...b,state:"error"}])).toEqual([false,true]);
  const copies=[{...rule,projectIds:["a","b"],remoteIds:[17,17]}];
  expect(check([a,{...b,scope:null,state:"denied",loss:"binding"}],copies)).toEqual([false,true]);
  expect(check([a,{...b,scope,state:"denied"}],copies)).toEqual([true,true]);
  const badRow={scope:b.scope} as IncomingReview;
  const invalid:ReviewBatch[][]=[
    [],[a],[a,a],[{...a,rows:[badRow]},b],
    [{...a,localProjectIds:["b"]},{...b,localProjectIds:["a"]}],
    [a,{...b,scope:{...scope,userId:8}}],
    [a,{...b,scope:null,state:"error",loss:"credential"}],
    [a,{...b,scope:null,state:"denied",loss:"account"}],
  ];
  for(const next of invalid)expect(check(next),JSON.stringify(next)).toEqual([true,true]);
});
