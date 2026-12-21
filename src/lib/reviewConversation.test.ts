import { expect, it, vi } from "vitest";
import { clearDrafts, sameAuthorization, draftKey, currentRequirement, messages, questionError, type Requirement } from "./reviewConversation";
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
