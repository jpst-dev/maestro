import { useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parseReviewKey } from "../lib/reviewCard";
import type { ReviewItem } from "../lib/reviewInbox";
import { cardUrl } from "../lib/source";
import type { ReviewInbox } from "../lib/useIncomingReviews";
import { CheckIcon, CopyIcon, LinkIcon } from "./Icons";

const time = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
function Row({ label, children }: { label: string; children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

type Props = {
  inbox: ReviewInbox; mr: ReviewItem;
  /** Linhas do diff, quando ele já foi lido. */
  lines: { added: number; removed: number } | null;
  /** O que o card pede (`ReviewContext`). */
  children?: ReactNode;
};

/** Os fatos do MR de um colega e o vínculo com o card. */
export function ReviewDetails({ inbox, mr, lines, children }: Props) {
  const [input, setInput] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const mepro = inbox.options.meproUrl && !mr.stale;
  const linked = mr.cardMatch.state === "linked" ? mr.cardMatch.keys[0] : null;
  const card = linked ? inbox.metadata[linked] : null;
  const parsed = parseReviewKey(input, inbox.options);
  const link = (key: string | null) => { inbox.link(mr.id, key); setEditing(false); setInput(""); };
  const visit = (url: string) => openUrl(url).catch(() => setError("Não foi possível abrir o link."));
  return (
    <div className="review-details">
      <dl className="details-rows">
        {mepro && (
          <Row label="Card">
            {linked ? <button type="button" className="details-link mono" data-tip="Abrir no ME.PRO" onClick={() => void visit(cardUrl(linked, inbox.options.meproUrl))}>{linked} <LinkIcon /></button> : <span className="muted">Sem vínculo</span>}
            {linked && !editing && <button type="button" className="link-btn" onClick={() => setEditing(true)}>Corrigir vínculo</button>}
          </Row>
        )}
        {mepro && linked && (
          <Row label="Status">{card?.status && inbox.online ? <span className="details-pill">{card.status}</span>
            : <span className="muted">{!inbox.online ? "ME.PRO desconectado." : inbox.errors[linked] || (card ? "Sem status" : "Consultando card…")}</span>}</Row>
        )}
        <Row label="MR"><button type="button" className="details-link mono" aria-label={`Abrir !${mr.iid} no GitLab`} data-tip="Abrir no GitLab" onClick={() => void visit(mr.url)}>!{mr.iid} <LinkIcon /></button></Row>
        <Row label="Autor"><span title={mr.author}>{mr.author}</span></Row>
        <Row label="Branch">
          <button type="button" className="details-link mono" title={`${mr.sourceBranch} → ${mr.targetBranch}`} aria-label={`Copiar a branch ${mr.sourceBranch}`} onClick={() => void navigator.clipboard.writeText(mr.sourceBranch).then(() => setCopied(true), () => {})}>
            <span>{mr.sourceBranch}</span> {copied ? <CheckIcon /> : <CopyIcon />}
          </button>
        </Row>
        <Row label="Destino"><span className="mono" title={mr.targetBranch}>{mr.targetBranch}</span></Row>
        <Row label="Versão">{mr.version ? (
          <details>
            <summary><span className="mono">{mr.version.headSha.slice(0, 8)}</span> às {time(mr.checkedAt)}</summary>
            <p className="mono">Base {mr.version.baseSha}<br />Início {mr.version.startSha}<br />Ponta {mr.version.headSha}</p>
          </details>
        ) : <span className="muted">Aguardando o GitLab</span>}</Row>
        {lines && <Row label="Código"><span className="summary-diff"><span className="summary-add">+{lines.added}</span><span className="summary-del">−{lines.removed}</span></span></Row>}
      </dl>
      {!mr.version && <p>O GitLab ainda não entregou a versão do diff. Consulte os pedidos novamente.</p>}
      {mr.completionUnconfirmed && <p role="status">Conclusão não confirmada. Este pedido fica fora de “Precisa de você” até a próxima verificação.</p>}
      {mr.stale && <p role="status">Pedido desatualizado. Consulte de novo antes de concluir.</p>}
      {mr.historyUnavailable && <p>Não foi possível salvar o histórico local. Tente consultar os pedidos de novo antes de concluir.</p>}
      {mr.attention && <p>{mr.attention}. Confira no GitLab.</p>}
      {mr.myApproval === "unknown" && <p>Não foi possível conferir sua aprovação no GitLab.</p>}
      {mr.myApproval === "present" && <p>Sua aprovação consta no GitLab.</p>}
      {mepro && (!linked || editing) && (
        <section className="incoming-card" aria-label="Vínculo com o card">
          {mr.cardMatch.state === "ambiguous" && <p>Encontrei chaves diferentes. Escolha o card ou siga sem vínculo.</p>}
          {mr.cardMatch.keys.map(k => <button key={k} type="button" className="btn btn-small btn-primary" onClick={() => link(k)}>Vincular {k}</button>)}
          {!editing ? <button className="incoming-text" type="button" onClick={() => setEditing(true)}>Informar card</button> : (
            <form onSubmit={e => { e.preventDefault(); if (parsed) link(parsed); }}>
              <input autoFocus aria-label="Chave ou link do card" value={input} onChange={e => setInput(e.target.value)} placeholder="Chave ou link do ME.PRO" />
              <button type="submit" className="btn btn-small btn-primary" disabled={!parsed}>Vincular</button>
              <button type="button" className="incoming-text" onClick={() => link(null)}>Sem card</button>
            </form>
          )}
          <p>Vincular consulta o título e o status, sem alterar o card. Confirmar um vínculo ou escolher Sem card descarta as edições de publicação e as perguntas com card deste MR.</p>
        </section>
      )}
      {linked && children && <section className="review-ask"><h2>O que o card pede, {linked}</h2>{card?.titulo && <p>{card.titulo}</p>}{children}</section>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
