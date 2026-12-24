import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CARD_GROUPS, CARD_TAB, cardTree, lateParent, type CardGroup, type CardRow, type StoryCards, type WorkCards } from "../lib/cardList";
import type { MeproCard } from "../lib/mepro";
import { displayTitle } from "../lib/projects";
import { matchesSearch } from "../lib/search";
import { whereOf } from "../lib/work";
import type { Project, Session } from "../types";
import { MeMark } from "./Brand";
import { CardLine } from "./CardLine";
import { CardPane, type CardActions, type CardDetails } from "./CardPane";
import { BugIcon, CardNavIcon, ChevronIcon, LinkIcon, PddIcon, RefreshIcon, SearchIcon, StoryIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
import { StatusMenu } from "./StatusMenu";

export type CardsProps = CardActions & {
  hidden: boolean;
  /** Já separados e em ordem (`cardRows`). */
  rows: CardRow[];
  sessions: Session[];
  cards: Record<string, MeproCard>;
  trees: Record<string, MeproCard[]>;
  projects: Project[];
  title: string;
  /** Sem ME.PRO, a página mostra as issues que têm tarefa. */
  tracker: "ME.PRO" | "Jira";
  request?: "MR" | "PR";
  cardUrl: (key: string) => string;
  connected: boolean;
  loading: boolean;
  /** Falha ao ler os meus cards. */
  error: string | null;
  checkedAt: number | null;
  onRefresh: () => void;
  onConnect: () => void;
  railOnly: boolean;
  readNotice?: ReactNode;
  /** Começa na visão por PDD e história. */
  byTree?: boolean;
  /** Lê a descrição e os comentários de um card. Só no clique. */
  read: (key: string, jira: boolean) => Promise<CardDetails>;
  publish: (key: string, text: string) => Promise<void>;
};

type Filter = CardGroup | "all" | "late";
type Reading = { details: CardDetails; reading: boolean; error: string | null };
const clock = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// O texto não publicado de cada card sobrevive a trocar de página.
const drafts = new Map<string, string>();

/**
 * Cards no ME.PRO: os meus e os das tarefas abertas, por situação ou por PDD e
 * história. O card abre ao lado da lista. Mudar o status e comentar passam
 * pelas mesmas ações do resto do app.
 */
export function Cards(p: CardsProps) {
  const [tab, setTab] = useState<Filter>("all");
  const [tree, setTree] = useState(!!p.byTree);
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [read, setRead] = useState<Record<string, Reading>>({});
  const [, redraw] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const mepro = p.tracker === "ME.PRO";
  const projectOf = (r: CardRow) => (r.session?.kind === "maestro" ? undefined : p.projects.find((x) => x.id === r.session?.projectId));
  const titleOf = (r: CardRow) => {
    const s = r.session?.kind === "maestro" ? null : r.session;
    const card = r.card?.titulo ?? undefined;
    return displayTitle(s && !(card && s.title === s.branch) ? s.title : card ?? r.key, r.key, projectOf(r)?.name, card);
  };
  const whereIs = (r: CardRow) => {
    const own = r.session && whereOf(r.session, p.cards, p.trees);
    if (own) return own;
    const work = Object.entries(p.trees).find(([, list]) => list.some((c) => c.key === r.key));
    const story = work?.[1].find((c) => c.key === r.card?.paiKey);
    return work && work[0] !== r.key ? { work: { key: work[0], kind: "pdd" as const }, workTitle: p.cards[work[0]]?.titulo ?? null, story: story ? { key: story.key, title: story.titulo } : null } : null;
  };
  const contextOf = (r: CardRow, path: boolean) => {
    const w = path ? whereIs(r) : null;
    const place = w && [w.work.kind === "bug" ? `Bug ${w.workTitle ?? w.work.key}` : w.workTitle ?? w.work.key, w.story && w.story.key !== r.key ? w.story.title ?? w.story.key : null].filter(Boolean).join(" › ");
    return [r.card?.tipo && r.card.tipo !== "Tarefa" ? r.card.tipo : null, projectOf(r)?.name, place || null].filter(Boolean).join(" · ");
  };
  const found = (r: CardRow) => !query.trim() || matchesSearch({ title: [r.key, titleOf(r), r.card?.status, contextOf(r, true)].join(" ") } as Session, projectOf(r), query);
  const late = p.rows.filter((r) => r.late);
  const groupName = (id: Filter, name: string) => (id === "done" && !mepro ? "Concluídas" : name);
  const count = (id: CardGroup) => p.rows.filter((r) => r.group === id).length;
  const tabs: [Filter, string, number][] = [...CARD_GROUPS.map(([id, name]): [Filter, string, number] => [id, CARD_TAB[id] ?? name, count(id)]), ["late", "Atrasados", late.length]];
  const offered = tabs.filter(([, , n]) => n > 0);
  const cur = offered.some(([id]) => id === tab) ? tab : "all";
  const shown = (cur === "late" ? late : p.rows.filter((r) => cur === "all" || r.group === cur)).filter(found);
  const narrowed = cur !== "all" || !!query.trim();
  const nested = mepro && tree;
  const works = nested ? cardTree(shown, p.sessions, p.cards, p.trees, narrowed) : null;

  // Um PDD ou Bug aberto pelo cabeçalho do grupo pode não ser um card meu.
  const outside = (key: string): CardRow => {
    const card = p.cards[key] ?? Object.values(p.trees).flat().find((c) => c.key === key) ?? null;
    return { key, card, session: p.sessions.find((s) => s.kind === "maestro" && s.work?.key === key) ?? null, group: card?.statusCategoria === "done" ? "done" : card?.statusCategoria === "todo" ? "ready" : "dev", back: null, late: null, movable: false, here: null, cr: null };
  };
  const row = selected ? p.rows.find((r) => r.key === selected) ?? outside(selected) : null;
  const reader = useRef(p.read);
  reader.current = p.read;
  const load = useCallback((key: string, jira: boolean) => {
    setRead((all) => ({ ...all, [key]: { details: all[key]?.details ?? {}, reading: true, error: null } }));
    void reader.current(key, jira).then(
      (details) => setRead((all) => ({ ...all, [key]: { details: { ...all[key]?.details, ...details }, reading: false, error: details.error ?? null } })),
      (error) => setRead((all) => ({ ...all, [key]: { details: all[key]?.details ?? {}, reading: false, error: error instanceof Error ? error.message : String(error) } })),
    );
  }, []);
  const select = (key: string) => {
    if (selected === key) return setSelected(null);
    setSelected(key);
    if (!read[key]?.reading) load(key, p.rows.find((r) => r.key === key)?.session?.card?.tracker === "jira");
  };
  const close = useCallback(() => {
    setSelected((key) => {
      if (key) requestAnimationFrame(() => page.current?.querySelector<HTMLElement>(`[data-card="${key}"]`)?.focus());
      return null;
    });
  }, []);

  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.querySelector(".popover, dialog[open]")) return;
      const field = (e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]");
      if (e.key === "/" && !field) {
        e.preventDefault();
        search.current?.focus();
      }
      // Esc fecha primeiro o card; só depois a página.
      if (e.key === "Escape" && selected && !field?.matches("input")) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.hidden, selected, close]);
  /** Setas andam entre as linhas; Enter abre o card. */
  const onArrows = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const from = (e.target as HTMLElement).closest(".card-row, .card-node")?.querySelector("[data-card]");
    if (!step || !from || e.defaultPrevented) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")];
    const to = all[all.indexOf(from as HTMLElement) + step];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  const actions: CardActions = {
    onOpen: p.onOpen, onAgent: p.onAgent, onStart: p.onStart, onMove: p.onMove, onStatus: p.onStatus, onParent: p.onParent, onMaestro: p.onMaestro, onEvidence: p.onEvidence, readStatuses: p.readStatuses,
  };
  const urlOf = (r: CardRow) => r.session?.card?.key === r.key ? r.session.card.url : p.cardUrl(r.key);
  const lead = shown.find((r) => r.session && r.back)?.key;
  const line = (r: CardRow, path = true) => (
    <CardLine key={r.key} {...actions} row={r} title={titleOf(r)} project={projectOf(r)} context={contextOf(r, path)} selected={selected === r.key} url={urlOf(r)} lead={r.key === lead} onSelect={() => select(r.key)} />
  );

  /** Cabeçalho de um PDD, Bug ou história: o que é, como estão as tarefas e o status dele. */
  const node = (kind: "pdd" | "bug" | "story", n: WorkCards | StoryCards, key: string, rows: CardRow[], extra?: ReactNode) => {
    const Icon = kind === "pdd" ? PddIcon : kind === "bug" ? BugIcon : StoryIcon;
    const name = { pdd: "PDD", bug: "Bug", story: "História" }[kind];
    const isOpen = narrowed || !closed.has(key);
    const behind = lateParent(n.card, n.children);
    const label = n.title ?? key;
    return (
      <div className="card-node" data-kind={kind}>
        <span className="card-node-name">
          <button type="button" className="icon-btn" aria-expanded={isOpen} disabled={narrowed} aria-label={`${isOpen ? "Recolher" : "Abrir"} ${name} ${label}`} onClick={() => setClosed((all) => { const next = new Set(all); if (!next.delete(key)) next.add(key); return next; })}><ChevronIcon open={isOpen} /></button>
          <span className="card-node-kind"><Icon /> {name}</span>
          <span className="mono mr-ref">{key}</span>
          <button type="button" className="card-node-title" data-card={key} aria-expanded={selected === key} title={label} onClick={() => select(key)}>{label}</button>
        </span>
        <span className="card-stage">{n.card?.status && <StatusMenu card={n.card} read={p.readStatuses} />}</span>
        <span className="card-here">{rows.length > 0 && <span className="card-dots" role="img" aria-label={plural(rows.length, "card", "cards")}>{rows.map((r) => <i key={r.key} data-group={r.group} title={`${r.key} · ${r.card?.status ?? ""}`} />)}</span>}</span>
        <span className="mr-end">
          {extra}
          {behind && <button type="button" className="btn btn-ghost btn-small" data-tip={`Todas as tarefas já chegaram a ${behind.to}`} onClick={() => p.onParent(key, behind.child, behind.to)}>Mover card</button>}
          <button type="button" className="icon-btn" aria-label={`Abrir ${key} no ME.PRO`} data-tip="Abrir no ME.PRO" onClick={() => void openUrl(p.cardUrl(key))}><LinkIcon /></button>
        </span>
      </div>
    );
  };
  const openIn = (key: string) => narrowed || !closed.has(key);
  const list = works ? (
    <>
      {works.works.map((w) => (
        <section key={w.work.key} aria-label={w.title ?? w.work.key}>
          {node(w.work.kind, w, w.work.key, [...w.direct, ...w.stories.flatMap((s) => s.rows)])}
          {openIn(w.work.key) && <>
            {w.direct.map((r) => line(r, false))}
            {w.stories.map((s) => {
              // A história sem tarefa própria é o cabeçalho; a linha só repetiria.
              const free = s.rows.find((r) => r.key === s.key && !r.session);
              const rows = s.rows.filter((r) => r !== free);
              return (
              <div key={s.key} role="group" aria-label={s.title ?? s.key} className="card-story">
                {node("story", s, s.key, rows, free && free.group === "ready" && !s.children.length ? <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(s.key)}>Começar</button> : s.left > 0 && <button type="button" className="btn btn-ghost btn-small" data-tip="Abre o maestro do PDD com esta história" onClick={() => p.onMaestro(w.work.key, s.key)}>Abrir {plural(s.left, "tarefa", "tarefas")}</button>)}
                {openIn(s.key) && rows.map((r) => line(r, false))}
              </div>
              );
            })}
          </>}
        </section>
      ))}
      {([["Tarefas sem PDD ou Bug", works.loose], ["Sem tarefa aqui", works.free]] as const).map(([name, rows]) => rows.length > 0 && (
        <section key={name} aria-label={name}><header className="mr-group"><h2>{name} <span>{rows.length}</span></h2></header>{rows.map((r) => line(r))}</section>
      ))}
    </>
  ) : CARD_GROUPS.map(([id, name]) => {
    const rows = shown.filter((r) => r.group === id);
    return rows.length > 0 && <section key={id} aria-label={groupName(id, name)}><header className="mr-group"><h2>{groupName(id, name)} <span>{rows.length}</span></h2></header>{rows.map((r) => line(r))}</section>;
  });
  const empty = works ? !works.works.length && !works.loose.length && !works.free.length : !shown.length;
  const things = mepro ? "card" : "issue";
  const where = row && whereIs(row);

  return (
    <div className="list-page cards-page" ref={page} style={p.hidden ? { display: "none" } : undefined}>
      <PageHeader mark={mepro ? <MeMark size={20} /> : <CardNavIcon />} title={p.title} railOnly={p.railOnly}>
        {mepro && (
          <div className="segmented segmented-sm" role="group" aria-label="Organizar por">
            <button type="button" aria-pressed={!tree} onClick={() => setTree(false)}>Situação</button>
            <button type="button" aria-pressed={tree} onClick={() => setTree(true)}>PDD e história</button>
          </div>
        )}
      </PageHeader>
      {p.readNotice}
      <div className="list-tools">
        <div role="group" aria-label={mepro ? "Filtrar os cards" : "Filtrar as issues"}>
          {([["all", mepro ? "Todos" : "Todas", p.rows.length], ...offered] as [Filter, string, number][]).map(([id, name, n]) => (
            <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={cur === id} onClick={() => setTab(id)}>{groupName(id, name)} <span>{n}</span></button>
          ))}
        </div>
        <span className="spacer" />
        {mepro && p.connected && (
          <button type="button" className="icon-btn" aria-label={p.loading ? "Atualizando" : "Atualizar"} disabled={p.loading} data-spin={p.loading || undefined} onClick={p.onRefresh}
            data-tip={p.loading ? "Atualizando…" : p.checkedAt ? `Atualizar. Última leitura às ${clock(p.checkedAt)}` : "Atualizar"}><RefreshIcon /></button>
        )}
        <label className="board-search" data-filled={!!query || undefined}>
          <SearchIcon />
          <input ref={search} type="search" value={query} placeholder="Filtrar" aria-label={`Filtrar ${things}s por título, chave, status, projeto ou PDD`}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              if (query) setQuery("");
              else e.currentTarget.blur();
            }} />
          <kbd aria-hidden="true">/</kbd>
        </label>
      </div>
      {p.error && <p className="list-note" role="status">{p.error} Os cards sem tarefa aqui podem faltar. <button type="button" className="link-btn" disabled={p.loading} onClick={p.onRefresh}>Tentar de novo</button></p>}
      <div className="cards-body" data-plain={!mepro || undefined}>
        <div className="list-scroll" onKeyDown={onArrows}>
          {!empty && <div className="card-row mr-head" aria-hidden="true"><span>{mepro ? "Card" : "Issue"}</span><span>Título</span><span className="card-stage">Status</span><span className="card-here">No Maestro</span><span className="card-cr">{p.request ?? "MR"}</span><span /></div>}
          {!empty && list}
          {!empty && !narrowed && <p className="list-note cards-scope">{mepro ? "Seus cards em aberto atualizados nos últimos 60 dias e os cards das tarefas abertas aqui." : "Entram aqui as issues que têm tarefa aberta no Maestro."}</p>}
          {empty && (
            <div className="empty">
              {query ? <><h1>{mepro ? "Nenhum card" : "Nenhuma issue"} com “{query}”</h1><button type="button" className="btn btn-ghost btn-small" onClick={() => setQuery("")}>Limpar o filtro</button></>
                : mepro && !p.connected ? <><h1>Conecte o ME.PRO</h1><p className="muted">Com a conexão, os seus cards aparecem aqui, com o status e a tarefa de cada um.</p><button type="button" className="btn btn-primary" onClick={p.onConnect}>Abrir Conexões</button></>
                : p.loading ? <h1 role="status">Buscando seus cards…</h1>
                : mepro ? <><h1>Nenhum card aberto</h1><p className="muted">Aparecem aqui os seus cards atualizados nos últimos 60 dias e os das tarefas abertas.</p></>
                : <><h1>Nenhuma issue nas tarefas abertas</h1><p className="muted">Quando uma tarefa nascer de uma issue do Jira, ela aparece aqui.</p></>}
            </div>
          )}
        </div>
        {row && (
          <CardPane key={row.key} {...actions} row={row} title={titleOf(row)} project={projectOf(row)} tracker={p.tracker} request={p.request ?? "MR"} url={urlOf(row)}
            where={where && <><span>{where.work.kind === "bug" ? <BugIcon /> : <PddIcon />} {where.workTitle ?? where.work.key}</span>{where.story && where.story.key !== row.key && <span><StoryIcon /> {where.story.title ?? where.story.key}</span>}</>}
            details={read[row.key]?.details ?? {}} reading={read[row.key]?.reading ?? false} error={read[row.key]?.error ?? null}
            draft={drafts.get(row.key) ?? ""} onDraft={(text) => { if (text) drafts.set(row.key, text); else drafts.delete(row.key); redraw((n) => n + 1); }}
            onRetry={() => load(row.key, row.session?.card?.tracker === "jira")} onClose={close}
            publish={async (key, text) => { await p.publish(key, text); load(key, false); }} />
        )}
      </div>
    </div>
  );
}
