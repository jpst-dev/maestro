import { useEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CARD_PATH, CARD_STAGE, stageOfGroup } from "../lib/cardBoard";
import type { CardRow } from "../lib/cardList";
import type { MeproCard, MeproEvent } from "../lib/mepro";
import type { Project } from "../types";
import { MeMark } from "./Brand";
import { CardHere, CrChip, StageTrack } from "./CardParts";
import { CardIcon, CheckIcon, CloseIcon, CopyIcon, EvidenceIcon, LinkIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { StatusMenu } from "./StatusMenu";

export type CardComment = { author: string; at: string; body: string };
/** O que só é lido ao abrir o card. */
export type CardDetails = { description?: string | null; status?: string | null; comments?: { list: CardComment[]; more: boolean }; /** Parte que não deu para ler. */ error?: string | null };

export type CardActions = {
  /** Abre a tarefa (ou o maestro) deste card. */
  onOpen: (sessionId: string) => void;
  /** Abre a tarefa na Conversa, onde o retorno é tratado. */
  onAgent: (sessionId: string) => void;
  /** Nova tarefa já com o card. */
  onStart: (key: string) => void;
  /** Leva o card para onde o MR já chegou. */
  onMove: (sessionId: string, event: MeproEvent) => void;
  /** Muda o status do card. Diz se o ME.PRO confirmou. */
  onStatus: (key: string, status: string) => Promise<boolean>;
  /** Pede ao agente o comentário de evidência; ele só vai ao card com o ok da pessoa. */
  onEvidence: (sessionId: string) => void;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
};

export type CardPaneProps = CardActions & {
  row: CardRow;
  title: string;
  /** PDD, história ou Bug do card. */
  where: ReactNode;
  project?: Project;
  tracker: "ME.PRO" | "Jira";
  request: "MR" | "PR";
  url: string;
  details: CardDetails;
  reading: boolean;
  error: string | null;
  draft: string;
  onDraft: (text: string) => void;
  onRetry: () => void;
  onClose: () => void;
  publish: (key: string, text: string) => Promise<void>;
};

const moment = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** O card inteiro ao lado da lista: o que ele pede, o que disseram e o que fazer. */
export function CardPane(p: CardPaneProps) {
  const { row, details } = p;
  const { key, card, session: s, late, back } = row;
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const pane = useRef<HTMLElement>(null);
  const mepro = p.tracker === "ME.PRO" && s?.card?.tracker !== "jira";
  const status = card?.status ?? details.status;
  useEffect(() => {
    // Em janela estreita o painel cobre a lista: o foco vem junto.
    if (pane.current && getComputedStyle(pane.current).position === "absolute") pane.current.focus();
  }, []);
  const send = async () => {
    const text = p.draft.trim();
    if (!text || sending) return;
    setSending(true);
    setFailed(null);
    try {
      await p.publish(key, text);
      p.onDraft("");
    } catch (e) {
      setFailed(`${e instanceof Error ? e.message : String(e)}. Confira no ${p.tracker} se ele chegou antes de publicar de novo.`);
    } finally {
      setSending(false);
    }
  };
  const stage = stageOfGroup(row.group);
  const step = CARD_PATH.indexOf(stage) + 1;
  const main = back || late ? "btn btn-ghost btn-small" : "btn btn-small btn-accent";
  const description = (details.description !== undefined || p.reading) && (
    <section key="description">
      <h3>Descrição</h3>
      {details.description ? <p className="card-text">{details.description}</p>
        : details.description === undefined ? <p className="muted" role="status">Lendo o card…</p>
        : <p className="muted">Sem descrição.</p>}
    </section>
  );
  const comments = mepro && (
    <section key="comments">
      <h3>Comentários{details.comments?.list.length ? <span> {details.comments.list.length}</span> : null}</h3>
      {details.comments?.list.map((c, i) => (
        <article key={i} className="card-said"><header><b>{c.author || "Alguém"}</b> <time dateTime={c.at || undefined}>{moment(c.at)}</time></header><p className="card-text">{c.body}</p></article>
      ))}
      {details.comments?.list.length === 0 && <p className="muted">Nenhum comentário.</p>}
      {details.comments?.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver os mais antigos no ME.PRO</button>}
      {!details.comments && p.reading && <p className="muted" role="status">Lendo os comentários…</p>}
      <form className="card-say" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea rows={2} value={p.draft} disabled={sending} placeholder="Comentar no card" aria-label={`Comentar no card ${key}`} aria-describedby="card-say-note" onChange={(e) => p.onDraft(e.target.value)} />
        <p id="card-say-note" className="muted">Todos com acesso ao card veem. Depois de publicado, não dá para editar nem apagar.</p>
        {failed && <p className="card-failed" role="alert">{failed}</p>}
        <div>
          {s && row.movable && <button type="button" className="btn btn-small btn-quiet" data-tip="O agente monta o texto. Ele só vai ao card com o seu ok" onClick={() => p.onEvidence(s.id)}><EvidenceIcon /> Evidência para o QA</button>}
          <span className="spacer" />
          <button type="submit" className="btn btn-ghost btn-small" disabled={!p.draft.trim() || sending}>{sending ? "Publicando…" : "Publicar"}</button>
        </div>
      </form>
    </section>
  );
  return (
    <aside ref={pane} className="card-pane" aria-label={`Card ${key}`} tabIndex={-1}>
      <header>
        {mepro ? <MeMark /> : <CardIcon />}
        <span className="mono">{key}</span>
        {card?.tipo && <span className="muted">{card.tipo}</span>}
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Copiar a chave" data-tip={copied ? "Copiada" : "Copiar a chave"} onClick={() => void navigator.clipboard.writeText(key).then(() => setCopied(true), () => {})}>{copied ? <CheckIcon /> : <CopyIcon />}</button>
        <button type="button" className="icon-btn" aria-label={`Abrir no ${mepro ? "ME.PRO" : "Jira"}`} data-tip={`Abrir no ${mepro ? "ME.PRO" : "Jira"}`} onClick={() => void openUrl(p.url)}><LinkIcon /></button>
        <button type="button" className="icon-btn" aria-label="Fechar o card" data-tip="Fechar (Esc)" onClick={p.onClose}><CloseIcon /></button>
      </header>
      <div>
        <h2>{p.title}</h2>
        {p.where && <p className="card-where">{p.where}</p>}
      </div>
      <div className="card-acts">
        {s && back && <button type="button" className="btn btn-small btn-accent" onClick={() => p.onAgent(s.id)}>Tratar retorno</button>}
        {s ? <button type="button" className={main} onClick={() => p.onOpen(s.id)}>{s.kind === "maestro" ? "Abrir o maestro" : "Abrir a tarefa"}</button>
          : row.group !== "done" && <button type="button" className="btn btn-small btn-accent" onClick={() => p.onStart(key)}>{row.group === "ready" ? "Começar a tarefa" : "Abrir a tarefa aqui"}</button>}
      </div>
      {late && s && (
        <div className="card-late">
          <p><b>Status atrasado.</b> {late.why}.</p>
          <button type="button" className="btn btn-small btn-accent" onClick={() => p.onMove(s.id, late.event)}>Mover para {late.to}</button>
        </div>
      )}
      <dl className="details-rows">
        {card && step > 0 && <><dt>Andamento</dt><dd className="card-pane-track"><StageTrack row={row} /><span>{back ? "Voltou do QA" : `${CARD_STAGE[stage]}, etapa ${step} de ${CARD_PATH.length}`}</span></dd></>}
        {status && <><dt>Status</dt><dd>{card ? <StatusMenu card={card} read={p.readStatuses} onPick={row.movable ? (to) => void p.onStatus(key, to) : undefined} /> : <span className="card-status">{status}</span>}</dd></>}
        {card?.responsavelNome && <><dt>Responsável</dt><dd><span title={card.responsavelNome}>{card.responsavelNome}</span></dd></>}
        {p.project && <><dt>Projeto</dt><dd><Monogram project={p.project} size={18} /><span title={p.project.name}>{p.project.name}</span></dd></>}
        <dt>{s?.kind === "maestro" ? "Maestro" : "Tarefa"}</dt><dd>{row.here ? <CardHere state={row.here} /> : <span className="muted">Ainda não aberta aqui</span>}</dd>
        {row.cr && <><dt>{p.request}</dt><dd><CrChip cr={row.cr} said /></dd></>}
      </dl>
      {p.error && <p className="card-failed" role="status">{p.error} <button type="button" className="link-btn" disabled={p.reading} onClick={p.onRetry}>Tentar de novo</button></p>}
      {back ? [comments, description] : [description, comments]}
    </aside>
  );
}
