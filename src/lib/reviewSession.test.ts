import { expect, it, vi } from "vitest";
import { analyzeReview, cancelReviewRun, readReviewDiff } from "./reviewApi";
import { invoke } from "./diagnostics";
import { analysisBlock, fileChange, historyFor, ReviewError, type ReviewSnapshot, type ReviewRun } from "./reviewSession";

vi.mock("./diagnostics", () => ({ invoke: vi.fn() }));
const mr = { id:"project/42", revision:"r1", stale:false };
const data:ReviewSnapshot = { id:mr.id, revision:"r1", receipt:"abc", blocked:null, history:[], recovered:false,
  runner:{installed:"2.1.353", verified:["2.1.353"]},
  profile:{id:"review", instructions:"Check",model:"sonnet",effort:"high"},
  diff:{versionId:42,omitted:[],files:[{newPath:"a",oldPath:"a",reason:null,lines:[{old:null,new:1,text:"changed"}]}]} };

it("open_has_no_side_effects beyond the versioned read", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(data);
  expect(await readReviewDiff(mr.id,"r1")).toEqual(data);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read_review_diff",{id:mr.id,revision:"r1"});
});
it("binds manual analysis to the receipt and cancels only that run", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({id:"run",reviewId:mr.id,revision:"r1",state:"complete"});
  await analyzeReview(data,"run");
  expect(invoke).toHaveBeenLastCalledWith("analyze_review",{id:mr.id,revision:"r1",stamp:"abc",profileId:"review",runId:"run"});
  await cancelReviewRun("run");
  expect(invoke).toHaveBeenLastCalledWith("cancel_review_run",{runId:"run"});
});
it("rejects late results from another account or revision", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({...data,id:"other"});
  await expect(readReviewDiff(mr.id,"r1")).rejects.toMatchObject({code:"changed"});
  vi.mocked(invoke).mockResolvedValueOnce({id:"run",reviewId:mr.id,revision:"other",state:"complete"});
  await expect(analyzeReview(data,"run")).rejects.toMatchObject({code:"changed"});
});
it("blocks empty, stale, unsafe and unavailable reviews", () => {
  expect(analysisBlock(mr,data)).toBe("");
  expect(analysisBlock({...mr,stale:true},data)).toBeTruthy();
  for (const patch of [{revision:"r2"},{blocked:"unsafe"},{profile:null},{history:null},{diff:{...data.diff,files:[]}}]) {
    expect(analysisBlock(mr,{...data,...patch})).toBeTruthy();
  }
});
it("keeps other versions historical and other accounts out", () => {
  const run={id:"a",reviewId:mr.id,revision:"r1",state:"partial"} as ReviewRun;
  const history=historyFor(mr,[{...run,id:"other",reviewId:"elsewhere"},{...run,id:"old",revision:"r0"},run]);
  expect(history.map(r=>[r.id,r.state])).toEqual([["old","stale"],["a","partial"]]);
});

it("explains installed and verified versions and distinguishes newer local history", () => {
  const blocked = analysisBlock(mr, {...data, runner:{...data.runner, installed:"2.1.999"}});
  expect(blocked).toContain("2.1.999");
  expect(blocked).toContain("2.1.353");
  expect(analysisBlock(mr, {...data, runner:{...data.runner,installed:null}})).toContain("Windows");
  expect(analysisBlock(mr, {...data, blocked:"newer_history",history:null})).toContain("mais recente");
  expect(analysisBlock(mr, {...data, recovered:true})).toBe("");
});

it("explains isolation failures using only fixed, non-sensitive criteria", () => {
  expect(new ReviewError("unsafe_preparation_timeout").message).toContain("preparar os dados");
  expect(new ReviewError("unsafe_policy_pending").message).toContain("aguardava");
  expect(new ReviewError("unsafe_settings_sources").message).toContain("fonte");
  expect(new ReviewError("unsafe_policy_failed").message).toContain("política");
  expect(new ReviewError("unsafe_context_tools").message).toContain("ferramentas");
  expect(new ReviewError("unsafe_private-value").message).not.toContain("private-value");
});

it("diz o que aconteceu com o arquivo pelas linhas do diff", () => {
  const patch = (lines: [number | null, number | null][], over = {}) => ({ oldPath: "a.cs", newPath: "a.cs", reason: null, lines: lines.map(([o, n]) => ({ old: o, new: n, text: "" })), ...over });
  expect(fileChange(patch([[1, 1], [2, null], [null, 2], [null, 3]]))).toEqual({ letter: "M", label: "Modificado", added: 2, removed: 1 });
  expect(fileChange(patch([[null, 1], [null, 2]]))).toMatchObject({ letter: "A", added: 2, removed: 0 });
  expect(fileChange(patch([[1, null]]))).toMatchObject({ letter: "D", removed: 1 });
  expect(fileChange(patch([[1, 1]], { newPath: "b.cs" }))).toMatchObject({ letter: "R", label: "Renomeado" });
  // Sem as linhas, o app não sabe o que mudou.
  expect(fileChange(patch([], { reason: "Arquivo binário" }))).toBeNull();
});
