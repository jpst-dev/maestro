import { expect, it } from "vitest";
import { publicationError, publicationLabel, interruptedOutcomes, PublicationDrafts, bodyError, canComment, sameDrafts, selectedDrafts, type Draft } from "./reviewPublication";
import type { Patch } from "./reviewSession";

const position={oldPath:"a",newPath:"b",side:"old" as const,line:2};
const draft:Draft={index:0,body:"Keep this check",position};
it("rejects blank, oversized and quick actions, including following whitespace or a newline",()=>{
  for(const text of ["", "  ", "a\0b","é".repeat(4001), " /approve", "ok\r/merge", "a\n \t/close", "ok\u2028/assign @other"]) expect(bodyError(text)).toBeTruthy();
  expect(bodyError("Check the a/b ratio.")).toBe("");
});
it("requires the exact side and path of a changed line even after a rename",()=>{
  const files:Patch[]=[{oldPath:"a",newPath:"b",reason:null,lines:[
    {old:1,new:1,text:"context"},{old:2,new:null,text:"removed"},{old:null,new:3,text:"added"}]}];
  expect(canComment(files,position)).toBe(true);
  expect(canComment(files,{...position,side:"new",line:3})).toBe(true);
  expect(canComment(files,{...position,line:1})).toBe(false);
  expect(canComment(files,{...position,newPath:"a"})).toBe(false);
  expect(canComment([{...files[0],reason:"partial"}],position)).toBe(false);
});
it("invalidates changed drafts and allows reselection only after a confirmed rejection or no attempt",()=>{
  const items=[0,1,2,3].map(index=>({...draft,index}));
  expect(sameDrafts(items,items.map(d=>({...d})))).toBe(true);
  expect(sameDrafts(items,[{...draft,body:"changed"},...items.slice(1)])).toBe(false);
  expect(sameDrafts(items,items.slice(1))).toBe(false);
  expect(sameDrafts([draft],[{...draft,position:{...position,line:3}}])).toBe(false);
  const rows=(["sent","uncertain","failed","notAttempted"] as const).map((state,index)=>({index,state}));
  expect(selectedDrafts(items,new Set(),rows)).toEqual([]);
  expect(selectedDrafts(items,new Set([0,1,2,3]),rows).map(d=>d.index)).toEqual([2,3]);
});

it("confirms normalized text, keeping indentation and permitting code comments only",()=>{
  const items=[{...draft,body:"  text  \r\n// note\n/* ok */ \t\n"}];
  const [sent]=selectedDrafts(items,new Set([0]),[]);
  expect(sent.body).toBe("  text  \n// note\n/* ok */");
  expect(items[0].body).toContain("\r");
  expect(bodyError(sent.body)).toBe("");
  expect(bodyError("// note\n /close")).toBeTruthy();
});
it("reports only known preflight failures as not attempted",()=>{
  for(const code of ["busy","expired","already","storage"])
    expect(interruptedOutcomes([draft],code)).toEqual([{index:0,state:"notAttempted",reason:code}]);
  expect(interruptedOutcomes([draft],"incomplete")[0].state).toBe("uncertain");
});
it("keeps edits across temporary staleness only for the original review, version, run and grant",()=>{
  const cache=new PublicationDrafts();
  const run={reviewId:"mr",revision:"v",id:"run",card:{key:"X",grant:"g"}};
  const edited={...draft,body:"Edited"};
  cache.save(run,17,[edited]);
  cache.prune([{id:"mr",revision:"v",stale:true}]);
  expect(cache.read(run,17)).toEqual([edited]);
  expect(cache.read({...run,id:"other"},17)).toBeUndefined();
  expect(cache.read({...run,reviewId:"other"},17)).toBeUndefined();
  expect(cache.read({...run,card:{key:"X",grant:"new"}},17)).toBeUndefined();
  expect(cache.read(run,18)).toBeUndefined();
  cache.prune([{id:"mr",revision:"v2",stale:false}]);
  expect(cache.read(run,17)).toBeUndefined();
  cache.save(run,17,[edited]);
  cache.prune([]);
  expect(cache.read(run,17)).toBeUndefined();
  cache.save(run,17,[edited]);
  cache.revoke("g");
  expect(cache.read(run,17)).toBeUndefined();
});

it("does not present an analysis suggestion as the sent text after reopening the app",()=>{
  const cache=new PublicationDrafts();
  const run={reviewId:"mr",revision:"v",id:"run"};
  cache.save(run,17,[draft,{...draft,index:1}],[0]);
  cache.save(run,17,[draft,{...draft,index:1,body:"Edited"}]);
  expect(cache.submitted(run,17,0)).toBe(true);
  expect(cache.submitted(run,17,1)).toBe(false);
  expect(new PublicationDrafts().submitted(run,17,0)).toBe(false);
});

it("identifies the blocked line and keeps unrelated findings available",()=>{
  const items=[draft,{...draft,index:1,position:{...position,line:8}}];
  expect(publicationLabel.blocked).toBe("Envio incerto nesta linha");
  expect(selectedDrafts(items,new Set([0,1]),[{index:1,state:"blocked"}])).toEqual([draft]);
});
it("explains recovery without requiring files from the source tree",()=>{
  expect(publicationError("receipts")).not.toContain("docs/");
  expect(publicationError("receipts")).toMatch(/não apague/i);
  expect(publicationError("incomplete")).toMatch(/conexão/i);
});
