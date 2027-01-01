import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ago } from "../lib/glance";
import { useKept, type KeptStore } from "../lib/kept";
import { taskKey, type MeproCard } from "../lib/mepro";
import { hasParts, mainTab, MR_GROUPS, requestTitle, type MrGroup, type MrRow as Row, type MrTab } from "../lib/mrList";
import { lastRead, sameNote, type MrPage, type Talk } from "../lib/mrPage";
import { taskTitle } from "../lib/projects";
import { filterReviews, needsReview } from "../lib/reviewInbox";
import { matchesSearch } from "../lib/search";
import type { BoardReviews } from "../lib/useIncomingReviews";
import { useNow } from "../lib/useNow";
import type { Project, Session } from "../types";
import { Brand, MeMark } from "./Brand";
import { CardIcon, HistoryIcon, RefreshIcon, SearchIcon, StageBackIcon, StageDoneIcon, StageReadyIcon } from "./Icons";
import type { AskPage } from "./InboxFocus";
import { IncomingReviews } from "./IncomingReviews";
import { MrPane, type ReplyInput } from "./MrPane";
import { GroupHead, MrItem, MrLine } from "./MrRow";
import { replyKey, type Replies, type Reply } from "./MrTalks";
import { PageHeader } from "./PageHeader";
import { PickMenu } from "./PickMenu";

export type MergeRequestsProps = {
  /** Coberta pela revisão de um MR ou por outra página. */
  hidden: boolean;
  /** O que continua aberto ao trocar de página. */
  kept: KeptStore;
  /** Os MRs da pessoa, já separados e em ordem (`changeRows`). */
  rows: Row[];
  /** Pedidos de colegas; ausente sem o GitLab conectado. */
  incoming?: BoardReviews;
  projects: Project[];
  cards: Record<string, MeproCard>;
  request: "MR" | "PR";
  title: string;
  /** Algum serviço de código conectado (GitHub ou GitLab). */
  connected: boolean;
  /** Tarefas cujo MR o app ainda não conseguiu ler. */
  loading: number;
  failed: number;
  /** Faltou ler algum MR sem tarefa. */
  looseNote?: string | null;
  checkedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  onConnect: () => void;
  railOnly: boolean;
  readNotice?: ReactNode;
  onOpen: (sessionId: string) => void;
  /** Endereço do card do ME.PRO, para a tarefa aberta pela branch. */
  cardUrl: (key: string) => string;
  /** Abre o card na página de Cards. */
  onCard?: (key: string) => void;
  ask: AskPage;
  /** O token do GitLab escreve comentários. */
  canReply: boolean;
  /** Lê o MR inteiro. Só no clique. */
  read: (project: string, iid: number) => Promise<MrPage>;
  onReply: (session: Session, reply: ReplyInput) => Promise<string | null>;
  /** Tarefa cujo MR outra página pediu para abrir; atendido, `onAsked` limpa o pedido. */
  asked?: string | null;
  onAsked?: () => void;
};

type Filter = "open" | "you" | "review" | "loose" | "merged";
/** `of`: o MR lido. A tarefa pode passar a outro. */
type Reading = { of: string; page: MrPage | null; reading: boolean; error: string | null; turn: number };
const ICON: Record<Exclude<MrGroup, "review">, () => ReactNode> = { back: StageBackIcon, ready: StageReadyIcon, waiting: HistoryIcon, merged: StageDoneIcon };
const clock = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const failure = (e: unknown) => String(e).replace(/^Error: /, "");
function loadClosed(): ReadonlySet<string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem("mrsClosed") ?? "[]");
    return new Set(Array.isArray(all) ? all.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

const mrKey = (of: { project: string; iid: number }) => `${of.project}!${of.iid}`;

/** Onde a lista estava: a linha de referência e a distância dela até o topo. */
type Place = { id: string; offset: number; top: number };
/** O cabeçalho das colunas e o do grupo ficam presos no topo. */
const STICKY = 76;
/**
 * A lista encolhe ao lado do MR e some quando ele a cobre ou a página sai. Na
 * volta, a mesma linha aparece na mesma altura.
 */
function useListPlace(store: KeptStore, { hidden, opened, filter }: { hidden: boolean; opened: string | null; filter: string }) {
  const list = useRef<HTMLDivElement>(null);
  const lines = () => [...list.current?.querySelectorAll<HTMLElement>("[data-mr]") ?? []];
  const lineOf = (id: string | null) => lines().find((x) => x.dataset.mr === id);
  const box = (el: HTMLElement) => el.closest<HTMLElement>(".mr-row, .mr-item") ?? el;
  const remember = (id?: string) => {
    const pane = list.current;
    if (!pane || opened || !pane.clientHeight) return;
    const top = pane.getBoundingClientRect().top;
    const line = lineOf(id ?? null) ?? lines().find((x) => box(x).getBoundingClientRect().bottom > top + STICKY);
    if (line) store.set<Place | null>("place", { id: line.dataset.mr!, offset: box(line).getBoundingClientRect().top - top, top: pane.scrollTop });
  };
  const before = useRef<string | null>(null);
  useLayoutEffect(() => {
    const pane = list.current;
    if (!pane || hidden) return;
    const closed = before.current;
    before.current = opened;
    if (opened) {
      const line = lineOf(opened);
      if (line) box(line).scrollIntoView({ block: "nearest" });
      return;
    }
    const place = store.first<Place | null>("place", () => null);
    const line = place && lineOf(place.id);
    if (line) pane.scrollTop += box(line).getBoundingClientRect().top - pane.getBoundingClientRect().top - place.offset;
    else if (place) pane.scrollTop = place.top;
    if (!closed) return;
    const target = lineOf(closed) ?? lines()[0];
    if (!target) return;
    const [at, view] = [box(target).getBoundingClientRect(), pane.getBoundingClientRect()];
    // Aberto pela lista, ele volta onde estava. Trocado de dentro do MR, pode ter ficado fora da vista.
    if (at.bottom <= view.top + STICKY || at.top >= view.bottom) pane.scrollTop += at.top - view.top - STICKY;
    // Quem já está em outro lugar continua lá.
    if (pane.closest("[inert]") || (document.activeElement && document.activeElement !== document.body)) return;
    target.focus({ preventScroll: true });
  }, [hidden, opened]);
  const shown = useRef(filter);
  useLayoutEffect(() => {
    if (shown.current === filter) return;
    shown.current = filter;
    store.set<Place | null>("place", null);
    if (list.current) list.current.scrollTop = 0;
  }, [filter]);
  return { list, remember };
}

/**
 * MRs no GitLab (PRs no GitHub): quem precisa agir em cada um, com ou sem
 * tarefa aqui, e os pedidos de colegas. O MR abre ao lado. O merge é feito lá.
 */
export function MergeRequests(p: MergeRequestsProps) {
  const now = useNow();
  const [tab, setTab] = useKept<Filter>(p.kept, "tab", () => "open");
  const [only, setOnly] = useKept(p.kept, "only", () => "");
  const [query, setQuery] = useKept(p.kept, "query", () => "");
  const [closed, setClosed] = useState<ReadonlySet<string>>(loadClosed);
  const [selected, setSelected] = useKept<string | null>(p.kept, "selected", () => null);
  const [part, setPart] = useKept<MrTab>(p.kept, "part", () => "details");
  const [replies, setReplies] = useKept<Replies>(p.kept, "replies", () => ({}));
  const [pages, setPages] = useKept<Record<string, Reading>>(p.kept, "pages", () => ({}));
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const projectOf = (r: Row) => p.projects.find((x) => x.id === r.projectId);
  const titleOf = (r: Row) => (r.session ? taskTitle(r.session, p.cards, projectOf(r)?.name) : requestTitle(r.cr.title));
  /** Chave só no nome da branch vale quando o ME.PRO a conhece. */
  const keyOf = ({ session: s }: Row) => { const key = s && taskKey(s); return key && (s.card || p.cards[key]) ? key : null; };
  const place = (r: Row) => r.projectId ?? `repo:${r.repo}`;
  const inboxOf = (id: string): BoardReviews | undefined => p.incoming && (id ? { ...p.incoming, items: p.incoming.items.filter((m) => m.localProjectIds.includes(id)) } : p.incoming);

  const places = new Map(p.rows.map((r) => [place(r), r.repo]));
  for (const m of p.incoming?.items ?? []) for (const id of m.localProjectIds) places.set(id, p.projects.find((x) => x.id === id)?.name ?? m.projectName);
  const where = places.has(only) ? only : "";
  const incoming = inboxOf(where);
  const rows = p.rows.filter((r) => !where || place(r) === where);
  const toReview = incoming?.items.filter(needsReview).length ?? 0;
  const fits = (r: Row, id: Filter) => (id === "merged" ? r.group === "merged" : id !== "review" && r.group !== "merged" && (id === "open" || (id === "you" ? r.group === "back" || r.group === "ready" : !r.session)));
  const count = (id: Filter) => rows.filter((r) => fits(r, id)).length + (id === "open" || id === "you" || id === "review" ? toReview : 0);
  const names: [Filter, string][] = [["open", "Abertos"], ["you", "Precisam de você"], ["review", "Para revisar"], ["loose", "Sem tarefa"], ["merged", "Mergeados"]];
  const tabs = names.filter(([id]) => id === "open" || count(id));
  const cur = tabs.some(([id]) => id === tab) ? tab : "open";
  const found = (r: Row) => matchesSearch({ title: [r.session?.title, titleOf(r), r.ref, r.cr.title, r.repo].join(" "), branch: r.session?.branch ?? r.cr.gitlab?.branch } as Session, projectOf(r), query);
  const shown = rows.filter((r) => fits(r, cur) && found(r));
  const withReviews = !!incoming && (cur === "open" || cur === "you" || cur === "review");
  const row = selected ? p.rows.find((r) => r.id === selected) ?? null : null;

  // O MR inteiro só é lido ao abrir, e de novo quando ele muda com o painel aberto.
  const reader = useRef(p.read);
  reader.current = p.read;
  const load = useCallback((id: string, project: string, iid: number) => {
    let turn = 0;
    const of = mrKey({ project, iid });
    setPages((all) => {
      turn = (all[id]?.turn ?? 0) + 1;
      return { ...all, [id]: { of, page: all[id]?.of === of ? all[id].page : null, reading: true, error: null, turn } };
    });
    const put = (page: MrPage | null, error: string | null) => setPages((all) => (all[id]?.turn === turn ? { ...all, [id]: { of, page, reading: false, error, turn } } : all));
    reader.current(project, iid).then(
      (page) => put(page, null),
      // Sem confirmar o acesso, o que foi lido antes sai da tela.
      (e) => put(null, failure(e)),
    );
  }, [setPages]);
  const target = row?.mine && row.cr.provider === "gitlab" ? row.cr.gitlab : undefined;
  const version = target && [target.project, target.iid, row!.cr.headSha, row!.cr.updatedAt, row!.cr.state].join("|");
  // Do MR anterior da mesma tarefa, nada aparece enquanto o novo carrega.
  const kept = row && target && pages[row.id]?.of === mrKey(target) ? pages[row.id] : undefined;
  const again = () => { if (row && target) load(row.id, target.project, target.iid); };
  useEffect(again, [row?.id, version]);

  const { list, remember } = useListPlace(p.kept, { hidden: p.hidden, opened: row?.id ?? null, filter: [cur, where, query].join("\n") });
  // Só daqui a parte aberta muda sozinha: atualizar os dados não tira a pessoa de onde ela está.
  const open = (r: Row, tab = mainTab(r)) => {
    remember(r.id);
    setPart(tab);
    setSelected(r.id);
  };
  const close = useCallback(() => setSelected(null), [setSelected]);
  const putReply = (key: string, next: Reply | null) => setReplies(({ [key]: _, ...rest }) => (next ? { ...rest, [key]: next } : rest));
  const send = async (r: Row, talk: Talk) => {
    const key = replyKey(r.id, talk.id);
    const was = p.kept.first<Replies>("replies", () => ({}))[key];
    if (!r.session || !was?.body.trim() || was.sending || !was.seen.version || !sameNote(was.seen, lastRead(talk))) return;
    putReply(key, { ...was, sending: true, failed: null });
    const failed = await p.onReply(r.session, { thread: talk.id, lastNote: was.seen.id, lastNoteVersion: was.seen.version, body: was.body.trim(), resolve: was.resolve }).catch(failure);
    putReply(key, failed ? { ...was, failed } : null);
    const { gitlab } = r.cr;
    // O Rust pode ter recusado a resposta por uma edição ainda ausente na página.
    if (gitlab) load(r.id, gitlab.project, gitlab.iid);
  };
  useEffect(() => {
    if (!p.asked) return;
    const wanted = p.rows.find((r) => r.id === p.asked);
    if (wanted) open(wanted);
    p.onAsked?.();
  }, [p.asked]);
  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (root.current?.closest("[inert]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.querySelector(".popover, dialog[open]")) return;
      const field = (e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]");
      if (e.key === "/" && !field) {
        e.preventDefault();
        search.current?.focus();
      }
      // Esc fecha primeiro a resposta, depois o MR e só então a página.
      if (e.key === "Escape" && row && !field && !(e.target as HTMLElement | null)?.closest(".mr-reply")) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.hidden, !!row, close]);
  /** Setas andam entre as linhas; Enter abre. */
  const onArrows = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const from = (e.target as HTMLElement).closest(".mr-row, .mr-item")?.querySelector(".mr-open");
    if (!step || !from) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>(".mr-open")];
    const to = all[all.indexOf(from as HTMLElement) + step];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  // Com filtro ou busca, tudo o que foi achado fica à mostra.
  const narrowed = cur !== "open" || !!query.trim();
  const isOpen = (id: string) => narrowed || !closed.has(id);
  const fold = (id: string) => {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    setClosed(next);
    localStorage.setItem("mrsClosed", JSON.stringify([...next]));
  };
  const cardOf = (r: Row, chip?: boolean) => {
    const key = keyOf(r);
    if (!key) return null;
    const jira = r.session!.card?.tracker === "jira";
    const inApp = p.onCard && !jira;
    return <button type="button" className="mr-key mono" aria-label={`Abrir o card ${key}`} data-tip={inApp ? "Abrir em Cards" : jira ? "Abrir no Jira" : "Abrir no ME.PRO"} onClick={() => (inApp ? p.onCard!(key) : void openUrl(r.session!.card?.url ?? p.cardUrl(key)))}>{chip && (jira ? <CardIcon /> : <MeMark size={14} />)}{key}</button>;
  };
  const base = (r: Row) => ({ id: r.id, refText: r.ref, title: titleOf(r) });
  const group = ({ id, name }: (typeof MR_GROUPS)[number]) => {
    if (id === "review") return withReviews && <IncomingReviews key={id} inbox={incoming!} projects={p.projects} query={query} compact={!!row} open={isOpen(id)} locked={narrowed} onFold={() => fold(id)} />;
    const here = shown.filter((r) => r.group === id);
    if (!here.length) return null;
    const Icon = ICON[id];
    if (row) return <section key={id} aria-label={name}><h2 className="mr-head-small">{name}</h2>{here.map((r) => <MrItem key={r.id} {...base(r)} selected={r.id === row.id} onOpen={() => (r.id === row.id ? close() : open(r))} brief={r.brief} />)}</section>;
    return (
      <section key={id} aria-label={name}>
        <header className="mr-group" data-stage={id}><GroupHead icon={<Icon />} name={name} count={here.length} open={isOpen(id)} locked={narrowed} onFold={() => fold(id)} /></header>
        {isOpen(id) && here.map((r) => (
          <MrLine key={r.id} {...base(r)} draft={r.cr.draft && r.cr.state === "open"} when={r.changedAt ? ago(r.changedAt, now) : undefined} project={projectOf(r)} projectName={r.repo}
            review={r.review} talk={r.talk} ci={r.ci} parts={hasParts(r)} card={cardOf(r) ?? (r.session ? "Sem card" : "Sem tarefa")} onOpen={(tab) => open(r, tab)} />
        ))}
      </section>
    );
  };
  const at = row ? shown.findIndex((r) => r.id === row.id) : -1;
  const go = (to: Row | undefined) => (row && to ? () => open(to) : undefined);
  const reviewsShown = withReviews && (toReview > 0 || !narrowed) && (!query.trim() || filterReviews(incoming!.items, query).length > 0);
  const empty = !shown.length && !reviewsShown;

  return (
    <div className="list-page mrs-page" ref={root} style={p.hidden ? { display: "none" } : undefined}>
      <PageHeader mark={<Brand of={p.request === "MR" ? "gitlab" : "github"} size={20} />} title={p.title} railOnly={p.railOnly}>
        {places.size > 1 && (
          <PickMenu label="Projeto" options={[{ id: "", label: "Todos os projetos" }, ...[...places].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label))]} value={where} active={!!where} onPick={setOnly}>
            {places.get(where) ?? "Todos os projetos"}
          </PickMenu>
        )}
      </PageHeader>
      <div className="workspace-frame">
        {p.readNotice}
        <div className="list-tools">
          <div role="group" aria-label={`Filtrar os ${p.request}s`}>
            {tabs.map(([id, name]) => (
              <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={cur === id} onClick={() => setTab(id)}>{name} <span>{count(id)}</span></button>
            ))}
          </div>
          <span className="spacer" />
          {p.connected && (
            <button type="button" className="icon-btn" aria-label={p.refreshing ? "Atualizando" : "Atualizar"} disabled={p.refreshing} data-spin={p.refreshing || undefined} onClick={() => { p.onRefresh(); again(); }}
              data-tip={p.refreshing ? "Atualizando…" : p.checkedAt ? `Atualizar. Última consulta às ${clock(p.checkedAt)}` : "Atualizar"}><RefreshIcon /></button>
          )}
          <label className="board-search" data-filled={!!query || undefined}>
            <SearchIcon />
            <input ref={search} type="search" value={query} placeholder={`Filtrar ${p.request}s`} aria-label={`Filtrar ${p.request}s por título, número, card, branch ou projeto`}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                if (query) setQuery("");
                else e.currentTarget.blur();
              }} />
            <kbd aria-hidden="true">/</kbd>
          </label>
        </div>
        {p.failed > 0 && (
          <p className="list-note" role="status">
            Não consegui ler o {p.request} de {p.failed} {p.failed === 1 ? "tarefa" : "tarefas"}. <button type="button" className="link-btn" disabled={p.refreshing} onClick={p.onRefresh}>Tentar de novo</button>
          </p>
        )}
        {p.looseNote && <p className="list-note" role="status">{p.looseNote} <button type="button" className="link-btn" disabled={p.refreshing} onClick={p.onRefresh}>Tentar de novo</button></p>}
        <div className="mrs-body" data-filter={cur} data-open={!!row || undefined}>
          <div className="list-scroll" ref={list} onScroll={() => remember()} onKeyDown={onArrows}>
            <div className={row ? "mr-items" : "mr-list"} data-bare={empty || undefined}>
              {!row && !empty && <div className="mr-row mr-head" aria-hidden="true"><span>{p.request === "MR" ? "Merge request" : "Pull request"}</span>{(cur === "review" ? ["Autor", "Situação"] : ["Revisão", "Comentários", "CI", "Mudou"]).map((x) => <span key={x}>{x}</span>)}</div>}
              {MR_GROUPS.map(group)}
            </div>
            {empty && (
              <div className="empty">
                {!p.connected ? <><h1>Conecte o GitLab ou o GitHub</h1><p className="muted">Com a conexão, os seus {p.request}s aparecem aqui, com revisão, comentários e CI.</p><button type="button" className="btn btn-primary" onClick={p.onConnect}>Abrir Conexões</button></>
                  : query ? <><h1>Nenhum {p.request} com “{query}”</h1><button type="button" className="btn btn-ghost btn-small" onClick={() => setQuery("")}>Limpar o filtro</button></>
                  : p.loading ? <h1 role="status">Buscando os {p.request}s…</h1>
                  : <><h1>Nenhum {p.request} aberto</h1><p className="muted">Quando uma tarefa abrir o {p.request}, ele aparece aqui.</p></>}
              </div>
            )}
          </div>
          {row && (
            <MrPane row={row} title={titleOf(row)} project={projectOf(row)} card={cardOf(row, true)} ask={p.ask} tab={part} onTab={setPart} page={kept?.page ?? null} reading={kept ? kept.reading : !!target} error={kept?.error ?? null}
              canReply={p.canReply} now={now} onRetry={again} onClose={close} onOpenTask={p.onOpen} onUp={go(shown[at - 1])} onDown={at >= 0 ? go(shown[at + 1]) : undefined}
              replies={replies} onReply={(talk, next) => putReply(replyKey(row.id, talk.id), next)} onSend={(talk) => void send(row, talk)} />
          )}
        </div>
      </div>
    </div>
  );
}
