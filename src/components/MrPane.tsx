import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { buildsOf, crKind, crOf, currentBuilds, BUILD_NAME, type Ci } from "../lib/board";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { hasParts, MR_GROUPS, type Cell, type MrRow, type MrTab } from "../lib/mrList";
import { contextOf, diffCount, fileCount, mergeBox, type BoxLine, type MrPage, type Talk } from "../lib/mrPage";
import type { Position } from "../lib/reviewSession";
import type { Project, Session } from "../types";
import { Brand } from "./Brand";
import { FeedbackControls } from "./FeedbackControls";
import { BackIcon, BranchIcon, ChevronIcon, CloseIcon, FailIcon, ForwardIcon, HistoryIcon, LinkIcon, NoteIcon, OpenCenterIcon, StageReadyIcon, StageTodoIcon, TaskActivityIcon } from "./Icons";
import type { AskPage } from "./InboxFocus";
import { Markdown } from "./Markdown";
import { Monogram } from "./Monogram";
import { Face, MrIcon, MrTitle, StateCell } from "./MrRow";
import { MrTalks, since, type Replies, type Reply } from "./MrTalks";
import { DiffFile } from "./ReviewSession";
import { Diff } from "./SessionSummary";

export type ReplyInput = { thread: string; lastNote: number; lastNoteVersion: string; body: string; resolve: boolean };
export type MrPaneProps = {
  row: MrRow;
  title: string;
  project?: Project;
  /** O número do card, já com o que abre. */
  card: ReactNode;
  ask: AskPage;
  /** Quem escolhe a parte é a pessoa: uma leitura nova não troca. */
  tab: MrTab;
  onTab: (tab: MrTab) => void;
  page: MrPage | null;
  reading: boolean;
  error: string | null;
  /** O token do GitLab escreve comentários. */
  canReply: boolean;
  replies: Replies;
  onReply: (talk: Talk, next: Reply | null) => void;
  onSend: (talk: Talk) => void;
  now: number;
  onRetry: () => void;
  onClose: () => void;
  onOpenTask: (id: string) => void;
  /** O MR de cima e o de baixo na lista. */
  onUp?: () => void;
  onDown?: () => void;
};

const REVIEWED: Record<string, string> = { approved: "Aprovou", requested_changes: "Pediu mudanças", reviewed: "Comentou", review_started: "Revisando agora", unapproved: "Retirou a aprovação" };
const RUN: Record<Ci, { tone: "success" | "danger" | "working" | "calm"; icon: "passed" | "failed" | "running" | "waiting"; text: string }> = {
  passed: { tone: "success", icon: "passed", text: "Passou" }, failed: { tone: "danger", icon: "failed", text: "Falhou" }, running: { tone: "working", icon: "running", text: "Rodando" }, none: { tone: "calm", icon: "waiting", text: "Não rodou" },
};
const BOX: Record<BoxLine["state"], Pick<Cell, "tone" | "icon">> = {
  todo: { tone: "calm", icon: "waiting" }, now: { tone: "calm", icon: "waiting" }, seen: { tone: "calm", icon: "waiting" }, run: { tone: "working", icon: "running" },
  done: { tone: "success", icon: "passed" }, fail: { tone: "danger", icon: "failed" }, warn: { tone: "attention", icon: "failed" }, talk: { tone: "talk", icon: "comments" },
};

/** O pedido ao Claude sobre este MR, com o mesmo botão de Precisa de você. */
function AskClaude({ session, ask }: { session: Session; ask: AskPage }) {
  const asks = feedbacksFor(crOf(ask.states[session.id]), buildsOf(ask.builds[session.id]), session.mepro).filter((f) => f.kind !== "mepro");
  const overrides = ask.overrides.get(session.id);
  const fb = asks.find((f) => modeOf(ask.feedbackModes, f) !== "off" || overrides?.some((o) => o.key === f.key)) ?? null;
  return fb && <FeedbackControls primary override={overrides?.find((o) => o.key === fb.key)} session={session} feedback={fb} modes={ask.feedbackModes} held={ask.held} onSend={(f) => ask.onFeedback(session.id, f)} onAction={ask.onFeedbackAction} />;
}

/** O MR inteiro ao lado da lista. Ele abre na parte que pede ação. */
export function MrPane(p: MrPaneProps) {
  const { row, page, now } = p;
  const { cr, session, id } = row;
  const kind = crKind(cr.provider);
  const where = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  const parts = hasParts(row);
  const tab = parts ? p.tab : "details";
  const [line, setLine] = useState<{ id: string; to: Position } | null>(null);
  const root = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => { main.current?.scrollTo?.(0, 0); }, [id]);
  useEffect(() => {
    const el = root.current;
    if (!el || el.closest("[inert]") || document.querySelector("dialog[open], .popover")) return;
    // Aberto pela lista, a linha clicada saiu da tela. Em janela estreita, o MR cobre tudo.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost || getComputedStyle(el).position === "absolute") el.focus({ preventScroll: true });
  }, []);
  const open = cr.state === "open";
  const buildState = session ? p.ask.builds[session.id] : undefined;
  const builds = currentBuilds(cr, buildsOf(buildState));
  const talks = page?.talks ?? null;
  const live = talks?.filter((t) => t.resolvable && !t.resolved).length ?? 0;
  const box = mergeBox(cr, buildState, row.steps, live);
  const context = contextOf(row, buildState);
  const source = page?.sourceBranch || cr.gitlab?.branch || session?.branch;
  const count = diffCount(page?.diff ?? null);
  const people = page?.reviewers.length ? page.reviewers : (cr.reviewers ?? []).map((name) => ({ name, state: null }));
  const stateOf = (r: { name: string; state: string | null }) => (cr.approvedBy.includes(r.name) ? "Aprovou" : REVIEWED[r.state ?? ""] ?? "Falta revisar");
  const canReply = p.canReply && row.mine && open && !!session?.branch && !!cr.gitlab;
  /** O que falta de uma parte. Se a leitura inteira falhou, o aviso de cima já oferece tentar de novo. */
  const missing = (what: string) => p.reading ? <p className="muted" role="status">Lendo {what}…</p>
    : <p className="muted">Não consegui ler {what} agora. {!p.error && <button type="button" className="link-btn" onClick={p.onRetry}>Tentar de novo</button>}</p>;
  const pending = cr.threads?.length || live;
  const tabs: [MrTab, string, number | undefined][] = [["talk", "Conversas", pending || undefined], ["diff", "Alterações", page?.diff?.files.length || undefined], ["runs", "Pipelines", undefined], ["details", "Detalhes", undefined]];
  const show = (next: MrTab) => { setLine(null); p.onTab(next); };
  const onTabs = (e: KeyboardEvent<HTMLElement>) => {
    const last = tabs.length - 1;
    const from = tabs.findIndex(([x]) => x === tab);
    const at = e.key === "ArrowRight" ? (from + 1) % tabs.length : e.key === "ArrowLeft" ? (from + last) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (at < 0) return;
    e.preventDefault();
    show(tabs[at][0]);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[at]?.focus();
  };

  const conversations = () => !talks ? missing("as conversas") : (
    <MrTalks row={id} talks={talks} diff={page!.diff} now={now} where={where} replies={p.replies} canReply={canReply} onReply={p.onReply} onSend={p.onSend}
      onLine={(to) => { setLine({ id, to }); p.onTab("diff"); }} />
  );
  const target = line?.id === id ? line.to : undefined;
  const files = () => !page?.diff ? missing("as alterações") : (
    <div className="review-stack">
      {page.diff.omitted.map((x) => <p key={x} className="muted">{x}</p>)}
      {!page.diff.files.length && !page.diff.omitted.length && <p className="muted">Nenhuma alteração neste {kind}.</p>}
      {page.diff.files.map((f) => {
        const n = fileCount(f);
        return <section key={f.newPath} className="review-file"><header><h4 className="mono" title={f.newPath}>{f.oldPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : f.newPath}</h4>{!f.reason && <Diff {...n} />}</header><DiffFile file={f} target={target?.newPath === f.newPath && target.oldPath === f.oldPath ? target : undefined} /></section>;
      })}
    </div>
  );
  const run = (key: string, name: string, ci: Ci, at: string, url: string, more?: string | null) => (
    <li key={key}><StateCell cell={RUN[ci]} name="Resultado" /><span className="mr-run"><b>{name}</b>{more && <span title={more}>{more}</span>}</span><time>{at}</time><button type="button" className="btn btn-small btn-quiet" aria-label={`Abrir ${name}`} onClick={() => void openUrl(url)}>Abrir <LinkIcon /></button></li>
  );
  const pipelines = () => (
    <>
      {!page?.pipelines && missing("os pipelines")}
      {(page?.pipelines?.length || builds.length) ? (
        <ul className="mr-runs">
          {builds.map((b) => run(b.id, `${BUILD_NAME[b.provider]} · ${b.name} #${b.number}`, b.ci, "", b.webUrl, b.statusText))}
          {page?.pipelines?.map((x) => run(String(x.id), `${where} CI #${x.id}`, x.ci, since(x.at, now), x.webUrl, x.sha && `commit ${x.sha.slice(0, 8)}`))}
        </ul>
      ) : page?.pipelines && <p className="muted">Nenhum pipeline neste {kind}.</p>}
    </>
  );
  const size = [page?.commits != null && (page.commits >= 100 ? "100 commits ou mais" : `${page.commits} ${page.commits === 1 ? "commit" : "commits"}`),
    page?.diff && !page.diff.omitted.length && `${page.diff.files.length} ${page.diff.files.length === 1 ? "arquivo" : "arquivos"}`].filter(Boolean).join(" · ");
  const details = () => (
    <>
      <h3>{MR_GROUPS.find((g) => g.id === row.group)!.name}</h3>
      {page?.description.trim() ? <div className="mr-text"><Markdown text={page.description} /></div> : page ? <p className="muted">Sem descrição.</p> : parts && missing("a descrição")}
      {open ? (
        <section className="mr-box" aria-label="O que falta para o merge">
          {box.lines.map((l, i) => (
            <div key={i} data-tone={BOX[l.state].tone}>
              <span className="mr-dot"><MrIcon cell={{ tone: BOX[l.state].tone, icon: l.id === "comments" && l.state !== "done" ? "comments" : BOX[l.state].icon }} /></span>
              <p><b>{l.title}</b>{l.said && <span>{l.said}</span>}</p>
              {l.url && <button type="button" className="btn btn-small btn-ghost" onClick={() => void openUrl(l.url!)}>Ver build <LinkIcon /></button>}
            </div>
          ))}
          <footer>
            <button type="button" className={`btn btn-small ${box.ready && row.mine ? "btn-accent" : "btn-ghost"}`} disabled={!box.ready || !row.mine} onClick={() => void openUrl(cr.webUrl)}>Fazer merge no {where}</button>
            <span>{!row.mine ? `Este ${kind} é de outra pessoa.` : box.why || `Tudo certo. O merge é feito no ${where}.`}</span>
          </footer>
        </section>
      ) : <p className="mr-done"><StageReadyIcon /> Já entrou em <span className="mono">{cr.targetBranch}</span>.</p>}
      <dl className="mr-facts">
        <dt>Revisão</dt><dd>{people.length ? <ul>{people.map((r) => <li key={r.name}><Face name={r.name} />{r.name} <span className="muted">{stateOf(r)}</span></li>)}</ul> : "Sem revisor"}</dd>
        {!row.mine && <><dt>Autor</dt><dd>{page?.author || "Outra pessoa"}</dd></>}
        {!p.card && <><dt>Card</dt><dd className="muted">Sem card</dd></>}
        {!session && <><dt>Tarefa</dt><dd className="muted">Sem tarefa aqui</dd></>}
        <dt>Branch de destino</dt><dd>{cr.targetBranch}</dd>
        {page && <><dt>Criado</dt><dd>{since(page.createdAt, now)}</dd></>}
        {!!row.changedAt && <><dt>Última alteração</dt><dd>{since(row.changedAt, now)}</dd></>}
        <dt>CI</dt><dd><StateCell cell={row.ci} name="CI" /></dd>
        {size && <><dt>Versão</dt><dd>{size} {count && <Diff {...count} />}</dd></>}
      </dl>
    </>
  );
  const CONTEXT = { ci: row.ci.icon === "failed" || row.ci.text === "Corrigindo" ? FailIcon : StageTodoIcon, conflict: StageReadyIcon, agent: TaskActivityIcon, approval: cr.review === "changes" ? NoteIcon : HistoryIcon };
  const content = { talk: conversations, diff: files, runs: pipelines, details }[tab];

  return (
    <aside ref={root} className="mr-pane" aria-label={`${kind} ${row.ref}`} tabIndex={-1}>
      <header className="mr-bar">
        <button type="button" className="mr-back" data-tip="Voltar à lista (Esc)" onClick={p.onClose}><BackIcon />Lista</button>
        {p.project ? <Monogram project={p.project} size={16} /> : <Brand of={cr.provider} />}<span className="mr-repo">{row.repo}</span><span className="mono">{row.ref}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn mr-up" aria-label={`${kind} de cima`} data-tip={`${kind} de cima`} disabled={!p.onUp} onClick={p.onUp}><ChevronIcon open /></button>
        <button type="button" className="icon-btn" aria-label={`${kind} de baixo`} data-tip={`${kind} de baixo`} disabled={!p.onDown} onClick={p.onDown}><ChevronIcon open /></button>
        <button type="button" className="btn btn-small btn-ghost" aria-label={`Abrir no ${where}`} onClick={() => void openUrl(cr.webUrl)}><Brand of={cr.provider} size={14} />{where}<OpenCenterIcon /></button>
        <button type="button" className="icon-btn" aria-label={`Fechar o ${kind}`} data-tip="Fechar (Esc)" data-tip-side="left" onClick={p.onClose}><CloseIcon /></button>
      </header>
      <div className="mr-scroll" ref={main}>
        <div className="mr-top">
          <div className="mr-name">
            <h2><MrTitle title={p.title} draft={open && cr.draft} /></h2>
            {session && <button type="button" className="mr-task" onClick={() => p.onOpenTask(session.id)}>Abrir tarefa<OpenCenterIcon /></button>}
          </div>
          <p className="mr-from">{source && <><BranchIcon /><code>{source}</code><ForwardIcon /></>}<code>{cr.targetBranch}</code>{p.card}</p>
          {context.length > 0 && (
            <div className="mr-context">
              {context.map((x) => {
                const Icon = CONTEXT[x.id];
                return x.tab ? <button key={x.id} type="button" data-tone={x.tone} title={x.text} onClick={() => show(x.tab!)}><Icon /><span>{x.text}</span><ChevronIcon open={false} /></button>
                  : <span key={x.id} data-tone={x.tone} title={x.text}><Icon /><span>{x.text}</span></span>;
              })}
            </div>
          )}
          {session && row.group === "back" && <div className="mr-acts"><AskClaude session={session} ask={p.ask} /></div>}
          {p.error && <p className="card-failed" role="alert">Não consegui ler o {kind} inteiro: {p.error} <button type="button" className="link-btn" onClick={p.onRetry}>Tentar de novo</button></p>}
        </div>
        {parts && (
          <div className="mr-tabs" role="tablist" aria-label={`Partes do ${kind}`} onKeyDown={onTabs}>
            {tabs.map(([x, name, n]) => <button key={x} id={`mr-tab-${x}`} type="button" role="tab" aria-controls="mr-part" aria-selected={tab === x} tabIndex={tab === x ? 0 : -1} onClick={() => show(x)}>{name}{n != null && <> <span>{n}</span></>}</button>)}
          </div>
        )}
        <div className="mr-main" id="mr-part" role={parts ? "tabpanel" : undefined} aria-labelledby={parts ? `mr-tab-${tab}` : undefined}>{content()}</div>
      </div>
    </aside>
  );
}
