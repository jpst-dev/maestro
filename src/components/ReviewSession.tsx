import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Project } from "../types";
import type { ReviewInbox } from "../lib/useIncomingReviews";
import type { ReviewItem } from "../lib/reviewInbox";
import { analyzeReview, cancelReviewRun, readReviewDiff } from "../lib/reviewApi";
import { analysisBlock, historyFor, ReviewError, type Patch, type Position, type ReviewRun, type ReviewSnapshot } from "../lib/reviewSession";
import { EFFORTS } from "../lib/model";
import { AgentIcon, BackIcon, FileIcon, PrivateIcon, RefreshIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { ReviewDetails } from "./IncomingReviews";

type Props = { mr: ReviewItem; inbox: ReviewInbox; project?: Project; fromBoard: boolean };
type Panel = "diff" | "findings" | "context" | "confirm";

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
export function ReviewFindings({ run, jump }: { run: ReviewRun; jump: (target:Position) => void }) {
  const historical = run.state === "stale";
  return <section className="review-findings">
    <div className="review-meta">{labels[run.state]} · {new Date(run.createdAt).toLocaleString("pt-BR")}</div>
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

export function ReviewSession({ mr, inbox, project, fromBoard }: Props) {
  const [panel, setPanel] = useState<Panel>("diff");
  const [data, setData] = useState<ReviewSnapshot | null>(null);
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<Position>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<ReviewError | null>(null);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const active = useRef<string | null>(null);
  const cancelling = useRef<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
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
    setData(null); setError(null); setIndex(0); setTarget(undefined); setPanel("diff");
    const revision = mr.revision;
    if (revision && !mr.stale) queueMicrotask(() => {
      if (live) void readReviewDiff(mr.id,revision).then(result => {
        if (live) setData(result);
      }).catch(e => {
        if (!live) return;
        if (e instanceof ReviewError && (e.code === "denied" || e.code === "not_requested")) inbox.remove(mr.id, e.code);
        else setError(e);
      });
    });
    return () => {
      live = false;
      const id = active.current;
      active.current = null;
      if (id && cancelling.current !== id) void cancelReviewRun(id).catch(() => {});
    };
  }, [mr.id, mr.revision, mr.stale, retry]);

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
  const run = async () => {
    if (!data || active.current || analysisBlock(mr,data)) return;
    const id = crypto.randomUUID();
    active.current = id;
    setRunning(true); setError(null);
    try {
      const result = await analyzeReview(data,id);
      if (active.current !== id) return;
      setData({ ...data, history:[result,...(data.history ?? [])] });
      change("findings");
    } catch (e) {
      if (active.current !== id) return;
      const failure = e instanceof ReviewError ? e : new ReviewError("runner");
      setError(failure);
      if (failure.code === "denied" || failure.code === "not_requested") inbox.remove(mr.id, failure.code);
      change("diff");
    } finally {
      if (active.current === id) {
        active.current = null; cancelling.current = null; setRunning(false); setStopping(false);
        requestAnimationFrame(() => main.current?.focus());
      }
    }
  };
  const obsolete = error?.code === "changed" || mr.stale;
  const unavailable = obsolete || error?.code === "denied";
  const files = data?.diff.files ?? [];
  const covered = files.filter(f => f.lines.length);
  const file = files[index];
  const profile = data?.profile;
  const history = historyFor({ ...mr, stale:obsolete }, data?.history ?? []);
  const latest = history.find(r=>r.state==="complete" || r.state==="partial");
  const warning = data && analysisBlock(mr,data);
  const disabled = !data || !!warning || unavailable || running || ["unsafe","unsupported","storage","newer_history"].includes(error?.code ?? "");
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
    if (unavailable || !mr.revision) await inbox.consult(inbox.selected);
    setRetry(n=>n+1);
  };
  return <section className="review-session" aria-label={"Revisão !"+mr.iid} onKeyDown={e=>{
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    if (running) cancel();
    else if (panel==="confirm" || panel==="context") { change("diff"); back.current?.focus(); }
    else close();
  }}>
    <header className="review-top">
      <button className="report-link" ref={back} onClick={close}><BackIcon />{fromBoard ? "Quadro" : "Voltar"}</button>
      <span className="muted">/</span>
      {project && <Monogram project={project} size={18} />}
      <strong>{mr.projectName}</strong><span>Revisão <span className="mono">!{mr.iid}</span></span>
      <span className="spacer" /><span className="review-private"><PrivateIcon />{preview ? "Simulação" : "Privada"}</span>
    </header>
    <div className="review-heading">
      <div><h1 title={mr.title}>{title}</h1>
        <p title={mr.sourceBranch+" → "+mr.targetBranch}>@{mr.author} · {mr.sourceBranch} → {mr.targetBranch}</p>
      </div>
      {running ? <button className="btn btn-ghost" ref={cancelButton} aria-disabled={stopping} onClick={cancel}>{stopping ? "Cancelando…" : "Cancelar"}</button> :
        <button className="btn btn-accent" disabled={disabled || panel==="confirm"} onClick={() => change("confirm")}><AgentIcon />Analisar</button>}
    </div>
    <nav aria-label="Seções da revisão" className="report-tabs review-tabs">
      <button aria-pressed={panel==="diff"} onClick={()=>change("diff")}>Alterações {files.length || ""}</button>
      <button aria-pressed={panel==="findings"} onClick={()=>change("findings")}>Achados {latest?.findings.length || (latest?.state==="complete" ? "0" : "")}</button>
      <button className="review-context-toggle" aria-pressed={panel==="context"} onClick={()=>change("context")}>Contexto</button>
      <span className="spacer" />
      {mr.version && <span className="mono">{mr.version.headSha.slice(0,8)}</span>}
    </nav>
    {data?.recovered && <div className="review-note" role="status">
      O Maestro guardou uma cópia do histórico privado e recuperou os registros compatíveis.
    </div>}
    {running && <div className="review-note" role="status">{preview ? "Simulando a análise. Sair da revisão cancela a execução." : "Análise em curso. Sair da revisão cancela a execução."}</div>}
    {(error || warning || !mr.revision || mr.stale) && <div className="review-note" role="alert">
      {error?.message || warning || (mr.stale ? "Pedido desatualizado." : "O GitLab ainda está preparando o diff.")}
      <button className="report-link" disabled={inbox.loading || running} onClick={refresh}><RefreshIcon />Atualizar</button>
    </div>}
    <div className="review-body" data-context={panel==="context"}>
      <div className="review-main" tabIndex={-1} aria-label="Conteúdo da revisão" ref={main}>
        {panel==="confirm" && profile && <section className="review-confirm">
          <h2>Análise privada</h2>
          <p>Claude Code {data?.runner.installed} · Perfil Revisar · Modelo {profile.model || "padrão do Claude"} · Esforço {effort}</p>
          <p>{preview ? "Dados fictícios. Esta simulação não envia código nem consome tokens." :
            "Enviar ao Claude as instruções do perfil, os caminhos e os trechos disponíveis de " + covered.length + " de " + files.length + " arquivos. Pode consumir tokens."}</p>
          <p>Sem card, comentários ou acesso ao projeto. Nada será publicado no GitLab.</p>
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
          {history.map((r) => r===latest || (!latest && r===history[0] && r.state!=="stale") ? <ReviewFindings run={r} key={r.id} jump={jump}/> :
            <details key={r.id}><summary>{labels[r.state]} · {new Date(r.createdAt).toLocaleString("pt-BR")}</summary>
              <ReviewFindings run={r} jump={jump}/></details>)}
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
        <ReviewDetails mr={mr} inbox={inbox} disabled={running || unavailable || !data} />
        {!!files.length && <><h2>Arquivos</h2>
          {files.map((f,i)=><button key={i} className="report-link" aria-pressed={index===i}
            onClick={()=>show(i)}><FileIcon />{f.newPath}</button>)}</>}
      </aside>
    </div>
    <footer className="review-meta">{preview ? "Dados fictícios · Sem custo" : "Somente leitura · Diff do GitLab"}<span>Nada publicado</span></footer>
  </section>;
}
