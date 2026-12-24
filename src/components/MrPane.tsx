import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { buildsOf, crKind, crOf, currentBuilds, BUILD_NAME, type Ci } from "../lib/board";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { ago } from "../lib/glance";
import type { MrRow } from "../lib/mrList";
import { diffCount, fileCount, mergeBox, snippet, type BoxLine, type MrPage, type Talk } from "../lib/mrPage";
import type { Project, Session } from "../types";
import { Brand } from "./Brand";
import { FeedbackControls } from "./FeedbackControls";
import { CellIcon, ChevronIcon, CloseIcon, LinkIcon } from "./Icons";
import type { AskPage } from "./InboxFocus";
import { Markdown } from "./Markdown";
import { Monogram } from "./Monogram";
import { MrGlyph, StateCell } from "./MrRow";
import { DiffFile } from "./ReviewSession";
import { Diff } from "./SessionSummary";

export type ReplyInput = { thread: string; lastNote: number; body: string; resolve: boolean };
export type MrPaneProps = {
  row: MrRow;
  title: string;
  project?: Project;
  /** O número do card, já com o que abre. */
  card: ReactNode;
  ask: AskPage;
  page: MrPage | null;
  reading: boolean;
  error: string | null;
  /** O token do GitLab escreve comentários. */
  canReply: boolean;
  now: number;
  onRetry: () => void;
  onClose: () => void;
  onOpenTask: (id: string) => void;
  /** Envia a resposta; devolve o erro, se houver. */
  onReply: (session: Session, reply: ReplyInput) => Promise<string | null>;
  /** O MR de cima e o de baixo na lista. */
  onUp?: () => void;
  onDown?: () => void;
};

type Tab = "talk" | "diff" | "runs";
const REVIEWED: Record<string, string> = { approved: "Aprovou", requested_changes: "Pediu mudanças", reviewed: "Comentou", review_started: "Revisando agora", unapproved: "Retirou a aprovação" };
const RUN: Record<Ci, { tone: "success" | "danger" | "working" | "calm"; icon: "passed" | "failed" | "running" | "waiting"; text: string }> = {
  passed: { tone: "success", icon: "passed", text: "Passou" }, failed: { tone: "danger", icon: "failed", text: "Falhou" }, running: { tone: "working", icon: "running", text: "Rodando" }, none: { tone: "calm", icon: "waiting", text: "Não rodou" },
};
const BOX: Record<BoxLine["state"], { tone: string; icon: "passed" | "failed" | "running" | "waiting" | "comments" }> = {
  todo: { tone: "calm", icon: "waiting" }, now: { tone: "calm", icon: "waiting" }, seen: { tone: "calm", icon: "waiting" }, run: { tone: "working", icon: "running" },
  done: { tone: "success", icon: "passed" }, fail: { tone: "danger", icon: "failed" }, warn: { tone: "attention", icon: "failed" }, talk: { tone: "talk", icon: "comments" },
};
const since = (at: string | number | null | undefined, now: number) => {
  const ms = typeof at === "number" ? at : Date.parse(at ?? "");
  if (!ms) return "";
  const said = ago(ms, now);
  return said === "agora" || said === "ontem" ? said : `há ${said}`;
};
// O texto não enviado sobrevive a trocar de MR ou de página.
const drafts = new Map<string, string>();

function TalkCard({ talk, diff, now, where, onReply }: { talk: Talk; diff: MrPage["diff"]; now: number; where: string; onReply?: (reply: ReplyInput) => Promise<string | null> }) {
  const last = talk.notes[talk.notes.length - 1];
  const [writing, setWriting] = useState(() => drafts.has(talk.id));
  const [body, setBody] = useState(() => drafts.get(talk.id) ?? "");
  const [resolve, setResolve] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const code = snippet(diff, talk);
  const open = talk.resolvable && !talk.resolved;
  const edit = (text: string) => { setBody(text); if (text) drafts.set(talk.id, text); else drafts.delete(talk.id); };
  const send = async () => {
    if (!onReply || !last || !body.trim() || sending) return;
    setSending(true);
    setFailed(null);
    const problem = await onReply({ thread: talk.id, lastNote: last.id, body: body.trim(), resolve });
    setSending(false);
    if (problem) return setFailed(problem);
    edit("");
    setWriting(false);
  };
  return (
    <article className="mr-thread" aria-label={`Conversa de ${talk.notes[0]?.author || "alguém"}${talk.path ? ` em ${talk.path}` : ""}`}>
      {talk.path && <header><span className="mono" title={talk.path}>{talk.path}{talk.line ? `:${talk.line}` : ""}</span><button type="button" className="link-btn" onClick={() => void openUrl(talk.webUrl)}>Ver no {where}</button></header>}
      {code && <DiffFile file={code} />}
      {talk.path && diff && !code && <p className="mr-gone">Esta linha mudou depois do comentário.</p>}
      <div className="mr-notes">
        {talk.notes.map((n) => <div key={n.id}><p className="mr-by"><b>{n.mine ? "Você" : n.author || "Alguém"}</b> <time dateTime={n.at || undefined}>{since(n.at, now)}</time></p><Markdown text={n.body} /></div>)}
        {!open ? null : last?.mine ? <p className="muted">Você respondeu por último. Falta quem comentou fechar a conversa.</p>
          : !onReply ? <button type="button" className="btn btn-small btn-ghost" onClick={() => void openUrl(talk.webUrl)}>Responder no {where} <LinkIcon /></button>
          : !writing ? <button type="button" className="btn btn-small btn-ghost" onClick={() => { setWriting(true); requestAnimationFrame(() => field.current?.focus()); }}>Responder</button>
          : (
            <form onSubmit={(e) => { e.preventDefault(); void send(); }} onKeyDown={(e) => { if (e.key === "Escape" && !sending) { e.preventDefault(); e.stopPropagation(); setWriting(false); } }}>
              <textarea ref={field} rows={3} value={body} disabled={sending} aria-label={`Resposta para ${last?.author || "a conversa"}`} placeholder={`Quem comentou recebe o aviso do ${where}`} onChange={(e) => edit(e.target.value)} />
              {failed && <p className="card-failed" role="alert">{failed}</p>}
              <div>
                <label className="check"><input type="checkbox" checked={resolve} disabled={sending} onChange={(e) => setResolve(e.target.checked)} />Resolver conversa</label>
                <span className="spacer" />
                <button type="button" className="btn btn-small btn-quiet" disabled={sending} onClick={() => setWriting(false)}>Cancelar</button>
                <button type="submit" className="btn btn-small btn-primary" disabled={!body.trim() || sending}>{sending ? "Enviando…" : "Enviar resposta"}</button>
              </div>
            </form>
          )}
      </div>
    </article>
  );
}

/** O pedido ao Claude sobre este MR, com o mesmo botão de Precisa de você. */
function AskClaude({ session, ask }: { session: Session; ask: AskPage }) {
  const asks = feedbacksFor(crOf(ask.states[session.id]), buildsOf(ask.builds[session.id]), session.mepro).filter((f) => f.kind !== "mepro");
  const overrides = ask.overrides.get(session.id);
  const fb = asks.find((f) => modeOf(ask.feedbackModes, f) !== "off" || overrides?.some((o) => o.key === f.key)) ?? null;
  return fb && <FeedbackControls primary override={overrides?.find((o) => o.key === fb.key)} session={session} feedback={fb} modes={ask.feedbackModes} held={ask.held} onSend={(f) => ask.onFeedback(session.id, f)} onAction={ask.onFeedbackAction} />;
}

/** O MR inteiro ao lado da lista, com cada coisa onde o GitLab põe. */
export function MrPane(p: MrPaneProps) {
  const { row, page, now } = p;
  const { cr, session, id } = row;
  const kind = crKind(cr.provider);
  const where = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  const [tab, setTab] = useState<Tab>("talk");
  const root = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => { setTab("talk"); main.current?.scrollTo?.(0, 0); }, [id]);
  useEffect(() => {
    // Em janela estreita o MR cobre a lista: o foco vem junto.
    if (root.current && getComputedStyle(root.current).position === "absolute") root.current.focus();
  }, []);
  const open = cr.state === "open";
  const buildState = session ? p.ask.builds[session.id] : undefined;
  const builds = currentBuilds(cr, buildsOf(buildState));
  const talks = page?.talks ?? null;
  const live = talks?.filter((t) => !t.resolvable || !t.resolved) ?? [];
  const closed = talks?.filter((t) => t.resolvable && t.resolved) ?? [];
  const box = mergeBox(cr, buildState, row.steps, live.filter((t) => t.resolvable).length);
  const source = page?.sourceBranch || cr.gitlab?.branch || session?.branch;
  const count = diffCount(page?.diff ?? null);
  const people = page?.reviewers.length ? page.reviewers : (cr.reviewers ?? []).map((name) => ({ name, state: null }));
  const stateOf = (r: { name: string; state: string | null }) => (cr.approvedBy.includes(r.name) ? "Aprovou" : REVIEWED[r.state ?? ""] ?? "Falta revisar");
  const canReply = p.canReply && row.mine && open && !!session?.branch && !!cr.gitlab;
  const unread = (what: string) => <p className="muted">Não consegui ler {what} agora. <button type="button" className="link-btn" onClick={p.onRetry}>Tentar de novo</button></p>;
  const runs = page?.pipelines?.length || builds.length ? (page?.pipelines?.length ?? 0) + builds.length : undefined;
  const tabs: [Tab, string, number | undefined][] = [["talk", "Visão geral", undefined], ["diff", "Alterações", page?.diff?.files.length], ["runs", "Pipelines", runs]];
  const onTabs = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = (tabs.findIndex(([x]) => x === tab) + step + tabs.length) % tabs.length;
    setTab(tabs[at][0]);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[at]?.focus();
  };
  const card = (t: Talk) => <TalkCard key={t.id} talk={t} diff={page!.diff} now={now} where={where} onReply={canReply ? (reply) => p.onReply(session!, reply) : undefined} />;

  const overview = (
    <>
      {page?.description.trim() && <div className="mr-text"><Markdown text={page.description} /></div>}
      {page && !page.description.trim() && <p className="muted">Sem descrição.</p>}
      {open ? (
        <section className="mr-box" aria-label="O que falta para o merge">
          {box.lines.map((l, i) => (
            <div key={i} data-tone={BOX[l.state].tone}>
              <span className="mr-dot"><CellIcon kind={l.id === "comments" && l.state !== "done" ? "comments" : BOX[l.state].icon} /></span>
              <p><b>{l.title}</b>{l.said && <span>{l.said}</span>}</p>
              {l.url && <button type="button" className="btn btn-small btn-ghost" onClick={() => void openUrl(l.url!)}>Ver build <LinkIcon /></button>}
            </div>
          ))}
          <footer>
            <button type="button" className={`btn btn-small ${box.ready && row.mine ? "btn-accent" : "btn-ghost"}`} disabled={!box.ready || !row.mine} onClick={() => void openUrl(cr.webUrl)}>Fazer merge no {where}</button>
            <span>{!row.mine ? `Este ${kind} é de outra pessoa.` : box.why || `Tudo certo. O merge é feito no ${where}.`}</span>
          </footer>
        </section>
      ) : <p className="mr-done"><MrGlyph merged /> Já entrou em <span className="mono">{cr.targetBranch}</span>.</p>}
      {cr.provider === "gitlab" && row.mine && !(talks && !talks.length) && (
        <section className="mr-talks">
          <h3>Conversas {talks && <span>{live.length}</span>}</h3>
          {page && !talks && unread("as conversas")}
          {!page && p.reading && <p className="muted" role="status">Lendo as conversas…</p>}
          {talks && !live.length && <p className="muted">Nenhuma conversa aberta.</p>}
          {live.map(card)}
          {closed.length > 0 && <details><summary>{closed.length} {closed.length === 1 ? "conversa resolvida" : "conversas resolvidas"}</summary>{closed.map(card)}</details>}
        </section>
      )}
    </>
  );
  const files = !page ? <p className="muted" role="status">{p.reading ? "Lendo as alterações…" : `Veja as alterações no ${where}.`}</p>
    : !page.diff ? unread("as alterações")
    : (
      <div className="review-stack">
        {page.diff.omitted.map((x) => <p key={x} className="muted">{x}</p>)}
        {page.diff.files.map((f) => {
          const n = fileCount(f);
          return <section key={f.newPath} className="review-file"><header><h4 className="mono" title={f.newPath}>{f.oldPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : f.newPath}</h4>{!f.reason && <Diff {...n} />}</header><DiffFile file={f} /></section>;
        })}
      </div>
    );
  const line = (key: string, name: string, ci: Ci, at: string, url: string, more?: string | null) => (
    <li key={key}><StateCell cell={RUN[ci]} name="Resultado" /><span className="mr-run"><b>{name}</b>{more && <span title={more}>{more}</span>}</span><time>{at}</time><button type="button" className="btn btn-small btn-quiet" aria-label={`Abrir ${name}`} onClick={() => void openUrl(url)}>Abrir <LinkIcon /></button></li>
  );
  const pipelines = (
    <>
      {page && !page.pipelines && unread("os pipelines")}
      {!page && p.reading && <p className="muted" role="status">Lendo os pipelines…</p>}
      {runs ? (
        <ul className="mr-runs">
          {builds.map((b) => line(b.id, `${BUILD_NAME[b.provider]} · ${b.name} #${b.number}`, b.ci, "", b.webUrl, b.statusText))}
          {page?.pipelines?.map((x) => line(String(x.id), `${where} CI #${x.id}`, x.ci, since(x.at, now), x.webUrl, x.sha && `commit ${x.sha.slice(0, 8)}`))}
        </ul>
      ) : !p.reading && (page?.pipelines || !page) && <p className="muted">Nenhum pipeline neste {kind}.</p>}
    </>
  );

  return (
    <aside ref={root} className="mr-pane" aria-label={`${kind} ${row.ref}`} tabIndex={-1}>
      <header className="mr-bar">
        {p.project ? <Monogram project={p.project} size={20} /> : <Brand of={cr.provider} />}<span className="mr-repo">{row.repo}</span><span className="mono">{row.ref}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn mr-up" aria-label={`${kind} de cima`} data-tip={`${kind} de cima`} disabled={!p.onUp} onClick={p.onUp}><ChevronIcon open /></button>
        <button type="button" className="icon-btn" aria-label={`${kind} de baixo`} data-tip={`${kind} de baixo`} disabled={!p.onDown} onClick={p.onDown}><ChevronIcon open /></button>
        <button type="button" className="btn btn-small btn-quiet" onClick={() => void openUrl(cr.webUrl)}><LinkIcon /> Abrir no {where}</button>
        <button type="button" className="icon-btn" aria-label={`Fechar o ${kind}`} data-tip="Fechar (Esc)" data-tip-side="left" onClick={p.onClose}><CloseIcon /></button>
      </header>
      <div className="mr-scroll" ref={main}>
        <div className="mr-main">
          <h2>{p.title}</h2>
          <p className="mr-from">
            <span className="mr-pill" data-state={cr.state}><MrGlyph merged={!open} />{open ? cr.draft ? "Rascunho" : "Aberto" : "Mergeado"}</span>
            <span>{row.mine ? "Você" : page?.author || "Outra pessoa"} {open ? "quer levar" : "levou"} {source && <><code>{source}</code> para </>}<code>{cr.targetBranch}</code>{page && open && ` ${since(page.createdAt, now).replace("ontem", "desde ontem")}`}</span>
          </p>
          {session && (
            <div className="mr-acts">
              {row.group === "back" && <AskClaude session={session} ask={p.ask} />}
              <button type="button" className="btn btn-small btn-ghost" onClick={() => p.onOpenTask(session.id)}>Abrir tarefa</button>
            </div>
          )}
          {p.error && <p className="card-failed" role="alert">Não consegui ler o {kind} inteiro: {p.error} <button type="button" className="link-btn" onClick={p.onRetry}>Tentar de novo</button></p>}
          {cr.provider === "gitlab" && row.mine && (
            <div className="mr-tabs" role="tablist" aria-label={`Partes do ${kind}`} onKeyDown={onTabs}>
              {tabs.map(([x, name, n]) => <button key={x} type="button" role="tab" aria-selected={tab === x} tabIndex={tab === x ? 0 : -1} onClick={() => setTab(x)}>{name}{n != null && <> <span>{n}</span></>}</button>)}
            </div>
          )}
          {tab === "talk" ? overview : tab === "diff" ? files : pipelines}
        </div>
        <div className="mr-side">
          <section><h3>Revisores</h3>{people.length ? people.map((r) => <p key={r.name} className="mr-person"><b>{r.name}</b><span>{stateOf(r)}</span></p>) : <p className="muted">Nenhum revisor.</p>}</section>
          <section>
            <h3>Ligações</h3>
            <dl>
              <dt>Card</dt><dd>{p.card ?? <span className="muted">Sem card</span>}</dd>
              {!session && <><dt>Tarefa</dt><dd className="muted">Sem tarefa aqui</dd></>}
            </dl>
          </section>
          {(count || page?.commits != null || !!row.changedAt) && <section>
            <h3>Detalhes</h3>
            <dl>
              {count && <><dt>Alterações</dt><dd><Diff {...count} /></dd></>}
              {page?.commits != null && <><dt>Commits</dt><dd>{page.commits >= 100 ? "100 ou mais" : page.commits}</dd></>}
              {!!row.changedAt && <><dt>Mudou</dt><dd>{since(row.changedAt, now)}</dd></>}
            </dl>
          </section>}
        </div>
      </div>
    </aside>
  );
}
