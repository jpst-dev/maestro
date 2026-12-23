import { useEffect, useRef, useState } from "react";
import { EDITION } from "../lib/edition";
import { previewRequirement, revokeContext } from "../lib/reviewApi";
import { draftKey, currentRequirement, type Requirement } from "../lib/reviewConversation";
import { ReviewError } from "../lib/reviewSession";
import type { ReviewInbox } from "../lib/useIncomingReviews";
import type { ReviewItem } from "../lib/reviewInbox";

type Action = "check"|"preview"|"review"|"project"|"revoke";
const failure = (e:unknown) => e instanceof ReviewError ? e.message : "Não foi possível atualizar a autorização.";

export function useReviewContext(mr:ReviewItem, inbox:ReviewInbox, ready:boolean, onUnconfirmed:(reason?:string)=>void) {
  const key = EDITION.mepro && inbox.online && mr.cardMatch.state==="linked" && !mr.stale && ready
    ? mr.cardMatch.keys[0] : null;
  const [preview,setPreview] = useState<Requirement|null>(null);
  const [error,setError] = useState<{action:Action; message:string}|null>(null);
  const [busy,setBusy] = useState(false);
  const [recheck,setRecheck]=useState(0);
  const seq=useRef(0);
  const card = preview?.key===key ? preview : null;
  const included = currentRequirement(mr,key,card);
  const reset = () => {
    ++seq.current;
    setBusy(false);
    setError(null);
    setPreview(null);
  };
  const load = async (action:Action) => {
    if (!key) return;
    const ticket=++seq.current;
    const access=inbox.watchAccess(mr,()=>{
      if(ticket===seq.current){
        reset();
        onUnconfirmed("review_unconfirmed");
      }
    });
    setBusy(true); setError(null);
    try {
      if (action==="revoke") {
        if (!card?.grant) return;
        const question=inbox.drafts.get(draftKey(mr));
        await revokeContext(card.grant);
        if (ticket===seq.current) {
          reset();
          if(question?.card?.grant===card.grant)setError({action,message:"A pergunta vinculada ao card foi descartada ao revogar o acesso."});
        }
      } else {
        const value=await previewRequirement(mr,key,action,card?.stamp);
        if (ticket===seq.current) {
          if(value)access.confirm();
          if(mr.revision)inbox.publications.confirmHistory(mr.id,mr.revision,value?.history ?? [],"card");
          setPreview(value);
        }
      }
    } catch(e) {
      if(e instanceof ReviewError && (inbox.connectionLost(e.code) || access.refused(e.code)))return;
      if (ticket!==seq.current) return;
      if (e instanceof ReviewError && e.code==="investigation_unconfirmed") {
        reset();
        onUnconfirmed();
      } else {
        if (action!=="revoke") reset();
        setError({action,message:failure(e)});
      }
    } finally {
      access.finish();
      if (ticket===seq.current) setBusy(false);
    }
  };
  useEffect(()=>{
    reset();
    if (key) void load("check");
    return ()=>{ ++seq.current; };
  },[key,mr.id,mr.revision,mr.title,recheck]);
  const afterClear = (previous:boolean) => {
    // Remover o histórico visível antes de buscar de novo a autorização que pode ter sobrevivido.
    reset();
    if (included && (included.project || previous)) setRecheck(n=>n+1);
  };
  const add = (run:Requirement["history"][number]) => {
    setPreview(prev=>prev && prev.grant===run.card?.grant ? {...prev, history:[run,...prev.history]} : prev);
  };
  return {key,card,included,busy,error,load,reset,afterClear,add};
}

export function ReviewContext({context,mr}:{context:ReturnType<typeof useReviewContext>;mr:ReviewItem}) {
  const {key,card,busy,error,load}=context;
  const summary=useRef<HTMLElement>(null);
  useEffect(()=>{
    if (!busy && card && !card.grant) {
      summary.current?.focus({preventScroll:true});
      summary.current?.closest(".review-requirement")?.scrollIntoView({block:"start"});
    }
  },[card,busy]);
  if (!key) return null;
  return <div className="review-requirement">
    {error && <p role="alert">{error.message}</p>}
    {busy ? <p role="status">Conferindo o contexto…</p> : !card ?
      <button type="button" className="report-link" onClick={()=>void load("preview")}>Comparar com o card</button> :
      <>
        <strong>{key} · {card.grant ? "Incluído" : "Prévia da descrição"}</strong>
        <details open={!card.grant}><summary ref={summary}>Ver contexto</summary>
          <p className="review-description">{card.description}</p>
        </details>
        {card.grant ? <>
          <p>Descrição para o Claude Code {card.project ? "neste projeto" : "nesta versão"}. Revogar descarta perguntas e rascunhos vinculados a esta autorização {card.project ? "em todo o projeto" : "nesta versão"}.</p>
          <button type="button" className="report-link" onClick={()=>void load("revoke")}>
            {card.project ? "Revogar no projeto" : "Retirar desta revisão"}
          </button>
        </> : <>
          <p>Incluir esta descrição nas análises e perguntas ao Claude Code. Só entram os critérios escritos nela. Sem comentários, anexos ou card pai.</p>
          <p>{mr.projectName} · {mr.scope.instance} · Conta GitLab #{mr.scope.userId}</p>
          <button type="button" className="btn btn-small btn-accent" onClick={()=>void load("review")}>Só nesta versão</button>
          <button type="button" className="btn btn-small btn-ghost" onClick={()=>void load("project")}>Usar no projeto</button>
          <p>No projeto, vale também para outros MRs com card vinculado nesta conta. Revogue aqui ou em Configurações.</p>
          <button type="button" className="report-link" onClick={()=>context.reset()}>Continuar só com o diff</button>
        </>}
      </>}
  </div>;
}

export function ReviewPrivacySettings() {
  const [pending,setPending]=useState(false);
  const [status,setStatus]=useState("");
  const revoke=async()=>{
    setPending(true);
    try { await revokeContext("all"); setStatus("Autorizações removidas neste computador."); }
    catch(e) { setStatus(failure(e)); }
    finally { setPending(false); }
  };
  return <details className="hint-more">
    <summary>Privacidade das revisões</summary>
    <p>Nos Detalhes da revisão, vincule um card e escolha Comparar com o card para autorizar a descrição por versão ou projeto.</p>
    <p>Revogar impede novos envios e o reuso das respostas com card em todas as contas do ME.Maestro neste computador. O histórico local é mantido. Perguntas e rascunhos vinculados às autorizações serão descartados.</p>
    <button type="button" className="btn btn-small btn-ghost" disabled={pending} onClick={()=>void revoke()}>Revogar todas as autorizações de revisão</button>
    {status && <p role="status">{status}</p>}
  </details>;
}
