import { EDITION } from "../lib/edition";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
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
import { analysisBlock, fileChange, historyFor, ReviewError, type Patch, type Position, type ReviewRun, type ReviewSnapshot } from "../lib/reviewSession";
import { EFFORTS } from "../lib/model";
import type { Step } from "../lib/deliverySteps";
import { DETAILS } from "../lib/layout";
import { requestSteps, requestTitle } from "../lib/mrList";
import { isMac } from "../lib/shortcuts";
import { cardUrl } from "../lib/source";
import { AgentIcon, BackIcon, ConversationIcon, DiffIcon, FindingsIcon, PrivateIcon, RefreshIcon, SearchIcon, SidePanelIcon } from "./Icons";
import { DeliveryTrack } from "./DeliveryTrack";
import { Monogram } from "./Monogram";
import { ReviewDetails } from "./ReviewDetails";
import { WindowControls } from "./WindowControls";

type Props = { onInterrupted:(rows:Outcome[])=>void; gitlab?:{username?:string|null;scopes:string[]}|null; mr: ReviewItem; inbox: ReviewInbox; project?: Project; /** Página de onde a revisão foi aberta: é para lá que o botão volta. */ from?: string; destination?: ReviewTarget | null;
  /** A mesma escolha dos Detalhes da tarefa. */ detailsOpen: boolean; onDetails: (open: boolean) => void; railOnly: boolean };
type Panel = "diff" | "findings" | "confirm" | "conversation";
const TABS = [["diff", "Alterações", DiffIcon], ["findings", "Achados", FindingsIcon], ["conversation", "Conversa", ConversationIcon]] as const;

export const DiffFile = memo(function DiffFile({ file, target }: { file: Patch; target?: Position }) {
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
});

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

export function ReviewSession({ onInterrupted, gitlab, mr, inbox, project, from, destination, detailsOpen, onDetails, railOnly }: Props) {
  const initialPanel = destination && !mr.stale && destination.review === mr.id && destination.revision === mr.revision
    ? destination.panel : "diff";
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const [data, setData] = useState<ReviewSnapshot | null>(null);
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
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState("");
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
  const detailsButton = useRef<HTMLButtonElement>(null);
  const session=useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const close = () => inbox.open(null);
  const preview = import.meta.env.DEV && typeof location !== "undefined" && location.pathname === "/dev/preview.html";
  useLayoutEffect(() => {
    if (running) cancelButton.current?.focus();
  }, [running]);
  useEffect(() => {
    if (panel === "confirm") main.current?.focus();
  }, [panel]);
  useEffect(() => {
    let live = true;
    setTyped(undefined);
    setData(null); setError(null); setCleared(""); setTarget(undefined); setPanel(initialPanel);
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
  const changes = useMemo(() => files.map(fileChange), [data?.diff.files]);
  const lines = changes.reduce((n, c) => ({ added: n.added + (c?.added ?? 0), removed: n.removed + (c?.removed ?? 0) }), { added: 0, removed: 0 });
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
  // Em janelas estreitas os Detalhes ficam por cima do conteúdo que a pessoa pediu para ver.
  const covering = detailsOpen && !originPending && typeof window !== "undefined" && window.innerWidth < DETAILS.narrow;
  useEffect(() => { back.current?.focus(); if (covering) onDetails(false); }, []);
  const change = (next:Panel) => {
    if (covering) onDetails(false);
    setPanel(next);
    main.current?.scrollTo(0,0);
  };
  const goTo = (i:number) => {
    const card = main.current?.querySelectorAll<HTMLElement>(".review-file")[i];
    card?.scrollIntoView({block:"start"});
    card?.focus({preventScroll:true});
  };
  const jump = (line:Position) => {
    if (!files.some(f=>f.newPath===line.newPath && f.oldPath===line.oldPath)) return;
    setTarget(line);
    change("diff");
  };
  const title = requestTitle(mr.title);
  const linked = mr.cardMatch.state==="linked" && inbox.options.meproUrl ? mr.cardMatch.keys[0] : null;
  const visit = (url:string) => void openUrl(url).catch(()=>setNotice("Não foi possível abrir o link."));
  const onStep = (step:Step) => {
    if (step.id==="qa") { if (linked) visit(cardUrl(linked,inbox.options.meproUrl)); }
    else if (step.id==="mr" || step.id==="merge") visit(mr.url);
    else if (!originPending) change(step.id==="review" ? "findings" : "diff");
  };
  const finish = async () => {
    setSaving(true); setNotice("");
    try { await inbox.complete(mr); }
    catch { setNotice("Não foi possível salvar. Atualize os pedidos e tente de novo."); }
    finally { setSaving(false); }
  };
  const onTabKey = (e:KeyboardEvent<HTMLDivElement>) => {
    const step = e.key==="ArrowRight" ? 1 : e.key==="ArrowLeft" ? -1 : 0;
    const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
    const at = tabs.indexOf(e.target as HTMLElement);
    if (!step || at<0) return;
    e.preventDefault();
    tabs[(at+step+tabs.length)%tabs.length].focus();
  };
  const effort = EFFORTS.find(e=>e.level === profile?.effort)?.label ?? "Padrão";
  const refresh = async () => {
    if (obsolete || error?.code==="denied" || !mr.revision) await inbox.consult(inbox.selected);
    setRetry(n=>n+1);
  };
  return <section ref={session} className="review-session" aria-label={"Revisão !"+mr.iid} onKeyDown={e=>{
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    if (running) cancel();
    else if (covering) { onDetails(false); detailsButton.current?.focus(); }
    else if (panel==="confirm") { change("diff"); back.current?.focus(); }
    else close();
  }}>
    <header className="task-header review-top" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      <button type="button" className="icon-btn" ref={back} aria-label={from ? "Voltar para "+from : "Voltar"} data-tip={(from ? "Voltar para "+from : "Voltar")+" (Esc)"} onClick={close}><BackIcon /></button>
      {project && <Monogram project={project} size={28} />}
      <div className="task-header-text" data-tauri-drag-region>
        <h1 title={mr.title} data-tauri-drag-region>{title}</h1>
        <p data-tauri-drag-region>
          {linked && <button type="button" className="task-header-key mono" data-tip="Abrir o card no ME.PRO" onClick={()=>visit(cardUrl(linked,inbox.options.meproUrl))}>{linked}</button>}
          <span className="task-header-project" title={mr.projectName} data-tauri-drag-region>{mr.projectName}</span>
          <span data-tauri-drag-region>de {mr.author}</span>
        </p>
      </div>
      <DeliveryTrack steps={requestSteps(mr,!!linked)} onStep={onStep} />
      {!isMac && <WindowControls />}
    </header>
    <div className="task-tabs">
      {!originPending && <div role="tablist" aria-label="Seções da revisão" className="review-tabs" onKeyDown={onTabKey}>
        {TABS.map(([id,label,Icon])=>{
          const count = id==="diff" ? files.length || "" : id==="findings" ? latest?.findings.length || (latest?.state==="complete" ? "0" : "") : turns.length || "";
          return <button key={id} type="button" role="tab" className="task-tab" aria-selected={panel===id} tabIndex={panel===id || (panel==="confirm" && id==="diff") ? 0 : -1} aria-label={(label+" "+count).trim()} onClick={()=>change(id)}>
            <Icon /><span>{label}</span>{count!=="" && <span className="task-tab-count">{count}</span>}
          </button>;
        })}
      </div>}
      <div className="task-actions">
        <span className="review-private" data-tip={preview ? "Dados fictícios. Nada é enviado." : "Nada vai para o GitLab sem a sua confirmação"}><PrivateIcon /><span>{preview ? "Simulação" : "Só você vê"}</span></span>
        {running ? <button type="button" className="btn btn-small btn-primary" ref={cancelButton} aria-disabled={stopping} onClick={cancel}>{stopping ? "Cancelando…" : "Cancelar"}</button> :
          <button type="button" className="btn btn-small btn-primary" disabled={disabled || panel==="confirm"} onClick={() => change("confirm")}><AgentIcon />Analisar</button>}
        <button type="button" className="btn btn-small btn-primary" disabled={!data || !mr.revision || mr.stale || mr.historyUnavailable || saving || locked || unavailable || panel==="confirm"}
          data-tip={mr.historyUnavailable ? "Não foi possível salvar o histórico local. Consulte os pedidos de novo." : "Muda só a sua fila no Maestro, não o GitLab"} onClick={()=>void finish()}>{mr.done ? "Reabrir revisão" : "Concluir revisão"}</button>
        <button type="button" className="btn btn-quiet btn-small task-details-btn" ref={detailsButton} aria-pressed={detailsOpen} aria-label="Detalhes" data-tip={(detailsOpen ? "Recolher" : "Mostrar")+" os detalhes"} onClick={()=>onDetails(!detailsOpen)}>
          <SidePanelIcon open={detailsOpen} /><span>Detalhes</span>
        </button>
      </div>
    </div>
    {notice && <p className="review-note" role="alert">{notice}</p>}
    {!originPending && card && <div className="review-note review-included">
      <span>{card.key} · Incluído</span>
      <button className="report-link" onClick={()=>{
        onDetails(true);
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
    {!originPending && <div className="review-body">
      {panel==="diff" && files.length>0 && <nav className="review-files" aria-label="Arquivos do diff">
        {files.map((f,i)=>{
          const name=f.newPath.split("/").pop()!;
          const folder=files.some((x,j)=>j!==i && x.newPath.split("/").pop()===name) ? f.newPath.slice(0,-name.length-1) : "";
          const c=changes[i];
          return <button key={i} type="button" title={f.newPath} onClick={()=>goTo(i)}>
            <span>{name}{folder && <small> {folder}</small>}</span>{c && <b data-kind={c.letter} aria-label={c.label}>{c.letter}</b>}
          </button>;
        })}
      </nav>}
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
        {panel==="diff" && <>
          {!data && !error && !mr.stale && mr.revision && <p role="status">Conferindo a versão no GitLab…</p>}
          {data && !!data.diff.omitted.length && <details className="review-note"><summary>{files.length ? "Cobertura parcial · " + covered.length + " de " + files.length + " arquivos disponíveis" : "Arquivos indisponíveis"}</summary>
            {data.diff.omitted.map((o,i)=><p key={i}>{o}</p>)}</details>}
          {files.length>0 && <div className="review-stack">
            {files.length>1 && <select className="review-jump" aria-label="Ir para o arquivo" value="" onChange={e=>goTo(Number(e.target.value))}>
              <option value="" disabled>Ir para um dos {files.length} arquivos</option>
              {files.map((f,i)=><option key={i} value={i}>{f.newPath}</option>)}
            </select>}
            {files.map((f,i)=>{
              const c=changes[i];
              return <section key={i} className="review-file" tabIndex={-1} aria-label={f.newPath}>
                <header><h2 className="mono" title={f.newPath}>{f.newPath}</h2>
                  {c && <span className="summary-diff"><span className="summary-add">+{c.added}</span><span className="summary-del">−{c.removed}</span></span>}
                </header>
                {f.oldPath!==f.newPath && <p className="review-meta">Antes · {f.oldPath}</p>}
                <DiffFile file={f} target={target && target.newPath===f.newPath && target.oldPath===f.oldPath ? target : undefined}/>
              </section>;
            })}
          </div>}
        </>}
      </div>
      {detailsOpen && <aside className="details review-side" aria-label="Detalhes da revisão"><div className="summary">
        <fieldset className="review-controls" disabled={locked || unavailable || panel==="confirm"}>
          <ReviewDetails mr={mr} inbox={inbox} lines={files.length ? lines : null}>
            <ReviewContext context={context} mr={mr} />
          </ReviewDetails>
        </fieldset>
        <div className="review-investigate">
          <button type="button" className="btn btn-primary" disabled={!data || unavailable || locked || panel==="confirm" || !mr.version}
            onClick={()=>investigate(true)}><SearchIcon />Investigar no projeto</button>
          <p>Abre o repositório nesta versão, só para leitura.</p>
        </div>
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
        {data?.runner.installed && <p className="review-meta">Claude Code {data.runner.installed} · Versões verificadas pelo Maestro: {data.runner.verified.join(", ")}</p>}
      </div></aside>}
    </div>}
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
