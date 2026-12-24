import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Project } from "../types";
import type { BoardReviews } from "../lib/useIncomingReviews";
import { filterReviews, needsReview } from "../lib/reviewInbox";
import { requestCell, requestTitle } from "../lib/mrList";
import { Monogram } from "./Monogram";
import { CloseIcon, FindingsIcon, RefreshIcon } from "./Icons";
import { MrItem, MrLine } from "./MrRow";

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
      else document.querySelector<HTMLElement>(".inbox-item[aria-current='true'], .incoming header .incoming-text, .nav-row[aria-pressed='true']")?.focus();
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

/** Pedidos de revisão de colegas, na página de MRs. Consultar é sempre um clique da pessoa ou uma regra ativa. */
export function IncomingReviews({ inbox, projects, query, hint, compact, open = true, fold }: {
  inbox: BoardReviews; projects: Project[]; query: string; hint?: string;
  /** Ao lado de um MR aberto: só os pedidos, sem os controles. */
  compact?: boolean;
  open?: boolean; fold?: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const [history, setHistory] = useState(false);
  const { selected, loading, batches } = inbox;
  const all = filterReviews(inbox.items, query);
  const count = all.filter(needsReview).length;
  const done = all.filter(m => m.done).length;
  const historyWarning = batches.find(b => b.historyWarning)?.historyWarning;
  const past = history && done > 0;
  const items = all.filter(m => m.done === past);
  const checked = Math.max(0, ...batches.map(b => b.checkedAt ?? 0));
  const incomplete = batches.some(b => b.state !== "complete" || b.historyUnavailable);
  const consult = () => selected.length ? void inbox.consult(selected) : setPicking(true);
  const rows = items.map(mr => {
    const { state, keys } = mr.cardMatch;
    const said = requestCell(mr);
    const base = { id: mr.id, refText: "!" + mr.iid, title: requestTitle(mr.title), onOpen: () => inbox.open(mr.id) };
    if (compact) return <MrItem key={mr.id} {...base} brief={said.text === "Com você" ? { tone: "calm", text: `de ${mr.author}` } : said} />;
    return (
      <MrLine key={mr.id} {...base} project={projects.find(p => mr.localProjectIds.includes(p.id))} projectName={mr.projectName}
        card={state === "ambiguous" ? "Conferir card" : keys[0] && <span className="mono" title={state === "suggested" ? "Sugestão pelo título ou pela branch. Confirme na revisão." : undefined}>{keys[0]}{state === "suggested" && " ?"}</span>}
        review={said.text === "Com você" ? { who: mr.author, said: "Pediu a sua revisão", tone: "calm" } : { who: mr.author, said: said.text, tone: said.tone }} talk={null} ci={null}>
        <button type="button" className="btn btn-small btn-primary" tabIndex={-1} aria-hidden="true" onClick={() => inbox.open(mr.id)}>{!needsReview(mr) || mr.stale ? "Ver detalhes" : "Revisar"}</button>
      </MrLine>
    );
  });
  if (compact) return rows.length > 0 && <section aria-label="Para você revisar"><h2 className="mr-head-small">{past ? "Revisões concluídas" : "Para você revisar"} <span>{rows.length}</span></h2>{rows}</section>;
  return (
    <section className="incoming" aria-label="Para você revisar">
      <header className="mr-group" data-stage="review">
        {fold}
        <span className="stage-icon"><FindingsIcon /></span>
        <h2>{past ? "Revisões concluídas" : "Para você revisar"} <span>{past ? done : count}</span></h2>
        {hint && !past && <span className="card-hint">{hint}</span>}
        {!!done && <button type="button" className="incoming-text" aria-pressed={past}
          onClick={() => setHistory(!past)}>{past ? "Ver pendentes" : "Concluídos (" + done + ")"}</button>}
        <span className="spacer" />
        {checked > 0 && !incomplete && !loading && <time>{time(checked)}</time>}
        <button type="button" className="incoming-text" disabled={loading} onClick={() => setPicking(true)}
          title={projects.filter(p => selected.includes(p.id)).map(p => p.name).join(", ") || "Escolher projetos"}>
          Projetos{selected.length ? " (" + selected.length + ")" : ""}
        </button>
        <button type="button" className="btn btn-small btn-ghost" disabled={loading || !projects.length} onClick={consult}>
          <RefreshIcon />{loading ? "Consultando…" : incomplete ? "Tentar novamente" : "Consultar pedidos"}
        </button>
      </header>
      {open && <div className="incoming-list">
        {inbox.suspended && <p role="status">Há rascunhos ocultos nesta janela. Consulte os pedidos novamente para conferir o acesso.</p>}
        {historyWarning && <p role="status">{historyWarning}</p>}
        {batches.filter(b => b.message).map(b => (
          <p key={b.localProjectIds.join(",")} role="status">
            {projects.filter(p => b.localProjectIds.includes(p.id)).map(p => p.name).join(", ")} ·{" "}
            {b.state === "stale" && b.checkedAt && "Desatualizado desde " + time(b.checkedAt) + ". "}{b.message}
          </p>
        ))}
        {!all.length && !loading && !batches.some(b => b.message) && <p>{query ? "Nenhum pedido com esse filtro."
          : checked ? "Nenhum pedido de revisão nos projetos escolhidos."
          : selected.length ? "Consulte os pedidos para ver o que espera sua revisão." : "Escolha os projetos em que você revisa MRs. O app busca os pedidos no GitLab."}</p>}
        {rows}
      </div>}
      {picking && <ProjectPicker projects={projects} inbox={inbox} close={() => setPicking(false)} />}
    </section>
  );
}
