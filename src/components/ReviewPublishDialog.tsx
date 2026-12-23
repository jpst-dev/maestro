import { useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReviewItem } from "../lib/reviewInbox";
import type { Requirement } from "../lib/reviewConversation";
import { ReviewError, type ReviewRun, type ReviewSnapshot } from "../lib/reviewSession";
import { discardDiscussions, prepareDiscussions, publishDiscussions } from "../lib/reviewApi";
import { batchLimit, interruptedOutcomes, type PublicationDrafts, bodyError, canComment, editable, initialDrafts, publicationError, publicationLabel,
  sameDrafts, selectedDrafts, type Outcome, type Draft } from "../lib/reviewPublication";

type Props = {
  mr:ReviewItem; run:ReviewRun; diff:ReviewSnapshot["diff"]; card:Requirement|null;
  cache?:PublicationDrafts; account?:string|null; canWrite?:boolean;
  onInterrupted?:(rows:Outcome[])=>void;
  connectionLost?:(reason:unknown)=>boolean;
  simulation:boolean; close:()=>void; onLoss?:(code:string)=>void;
};
type Confirmation = {id:string;items:Draft[];prior?:Record<number,number>};
export function ReviewPublishDialog({mr,run,diff,card,cache,account,canWrite,simulation,close,onLoss,connectionLost,onInterrupted}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const title=useRef<HTMLHeadingElement>(null);
  const [pending,setPending]=useState(()=>cache?.reference(run,diff.versionId));
  const [items,setItems]=useState(()=>initialDrafts(run));
  const update=(drafts:Draft[],sending?:number[])=>{
    cache?.save(run,diff.versionId,drafts,mr,sending);
    setItems(drafts);
  };
  const [selected,select]=useState(new Set<number>());
  const [rows,report]=useState<Outcome[]>([]);
  const [confirmation,confirm]=useState<Confirmation>();
  const [busy,work]=useState("Conferindo envios…");
  const [problem,fail]=useState("");
  const [suggestionsOnly,showSuggestions]=useState(false);
  const [checked,ready]=useState(false);
  const [copied,copy]=useState<number>();
  const [finished,finish]=useState(false);
  const live=useRef(false);
  const lock=useRef(false);
  const token=useRef("");
  const chosen=selectedDrafts(items,selected,rows);
  const discard=()=>{
    const id=token.current;
    token.current="";
    if (id) void discardDiscussions(id).catch(()=>{});
  };
  const back=()=>{
    discard(); confirm(undefined); finish(false); fail(""); copy(undefined);
    title.current?.focus();
  };
  const hideEdit=()=>{
    const ref=cache?.reference(run,diff.versionId);
    if(ref){
      setPending(ref);
      setItems(initialDrafts(run));
      showSuggestions(false);
      select(new Set());
      ready(false);
      copy(undefined);
    }
  };
  const error=(e:unknown)=>{
    const code=e instanceof ReviewError ? e.code : "";
    fail(publicationError(code));
    if(!pending && ["permission","limited","incomplete"].includes(code))hideEdit();
    if (["denied","not_requested","changed","analysis_changed","context_changed","investigation_unconfirmed"].includes(code) ||
      (!pending && code==="requirement")) onLoss?.(code);
  };
  const check=async (drafts:Draft[])=>{
    if(lock.current || !live.current)return;
    lock.current=true;
    const ticket=pending ?? cache?.reference(run,diff.versionId);
    work(drafts.length?"Conferindo posições…":"Conferindo envios…"); fail(""); ready(false); copy(undefined);
    try {
      showSuggestions(false);
      let readOnly=!!pending && !canWrite;
      const result=await prepareDiscussions(run,diff.versionId,card,drafts,readOnly?undefined:pending?.positions)
        .catch(e=>{
          if(!live.current || !pending || readOnly || !(e instanceof ReviewError) || e.code!=="permission")throw e;
          // A missing write scope is not proof of read access. Verify the original suggestions separately.
          readOnly=true;
          return prepareDiscussions(run,diff.versionId,card,[]);
        });
      if(!live.current){
        if(result.previewId)void discardDiscussions(result.previewId).catch(()=>{});
        return;
      }
      if(pending){
        if(result.previewId)void discardDiscussions(result.previewId).catch(()=>{});
        if(result.scanFailed)throw new ReviewError("scan");
        if(result.previewId)throw new ReviewError("incomplete");
        if(cache?.reference(run,diff.versionId)!==pending){close();return;}
        if(readOnly){
          report(result.outcomes);
          showSuggestions(true);
          fail("Sem permissão de escrita verificada. Você pode copiar as sugestões originais.");
          return;
        }
        if(result.restored!==true)throw new ReviewError("incomplete");
        const restored=cache?.restore(run,diff.versionId,pending);
        if(!restored){close();return;}
        setItems(restored);
        setPending(undefined);
      }
      report(result.outcomes);
      const unavailable=new Set(result.outcomes.filter(row=>!editable(row)).map(row=>row.index));
      if(unavailable.size)select(prev=>new Set([...prev].filter(i=>!unavailable.has(i))));
      if(result.scanFailed || drafts.some(d=>unavailable.has(d.index))){
        if(result.previewId)void discardDiscussions(result.previewId).catch(()=>{});
        ready(!result.scanFailed);
        fail(result.scanFailed ? publicationError("scan") : "A seleção mudou. Confira os achados disponíveis antes de continuar.");
        title.current?.focus();
        return;
      }
      if (drafts.length) {
        if(!result.previewId || !result.drafts || !sameDrafts(drafts,result.drafts)) {
          if(result.previewId)void discardDiscussions(result.previewId).catch(()=>{});
          throw new ReviewError("changed");
        }
        token.current=result.previewId;
        confirm({id:result.previewId,items:result.drafts,prior:result.prior});
        title.current?.focus();
      }
      ready(true);
    } catch(e) {
      if(e instanceof ReviewError && connectionLost?.(e.code))return;
      if(live.current){
        error(e);
      }else if(ticket && cache && e instanceof ReviewError &&
        ["denied","not_requested","changed","analysis_changed","context_changed"].includes(e.code)){
        if(cache.reference(run,diff.versionId)===ticket){
          cache.forget(run,diff.versionId);
          onLoss?.(e.code);
        }
        else cache.rejectAttempt(run,diff.versionId,ticket);
      }
    }
    finally {lock.current=false;if(live.current)work("");}
  };
  useLayoutEffect(()=>{
    live.current=true;
    const el=dialog.current!;
    const opener=document.activeElement;
    el.showModal();
    title.current?.focus();
    void check([]);
    return ()=>{
      live.current=false; discard(); el.close();
      if(opener instanceof HTMLElement && opener.isConnected)opener.focus();
    };
  },[]);
  const send=async()=>{
    if(lock.current || !confirmation || token.current!==confirmation.id || !sameDrafts(confirmation.items,chosen))return;
    lock.current=true;
    token.current="";
    update(items.map(d=>chosen.find(c=>c.index===d.index) ?? d),chosen.map(d=>d.index));
    work(simulation?"Simulando…":"Publicando…");
    try {
      const results=await publishDiscussions(confirmation.id);
      if(results.some(r=>connectionLost?.(r.reason)) || !live.current){
        onInterrupted?.(results);
        return;
      }
      if (results.length!==chosen.length || results.some((row,i)=>row.index!==chosen[i].index)) throw new Error();
      report(prev=>[...prev.filter(r=>!selected.has(r.index)),...results]);
      select(new Set());
      finish(true);
      const lost=results.find(r=>r.reason && ["changed","analysis_changed","denied","not_requested","context_changed","requirement","investigation_unconfirmed"].includes(r.reason));
      if(results.some(r=>r.reason==="permission"))hideEdit();
      if(lost?.reason){
        onInterrupted?.(results);
        onLoss?.(lost.reason);
      }
    } catch(e) {
      const code=e instanceof ReviewError?e.code:"";
      const interrupted=interruptedOutcomes(chosen,code);
      if(connectionLost?.(code) || !live.current){
        onInterrupted?.(interrupted);
        return;
      }
      if(code!=="expired" && code!=="prior_changed"){
        select(new Set()); ready(false);
        if(interrupted[0]?.state==="uncertain"){
          report(prev=>[...prev.filter(r=>!selected.has(r.index)),...interrupted]);
        }
      }
      error(e);
    } finally {
      lock.current=false;
      if(live.current){confirm(undefined); work(""); title.current?.focus();}
    }
  };
  const visit=(note?:number|null)=>{
    if(!simulation)void openUrl(mr.url+(note?"#note_"+note:"")).catch(()=>fail("Não foi possível abrir o GitLab."));
  };
  const count=chosen.length;
  const countLabel=count===1?"1 discussão":count+" discussões";
  const blocked=!!pending || !canWrite || !checked || !!busy || !count || count>batchLimit || chosen.some(d=>bodyError(d.body)||!canComment(diff.files,d.position));
  const uncertain=rows.some(r=>r.state==="uncertain" || r.state==="blocked");
  return <dialog className="dialog publish-dialog" ref={dialog} aria-labelledby="publish-title"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!lock.current || !confirmation)close();}}>
    <div className="publish-head">
      <h2 id="publish-title" tabIndex={-1} ref={title}>{confirmation?"Confirmar publicação":finished?"Resultado da publicação":"Discussões no GitLab"}</h2>
      <p><strong>{mr.projectName} !{mr.iid}</strong> · Versão {diff.versionId} · <span className="mono">{mr.version?.headSha.slice(0,8)}</span></p>
      <div className="review-meta">{mr.scope.instance} · Conta {account && "@"+account+" "}#{mr.scope.userId} · Projeto #{mr.scope.projectId}</div>
      <p>{simulation?"Simulação local. Nada será publicado. ":null}Cada texto selecionado abre uma discussão na linha indicada e pode notificar @{mr.author}.</p>
      {canWrite && items.length>batchLimit && <div className="review-meta">Selecione até {batchLimit} discussões por envio. Cada linha será conferida antes de publicar.</div>}
      {!canWrite && !pending && checked && <div className="review-meta">Sem permissão de escrita verificada. Copie os comentários para usar no GitLab.</div>}
      {run.card && <div className="review-meta">Análise com {run.card.key}. Revise o texto para evitar expor informações internas.</div>}
    </div>
    <div className="publish-items">
      {pending && <p role="status">O rascunho está oculto nesta janela até a confirmação do acesso, da versão e da análise.</p>}
      {(!pending || suggestionsOnly) && (confirmation?.items ?? items).map(d=>{
        const i=d.index, p=d.position;
        const row=rows.find(r=>r.index===i);
        const valid=canComment(diff.files,p);
        const chosenHere=selected.has(i);
        const issue=chosenHere && bodyError(d.body);
        return <section key={i}>
          <div className="publish-line">
            <label className="check">
              {!confirmation && !pending && editable(row) && <input type="checkbox" checked={chosenHere} aria-label={"Selecionar achado "+(i+1)}
                disabled={!canWrite || !!busy || !valid || !checked || (!chosenHere && count>=batchLimit)} onChange={()=>select(prev=>{
                  const next=new Set(prev);
                  if(chosenHere)next.delete(i);else next.add(i);
                  return next;
                })}/>}
              <span className="mono">{p.oldPath!==p.newPath && p.oldPath+" → "}{p.newPath}</span>
            </label>
            <span>{p.side==="new"?"Adição":"Remoção"} · linha {p.line}</span>
          </div>
          {!confirmation && row && <div className="publish-status">
            <strong>{publicationLabel[row.state]}</strong>
            {row.reason && " · "+publicationError(row.reason)}
            {row.noteId && !simulation && <button className="report-link" onClick={()=>visit(row.noteId)}>Abrir nota #{row.noteId}</button>}
          </div>}
          {confirmation?.prior?.[i] && <p role="status">Já existe uma discussão sua nesta linha (nota #{confirmation.prior[i]}). Confirme se quer abrir outra.
            {!simulation && <button className="report-link" onClick={()=>visit(confirmation.prior?.[i])}>Abrir nota</button>}</p>}
          {row?.state==="uncertain" && !cache?.submitted(run,diff.versionId,i) && <p>Texto sugerido pela análise. A edição enviada não está disponível nesta sessão.</p>}
          {confirmation ? <p className="publish-body">{d.body}</p> : (checked || suggestionsOnly) && row?.state!=="sent" && <>
            <textarea readOnly={!canWrite || suggestionsOnly || !editable(row)} rows={4} value={d.body} aria-label={"Comentário "+(i+1)} disabled={!!busy} onChange={e=>{
              const body=e.target.value;
              copy(undefined); update(items.map(v=>v.index===i?{...v,body}:v));
            }}/>
            {!valid && <span className="review-meta">Posição indisponível. Você pode copiar o texto.</span>}
            {issue && <span role="alert">{issue}</span>}
            <button className="report-link" onClick={()=>void navigator.clipboard.writeText(d.body)
              .then(()=>copy(i)).catch(()=>fail("Selecione e copie o texto manualmente."))}>{copied===i?"Copiado":"Copiar"}</button>
          </>}
        </section>;
      })}
    </div>
    <div className="publish-foot">
      {busy && <div role="status">{busy}</div>}
      {problem && <div role="alert">{problem}</div>}
      {uncertain && !problem && <p>Envio sem confirmação. Confira o MR antes de continuar. O Maestro não repetirá esse envio.</p>}
      <div className="dialog-actions">
        {!simulation && <button className="report-link" onClick={()=>visit()}>Abrir MR</button>}
        <span className="spacer"/>
        {confirmation ? <>
          <button className="btn btn-ghost" disabled={!!busy} onClick={back}>Editar seleção</button>
          <button className="btn btn-accent" disabled={!!busy} onClick={()=>void send()}>{simulation?"Simular envio de ":"Publicar "}{countLabel}</button>
        </> : <>
          <button className="btn btn-ghost" onClick={close}>Fechar</button>
          {(!checked || uncertain) && <button className="btn btn-ghost" disabled={!!busy} onClick={()=>void check([])}>Conferir envios</button>}
          {!pending && canWrite && items.some(d=>editable(rows.find(r=>r.index===d.index))) && <button className="btn btn-accent" disabled={blocked}
            onClick={()=>void check(chosen)}>Revisar seleção ({count})</button>}
        </>}
      </div>
    </div>
  </dialog>;
}

// May outlive the review if the assignment, account or version changes.
// Only the outcome of the explicit action may survive, never private content.
export function PublicationReceipt({rows,close}:{rows:Outcome[];close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog className="dialog dialog-scroll" ref={dialog} aria-labelledby="receipt-title"
      onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault(); close();}}>
    <h2 id="receipt-title">{rows.every(r=>r.state==="sent")?"Publicação concluída":"Publicação interrompida"}</h2>
    <p>A revisão mudou ou foi fechada. Confira o resultado da seleção antes de continuar.</p>
    {rows.map(row=><p key={row.index}>Achado {row.index+1} · {publicationLabel[row.state]}
      {row.reason && <span className="review-meta"> · {publicationError(row.reason)}</span>}</p>)}
    <div className="dialog-actions"><button className="btn btn-accent" onClick={close}>Fechar</button></div>
  </dialog>;
}
