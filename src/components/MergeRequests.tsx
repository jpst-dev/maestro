import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ago } from "../lib/glance";
import { useKept, type KeptStore } from "../lib/kept";
import { taskKey, type MeproCard } from "../lib/mepro";
import { MR_GROUPS, requestTitle, type MrGroup, type MrRow as Row } from "../lib/mrList";
import type { MrPage } from "../lib/mrPage";
import { taskTitle } from "../lib/projects";
import { filterReviews, needsReview } from "../lib/reviewInbox";
import { matchesSearch } from "../lib/search";
import type { BoardReviews } from "../lib/useIncomingReviews";
import { useNow } from "../lib/useNow";
import type { Project, Session } from "../types";
import { Brand } from "./Brand";
import { ChevronIcon, HistoryIcon, RefreshIcon, SearchIcon, StageBackIcon, StageDoneIcon, StageReadyIcon } from "./Icons";
import type { AskPage } from "./InboxFocus";
import { IncomingReviews } from "./IncomingReviews";
import { MrPane, type ReplyInput } from "./MrPane";
import { MrItem, MrLine } from "./MrRow";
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

type Filter = "open" | "you" | "loose" | "merged";
type Reading = { page: MrPage | null; reading: boolean; error: string | null; turn: number };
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
  const fits = (r: Row, id: Filter) => (id === "merged" ? r.group === "merged" : r.group !== "merged" && (id === "open" || (id === "you" ? r.group === "back" || r.group === "ready" : !r.session)));
  const count = (id: Filter) => rows.filter((r) => fits(r, id)).length + (id === "open" || id === "you" ? toReview : 0);
  const names: [Filter, string][] = [["open", "Abertos"], ["you", "Precisam de você"], ["loose", "Sem tarefa"], ["merged", "Mergeados"]];
  const tabs = names.filter(([id]) => id === "open" || count(id));
  const cur = tabs.some(([id]) => id === tab) ? tab : "open";
  const found = (r: Row) => matchesSearch({ title: [r.session?.title, titleOf(r), r.ref, r.cr.title, r.repo].join(" "), branch: r.session?.branch ?? r.cr.gitlab?.branch } as Session, projectOf(r), query);
  const shown = rows.filter((r) => fits(r, cur) && found(r));
  // Um botão cheio só, no primeiro da fila: o resto da página fica no contorno.
  const lead = shown.find((r) => r.action)?.id;
  const withReviews = !!incoming && (cur === "open" || cur === "you");
  const row = selected ? p.rows.find((r) => r.id === selected) ?? null : null;

  // O MR inteiro só é lido ao abrir, e de novo quando ele muda com o painel aberto.
  const reader = useRef(p.read);
  reader.current = p.read;
  const load = useCallback((id: string, project: string, iid: number) => {
    let turn = 0;
    setPages((all) => {
      turn = (all[id]?.turn ?? 0) + 1;
      return { ...all, [id]: { page: all[id]?.page ?? null, reading: true, error: null, turn } };
    });
    const put = (page: MrPage | null, error: string | null) => setPages((all) => (all[id]?.turn === turn ? { ...all, [id]: { page, reading: false, error, turn } } : all));
    reader.current(project, iid).then(
      (page) => put(page, null),
      // Sem confirmar o acesso, o que foi lido antes sai da tela.
      (e) => put(null, failure(e)),
    );
  }, [setPages]);
  const target = row?.mine && row.cr.provider === "gitlab" ? row.cr.gitlab : undefined;
  const version = target && [target.project, target.iid, row!.cr.headSha, row!.cr.updatedAt, row!.cr.state].join("|");
  const again = () => { if (row && target) load(row.id, target.project, target.iid); };
  useEffect(again, [row?.id, version]);

  const close = useCallback(() => {
    if (selected) requestAnimationFrame(() => [...root.current?.querySelectorAll<HTMLElement>("[data-mr]") ?? []].find((x) => x.dataset.mr === selected)?.focus());
    setSelected(null);
  }, [selected, setSelected]);
  useEffect(() => {
    if (!p.asked) return;
    if (p.rows.some((r) => r.id === p.asked)) setSelected(p.asked);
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
      // Esc fecha primeiro o MR; só depois a página.
      if (e.key === "Escape" && row && !field) {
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
  const fold = (id: string, name: string) => (
    <button type="button" className="icon-btn" aria-expanded={isOpen(id)} disabled={narrowed} aria-label={`${isOpen(id) ? "Recolher" : "Mostrar"} ${name}`} onClick={() => {
      const next = new Set(closed);
      if (!next.delete(id)) next.add(id);
      setClosed(next);
      localStorage.setItem("mrsClosed", JSON.stringify([...next]));
    }}><ChevronIcon open={isOpen(id)} /></button>
  );
  const cardOf = (r: Row, chip?: boolean) => {
    const key = keyOf(r);
    if (!key) return null;
    const jira = r.session!.card?.tracker === "jira";
    const inApp = p.onCard && !jira;
    return <button type="button" className={chip ? "cr-chip mono" : "mr-key mono"} aria-label={`Abrir o card ${key}`} data-tip={inApp ? "Abrir em Cards" : jira ? "Abrir no Jira" : "Abrir no ME.PRO"} onClick={() => (inApp ? p.onCard!(key) : void openUrl(r.session!.card?.url ?? p.cardUrl(key)))}>{key}</button>;
  };
  const base = (r: Row) => ({
    id: r.id, refText: r.ref, title: titleOf(r), merged: r.cr.state === "merged", when: r.changedAt ? ago(r.changedAt, now) : undefined, selected: r.id === selected,
    onOpen: () => (r.id === selected ? close() : setSelected(r.id)),
  });
  const host = (r: Row) => (r.cr.provider === "gitlab" ? "GitLab" : "GitHub");
  const group = ({ id, name, hint }: (typeof MR_GROUPS)[number]) => {
    if (id === "review") return withReviews && <IncomingReviews key={id} inbox={incoming!} projects={p.projects} query={query} hint={hint} compact={!!row} open={isOpen(id)} fold={fold(id, name)} />;
    const here = shown.filter((r) => r.group === id);
    if (!here.length) return null;
    const Icon = ICON[id];
    if (row) return <section key={id} aria-label={name}><h2 className="mr-head-small">{name} <span>{here.length}</span></h2>{here.map((r) => <MrItem key={r.id} {...base(r)} brief={r.brief} />)}</section>;
    return (
      <section key={id} aria-label={name}>
        <header className="mr-group" data-stage={id}>{fold(id, name)}<span className="stage-icon"><Icon /></span><h2>{name} <span>{here.length}</span></h2><span className="card-hint">{hint}</span></header>
        {isOpen(id) && here.map((r) => (
          <MrLine key={r.id} {...base(r)} project={projectOf(r)} projectName={r.repo} review={r.review} talk={r.talk} ci={r.ci} card={cardOf(r) ?? (r.session ? "Sem card" : "Sem tarefa")}>
            {r.action && <button type="button" className={`btn btn-small ${r.id === lead ? "btn-accent" : "btn-primary"}`} aria-label={`${r.action.label}: ${titleOf(r)}`} data-tip={r.action.id === "merge" ? `Abre o ${p.request} no ${host(r)} para você fazer o merge lá` : undefined}
              onClick={() => (r.action!.id === "merge" ? void openUrl(r.cr.webUrl) : setSelected(r.id))}>{r.action.label}</button>}
          </MrLine>
        ))}
      </section>
    );
  };
  const at = row ? shown.findIndex((r) => r.id === row.id) : -1;
  const go = (to: Row | undefined) => (row && to ? () => setSelected(to.id) : undefined);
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
          <input ref={search} type="search" value={query} placeholder="Filtrar" aria-label={`Filtrar ${p.request}s por título, número, card, branch ou projeto`}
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
      <div className="mrs-body" data-open={!!row || undefined}>
        <div className="list-scroll" onKeyDown={onArrows}>
          <div className={row ? "mr-items" : "mr-list"}>
            {!row && !empty && <div className="mr-row mr-head" aria-hidden="true"><span /><span>Título</span><span className="mr-review">Revisão</span><span className="mr-talk">Comentários</span><span className="mr-build">CI</span><span className="mr-when">Mudou</span><span /></div>}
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
          <MrPane row={row} title={titleOf(row)} project={projectOf(row)} card={cardOf(row, true)} ask={p.ask} page={pages[row.id]?.page ?? null} reading={pages[row.id]?.reading ?? false} error={pages[row.id]?.error ?? null}
            canReply={p.canReply} now={now} onRetry={again} onClose={close} onOpenTask={p.onOpen} onUp={go(shown[at - 1])} onDown={at >= 0 ? go(shown[at + 1]) : undefined}
            onReply={async (session, reply) => {
              const failed = await p.onReply(session, reply);
              if (!failed) again();
              return failed;
            }} />
        )}
      </div>
    </div>
  );
}
