import { expect, it } from "vitest";
import { publicationError, publicationLabel, interruptedOutcomes, PublicationDrafts, bodyError, canComment, sameDrafts, selectedDrafts, type Draft } from "./reviewPublication";
import { reviewDraftRow, mergeBatches, type ReviewBatch } from "./incomingReviews";
import { preparePoll } from "./ruleRuntime";
import { templateRule } from "./rulePolicy";
import { EDITION } from "./edition";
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
const scope={userId:7,projectId:11,instance:"https://git.example",edition:"me" as const};
const target={scope,localProjectIds:["a"]};
const run={reviewId:"mr",revision:"v",id:"run",card:{key:"X",grant:"g"}};
function batch(state:ReviewBatch["state"]="complete", revision:string|null="v", project=target):ReviewBatch {
  return {...project,state,scope:state==="error"?null:project.scope,checkedAt:state==="complete"?1:null,
    rows:state==="error"||state==="denied"?[]:[{...project,id:project.scope.projectId===11?"mr":"other",revision,iid:42} as ReviewBatch["rows"][number]]};
}

it("suspends an edit on repeated failures and rejects a late check even after recovery",()=>{
  const cache=new PublicationDrafts();
  cache.save(run,17,[draft],target);
  const first=cache.reference(run,17)!;
  expect(JSON.stringify(first)).not.toContain(draft.body);
  expect(first.positions).toEqual([position]);
  for(const failure of [batch("stale"),batch("error"),batch("error"),batch("complete",null)]){
    cache.reconcile([failure]);
    expect(cache.restore(run,17,first)).toBeUndefined();
    expect(cache.suspended()).toBe(true);
  }
  const during=cache.reference(run,17)!;
  cache.reconcile([batch()]);
  expect(cache.restore(run,17,during)).toBeUndefined();
  expect(cache.restore(run,17,first)).toBeUndefined();
  const fresh=cache.reference(run,17)!;
  expect(cache.restore(run,17,fresh)).toEqual([draft]);
  expect(cache.reference({...run,id:"other"},17)).toBeUndefined();
  expect(cache.reference({...run,reviewId:"other"},17)).toBeUndefined();
  expect(cache.reference({...run,card:{key:"X",grant:"new"}},17)).toBeUndefined();
  expect(cache.reference(run,18)).toBeUndefined();
  cache.revoke("g");
  expect(cache.restore(run,17,fresh)).toBeUndefined();
});

it("discards a suspended entry on removal, access loss, account, project or revision change",()=>{
  for(const next of [[],[batch("error"),{...batch(),localProjectIds:["b"],scope:{...scope,userId:8,projectId:12}}],[batch("denied")],[{...batch(),rows:[]}],[batch("complete","v2")],
    ...[{userId:8},{projectId:12},{instance:"https://elsewhere"},{edition:"personal" as const}].map(change=>
      [{...batch(),scope:{...scope,...change}}])]){
    const cache=new PublicationDrafts();
    cache.save(run,17,[draft],target);
    cache.reconcile([batch("error")]);
    cache.reconcile(next as ReviewBatch[]);
    cache.reconcile([batch()]);
    expect(cache.reference(run,17)).toBeUndefined();
  }
});

it("isolates the same IID in two projects during failed rule checks and selective denial",()=>{
  const cache=new PublicationDrafts();
  const b={scope:{...scope,projectId:12},localProjectIds:["b"]};
  const other={...run,reviewId:"other",card:null};
  cache.save(run,17,[draft],target);
  cache.save(other,17,[{...draft,body:"second"}],b);
  cache.reconcile([{...batch("error"),localProjectIds:["a","b"]}]);
  cache.reconcile([batch("denied"),batch("complete","v",b)]);
  expect(cache.reference(run,17)).toBeUndefined();
  expect(cache.restore(other,17,cache.reference(other,17)!)?.[0].body).toBe("second");
});

it("keeps a verified sibling folder and drops a replaced diff even when its SHAs repeat",()=>{
  const cache=new PublicationDrafts();
  cache.save(run,17,[draft],{scope,localProjectIds:["a","b"]});
  cache.reconcile([batch("error"),batch("complete","v",{scope,localProjectIds:["b"]})]);
  expect(cache.suspended()).toBe(false);
  expect(cache.reference(run,17)).toBeDefined();
  cache.confirmVersion("mr","v",18);
  expect(cache.reference(run,17)).toBeUndefined();
});

it("does not present an analysis suggestion as the sent text after reopening the app",()=>{
  const cache=new PublicationDrafts();
  const run={reviewId:"mr",revision:"v",id:"run"};
  cache.save(run,17,[draft,{...draft,index:1}],target,[0]);
  cache.save(run,17,[draft,{...draft,index:1,body:"Edited"}],target);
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

it("forgets removed analyses without losing a different authorized context",()=>{
  const cache=new PublicationDrafts();
  const bare={...run,id:"bare",card:null};
  cache.save(run,17,[draft],target);
  cache.save(bare,17,[draft],target);
  cache.reconcile([batch("error")]);
  cache.reconcile([batch()]);
  cache.confirmHistory("mr","v",[],"diff");
  expect(cache.reference(bare,17)).toBeUndefined();
  expect(cache.reference(run,17)).toBeDefined();
  cache.confirmHistory("mr","v",[{...run,card:{key:"X",grant:"new"}}],"card");
  expect(cache.reference(run,17)).toBeUndefined();
});

it("isolates a card change from diff-only drafts and keeps both during an outage",()=>{
  const cache=new PublicationDrafts();
  const bare={...run,id:"bare",card:null};
  cache.save(run,17,[draft],target);
  cache.save(bare,17,[draft],target);
  cache.reconcile([batch("error")]);
  cache.invalidate("mr","v","requirement");
  expect(cache.reference(run,17)).toBeDefined();
  cache.invalidate("mr","v","context_changed");
  expect(cache.reference(run,17)).toBeUndefined();
  expect(cache.reference(bare,17)).toBeDefined();
  cache.invalidate("mr","v","changed");
  expect(cache.reference(bare,17)).toBeUndefined();
});

it("forgets only the analysis rejected at restoration",()=>{
  const cache=new PublicationDrafts();
  const other={...run,id:"other"};
  cache.save(run,17,[draft],target);
  cache.save(other,17,[draft],target);
  cache.forget(run,17);
  expect(cache.reference(run,17)).toBeUndefined();
  expect(cache.reference(other,17)).toBeDefined();
});

it("applies a late refusal only to the unverified edit that requested verification",()=>{
  for(const next of ["suspended","replaced","recovered","queue-only","suspended-again"]){
    const cache=new PublicationDrafts();
    cache.save(run,17,[draft],target);
    const ticket=cache.reference(run,17)!;
    cache.reconcile([batch("error")]);
    const during=cache.reference(run,17)!;
    expect(cache.restore(run,17,during)).toBeUndefined();
    if(next==="replaced")cache.save(run,17,[draft],target);
    cache.reconcile([batch("error")]);
    if(next==="recovered" || next==="suspended-again"){
      cache.reconcile([batch()]);
      expect(cache.restore(run,17,cache.reference(run,17)!)).toEqual([draft]);
      if(next==="suspended-again")cache.reconcile([batch("error")]);
    }
    if(next==="queue-only")cache.reconcile([batch()]);
    cache.rejectAttempt(run,17,ticket);
    expect(!!cache.reference(run,17),next).toBe(next!=="suspended" && next!=="queue-only");
  }
});

it("notifies the inbox when the last suspended edit disappears outside a poll",()=>{
  const cache=new PublicationDrafts();
  const seen:boolean[]=[];
  const stop=cache.subscribe(()=>seen.push(cache.suspended()));
  cache.save(run,17,[draft],target);
  cache.reconcile([batch("error")]);
  cache.remove(run.reviewId);
  stop();
  expect(seen).toEqual([true,false]);
});

it("uses a confirmed sibling only for local binding loss, in either order",()=>{
  const changed={scope:{...scope,projectId:12},localProjectIds:["b"]};
  const refused={...batch("denied"),localProjectIds:["b"]};
  const local={...refused,scope:null,loss:"binding" as const};
  const fork=batch("complete","v",changed);
  for(const other of [local,fork,refused,{...refused,scope:null},{...local,loss:"account" as const}]){
    for(const pair of [[batch(),other],[other,batch()]]){
      const cache=new PublicationDrafts();
      cache.save(run,17,[draft],{scope,localProjectIds:["a","b"]});
      cache.reconcile(pair);
      expect(!!cache.reference(run,17)).toBe(other===local || other===fork);
    }
  }
  for(const next of [[local],[fork],[local,batch("complete","v2")],[local,{...batch(),rows:[]}]]){
    const cache=new PublicationDrafts();
    cache.save(run,17,[draft],{scope,localProjectIds:["a","b"]});
    cache.reconcile(next);
    expect(cache.reference(run,17)).toBeUndefined();
  }
});

it("distinguishes a locked review history from a pending publication",()=>{
  expect(publicationError("history_busy")).toMatch(/histórico/i);
  expect(publicationError("history_busy")).not.toMatch(/outra publicação/i);
});

it("preserves the confirmed MR across manual and automatic sibling changes, in either order",()=>{
  const a=batch("complete","v",{scope:{...scope,edition:EDITION.id} as typeof scope,localProjectIds:["a"]});
  const previous={...a,localProjectIds:["a","b"]};
  const rule={...templateRule("reviewRequested"),id:"rule",version:1,projectIds:["a","b"],remoteIds:[11,11]};
  const book={base:scope.instance,userId:7,rules:[rule],version:1};
  const b={...a,scope:{...a.scope!,projectId:12},localProjectIds:["b"],rows:[]};
  const refused={...b,state:"denied" as const,scope:null};
  const unknown={...refused,loss:"lookup" as const};
  const refusedElsewhere={...refused,scope:b.scope};
  for(const other of [b,unknown,refusedElsewhere,refused,{...refused,scope:a.scope}]){
    for(const next of [[a,other],[other,a]]){
      for(const merged of [mergeBatches([previous],next),preparePoll(next,book,[rule])([previous])]){
        const cache=new PublicationDrafts();
        cache.save(run,17,[draft],{scope:a.scope!,localProjectIds:previous.localProjectIds});
        cache.reconcile(merged);
        cache.reconcile([previous]);
        expect(!!cache.reference(run,17),JSON.stringify(merged)).toBe(other===b || other===unknown || other===refusedElsewhere);
        expect(merged.some(r=>r.scope?.projectId===12 && r.rows.length)).toBe(false);
      }
    }
  }
  const only=new PublicationDrafts();
  only.save(run,17,[draft],{scope:a.scope!,localProjectIds:["b"]});
  only.reconcile([unknown]);
  expect(only.reference(run,17)).toBeUndefined();
});

it("retires outstanding checks on successful revalidation even without typing",()=>{
  const cache=new PublicationDrafts();
  cache.save(run,17,[draft],target);
  const ticket=cache.reference(run,17)!;
  expect(cache.restore(run,17,ticket)).toEqual([draft]);
  expect(cache.restore(run,17,ticket)).toBeUndefined();
  expect(cache.reference(run,17)?.entry).not.toBe(ticket.entry);
});

it("never offers copy on an unverified write failure",()=>{
  expect(publicationError("permission")).not.toMatch(/copi/i);
});

it("retains only the authorized scope for a pending question or link across local copies",()=>{
  const saved={...target,reviewId:"mr",revision:"v",localProjectIds:["a","b"]};
  const unavailable={...batch("error"),loss:"credential" as const};
  const copy={...batch(),localProjectIds:["b"]};
  expect(reviewDraftRow(saved,[unavailable])).toBe("suspended");
  expect(reviewDraftRow(saved,[batch("complete",null)])).toBe("suspended");
  expect(reviewDraftRow(saved,[{...unavailable,loss:"binding"},copy])).toEqual(copy.rows[0]);
  for(const next of [[batch("denied"),copy],[{...unavailable,loss:"account"}],[{...copy,rows:[]}],
    [batch("complete","v2")],[{...copy,scope:{...scope,projectId:22}}],[]]){
    expect(reviewDraftRow(saved,next as ReviewBatch[])).toBe("discard");
  }
});

it("hides only the disputed MR until a fresh listing confirms it",()=>{
  const current=batch();
  const other={...current.rows[0],id:"another"};
  const saved={...target,reviewId:"mr",revision:"v"};
  const next=mergeBatches([], [{...current,rows:[...current.rows,other]}],[{kind:"suspend",id:"mr"}]);
  expect(next[0].rows).toEqual([other]);
  expect(reviewDraftRow(saved,next)).toBe("suspended");
  expect(reviewDraftRow(saved,mergeBatches(next,[current]))).toEqual(current.rows[0]);
  expect(reviewDraftRow(saved,mergeBatches(next,[{...current,rows:[]}]))).toBe("discard");
});
