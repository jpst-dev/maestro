import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crKind } from "../lib/board";
import type { CardOrigin } from "../lib/cardBoard";
import type { CardRow } from "../lib/cardList";
import { cardKeyIn, changeLines, devLines, initials, sprintName, type CardPage, type Change, type Part } from "../lib/cardPage";
import { ago } from "../lib/glance";
import type { MeproCard, MeproEvent } from "../lib/mepro";
import type { Project } from "../types";
import { CardType, CrChip, StagePath } from "./CardParts";
import { AttachIcon, ChainIcon, ChevronIcon, CloseIcon, EvidenceIcon, LinkIcon, StageBackIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { TaskCell } from "./MrRow";
import { StatusMenu } from "./StatusMenu";

export type CardComment = { author: string; at: string; body: string };
/** O que só é lido ao abrir o card. */
export type CardDetails = {
  description?: string | null; status?: string | null;
  /** Campos, anexos, ligações e desenvolvimento; só no ME.PRO. */
  page?: CardPage;
  comments?: { list: CardComment[]; more: boolean };
  /** Parte que não deu para ler. */
  error?: string | null;
};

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
  /** Abre o MR da tarefa na página de MRs. */
  onMr?: (sessionId: string) => void;
  /** Lido só ao abrir a aba. */
  readHistory: (key: string) => Promise<Part<Change>>;
  /** Abre um anexo no navegador. */
  openFile: (key: string, id: string) => Promise<void>;
  /** Liga o card a outro. O ME.PRO não deixa desfazer pela API. */
  linkCard: (key: string, other: string) => Promise<void>;
};

export type CardPaneProps = CardActions & {
  row: CardRow;
  title: string;
  /** PDD ou Bug e história do card: o caminho no topo. */
  origin: CardOrigin | null;
  /** Quem usa o app, para não chamar o próprio comentário de retorno. */
  me: string | null;
  now: number;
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
  /** Abre outro card aqui: o PDD, a história ou um ligado. */
  onCard: (key: string) => void;
  onUp?: () => void;
  onDown?: () => void;
  onClose: () => void;
  publish: (key: string, text: string) => Promise<void>;
};

const moment = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const Face = ({ name }: { name: string }) => <span className="card-face" aria-hidden="true">{initials(name)}</span>;
const Person = ({ name }: { name: string }) => <><Face name={name} /><span title={name}>{name}</span></>;
const said = (list: { author: string; at: string; body: ReactNode }[]) => list.map((c, i) => (
  <article key={i} className="card-said"><Face name={c.author} /><div><header><b>{c.author || "Alguém"}</b> <time dateTime={c.at || undefined}>{moment(c.at)}</time></header><p className="card-text">{c.body}</p></div></article>
));

/** Um quadro da coluna do lado, que recolhe. */
function Box({ name, children }: { name: string; children: ReactNode }) {
  return <details className="card-box" open><summary><h3>{name}</h3><ChevronIcon open /></summary><dl>{children}</dl></details>;
}

/** O card inteiro ao lado da lista, na ordem do Jira: o que ele pede, o que disseram, onde o código está e o que fazer. */
export function CardPane(p: CardPaneProps) {
  const { row, details, now } = p;
  const { key, card, session: s, late, back } = row;
  const { page, comments } = details;
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const [history, setHistory] = useState<Part<Change> | string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pane = useRef<HTMLElement>(null);
  const say = useRef<HTMLTextAreaElement>(null);
  const mepro = p.tracker === "ME.PRO" && s?.card?.tracker !== "jira";
  const site = mepro ? "ME.PRO" : "Jira";
  const kind = mepro ? "card" : "issue";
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
      setFailed(`${reason(e)}. Confira no ${p.tracker} se ele chegou antes de publicar de novo.`);
    } finally {
      setSending(false);
    }
  };
  /** Uma ação do card por vez; o erro fica embaixo dos botões. */
  const act = async (id: string, run: () => Promise<void>) => {
    if (busy) return;
    setBusy(id);
    setProblem(null);
    try {
      await run();
    } catch (e) {
      setProblem(reason(e));
    } finally {
      setBusy(null);
    }
  };
  const other = linking && cardKeyIn(linking);
  const link = () => void act("link", async () => {
    if (!other) return;
    await p.linkCard(key, other);
    setLinking(null);
    p.onRetry();
  });
  const loadHistory = () => {
    setHistory(null);
    p.readHistory(key).then(setHistory, (e) => setHistory(reason(e)));
  };
  const show = (id: typeof tab) => {
    setTab(id);
    if (id === "history" && !history) loadHistory();
  };
  const onTabs = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    show(tab === "comments" ? "history" : "comments");
    [...e.currentTarget.querySelectorAll<HTMLElement>("button")].find((b) => b !== e.target)?.focus();
  };

  const crumb = (of: { key: string; title: string | null }, type: string) => <><button type="button" className="card-crumb" title={of.title ?? undefined} onClick={() => p.onCard(of.key)}><CardType type={type} /><span className="sr-only">{type} </span><span className="mono">{of.key}</span>{of.title && <span className="card-crumb-name">{of.title}</span>}</button><span className="muted" aria-hidden="true">/</span></>;
  const { work, story } = p.origin ?? {};
  // Só o primeiro passo tem o botão cheio: tratar o retorno, acertar o status, ou seguir com a tarefa.
  const main = back && s || late ? "btn btn-ghost btn-small" : "btn btn-small btn-accent";
  const returned = back && comments?.list.find((c) => c.author !== p.me);
  // O que já está no aviso do QA não se repete embaixo.
  const talk = comments?.list.filter((c) => c !== returned) ?? [];
  const files = page?.files, links = page?.links;
  const dev = devLines(page?.dev ?? null, row.cr, s?.branch ?? null);
  const at = card?.updatedAt ?? page?.card.updatedAt;
  const sprint = page?.fields?.sprint ?? card?.sprint;
  const missing = page && [!page.fields && "os detalhes", !files && "os anexos", !links && "os cards ligados", !page.dev && "o desenvolvimento"].filter(Boolean);

  return (
    <aside ref={pane} className="mr-pane card-pane" aria-label={`${mepro ? "Card" : "Issue"} ${key}`} tabIndex={-1}>
      <header className="mr-bar">
        <nav className="card-crumbs" aria-label="Onde o card está">
          {work && work.key !== key && crumb({ key: work.key, title: p.origin!.title }, work.kind === "bug" ? "Bug" : "PDD")}
          {story && story.key !== key && crumb(story, "História")}
          <span className="card-crumb"><CardType type={card?.tipo} /><span className="mono">{key}</span></span>
        </nav>
        <span className="spacer" />
        <button type="button" className="icon-btn mr-up" aria-label={`${kind === "card" ? "Card" : "Issue"} de cima`} data-tip={`${kind === "card" ? "Card" : "Issue"} de cima`} disabled={!p.onUp} onClick={p.onUp}><ChevronIcon open /></button>
        <button type="button" className="icon-btn" aria-label={`${kind === "card" ? "Card" : "Issue"} de baixo`} data-tip={`${kind === "card" ? "Card" : "Issue"} de baixo`} disabled={!p.onDown} onClick={p.onDown}><ChevronIcon open /></button>
        <button type="button" className="btn btn-small btn-quiet" onClick={() => void openUrl(p.url)}><LinkIcon /> Abrir no {site}</button>
        <button type="button" className="icon-btn" aria-label={`Fechar ${mepro ? "o card" : "a issue"}`} data-tip="Fechar (Esc)" data-tip-side="left" onClick={p.onClose}><CloseIcon /></button>
      </header>
      <div className="mr-scroll">
        <div className="mr-main">
          <h2>{p.title}</h2>
          {mepro && (
            <div className="mr-acts">
              <button type="button" className="btn btn-ghost btn-small" aria-expanded={linking !== null} onClick={() => setLinking(linking === null ? "" : null)}><ChainIcon /> Ligar card</button>
              {s && row.movable && <button type="button" className="btn btn-ghost btn-small" data-tip="O agente monta o texto. Ele só vai ao card com o seu ok" onClick={() => p.onEvidence(s.id)}><EvidenceIcon /> Evidência para o QA</button>}
            </div>
          )}
          {linking !== null && (
            <form className="card-link" onSubmit={(e) => { e.preventDefault(); link(); }}>
              <input autoFocus value={linking} disabled={busy === "link"} placeholder="Número ou endereço do outro card" aria-label="Número ou endereço do outro card" aria-describedby="card-link-note" onChange={(e) => setLinking(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setLinking(null); } }} />
              <button type="submit" className="btn btn-small btn-primary" disabled={!other || other === key || !!busy}>{busy === "link" ? "Ligando…" : other && other !== key ? `Ligar a ${other}` : "Ligar"}</button>
              <p id="card-link-note" className="muted">Depois de ligado, só dá para desfazer no ME.PRO.</p>
            </form>
          )}
          {problem && <p className="card-failed" role="alert">{problem}</p>}
          {p.error && <p className="card-failed" role="status">{p.error} <button type="button" className="link-btn" disabled={p.reading} onClick={p.onRetry}>Tentar de novo</button></p>}
          {!!missing?.length && <p className="card-failed" role="status">Não consegui ler {missing.join(", ").replace(/, ([^,]+)$/, " e $1")}. <button type="button" className="link-btn" disabled={p.reading} onClick={p.onRetry}>Tentar de novo</button></p>}
          {card && <StagePath row={row} />}
          {back && (
            <section className="card-back">
              <h3><StageBackIcon /> {back === "qa" ? "O QA devolveu" : "O card foi reaberto"}{returned && <span>{returned.author}, {moment(returned.at)}</span>}</h3>
              {returned ? <p className="card-text">{returned.body}</p> : p.reading && !comments ? <p className="muted" role="status">Lendo o que disseram…</p> : comments && <p className="muted">Ninguém comentou o motivo.</p>}
              <div className="mr-acts">
                {s && <button type="button" className="btn btn-small btn-accent" onClick={() => p.onAgent(s.id)}>Tratar retorno com o Claude</button>}
                {mepro && <button type="button" className="btn btn-small btn-ghost" onClick={() => { show("comments"); requestAnimationFrame(() => say.current?.focus()); }}>Responder</button>}
              </div>
            </section>
          )}
          {late && s && (
            <div className="card-late">
              <p><b>Status atrasado.</b> {late.why}.</p>
              <button type="button" className="btn btn-small btn-accent" onClick={() => p.onMove(s.id, late.event)}>Mover para {late.to}</button>
            </div>
          )}
          {(details.description !== undefined || p.reading) && (
            <section>
              <h3>Descrição</h3>
              {details.description ? <p className="card-text">{details.description}</p>
                : details.description === undefined ? <p className="muted" role="status">Lendo {mepro ? "o card" : "a issue"}…</p>
                : <p className="muted">Sem descrição.</p>}
            </section>
          )}
          {!!files?.list.length && (
            <section>
              <h3>Anexos <span>{files.list.length}{files.more && "+"}</span></h3>
              <div className="card-files">
                {files.list.map((f) => <button key={f.id || f.name} type="button" disabled={!f.id || !!busy} title={[f.name, f.author, moment(f.at)].filter(Boolean).join(" · ")} aria-label={`Abrir o anexo ${f.name}`} onClick={() => void act(f.id, () => p.openFile(key, f.id))}><AttachIcon /><span>{busy === f.id ? "Abrindo…" : f.name}</span></button>)}
              </div>
              {files.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver os outros no ME.PRO</button>}
            </section>
          )}
          {!!links?.length && (
            <section>
              <h3>Cards ligados <span>{links.length}</span></h3>
              <ul className="card-links">
                {links.map((l) => (
                  <li key={l.key}><button type="button" onClick={() => p.onCard(l.key)}><CardType type={l.card?.tipo} /><span className="mono">{l.key}</span><span className="card-link-title">{l.title || l.card?.titulo}</span></button>{l.card?.status && <StatusMenu card={l.card} read={p.readStatuses} />}</li>
                ))}
              </ul>
            </section>
          )}
          {mepro && (
            <section className="card-activity">
              <h3>Atividade</h3>
              <div className="mr-tabs" role="tablist" aria-label="Atividade do card" onKeyDown={onTabs}>
                <button type="button" role="tab" aria-selected={tab === "comments"} tabIndex={tab === "comments" ? 0 : -1} onClick={() => show("comments")}>Comentários{!!talk.length && <> <span>{talk.length}{comments!.more && "+"}</span></>}</button>
                <button type="button" role="tab" aria-selected={tab === "history"} tabIndex={tab === "history" ? 0 : -1} onClick={() => show("history")}>Histórico</button>
              </div>
              {tab === "comments" ? (
                <>
                  <form className="card-say" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                    <textarea ref={say} rows={2} value={p.draft} disabled={sending} placeholder="Comentar no card" aria-label={`Comentar no card ${key}`} aria-describedby="card-say-note" onChange={(e) => p.onDraft(e.target.value)} />
                    {failed && <p className="card-failed" role="alert">{failed}</p>}
                    <div>
                      <p id="card-say-note" className="muted">Todos com acesso ao card veem. Depois de publicado, não dá para editar nem apagar.</p>
                      <button type="submit" className="btn btn-ghost btn-small" disabled={!p.draft.trim() || sending}>{sending ? "Publicando…" : "Publicar"}</button>
                    </div>
                  </form>
                  {said(talk)}
                  {comments && !talk.length && <p className="muted">{returned ? "Nenhum outro comentário." : "Nenhum comentário."}</p>}
                  {comments?.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver os mais antigos no ME.PRO</button>}
                  {!comments && p.reading && <p className="muted" role="status">Lendo os comentários…</p>}
                </>
              ) : !history ? <p className="muted" role="status">Lendo o histórico…</p>
                : typeof history === "string" ? <p className="card-failed" role="alert">{history} <button type="button" className="link-btn" onClick={loadHistory}>Tentar de novo</button></p>
                : (
                  <>
                    <ul className="card-changes">{changeLines(history.list).map((c, i) => <li key={i}><Face name={c.author} /><p><b>{c.author || "O ME.PRO"}</b> {c.text}</p><time dateTime={c.at || undefined}>{moment(c.at)}</time></li>)}</ul>
                    {!history.list.length && <p className="muted">Nenhuma mudança registrada.</p>}
                    {history.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver as mais antigas no ME.PRO</button>}
                  </>
                )}
            </section>
          )}
        </div>
        <div className="mr-side card-side">
          <div className="mr-acts">
            {status && (card ? <StatusMenu card={card} read={p.readStatuses} onPick={row.movable ? (to) => void p.onStatus(key, to) : undefined} /> : <span className="card-status">{status}</span>)}
            {s ? <button type="button" className={main} onClick={() => p.onOpen(s.id)}>{s.kind === "maestro" ? "Abrir maestro" : "Abrir tarefa"}</button>
              : mepro && row.group !== "done" && <button type="button" className={main} onClick={() => p.onStart(key)}>{row.group === "ready" ? "Começar a tarefa" : "Criar tarefa"}</button>}
          </div>
          {card && (
            <Box name="Detalhes">
              {card.tipo && <><dt>Tipo</dt><dd>{card.tipo}</dd></>}
              <dt>Responsável</dt><dd>{card.responsavelNome ? <Person name={card.responsavelNome} /> : <span className="muted">Ninguém</span>}</dd>
              {page?.fields?.reporter && <><dt>Relator</dt><dd><Person name={page.fields.reporter} /></dd></>}
              {sprint && <><dt>Sprint</dt><dd><span title={sprint}>{sprintName(sprint)}</span></dd></>}
              {page?.fields?.team && <><dt>Time</dt><dd><span title={page.fields.team}>{page.fields.team}</span></dd></>}
              {at && <><dt>Mudou</dt><dd>{ago(Date.parse(at), now).replace(/^(?=\d)/, "há ")}</dd></>}
            </Box>
          )}
          {(row.cr || dev.length > 0) && (
            <Box name="Desenvolvimento">
              {row.cr && <><dt>{crKind(row.cr.provider)}</dt><dd><CrChip cr={row.cr} said onOpen={p.onMr && s ? () => p.onMr!(s.id) : undefined} /></dd></>}
              {dev.map((d) => <div key={d.id}><dt>{d.label}</dt><dd>{d.url ? <button type="button" className="card-dev" data-tone={d.tone} title={d.text} onClick={() => void openUrl(d.url!)}>{d.text}</button> : <span className={d.id === "branch" ? "mono" : undefined} data-tone={d.tone} title={d.text}>{d.text}</span>}{d.where && <small title={d.where}>{d.where}</small>}</dd></div>)}
            </Box>
          )}
          <Box name="No Maestro">
            {p.project && <><dt>Projeto</dt><dd><Monogram project={p.project} size={18} /><span title={p.project.name}>{p.project.name}</span></dd></>}
            <dt>{s?.kind === "maestro" ? "Maestro" : "Tarefa"}</dt><dd>{row.here ? <TaskCell state={row.here.icon === "ready" ? { ...row.here, label: "Aberta, parada", brief: "Aberta, parada" } : row.here} /> : <span className="muted">Ainda não aberta</span>}</dd>
          </Box>
        </div>
      </div>
    </aside>
  );
}
