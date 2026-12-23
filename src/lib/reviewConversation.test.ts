import { expect, it, vi } from "vitest";
import { beginReviewListing, confirmRead, questionProtected, questionText, clearDrafts, sameAuthorization, draftKey, currentRequirement, messages, questionError, type Requirement } from "./reviewConversation";
import { askReview, previewRequirement } from "./reviewApi";
import { invoke } from "./diagnostics";
import type { ReviewRun, ReviewSnapshot } from "./reviewSession";

vi.mock("./diagnostics", () => ({ invoke: vi.fn() }));
const mr = {id:"user7/4821",revision:"abc",title:"Correção",stale:false};
const data = {...mr,receipt:"snapshot"} as unknown as ReviewSnapshot;
const card: Requirement = {...mr,key:"PI-1",description:"private",grant:"permit",stamp:"stamp",project:true,history:[]};
const turn = {id:"run",reviewId:mr.id,revision:mr.revision,state:"partial",turn:{question:"Q",answer:"A"}} as ReviewRun;

it("draft_per_version", () => {
  const drafts = new Map([[draftKey(mr),"first"]]);
  for (const other of [{...mr,id:"user8/4821"},{...mr,id:"user7/4825"},{...mr,revision:"v2"}])
    expect(drafts.has(draftKey(other))).toBe(false);
  expect(drafts.get(draftKey({...mr}))).toBe("first");
});
it("late_answer_wrong_tab",async()=>{
  for(const response of [{...turn,reviewId:"elsewhere"},{...turn,revision:"old"},{...turn,id:"cancelled"},{...turn,turn:null}]) {
    vi.mocked(invoke).mockResolvedValueOnce(response);
    await expect(askReview(data,"run","Q",null)).rejects.toMatchObject({code:"changed"});
  }
});
it("project_consent_revoked",async()=>{
  expect(currentRequirement(mr,"PI-1",card)).toBe(card);
  expect(currentRequirement(mr,"PI-1",{...card,grant:null})).toBeNull();
  expect(currentRequirement({...mr,stale:true},"PI-1",card)).toBeNull();
  expect(currentRequirement({...mr,revision:"v2"},"PI-1",card)).toBeNull();
  expect(currentRequirement(mr,"PI-2",card)).toBeNull();
  vi.mocked(invoke).mockResolvedValueOnce({...turn,card:{key:"PI-1",grant:"permit"}});
  await askReview(data,"run","Q",card);
  const request=vi.mocked(invoke).mock.lastCall?.[1];
  expect(request).toMatchObject({request:{card:{key:"PI-1",stamp:"stamp",grant:"permit"}}});
  expect(JSON.stringify(request)).not.toContain("private");
});
it("personal_without_mepro",async()=>{
  vi.mocked(invoke).mockResolvedValueOnce(turn);
  expect(await askReview(data,"run","Q",null)).toEqual(turn);
  expect(invoke).toHaveBeenLastCalledWith("analyze_review",expect.objectContaining({request:{question:"Q",card:null}}));
});
it("rejects a preview for another link and messages from a different revision",async()=>{
  vi.mocked(invoke).mockResolvedValueOnce({...card,key:"PI-2"});
  await expect(previewRequirement(mr,"PI-1","preview")).rejects.toMatchObject({code:"context_changed"});
  expect(messages(mr,[turn,{...turn,revision:"r2"},{...turn,reviewId:"elsewhere"}])).toEqual([turn]);
});
it("checks question length in UTF-8",()=>{
  expect(questionError("  ")).toBeTruthy();
  expect(questionError("á".repeat(2001))).toBeTruthy();
  expect(questionError("test")).toBe("");
});
it("only clears drafts present at confirmation in the requested scope",()=>{
  const current=draftKey(mr),prev=draftKey({...mr,revision:"old"}),other=draftKey({...mr,id:"other"});
  const drafts=new Map([[current,"draft"],[prev,"older"],[other,"different"]]);
  const confirmed=new Map(drafts);
  drafts.set(current,"new question");
  clearDrafts(drafts,confirmed,mr,false);
  expect(drafts.get(current)).toBe("new question");
  clearDrafts(drafts,confirmed,mr,true);
  expect(drafts.has(prev)).toBe(false);
  expect(drafts.get(current)).toBe("new question");
  expect(drafts.get(other)).toBe("different");
});
it("invalidates an active card request on link loss, edited description or grant change",()=>{
  expect(sameAuthorization(card,null)).toBe(false);
  expect(sameAuthorization(card,{...card,stamp:"new"})).toBe(false);
  expect(sameAuthorization(card,{...card,grant:"new"})).toBe(false);
  expect(sameAuthorization(card,{...card})).toBe(true);
});

it("requires the exact diff and card authorization before revealing a saved question",()=>{
  const snapshot={...data,diff:{versionId:8}} as ReviewSnapshot;
  const saved={text:"private",version:8,card};
  expect(questionText(saved,null,card)).toBe("");
  expect(questionText(saved,snapshot,null)).toBe("");
  for(const change of [{grant:"other"},{stamp:"other"},{key:"PI-2"}]){
    expect(questionText(saved,snapshot,{...card,...change})).toBe("");
  }
  expect(questionText({...saved,version:7},snapshot,card)).toBe("");
  expect(questionText(saved,snapshot,card)).toBe("private");
  expect(questionText({...saved,card:null},snapshot,null)).toBe("private");
});

it("protects only hidden card questions, including while the diff or grant is pending",()=>{
  const saved={text:"question",version:8,card};
  const snapshot={...data,diff:{versionId:8}} as ReviewSnapshot;
  expect(questionProtected(saved,null,null,undefined)).toBe(true);
  expect(questionProtected(saved,snapshot,null,undefined)).toBe(true);
  expect(questionProtected(saved,snapshot,{...card,stamp:"changed"},undefined)).toBe(true);
  expect(questionProtected(saved,snapshot,{...card,grant:"other"},undefined)).toBe(true);
  expect(questionProtected(saved,snapshot,card,undefined)).toBe(false);
  expect(questionProtected(saved,snapshot,null,saved)).toBe(false);
  expect(questionProtected({...saved,card:null},null,null,undefined)).toBe(false);
});

it("a fresh read proves project access but only the same MR proves assignment",()=>{
  const scope={edition:"me" as const,instance:"https://git.example",userId:7,projectId:1};
  const old={id:"1",scope,projectConfirmed:false};
  const sibling={...old,id:"2"};
  const other={...old,scope:{...scope,projectId:2},id:"3"};
  const next={...old};
  const later={...old};
  const reads=new Set([old,sibling,other,next,later]);
  confirmRead(reads,next);
  expect(reads.has(old)).toBe(false);
  expect(reads.has(sibling)).toBe(true);
  expect(sibling.projectConfirmed).toBe(true);
  expect(other.projectConfirmed).toBe(false);
  expect(later.projectConfirmed).toBe(false);
});

it("a listing only supersedes earlier reads on a confirmed remote, including across successive rules",()=>{
  const scope={edition:"me" as const,instance:"https://git.example",userId:7,projectId:17};
  const old={id:"mr",scope,projectConfirmed:false};
  const second={...old,scope:{...scope,projectId:18}};
  const reads=new Set([old,second]);
  const firstResult=beginReviewListing(reads);
  const between={...second};
  reads.add(between);
  const secondResult=beginReviewListing(reads);
  const later={...old};
  reads.add(later);
  const a={scope,localProjectIds:["a"],state:"complete" as const,rows:[],checkedAt:1};
  firstResult([a]);
  expect([...reads]).toEqual([second,between,later]);
  secondResult([{...a,scope:second.scope}]);
  expect([...reads]).toEqual([later]);
  const finish=beginReviewListing(reads);
  for(const changed of [{edition:"personal" as const},{instance:"https://other"},{userId:8},{projectId:18}]){
    finish([{...a,scope:{...scope,...changed}}]);
    expect(reads.has(later)).toBe(true);
  }
  finish([a,{...a,state:"denied"}]);
  expect(reads.has(later)).toBe(true);
});

it("a success superseded by a listing cannot retire a later refusal",()=>{
  const scope={edition:"me" as const,instance:"https://git.example",userId:7,projectId:17};
  const old={id:"mr",scope,projectConfirmed:false};
  const reads=new Set([old]);
  const confirm=beginReviewListing(reads);
  const newer={...old},sibling={...old,id:"other"};
  reads.add(newer);
  reads.add(sibling);
  confirm([{scope,localProjectIds:["a"],state:"complete",rows:[],checkedAt:1}]);
  expect(reads.has(old)).toBe(false);
  confirmRead(reads,old);
  expect(reads.has(newer)).toBe(true);
  expect(sibling.projectConfirmed).toBe(false);
});
