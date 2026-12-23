import { EDITION } from "../lib/edition";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Project } from "../types";
import type { ReviewInbox } from "../lib/useIncomingReviews";
import type { ReviewItem } from "../lib/reviewInbox";
import { ReviewContext, useReviewContext } from "./ReviewContext";
import type { Outcome } from "../lib/reviewPublication";
import { ReviewInvestigationDialog } from "./ReviewInvestigationDialog";
import { ReviewPublishDialog } from "./ReviewPublishDialog";
import { ReviewConversation } from "./ReviewConversation";
import { clearDrafts, draftKey, questionProtected, questionText, type QuestionDraft, messages, sameAuthorization, type Requirement } from "../lib/reviewConversation";
import { analyzeReview, askReview, clearHistory, cancelReviewRun, readReviewDiff } from "../lib/reviewApi";
import { reviewActivity, type ReviewTarget } from "../lib/automations";
import { analysisBlock, historyFor, ReviewError, type Patch, type Position, type ReviewRun, type ReviewSnapshot } from "../lib/reviewSession";
import { EFFORTS } from "../lib/model";
import { AgentIcon, BackIcon, FileIcon, PrivateIcon, RefreshIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { ReviewDetails } from "./IncomingReviews";

type Props = { onInterrupted:(rows:Outcome[])=>void; gitlab?:{username?:string|null;scopes:string[]}|null; mr: ReviewItem; inbox: ReviewInbox; project?: Project; /** Página de onde a revisão foi aberta: é para lá que o botão volta. */ from?: string; destination?: ReviewTarget | null };
type Panel = "diff" | "findings" | "context" | "confirm" | "conversation";

export function DiffFile({ file, target }: { file: Patch; target?: Position }) {
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (target) { selected.current?.focus(); selected.current?.scrollIntoView({block:"center"}); }
  }, [target]);
  if (file.reason) return <p className="review-note">{file.reason}. Confira este arquivo no GitLab.</p>;
  return <div className="review-code mono" tabIndex={0} aria-label={"Diff de " + file.newPath}>
    {file.lines.map((line,i) => {
      const marker = line.old === null ? "+" : line.new === null ? "-" : " ";
      const hit = target && line[target.side] === target.line;
      const last = file.lines[i-1];
      const gap = last && (["new","old"] as const).some(k =>
        line[k] != null && last[k] != null && line[k]! > last[k]! + 1);
      return <div key={i}>
        {gap && <div className="review-gap">···</div>}
        <div className="review-line" data-sign={marker} ref={hit ? selected : undefined} tabIndex={hit ? -1 : undefined}>
          <span>{line.old}</span><span>{line.new}</span><b>{marker}</b><code>{line.text}</code>
        </div>
      </div>;
    })}
  </div>;
}

const labels = { complete:"Análise concluída", partial:"Cobertura parcial", stale:"Versão anterior",
  not_requested:"Pedido saiu da fila durante a análise",
  interrupted:"Análise interrompida", failed:"Análise incompleta", running:"Análise em andamento" };
export function ReviewFindings({ run, jump, publish }: { run: ReviewRun; publish?:()=>void; jump: (target:Position) => void }) {
  const historical = run.state === "stale";
  return <section className="review-findings">
    <div className="review-meta">{labels[run.state]} {run.card && "· " + run.card.key} · {new Date(run.createdAt).toLocaleString("pt-BR")}</div>
    {run.origin==="auto" && <p className="review-meta">Análise automática privada · {run.card ? "Com descrição do card" : "Só o diff"}{!run.card && EDITION.mepro && " · Sem card confirmado, autorizado e disponível"}</p>}
    {publish && <button className="btn btn-small btn-ghost" onClick={publish}>Preparar discussões</button>}
    {run.findings.map((f,i) => <article key={i}>
      <h3>{i+1}. {f.impact}</h3>
      <button type="button" className="report-link mono" disabled={historical} onClick={() => jump(f.position)}>
        {f.position.side === "old" ? f.position.oldPath : f.position.newPath} · linha {f.position.line}
        {f.position.side === "old" && " (antes)"}
      </button>
      <dl>{[["Evidência",f.evidence],["Sugestão",f.suggestion],["Teste",f.test]].map(([label,text]) =>
        <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    </article>)}
    {!run.findings.length && <p>{run.state === "complete" ? "Nenhum achado nos trechos analisados. Os testes não foram executados."
      : run.state === "not_requested" ? "O resultado foi descartado."
      : "Não há conclusão sobre toda a mudança."}</p>}
    {!!run.omitted.length && <details><summary>Fora da análise ({run.omitted.length})</summary>
      {run.omitted.map((text,i) => <p key={i}>{text}</p>)}</details>}
    {run.inputTokens != null && run.outputTokens != null && <p className="review-meta">
      Tokens informados · {run.inputTokens} de entrada e {run.outputTokens} de saída
    </p>}
  </section>;
}

export function ReviewSession({ onInterrupted, gitlab, mr, inbox, project, from = "Voltar", destination }: Props) {
  const initialPanel = destination && !mr.stale && destination.review === mr.id && destination.revision === mr.revision
    ? destination.panel : "diff";
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const [data, setData] = useState<ReviewSnapshot | null>(null);
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<Position>();
  const [investigating,investigate]=useState(false);
  const [originPending,setOriginPending]=useState(false);
  const currentSnapshot=useRef<ReviewSnapshot|null>(null);
  useLayoutEffect(()=>{
    currentSnapshot.current=data;
    return ()=>{currentSnapshot.current=null;};
  },[data]);
  const [publishing,setPublishing]=useState("");
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<ReviewError | null>(null);
  const draftId = draftKey(mr);
  const [typed,setTyped]=useState<QuestionDraft|null>();
  const [clearing,setClearing]=useState(false);
  const [cleared,setCleared]=useState("");
  const confirmation=useRef<HTMLParagraphElement>(null);
  useLayoutEffect(()=>{
    if (cleared) confirmation.current?.focus();
  },[cleared]);
  const sending=useRef<Requirement|null>(null);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const active = useRef<string | null>(null);
  const cancelling = useRef<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const session=useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const close = () => inbox.open(null);
  const preview = import.meta.env.DEV && typeof location !== "undefined" && location.pathname === "/dev/preview.html";
  useEffect(() => { back.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (running) cancelButton.current?.focus();
  }, [running]);
  // Contexto oculta o painel em janelas estreitas. Focar só depois da troca.
  useEffect(() => {
    if (panel === "confirm") main.current?.focus();
  }, [panel]);
  useEffect(() => {
    let live = true;
    setTyped(undefined);
    setData(null); setError(null); setCleared(""); setIndex(0); setTarget(undefined); setPanel(initialPanel);
    const revision = mr.revision;
    if (revision && !mr.stale) queueMicrotask(() => {
      if(!live)return;
      const access=inbox.watchAccess(mr,()=>{
        if(live)suspendReview("review_unconfirmed");
      });
      void readReviewDiff(mr.id,revision).then(result => {
        if (live) {
          access.confirm();
          const saved=inbox.drafts.get(draftId);
          if(saved){
            if(saved.version===undefined)saved.version=result.diff.versionId;
            else if(saved.version!==result.diff.versionId)inbox.drafts.delete(draftId);
          }
          inbox.publications.confirmVersion(mr.id,revision,result.diff.versionId);
          if(result.history)inbox.publications.confirmHistory(mr.id,revision,result.history,"diff");
          setData(result);
          setOriginPending(false);
        }
      }).catch(e => {
        if (e instanceof ReviewError && (inbox.connectionLost(e.code) || access.refused(e.code)))return;
        if (!live) return;
        if (e instanceof ReviewError && e.code === "investigation_unconfirmed") setOriginPending(true);
        setError(e);
      }).finally(access.finish);
    });
    return () => {
      live = false;
      const id = active.current;
      active.current = null;
      if (id && cancelling.current !== id) void cancelReviewRun(id).catch(() => {});
    };
  }, [mr.id, mr.revision, mr.stale, retry, initialPanel]);

  const cancel = () => {
    const id = active.current;
    if (!id || cancelling.current === id) return;
    cancelling.current = id;
    setStopping(true);
    void cancelReviewRun(id).catch(() => {
      if (active.current === id) {
        cancelling.current = null;
        setStopping(false);
      }
    });
  };
  useLayoutEffect(()=>{
    if(error?.code!=="changed" && !originPending)return;
    // Chromium may still report a disabled button. Cancel disappears on the next render.
    const focus=document.activeElement;
    if(focus===document.body || (focus?.matches(":disabled") && session.current?.contains(focus)))back.current?.focus();
  },[error,originPending,running]);
  const obsolete = error?.code === "changed" || error?.code === "analysis_changed" || mr.stale;
  useLayoutEffect(()=>{
    if(error)inbox.publications.invalidate(mr.id,mr.revision,error.code);
  },[error,inbox.publications,mr.id,mr.revision]);
  const unavailable = obsolete || error?.code === "denied" || originPending;
  const suspendReview=(reason="investigation_unconfirmed")=>{
    // Only a fresh diff can restore this review. Keep the drafts hidden until revalidated.
    setOriginPending(true);
    setTyped(undefined);
    setData(null);
    setPanel("diff");
    setPublishing("");
    investigate(false);
    setError(new ReviewError(reason));
  };
  const context=useReviewContext(mr,inbox,!!data && !unavailable,suspendReview);
  const card=context.included;
  const saved=inbox.drafts.get(draftId);
  // Keep the author's own input on a failed question in this session. A fresh
  // diff or a reopened session must revalidate the saved text and its card.
  const draft=unavailable ? "" : typed && saved===typed ? typed.text : questionText(saved,data,card);
  const protectedQuestion=questionProtected(saved,data,card,typed);
  const discardQuestion=()=>{
    if(!protectedQuestion || inbox.drafts.get(draftId)!==saved)return;
    if(context.busy)context.reset();
    inbox.drafts.delete(draftId);
    setTyped(null);
  };
  const write = (text:string) => {
    if(unavailable || !mr.revision || protectedQuestion)return;
    const entry=text ? {
      text,reviewId:mr.id,revision:mr.revision,scope:mr.scope,localProjectIds:mr.localProjectIds,
      version:data?.diff.versionId,
      card:card ? {id:card.id,revision:card.revision,key:card.key,grant:card.grant,stamp:card.stamp} : null,
    } : undefined;
    if(entry)inbox.drafts.set(draftId,entry);
    else inbox.drafts.delete(draftId);
    setTyped(entry ?? null);
  };
  // A autorização revalidada muda a altura da lateral. Respeitar quem já moveu o foco.
  useLayoutEffect(()=>{
    const status=confirmation.current;
    if (status && document.activeElement===status) status.scrollIntoView({block:"nearest"});
  },[card,context.busy,context.error]);
  const locked = running || clearing || context.busy || inbox.loading;
  useLayoutEffect(()=>{
    if (running && (originPending || (sending.current && !sameAuthorization(sending.current,card)))) {
      cancel();
      active.current=null;
      sending.current=null;
      cancelling.current=null;
      setStopping(false);
      setRunning(false);
      if (!originPending) setError(new ReviewError("context_changed"));
    }
  },[card,running,originPending]);
  const clear = async (previous:boolean) => {
    if (locked || !data || unavailable) return;
    const access=inbox.watchAccess(mr,()=>{
      if(currentSnapshot.current===data)suspendReview("review_unconfirmed");
    });
    const confirmed=new Map(inbox.drafts);
    setCleared("");
    setClearing(true);
    try {
      await clearHistory(mr,previous);
      clearDrafts(inbox.drafts,confirmed,mr,previous);
      const late=currentSnapshot.current!==data;
      inbox.historyCleared(mr,previous,late);
      if(late)return;
      setTyped(undefined);
      // O backend já validou a versão e concluiu a exclusão. Manter o painel e
      // a seleção de arquivo, sem repetir a abertura da revisão.
      setData(current=>current && ({
        ...current,
        history:current.history?.filter(r=>(r.revision!==mr.revision)!==previous) ?? null,
      }));
      context.afterClear(previous);
      setCleared(previous ? "Histórico das versões anteriores apagado." : "Histórico desta versão apagado.");
    } catch (e) {
      if(e instanceof ReviewError && (inbox.connectionLost(e.code) || access.refused(e.code)))return;
      if(currentSnapshot.current!==data)return;
      if(e instanceof ReviewError && e.code==="investigation_unconfirmed")return suspendReview();
      setError(e as ReviewError);
    } finally {access.finish();setClearing(false);}
  };
  const run = async (question?:string) => {
    if (!data || active.current || locked || unavailable || analysisBlock(mr,data)) return;
    setCleared("");
    sending.current=card;
    const id = crypto.randomUUID();
    active.current = id;
    setRunning(true); setError(null);
    try {
      const result = question ? await askReview(data,id,question,card) : await analyzeReview(data,id,card);
      if (active.current !== id) return;
      if (card) context.add(result);
      else setData({ ...data, history:[result,...(data.history ?? [])] });
      if (question) write("");
      change(question ? "conversation" : "findings");
    } catch (e) {
      if(e instanceof ReviewError && inbox.connectionLost(e.code))return;
      if (active.current !== id) return;
      const failure = e instanceof ReviewError ? e : new ReviewError("runner");
      if(failure.code==="investigation_unconfirmed")return suspendReview();
      setError(question && failure.code==="interrupted" ? new ReviewError("question_interrupted") : failure);
      if (failure.code === "denied" || failure.code === "not_requested") inbox.remove(mr.id, failure.code);
      if (["context_changed","context_key","requirement"].includes(failure.code)) context.reset();
      change(question ? "conversation" : "diff");
    } finally {
      if (active.current === id) {
        sending.current=null; active.current = null; cancelling.current = null; setRunning(false); setStopping(false);
        requestAnimationFrame(() => main.current?.focus());
      }
    }
  };
  const files = data?.diff.files ?? [];
  const covered = files.filter(f => f.lines.length);
  const file = files[index];
  const profile = data?.profile;
  const all = historyFor({ ...mr, stale:obsolete }, [...(data?.history ?? []), ...(card?.history ?? [])])
    .sort((a,b)=>b.createdAt-a.createdAt);
  useEffect(() => {
    if (!mr.revision || mr.stale || obsolete || unavailable || !data?.history) {
      inbox.activity.delete(mr.id);
      return;
    }
    inbox.activity.set(mr.id, reviewActivity(mr.id, mr.revision, [...data.history, ...(card?.history ?? [])]));
  }, [inbox.activity, mr.id, mr.revision, mr.stale, obsolete, unavailable, data?.history, card?.history]);
  const history = all.filter(r=>!r.turn);
  const turns = messages(mr,all);
  const older = all.filter(r=>r.turn && r.state==="stale");
  const scope = (card ? card.key : "Só diff") + " · " + covered.length + "/" + files.length + " arquivos";
  const latest = history.find(r=>r.state==="complete" || r.state==="partial");
  const publishable=(r:ReviewRun)=>!!data && covered.length>0 && !unavailable && !mr.stale && r.reviewId===mr.id && r.revision===mr.revision &&
    !!r.findings.length && (r.state==="complete" || r.state==="partial") && (!r.card || r.card.grant===card?.grant);
  const selectedRun=history.find(r=>r.id===publishing && publishable(r));
  const findings=(r:ReviewRun)=><ReviewFindings key={r.id} run={r} jump={jump}
    publish={publishable(r) && !running && !clearing ? ()=>setPublishing(r.id) : undefined}/>;
  const warning = data && analysisBlock(mr,data);
  const disabled = !data || !!warning || unavailable || locked || error?.code?.startsWith("unsafe_") ||
    ["unsafe","unsupported","storage","newer_history"].includes(error?.code ?? "");
  const change = (next:Panel) => {
    setPanel(next);
    main.current?.scrollTo(0,0);
  };
  const show = (i:number, line?:Position) => { setIndex(i); setTarget(line); change("diff"); };
  const jump = (line:Position) => {
    const i = files.findIndex(f=>f.newPath===line.newPath && f.oldPath===line.oldPath);
    if (i >= 0) show(i,line);
  };
  const title = mr.title.replace(/^ME\.PRO\s+\S+\s+-\s+/i, "");
  const effort = EFFORTS.find(e=>e.level === profile?.effort)?.label ?? "Padrão";
  const refresh = async () => {
    if (obsolete || error?.code==="denied" || !mr.revision) await inbox.consult(inbox.selected);
    setRetry(n=>n+1);
  };
  return <section ref={session} className="review-session" aria-label={"Revisão !"+mr.iid} onKeyDown={e=>{
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    if (running) cancel();
    else if (panel==="confirm" || panel==="context") { change("diff"); back.current?.focus(); }
    else close();
  }}>
    <header className="review-top">
      <button className="report-link" ref={back} onClick={close}><BackIcon />{from}</button>
      <span className="muted">/</span>
      {project && <Monogram project={project} size={18} />}
      <strong>{mr.projectName}</strong><span>Revisão <span className="mono">!{mr.iid}</span></span>
      <span className="spacer" /><span className="review-private"><PrivateIcon />{preview ? "Simulação" : "Privada"}</span>
    </header>
    <div className="review-heading">
      <div><h1 title={mr.title}>{title}</h1>
        <p title={mr.sourceBranch+" → "+mr.targetBranch}>@{mr.author} · {mr.sourceBranch} → {mr.targetBranch}</p>
      </div>
      <button className="btn btn-ghost" disabled={!data || unavailable || locked || panel==="confirm" || !mr.version}
        onClick={()=>investigate(true)}>Investigar no projeto</button>
      {running ? <button className="btn btn-ghost" ref={cancelButton} aria-disabled={stopping} onClick={cancel}>{stopping ? "Cancelando…" : "Cancelar"}</button> :
        <button className="btn btn-accent" disabled={disabled || panel==="confirm"} onClick={() => change("confirm")}><AgentIcon />Analisar</button>}
    </div>
    {!originPending && <nav aria-label="Seções da revisão" className="report-tabs review-tabs">
      <button aria-pressed={panel==="diff"} onClick={()=>change("diff")}>Alterações {files.length || ""}</button>
      <button aria-pressed={panel==="findings"} onClick={()=>change("findings")}>Achados {latest?.findings.length || (latest?.state==="complete" ? "0" : "")}</button>
      <button aria-pressed={panel==="conversation"} onClick={()=>change("conversation")}>Conversa{turns.length ? " "+turns.length : ""}</button>
      <button className="review-context-toggle" aria-pressed={panel==="context"} onClick={()=>change("context")}>Contexto</button>
      <span className="spacer" />
      {mr.version && <span className="mono">{mr.version.headSha.slice(0,8)}</span>}
    </nav>}
    {!originPending && card && <div className="review-note review-included">
      <span>{card.key} · Incluído</span>
      <button className="report-link" onClick={()=>{
        if (document.querySelector<HTMLElement>(".review-context-toggle")?.offsetWidth) change("context");
        requestAnimationFrame(()=>{
          const element=document.querySelector<HTMLDetailsElement>(".review-requirement details");
          if (element) { element.open=true; element.querySelector("summary")?.focus(); }
        });
      }}>Ver contexto</button>
    </div>}
    {data?.recovered && <div className="review-note" role="status">
      O Maestro guardou uma cópia do histórico privado e recuperou os registros compatíveis.
    </div>}
    {running && <div className="review-note" role="status">{preview ? "Simulando a análise. Sair da revisão cancela a execução." : "Análise em curso. Sair da revisão cancela a execução."}</div>}
    {(error || warning || !mr.revision || mr.stale) && <div className="review-note" role="alert">
      {error?.message || warning || (mr.stale ? "Pedido desatualizado." : "O GitLab ainda está preparando o diff.")}
      <button className="report-link" disabled={locked} onClick={refresh}><RefreshIcon />Atualizar</button>
    </div>}
    {originPending && !error && <p className="review-note" role="status">Conferindo a versão no GitLab…</p>}
    {!originPending && <div className="review-body" data-context={panel==="context"}>
      <div className="review-main" tabIndex={-1} aria-label="Conteúdo da revisão" ref={main}>
        {panel==="conversation" && <ReviewConversation turns={turns} older={older} draft={draft} write={write}
          protection={protectedQuestion && !unavailable ? {
            changed:!!card,
            retry:context.key && !card && !locked ? ()=>void context.load("check") : undefined,
            discard:discardQuestion,
          } : undefined}
          disabled={disabled || protectedQuestion} running={running || clearing || unavailable || !mr.revision} preview={preview} ask={()=>void run(draft.trim())} scope={scope}
          profile={"Revisar · "+(profile?.model || "Modelo padrão")+" · "+effort}/>}
        {panel==="confirm" && profile && <section className="review-confirm">
          <h2>Análise privada</h2>
          <p>Claude Code {data?.runner.installed} · Perfil Revisar · Modelo {profile.model || "padrão do Claude"} · Esforço {effort}</p>
          <p>{preview ? "Dados fictícios. Esta simulação não envia código nem consome tokens." :
            "Enviar ao Claude as instruções do perfil, os caminhos e os trechos disponíveis de " + covered.length + " de " + files.length + " arquivos. Pode consumir tokens."}</p>
          <p>{card ? "Inclui a descrição de " + card.key + "." : "Sem card."} Sem comentários ou acesso ao projeto. Nada será publicado no GitLab.</p>
          <details><summary>Conferir instruções e arquivos ({covered.length})</summary>
            <p>{profile.instructions}</p>{covered.map((f,i)=><div className="mono" key={i}>{f.newPath}</div>)}</details>
          {!!data?.diff.omitted.length && <details className="review-note">
            <summary>Fora da análise ({data.diff.omitted.length})</summary>
            {data.diff.omitted.map((o,i)=><p key={i}>{o}</p>)}
          </details>}
          {!running && <div className="dialog-actions">
            <button className="btn btn-ghost" onClick={()=>change("diff")}>Voltar ao diff</button>
            <button className="btn btn-accent" disabled={disabled} onClick={()=>void run()}>{preview ? "Simular análise" : "Enviar ao Claude"}</button>
          </div>}
        </section>}
        {panel==="findings" && <>
          {!history.length && <p>Nenhuma análise nesta revisão. Use Analisar para conferir o que será enviado.</p>}
          {history.map((r) => r===latest || (!latest && r===history[0] && r.state!=="stale") ? findings(r) :
            <details key={r.id}><summary>{labels[r.state]} · {new Date(r.createdAt).toLocaleString("pt-BR")}</summary>
              {findings(r)}</details>)}
        </>}
        {(panel==="diff" || panel==="context") && <>
          {!data && !error && !mr.stale && mr.revision && <p role="status">Conferindo a versão no GitLab…</p>}
          {data && !!data.diff.omitted.length && <details className="review-note"><summary>{files.length ? "Cobertura parcial · " + covered.length + " de " + files.length + " arquivos disponíveis" : "Arquivos indisponíveis"}</summary>
            {data.diff.omitted.map((o,i)=><p key={i}>{o}</p>)}</details>}
          {file && <><div className="review-file"><FileIcon />
            <select aria-label="Arquivo do diff" value={index} onChange={e=>show(Number(e.target.value))}>
              {files.map((f,i)=><option key={i} value={i}>{f.newPath}{f.reason ? " · indisponível" : ""}</option>)}
            </select>
            <span className="review-plus">{!file.reason && "+" + file.lines.filter(l=>l.old===null).length}</span>
            <span className="review-minus">{!file.reason && "−" + file.lines.filter(l=>l.new===null).length}</span>
          </div>
          {file.oldPath!==file.newPath && <p className="review-meta">Antes · {file.oldPath}</p>}
          <DiffFile key={index} file={file} target={target}/></>}
        </>}
      </div>
      <aside className="review-side" aria-label="Contexto da revisão">
        <h2>Contexto</h2>
        {data?.runner.installed && <p className="review-meta">Claude Code {data.runner.installed} · Versões verificadas pelo Maestro — {data.runner.verified.join(", ")}</p>}
        <fieldset className="review-controls" disabled={locked || unavailable || panel==="confirm"}>
          <ReviewDetails mr={mr} inbox={inbox} disabled={!data}>
            <ReviewContext context={context} mr={mr} />
          </ReviewDetails>
        </fieldset>
        {data?.history && <details className="review-delete">
          <summary>Limpar histórico desta versão</summary>
          <p>Apagar do Maestro a conversa, os achados, o rascunho e a autorização desta versão de !{mr.iid} ({mr.version?.headSha.slice(0,8)}). Sem alterar o GitLab, outras versões ou a autorização do projeto.</p>
          <button className="btn btn-small btn-ghost" type="button" disabled={locked || unavailable || panel==="confirm"} onClick={()=>void clear(false)}>Apagar histórico local</button>
        </details>}
        {data?.history && <details className="review-delete">
          <summary>Limpar versões anteriores</summary>
          <p>Apagar do Maestro as conversas, os achados, os rascunhos e as autorizações individuais das versões anteriores de !{mr.iid}. A versão atual e o GitLab ficam intactos.</p>
          <button className="btn btn-small btn-ghost" type="button" disabled={locked || unavailable || panel==="confirm"} onClick={()=>void clear(true)}>Apagar versões anteriores</button>
        </details>}
        {cleared && <p role="status" ref={confirmation} tabIndex={-1}>
          {cleared}{context.error?.action==="check" && " O card não foi reincluído. A revisão usa só o diff."}
        </p>}
        {!!files.length && <><h2>Arquivos</h2>
          {files.map((f,i)=><button key={i} className="report-link" aria-pressed={index===i}
            onClick={()=>show(i)}><FileIcon />{f.newPath}</button>)}</>}
      </aside>
    </div>}
    <footer className="review-meta">{preview ? "Dados fictícios · Sem custo" : panel==="conversation" ? "Perguntas podem consumir tokens" : card ? "Leitura · Diff e descrição" : "Diff do GitLab"}<span>Publicação só com confirmação</span></footer>
    {investigating && data && !unavailable && <ReviewInvestigationDialog key={data.diff.versionId}
      review={{mr,versionId:data.diff.versionId,run:history.find(r=>!r.card && !r.turn && publishable(r)),latestId:latest?.id,onLoss:code=>{
        if(inbox.connectionLost(code))return;
        // Clearing old history replaces the snapshot but keeps the same authorized diff.
        if(currentSnapshot.current?.diff!==data.diff)return;
        if(code==="investigation_unconfirmed" || code==="investigation_metadata_unconfirmed")return suspendReview(code);
        investigate(false);
        inbox.publications.invalidate(mr.id,mr.revision,code);
        if(code==="denied" || code==="not_requested")inbox.remove(mr.id,code);
        else setError(new ReviewError(code));
      }}} close={()=>investigate(false)}/>}
    {selectedRun && data && panel==="findings" && <ReviewPublishDialog key={JSON.stringify([selectedRun.id,data.diff.versionId,selectedRun.card && card?.stamp])} mr={mr} run={selectedRun}
      cache={inbox.publications} connectionLost={inbox.connectionLost} diff={data.diff} card={card} onInterrupted={onInterrupted} simulation={preview} account={gitlab?.username} canWrite={!!gitlab?.scopes.includes("api")} close={()=>setPublishing("")} onLoss={code=>{
        if(currentSnapshot.current!==data)return;
        setPublishing("");
        if(code==="analysis_changed")inbox.publications.forget(selectedRun,data.diff.versionId);
        if(code==="investigation_unconfirmed")return suspendReview();
        inbox.publications.invalidate(mr.id,mr.revision,code);
        if(code==="denied" || code==="not_requested")inbox.remove(mr.id,code);
        else {
          if(code==="context_changed" || code==="requirement")context.reset();
          setError(new ReviewError(code));
        }
      }}/>}
  </section>;
}
