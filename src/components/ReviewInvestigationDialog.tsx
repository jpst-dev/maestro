import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReviewItem } from "../lib/reviewInbox";
import { ReviewError, type ReviewRun } from "../lib/reviewSession";
import { confirmCleanup, discardInvestigation, localInvestigations, prepareInvestigation, readInvestigation,
  requestCleanup, startInvestigation } from "../lib/reviewApi";
import { investigationContext, investigationError, samePreview, type Cleanup, type FileContent, type LocalEnvironment,
  type Preview, type Reader } from "../lib/reviewInvestigation";

type Selection = { createdAt?:number; previous?:boolean; findings:ReviewRun["findings"]; selected:number[]; toggle:(i:number)=>void };
export function InvestigationPreview({preview:p,account,iid,findings,selected,toggle,createdAt,previous}: Selection & {
  preview:Preview; account:string; iid:number;
}) {
  return <>
    <section>
      <strong>{p.project} · !{iid} · @{p.author} (#{p.authorId})</strong>
      <p className="review-meta">{account}</p>
      <p className="mono">{p.sha}</p>
      <p className="mono review-meta">Origem · {p.source}</p>
      {p.recovered && <p>O ambiente anterior foi preservado porque não foi possível confirmar sua integridade. Confira o destino separado.</p>}
      <p>{p.resume?"Retomar":"Criar"} worktree temporária em HEAD destacado, sem remoto. O leitor consulta o commit local sem extrair arquivos.</p>
      <p className="mono review-meta">{p.path}</p>
    </section>
    <section>
      <strong>Somente leitura · 0 tokens</strong>
      <p>Sem card, conversa, comandos do projeto, instalações ou publicação. A branch do autor permanece intacta.</p>
      <p className="review-meta">Previsão de 12 consultas ao GitLab para abrir e 6 por arquivo. Fechar mantém o ambiente até você confirmar a limpeza.</p>
      {findings.length>0 && <fieldset>
        <legend>Achados para consultar aqui ({selected.length})</legend>
        <p className="review-meta">Somente diff · {createdAt && new Date(createdAt).toLocaleString("pt-BR")}{previous && " · análise anterior"}</p>
        {findings.map((f,i)=><label className="check" key={i}>
          <input type="checkbox" checked={selected.includes(i)} onChange={()=>toggle(i)}/>{f.impact}
        </label>)}
      </fieldset>}
    </section>
  </>;
}

export function LocalInvestigations({backRef}:{backRef:React.RefObject<HTMLButtonElement|null>}){
  const trigger=useRef<HTMLButtonElement>(null);
  const [open,setOpen]=useState(false);
  const [summary,setSummary]=useState("");
  useEffect(()=>{
    if(open)return;
    let active=true;
    let request=0;
    const refresh=()=>{
      const current=++request;
      void localInvestigations().then(rows=>{
        if(!active || current!==request)return;
        if(!rows.length && trigger.current===document.activeElement)backRef.current?.focus();
        const ready=rows.filter(r=>r.state==="ready").length;
        const pending=rows.filter(r=>r.state==="removing").length;
        const unknown=rows.length-ready-pending;
        setSummary([ready && String(ready),pending && "limpeza pendente ("+pending+")",
          unknown && "a verificar ("+unknown+")"].filter(Boolean).join(" · "));
      },()=>{if(active && current===request)setSummary("conferir");});
    };
    refresh();
    window.addEventListener("focus",refresh);
    return ()=>{active=false;window.removeEventListener("focus",refresh);};
  },[open,backRef]);
  if(!summary && !open)return null;
  return <div className="investigation-local">
    <button ref={trigger} type="button" className="incoming-text" aria-label="Ambientes locais" onClick={()=>setOpen(true)}>
      Ambientes locais · {summary}
    </button>
    {open && <ReviewInvestigationDialog close={()=>setOpen(false)}/>}
  </div>;
}

type Review = { latestId?:string; mr:ReviewItem; versionId:number; run?:ReviewRun; onLoss:(code:string)=>void };
const discard=(id?:string)=>{if(id) void discardInvestigation(id).catch(()=>{});};

export function ReviewInvestigationDialog({review,close}:{review?:Review;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const live=useRef(false);
  const locked=useRef(false);
  const tokens=useRef(new Set<string>());
  const [preview,setPreview]=useState<Preview>();
  const [reader,setReader]=useState<Reader>();
  const [local,setLocal]=useState<LocalEnvironment[]>([]);
  const [selected,select]=useState<number[]>([]);
  const [cleanup,setCleanup]=useState<Cleanup>();
  const [busy,work]=useState("Conferindo ambiente…");
  const [error,fail]=useState("");
  const [folder,setFolder]=useState("");
  const [failedId,setFailedId]=useState("");
  const [done,finish]=useState(false);
  const [query,filter]=useState("");
  const [path,choose]=useState("");
  const [content,show]=useState<FileContent>();
  const [retry,setRetry]=useState<"read"|"prepare">();
  const alert=useRef<HTMLParagraphElement>(null);
  const text=useRef<HTMLPreElement>(null);
  useLayoutEffect(()=>{
    if(!busy && live.current)(alert.current ?? text.current ?? heading.current)?.focus();
  },[busy]);
  const mr=review?.mr;
  const findings=preview ? investigationContext(preview,review?.run) : [];
  const files=reader?.files.filter(f=>f.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const current=path || files[0];
  const remember=(token:string)=>{
    if (!live.current) discard(token);
    else tokens.current.add(token);
  };
  const execute=async (message:string,action:()=>Promise<void>,again?:"read"|"prepare")=>{
    if(locked.current || !live.current)return;
    locked.current=true; work(message); fail(""); setFailedId("");
    try { await action(); setRetry(undefined); }
    catch(e) {
      // A closed reader can still report access loss to its original review.
      if(e instanceof ReviewError && ["denied","not_requested","changed","investigation_unconfirmed","investigation_metadata_unconfirmed","credential_unconfirmed","account_changed"].includes(e.code) && review) {
        review.onLoss(e.code);
        return;
      }
      if(!live.current)return;
      const transient=e instanceof ReviewError && ["limited","investigation_temporary"].includes(e.code);
      const refresh=review && again && e instanceof ReviewError &&
        ["expired","investigation_source","investigation_missing","investigation_busy","investigation_in_use"].includes(e.code);
      setRetry(refresh?"prepare":transient?again:undefined);
      if(review && e instanceof ReviewError && ["investigation_missing","investigation_source"].includes(e.code) && preview)
        setFolder(preview.source);
      if(reader && !transient && (!(e instanceof ReviewError) || e.code!=="investigation_file")) {
        show(undefined); setReader(undefined); setPreview(undefined);
        discard(reader.investigationId);
      }
      if(cleanup || (!review && !again)){
        // Removal may already have deleted view or even the parent directory.
        setFolder("");
        setLocal([]);
        try {
          const rows=await localInvestigations();
          if(!live.current)return;
          const item=rows.find(row=>row.investigationId===cleanup?.environmentId);
          if(review)setFolder(item?.path ?? "");
          else {
            setLocal(rows);
            setFailedId(item?.investigationId ?? "");
          }
        } catch { if(!review)setRetry("prepare"); }
      }
      fail(investigationError(e));
    } finally {
      locked.current=false;
      if(live.current)work("");
    }
  };
  const prepare=()=>execute("Conferindo ambiente…",async()=>{
    setFolder("");
    if(!review){setLocal(await localInvestigations());return;}
    const {mr,versionId}=review;
    const target={id:mr.id,revision:mr.revision ?? "",sha:mr.version?.headSha ?? "",versionId};
    const p=await prepareInvestigation(target.id,target.revision);
    if("missingSource" in p){
      setFolder(p.missingSource);
      throw new ReviewError("investigation_missing");
    }
    remember(p.previewId);
    if(!samePreview(target,p) || mr.author!==p.author)throw new ReviewError("changed");
    select([]);
    setFolder(p.path);
    filter(""); choose(""); setPreview(p);
  },"prepare");
  useLayoutEffect(()=>{
    const el=dialog.current!;
    const trigger=document.activeElement;
    live.current=true;
    el.showModal();
    heading.current?.focus();
    let cancelled=false;
    queueMicrotask(()=>{
      if(cancelled)return;
      void prepare();
    });
    return ()=>{
      cancelled=true; live.current=false;
      tokens.current.forEach(discard);
      el.close();
      if(trigger instanceof HTMLElement && trigger.isConnected)trigger.focus();
    };
  },[]);
  const start=()=>preview && execute("Conferindo o commit…",async()=>{
    const id=preview.previewId;
    setPreview(undefined);
    const session=await startInvestigation(id);
    remember(session.investigationId);
    setPreview(preview);
    setReader(session);
    choose(session.files.find(f=>f===findings[selected[0]]?.position.newPath) ?? "");
  },"prepare");
  const read=()=>reader && current && execute("Conferindo acesso e arquivo…",async()=>{
    show(undefined);
    show(await readInvestigation(reader.investigationId,current));
  },"read");
  const inspect=(id:string)=>execute("Conferindo a pasta…",async()=>{
    const ticket=await requestCleanup(id);
    remember(ticket.token);
    setCleanup(ticket);
  });
  const remove=()=>cleanup && execute("Removendo ambiente…",async()=>{
    setFolder("");
    setCleanup(undefined);
    show(undefined);
    await confirmCleanup(cleanup.token);
    finish(true);
  });
  const back=()=>{
    if(cleanup){discard(cleanup.token);setCleanup(undefined);heading.current?.focus();}
    else close();
  };
  const title=done?"Ambiente removido":cleanup?"Remover ambiente local?":reader?"Leitura do projeto":mr?"Investigar no projeto":"Ambientes locais";
  return <dialog className="dialog publish-dialog investigation-dialog" aria-label={title} ref={dialog}
    onCancel={e=>{e.preventDefault();back();}} onKeyDown={e=>{if(e.key==="Escape")e.stopPropagation();}}>
    <div className="publish-head">
      <h2 tabIndex={-1} ref={heading}>{title}</h2>
      {mr && <p>{mr.projectName} · !{mr.iid} · {mr.version?.headSha.slice(0,8)}
        {import.meta.env.DEV && location.pathname==="/dev/preview.html" && " · Simulação"}</p>}
    </div>
    <div className="publish-items">
      {done ? <section role="status">A worktree temporária foi removida. A revisão foi preservada.</section>
        : cleanup ? <section>
          <p className="mono">{cleanup.path}</p>
          {cleanup.interrupted && <strong>Retomar limpeza interrompida</strong>}
          <p>Nenhuma alteração local encontrada. Remover apenas esta worktree e os metadados Git temporários dela. A pasta será conferida novamente.</p>
        </section>
        : retry ? null
        : reader ? <section>
          {selected.map(i=>findings[i] && <details key={i}><summary>{findings[i].impact}</summary>
            <p>{findings[i].evidence}</p><p>{findings[i].suggestion}</p></details>)}
          <div className="investigation-files">
            <input type="search" aria-label="Filtrar arquivos" placeholder="Filtrar arquivos" value={query}
              onChange={e=>{filter(e.target.value);choose("");show(undefined);}} disabled={!!busy}/>
            <select aria-label="Arquivo do commit" value={current ?? ""} disabled={!!busy || !files.length}
              onChange={e=>{choose(e.target.value);show(undefined);}}>
              {!files.length && <option value="">Nenhum arquivo</option>}
              {files.slice(0,500).map(f=><option key={f}>{f}</option>)}
              {current && files.indexOf(current)>=500 && <option>{current}</option>}
            </select>
            <button className="btn btn-accent" disabled={!current || !!busy} onClick={()=>void read()}>Ler arquivo</button>
          </div>
          <p className="review-meta">Somente leitura · {files.length>500?"Primeiros 500 de ":""}{files.length} arquivos · Texto até 512 KiB</p>
          {reader.omitted>0 && <p className="review-meta">Itens omitidos por tipo ou nome incompatível · {reader.omitted}</p>}
          {content?.legacy && <p className="review-meta">Texto interpretado como Windows-1252</p>}
          {content && <pre ref={text} tabIndex={0} aria-label="Conteúdo do commit">{content.text || "Arquivo vazio"}</pre>}
        </section>
        : preview && mr ? <InvestigationPreview preview={preview} iid={mr.iid}
          createdAt={review?.run?.createdAt} previous={review?.run?.id!==review?.latestId}
          account={mr.scope.instance+" · conta "+mr.scope.userId} findings={findings} selected={selected}
          toggle={i=>select(prev=>prev.includes(i)?prev.filter(n=>n!==i):[...prev,i])}/>
        : !mr && !busy && <>
          {!local.length && !error && <p>Nenhum ambiente temporário nesta edição.</p>}
          {local.map(item=><section key={item.investigationId}>
            <strong>{item.state==="unverified"?"Item não verificado":item.sha?"Commit "+item.sha:"Ambiente "+item.investigationId.slice(0,8)}
              {item.created && " · "+new Date(item.created).toLocaleString("pt-BR")}</strong>
            {item.state==="in_use" && <p>Arquivo em uso. Feche o programa que usa a pasta e verifique novamente.</p>}
            {item.state==="removing" && <p>Limpeza interrompida. Confira os itens restantes antes de continuar.</p>}
            {item.state==="unverified" && <p>Criação em andamento ou integridade não confirmada. Item preservado. A limpeza está bloqueada.</p>}
            <p className="mono">{item.path}</p>
            {failedId===item.investigationId && error && <p role="alert" ref={alert} tabIndex={-1}>{error}</p>}
            {(item.state==="ready" || item.state==="removing") && <button className="btn btn-ghost" onClick={()=>void inspect(item.investigationId)}>Conferir limpeza</button>}
          </section>)}
          {local.some(item=>item.state==="unverified" || item.state==="in_use") && <button className="btn btn-ghost" onClick={()=>void prepare()}>Verificar novamente</button>}
        </>}
      {busy && <p role="status">{busy}</p>}
      {error && !failedId && <p role="alert" ref={alert} tabIndex={-1}>{error}</p>}
      {error && mr && !reader && folder && <p className="mono review-meta">{folder}</p>}
    </div>
    <div className="publish-foot"><div className="dialog-actions">
      {!busy && retry && <button className="btn btn-accent" onClick={()=>void (retry==="read"?read():prepare())}>
        {retry==="read"?"Tentar leitura novamente":"Conferir novamente"}</button>}
      {!done && !cleanup && !retry && reader && <button className="btn btn-ghost" disabled={!!busy} onClick={()=>void inspect(reader.investigationId)}>Limpar ambiente</button>}
      <button className="btn btn-ghost" onClick={back}>{cleanup?"Cancelar":mr && !done?"Voltar à revisão":"Fechar"}</button>
      {!busy && !done && (cleanup ? <button className="btn btn-accent" onClick={()=>void remove()}>Confirmar remoção</button>
        : !reader && preview && <button className="btn btn-accent" onClick={()=>void start()}>{preview.resume?"Retomar em leitura":"Abrir em leitura"}</button>)}
    </div></div>
  </dialog>;
}
