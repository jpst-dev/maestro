import { useEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project } from "../types";
import type { BoardReviews, ReviewInbox } from "../lib/useIncomingReviews";
import { filterReviews, needsReview, reviewLabel, type ReviewItem } from "../lib/reviewInbox";
import { cardUrl } from "../lib/source";
import { parseReviewKey } from "../lib/reviewCard";
import { Monogram } from "./Monogram";
import { ChevronIcon, CloseIcon, RefreshIcon } from "./Icons";

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const trigger = document.activeElement;
    el.showModal();
    heading.current?.focus();
    return () => {
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(":disabled")) trigger.focus();
      else document.querySelector<HTMLElement>(".inbox-item[aria-current='true'], .incoming-toggle:not(:disabled), .incoming header .incoming-text, .nav-row[aria-pressed='true']")?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} className="dialog dialog-scroll incoming-dialog" aria-label={title} onCancel={close}>
      <header><h2 ref={heading} tabIndex={-1}>{title}</h2><button type="button" className="icon-btn" aria-label="Fechar" onClick={close}><CloseIcon /></button></header>
      {children}
    </dialog>
  );
}

function ProjectPicker({ projects, inbox, close }: { projects: Project[]; inbox: BoardReviews; close: () => void }) {
  const [ids, setIds] = useState(inbox.selected);
  return (
    <Modal title="Projetos para revisar" close={close}>
      <p className="muted">Escolha onde buscar pedidos de revisão do GitLab. Regras ativas podem consultar os projetos selecionados a cada 5 minutos.</p>
      <div className="incoming-picks">
        {projects.map(p => (
          <label key={p.id}>
            <input type="checkbox" checked={ids.includes(p.id)} onChange={e =>
              setIds(e.target.checked ? [...ids, p.id] : ids.filter(id => id !== p.id))} />
            <Monogram project={p} size={20} /> {p.name}
          </label>
        ))}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={close}>Cancelar</button>
        <button type="button" className="btn btn-accent" disabled={!ids.length} onClick={() => {
          close();
          void inbox.consult(ids);
        }}>Consultar pedidos</button>
      </div>
    </Modal>
  );
}

const time = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

export function IncomingReviews({ inbox, projects, query, filter }: {
  inbox: BoardReviews; projects: Project[]; query: string; filter: string | null;
}) {
  const [picking, setPicking] = useState(false);
  const [folded, setFolded] = useState(false);
  const [history, setHistory] = useState(false);
  const { selected, loading, batches } = inbox;
  const all = filterReviews(inbox.items, query, filter);
  const count = all.filter(needsReview).length;
  const done = all.filter(m => m.done).length;
  const historyWarning = batches.find(b => b.historyWarning)?.historyWarning;
  const past = history && done > 0;
  const items = all.filter(m => m.done === past);
  const checked = Math.max(0, ...batches.map(b => b.checkedAt ?? 0));
  const incomplete = batches.some(b => b.state !== "complete" || b.historyUnavailable);
  const expanded = !folded && items.length > 0;
  const consult = () => selected.length ? void inbox.consult(selected) : setPicking(true);
  return (
    <section className="incoming" aria-label="Para revisar">
      <header>
        <button type="button" className="incoming-toggle" aria-expanded={expanded} disabled={!items.length}
          onClick={() => setFolded(!folded)}>
          <ChevronIcon open={expanded} />Para revisar{count > 0 && <b>{count}</b>}
        </button>
        {!!done && <button type="button" className="incoming-text" aria-pressed={past}
          onClick={() => { setHistory(!past); setFolded(false); }}>{past ? "Ver pendentes" : "Concluídos (" + done + ")"}</button>}
        <span className="spacer" />
        {checked > 0 && !incomplete && !loading && <time>{!all.length && !query && !filter ? "Sem pedidos · " : ""}{time(checked)}</time>}
        <button type="button" className="incoming-text" disabled={loading} onClick={() => setPicking(true)}
          title={projects.filter(p => selected.includes(p.id)).map(p => p.name).join(", ") || "Escolher projetos"}>
          Projetos{selected.length ? " (" + selected.length + ")" : ""}
        </button>
        <button type="button" className="btn btn-small btn-ghost" disabled={loading || !projects.length} onClick={consult}>
          <RefreshIcon />{loading ? "Consultando…" : incomplete ? "Tentar novamente" : "Consultar pedidos"}
        </button>
      </header>
      <div className="incoming-list" data-open={expanded}>
        {inbox.suspended && <p role="status">Há rascunhos ocultos nesta janela. Consulte os pedidos novamente para conferir o acesso.</p>}
        {historyWarning && <p role="status">{historyWarning}</p>}
        {batches.filter(b => b.message).map(b => (
          <p key={b.localProjectIds.join(",")} role="status">
            {projects.filter(p => b.localProjectIds.includes(p.id)).map(p => p.name).join(", ")} ·{" "}
            {b.state === "stale" && b.checkedAt && "Desatualizado desde " + time(b.checkedAt) + ". "}{b.message}
          </p>
        ))}
        {expanded && items.map(mr => {
          const project = projects.find(p => mr.localProjectIds.includes(p.id));
          return (
            <button type="button" className="incoming-row" key={mr.id} onClick={() => inbox.open(mr.id)}
              title={mr.title} aria-label={mr.projectName + " !" + mr.iid + " · " + mr.title + " · " + reviewLabel(mr)}>
              {project && <Monogram project={project} size={28} />}
              <span className="incoming-info">
                <span className="incoming-title"><span className="mono">!{mr.iid}</span> {mr.title.replace(/^ME\.PRO\s+\S+\s+-\s+/i, "")}</span>
                <span className="incoming-author">{mr.projectName} · @{mr.author}
                  {mr.cardMatch.state === "suggested" && " · Sugestão " + mr.cardMatch.keys[0]}
                  {mr.cardMatch.state === "ambiguous" && " · Conferir card"}
                  {mr.cardMatch.state === "linked" && " · " + mr.cardMatch.keys[0]}
                </span>
              </span>
              {reviewLabel(mr) !== "Revisar" && <span className="incoming-state">{reviewLabel(mr)}</span>}
              <span className="incoming-action">{!needsReview(mr) || mr.stale ? "Ver detalhes" : "Revisar"}</span>
            </button>
          );
        })}
      </div>
      {picking && <ProjectPicker projects={projects} inbox={inbox} close={() => setPicking(false)} />}
    </section>
  );
}

export function ReviewDetails({ inbox, mr, disabled, children }: { inbox: ReviewInbox; mr: ReviewItem; disabled: boolean; children?:ReactNode }) {
  const [input, setInput] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const linked = mr.cardMatch.state === "linked" ? mr.cardMatch.keys[0] : null;
  const card = linked ? inbox.metadata[linked] : null;
  const parsed = parseReviewKey(input, inbox.options);
  const link = (key: string | null) => { inbox.link(mr.id, key); setEditing(false); setInput(""); };
  const visit = (url: string) => openUrl(url).catch(() => setError("Não foi possível abrir o link."));
  const finish = async () => {
    setSaving(true);
    try { await inbox.complete(mr); }
    catch { setError("Não foi possível salvar. Atualize os pedidos e tente de novo."); }
    finally { setSaving(false); }
  };
  return (
    <div className="review-details">
      {mr.version ? (
        <details>
          <summary>Versão {mr.version.headSha.slice(0, 8)} · consultada às {time(mr.checkedAt)}</summary>
          <p className="mono">Base {mr.version.baseSha}<br />Início {mr.version.startSha}<br />Ponta {mr.version.headSha}</p>
        </details>
      ) : <p>Aguardando a versão do diff no GitLab. Consulte os pedidos novamente.</p>}
      {mr.completionUnconfirmed && <p role="status">Conclusão não confirmada. Este pedido fica fora de “Precisa de você” até a próxima verificação.</p>}
      {mr.stale && <p role="status">Pedido desatualizado. Consulte de novo antes de concluir.</p>}
      {mr.attention && <p>{mr.attention}. Confira no GitLab.</p>}
      {mr.myApproval === "unknown" && <p>Não foi possível conferir sua aprovação no GitLab.</p>}
      {mr.myApproval === "present" && <p>Sua aprovação consta no GitLab.</p>}
      {inbox.options.meproUrl && !mr.stale && (
        <section className="incoming-card">
          <strong>ME.PRO</strong>
          {linked && !editing ? (
            <>
              <button type="button" className="incoming-text" onClick={() => void visit(cardUrl(linked, inbox.options.meproUrl))}>{linked}</button>
              <button type="button" className="incoming-text" onClick={() => setEditing(true)}>Corrigir vínculo</button>
              <p>{!inbox.online ? "ME.PRO desconectado." : inbox.errors[linked] || (card ? [card.titulo, card.status].filter(Boolean).join(" · ") : "Consultando card…")}</p>
            </>
          ) : (
            <>
              {mr.cardMatch.state === "ambiguous" && <p>Encontrei chaves diferentes. Escolha o card ou siga sem vínculo.</p>}
              {mr.cardMatch.keys.map(k => <button key={k} type="button" className="incoming-text" onClick={() => link(k)}>Vincular {k}</button>)}
              {!editing ? <button className="incoming-text" type="button" onClick={() => setEditing(true)}>Informar card</button> : (
                <form onSubmit={e => { e.preventDefault(); if (parsed) link(parsed); }}>
                  <input autoFocus aria-label="Chave ou link do card" value={input} onChange={e => setInput(e.target.value)} placeholder="Chave ou link do ME.PRO" />
                  <button type="submit" className="btn btn-small btn-primary" disabled={!parsed}>Vincular</button>
                  <button type="button" className="incoming-text" onClick={() => link(null)}>Sem card</button>
                </form>
              )}
              <p>Vincular consulta o título e o status, sem alterar o card. Confirmar um vínculo ou escolher Sem card descarta as edições de publicação e as perguntas com card deste MR.</p>
            </>
          )}
        </section>
      )}
      {children}
      <p className="muted">{mr.historyUnavailable
        ? "Não foi possível salvar o histórico local. Tente consultar os pedidos de novo antes de concluir."
        : "Concluir ou reabrir muda apenas sua fila no Maestro."}</p>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" disabled={disabled || !mr.revision || mr.stale || mr.historyUnavailable || saving || inbox.loading} onClick={() => void finish()}>
          {mr.done ? "Reabrir" : "Concluir no Maestro"}
        </button>
        <button type="button" className="btn btn-accent" onClick={() => void visit(mr.url)}>Abrir no GitLab</button>
      </div>
    </div>
  );
}
