import { it, expect, vi } from "vitest";
import type { ReviewRun } from "./reviewSession";
import { ReviewError } from "./reviewSession";
import { investigationContext, investigationError, samePreview } from "./reviewInvestigation";
import { prepareInvestigation, startInvestigation, requestCleanup, discardInvestigation } from "./reviewApi";
import { invoke } from "./diagnostics";
vi.mock("./diagnostics",()=>({invoke:vi.fn(async()=>({}))}));

const target={id:"one/42",revision:"v",versionId:12,sha:"a".repeat(40)};
it("keeps same IID in different projects, stale versions and card context out",()=>{
  const run={reviewId:target.id,revision:"v",state:"complete",findings:[{impact:"test"}]} as ReviewRun;
  expect(investigationContext(target,run)).toEqual(run.findings);
  for(const change of [{reviewId:"two/42"},{revision:"old"},{state:"stale" as const},{card:{key:"P-1",grant:"x"}}])
    expect(investigationContext(target,{...run,...change})).toEqual([]);
  for(const change of [{id:"two/42"},{revision:"old"},{sha:"different"},{versionId:13}])
    expect(samePreview(target,{...target,...change})).toBe(false);
  expect(samePreview(target,target)).toBe(true);
});
it("tells new files apart from a failed ownership check",()=>{
  expect(investigationError(new ReviewError("investigation_extra"))).toContain("arquivos ou pastas");
  expect(investigationError(new ReviewError("investigation_dirty"))).toContain("origem");
});
it("explains why a safe local repository could not be selected",()=>{
  for(const [code,reason] of [["git","2.45"],["owner","proprietário"],["missing","referência"],["temporary","temporariamente"],["removing","limpeza"]]){
    expect(investigationError(new ReviewError("investigation_"+code))).toContain(reason);
  }
});
it("passes only identifiers to the investigation commands",async()=>{
  await prepareInvestigation(target.id,target.revision);
  await discardInvestigation("cancelled");
  await startInvestigation("approved");
  await requestCleanup("reader");
  await discardInvestigation("cleanup");
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["prepare_investigation",{id:target.id,revision:"v"}],
    ["discard_investigation",{token:"cancelled"}],
    ["start_investigation",{previewId:"approved"}],
    ["request_cleanup",{investigationId:"reader"}],
    ["discard_investigation",{token:"cleanup"}],
  ]);
});

it("distinguishes local source loss, file sharing and unknown cleanup errors",()=>{
  for(const [code,reason] of [["source","origem"],["in_use","em uso"],["cleanup_failed","concluir a limpeza"]])
    expect(investigationError(new ReviewError("investigation_"+code))).toContain(reason);
  expect(investigationError(new ReviewError("investigation_cleanup_failed"))).not.toContain("em uso");
});

it("offers offline recovery after a locked or interrupted removal",()=>{
  for (const code of ["investigation_in_use","investigation_cleanup_failed"])
    expect(investigationError(new ReviewError(code))).toContain("Tarefas → Ambientes locais");
});
it("does not describe an unconfirmed origin as a revocation",()=>{
  expect(new ReviewError("investigation_unconfirmed").message).toContain("Confira o diff novamente");
});
