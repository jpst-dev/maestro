import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderMarkdown } from "../lib/markdown";
import { questionError } from "../lib/reviewConversation";
import type { ReviewRun } from "../lib/reviewSession";
import { AgentIcon } from "./Icons";

function versionLabel(revision:string) {
  try {
    const {headSha}=JSON.parse(revision);
    if (typeof headSha==="string" && /^[a-f0-9]{8,}$/i.test(headSha)) return headSha.slice(0,8);
  } catch { /* O histórico pode ser de outra versão do Maestro. */ }
  return "Versão anterior";
}

export function ReviewAnswer({ run }: {run: ReviewRun}) {
  if (!run.turn) return null;
  return <article className="review-answer">
    <p className="review-question">{run.turn.question}</p>
    <div className="review-meta"><AgentIcon /> Claude · {run.card?.key ?? "Só diff"}
      {run.state==="stale" && " · "+versionLabel(run.revision)}
      {!!run.omitted.length && " · Cobertura parcial"}
      {run.inputTokens != null && run.outputTokens != null && " · " + (run.inputTokens+run.outputTokens) + " tokens"}
    </div>
    <div className="chat-md" onClick={e=>{
      const link = (e.target as Element).closest("a[data-external]");
      if (link) {
        e.preventDefault();
        void openUrl(link.getAttribute("href")!).catch(()=>{});
      }
      const btn = (e.target as Element).closest(".chat-code-copy");
      const code = btn?.closest(".chat-code")?.querySelector("code")?.textContent;
      if (btn && code) void navigator.clipboard.writeText(code).then(()=>{btn.textContent="Copiado";}).catch(()=>{});
    }} dangerouslySetInnerHTML={{__html:renderMarkdown(run.turn.answer)}} />
  </article>;
}

type Props = {
  turns: ReviewRun[]; older: ReviewRun[]; draft: string; write:(text:string)=>void;
  protection?:{ changed:boolean; retry?():void; discard():void };
  disabled:boolean; running:boolean; ask:()=>void; preview:boolean; scope:string; profile:string;
};
export function ReviewConversation({turns,older,draft,write,protection,disabled,running,ask,preview,scope,profile}:Props) {
  const input=useRef<HTMLTextAreaElement>(null);
  const thread=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const node=thread.current;
    if (node) node.scrollTop=node.scrollHeight;
  }, [turns.length]);
  const [confirm,setConfirm]=useState(false);
  useEffect(()=>{ if(!protection)setConfirm(false); },[!!protection]);
  const warning=questionError(draft);
  return <div className="review-conversation">
    <div className="review-thread" ref={thread} role="log" aria-label="Conversa desta versão" tabIndex={0}>
      {!!older.length && <details><summary>Versões anteriores ({older.length})</summary>
        {older.map(r=><ReviewAnswer key={r.id} run={r}/>)}</details>}
      {!turns.length && <div className="review-intro">
        <h2>Pergunte sobre esta mudança</h2>
        <p>Explore um achado ou peça um caso de teste. A conversa fica nesta versão do MR.</p>
      </div>}
      {turns.map(r=><ReviewAnswer key={r.id} run={r}/>)}
    </div>
    <div className="review-compose">
      {protection ? <div className="review-shortcuts">
        <span role="status">{confirm ? "Apagar a pergunta oculta desta versão?" : protection.changed ? "A autorização ou a descrição mudou. Pergunta anterior oculta." : "Pergunta oculta até confirmar o acesso ao card."}</span>
        {confirm ? <>
          <button type="button" className="report-link" autoFocus onClick={()=>{protection.discard();input.current?.focus();}}>Confirmar descarte</button>
          <button type="button" className="report-link" onClick={()=>{setConfirm(false);input.current?.focus();}}>Cancelar</button>
        </> : <>
          {protection.retry && <button type="button" className="report-link" onClick={()=>{input.current?.focus();protection.retry?.();}}>Conferir novamente</button>}
          <button type="button" className="report-link" disabled={running} onClick={()=>setConfirm(true)}>Descartar pergunta</button>
        </>}
      </div> : null}
      <div className="review-shortcuts">
        {["Que teste falta?","Como reproduzir?"].map(q=><button className="btn btn-small btn-ghost"
          key={q} type="button" disabled={running || !!protection} onClick={()=>{write(draft.trim() ? draft+"\n"+q : q); input.current?.focus();}}>{q}</button>)}
      </div>
      <textarea ref={input} rows={2} readOnly={running || !!protection} aria-label="Pergunta sobre a revisão" value={draft}
        placeholder="Pergunte sobre o diff ou os achados…" onChange={e=>write(e.target.value)}
        onKeyDown={e=>{if(e.key==="Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault(); if (!warning && !disabled) ask();
        }}}/>
      {draft.trim() && warning && <p role="alert">{warning}</p>}
      <div className="review-send">
        <details className="review-meta"><summary>{scope}</summary>
          {profile}. Envia a pergunta, o perfil, os trechos disponíveis, até 5 achados e as últimas 4 trocas compatíveis desta versão.
          {preview ? " Simulação sem custo." : " Pode consumir tokens."}
        </details>
        <button type="button" className="btn btn-accent" disabled={disabled || !!warning} title="Ctrl+Enter" onClick={ask}>
          {preview ? "Simular pergunta" : "Perguntar ao Claude"}
        </button>
      </div>
    </div>
  </div>;
}
