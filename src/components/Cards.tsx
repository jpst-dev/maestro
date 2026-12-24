import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { groupOf, lateParents, type CardRow } from "../lib/cardList";
import {
  CARD_SECTIONS, CARD_STAGE, SECTION_HINT, SECTION_TAB, cardLanes, cardOrigin, cardStages, categoryOf, currentSprint, dropStatus, inScope, loadSeen, saveSeen, sectionName, sectionOf, stageOfGroup, unseen,
  type CardLane, type CardNews, type CardOrigin, type CardSection, type CardStage,
} from "../lib/cardBoard";
import type { MeproCard } from "../lib/mepro";
import { moveFocus } from "../lib/moveFocus";
import { cardProject } from "../lib/newTask";
import { displayTitle } from "../lib/projects";
import { matchesSearch } from "../lib/search";
import { useCardDrag } from "../lib/useCardDrag";
import { useNow } from "../lib/useNow";
import { whereOf } from "../lib/work";
import type { Project, Session } from "../types";
import { MeMark } from "./Brand";
import { CardLine } from "./CardLine";
import { CardPane, type CardActions, type CardDetails } from "./CardPane";
import type { CardView } from "./CardParts";
import { CardTile } from "./CardTile";
import { BoardIcon, BugIcon, CardNavIcon, ChevronIcon, CloseIcon, GroupRowsIcon, MoreIcon, PddIcon, RefreshIcon, SearchIcon, StageBackIcon, StageDevIcon, StageDoneIcon, StageQaIcon, StageReviewIcon, StageTodoIcon, StoryIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
import { PickMenu, type PickOption } from "./PickMenu";

export type CardsProps = CardActions & {
  hidden: boolean;
  /** Já separados e em ordem (`cardRows`). */
  rows: CardRow[];
  sessions: Session[];
  cards: Record<string, MeproCard>;
  trees: Record<string, MeproCard[]>;
  /** PDDs, histórias e Bugs acima dos meus cards. */
  parents: Record<string, MeproCard>;
  /** O último comentário de cada card meu. */
  news: Record<string, CardNews>;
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
  /** O Bug ou a história, quando todas as tarefas já avançaram. */
  onParent: (parent: string, child: string, status: string) => void;
  railOnly: boolean;
  readNotice?: ReactNode;
  /** Lê a descrição e os comentários de um card. Só no clique. */
  read: (key: string, jira: boolean) => Promise<CardDetails>;
  publish: (key: string, text: string) => Promise<void>;
  /** Card que outra página pediu para abrir; atendido, `onAsked` limpa o pedido. */
  asked?: string | null;
  onAsked?: () => void;
};

type Filter = CardSection | "all" | "late" | "bugs";
type Reading = { details: CardDetails; reading: boolean; error: string | null };
type Toast = { text: string; undo?: { key: string; to: string } };
const GROUPS: PickOption[] = [{ id: "stage", label: "Etapa" }, { id: "work", label: "PDD e Bug" }];
const SCOPES: PickOption[] = [{ id: "sprint", label: "Sprint atual" }, { id: "all", label: "Todos os meus" }];
const SECTION_ICON: Record<CardSection, () => ReactNode> = {
  back: StageBackIcon, todo: StageTodoIcon, dev: StageDevIcon, review: StageReviewIcon, qa: StageQaIcon, other: MoreIcon, done: StageDoneIcon,
};
const clock = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const keep = (key: string, value: string) => localStorage.setItem(key, value);
function loadClosed(): ReadonlySet<string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem("cardsClosed") ?? "[]");
    return new Set(Array.isArray(all) ? all.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
// O texto não publicado de cada card sobrevive a trocar de página.
const drafts = new Map<string, string>();

/**
 * Cards no ME.PRO: os meus e os das tarefas abertas, em lista ou em quadro, na
 * etapa em que o ME.PRO diz que estão, com o próximo passo de cada um. O card
 * abre ao lado.
 */
export function Cards(p: CardsProps) {
  const now = useNow();
  const mepro = p.tracker === "ME.PRO";
  const [layout, setLayout] = useState(() => (localStorage.getItem("cardsLayout") === "board" ? "board" : "list"));
  const [group, setGroup] = useState(() => (localStorage.getItem("cardsGroup") === "work" ? "work" : "stage"));
  const [scope, setScope] = useState(() => (localStorage.getItem("cardsScope") === "all" ? "all" : "sprint"));
  const [tab, setTab] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(loadClosed);
  const [selected, setSelected] = useState<string | null>(null);
  const [read, setRead] = useState<Record<string, Reading>>({});
  const [seen, setSeen] = useState(loadSeen);
  // Para onde cada card está indo, até o ME.PRO confirmar.
  const [moving, setMoving] = useState<Record<string, CardStage>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [, redraw] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);

  const known = useMemo(() => {
    const tree = new Map(Object.values(p.trees).flat().map((c) => [c.key, c]));
    const own = new Map(p.rows.flatMap((r) => (r.card ? [[r.key, r.card] as const] : [])));
    return (key: string) => p.cards[key] ?? own.get(key) ?? tree.get(key) ?? p.parents[key] ?? null;
  }, [p.cards, p.trees, p.parents, p.rows]);
  const projectOf = (r: CardRow) => {
    if (r.session?.kind === "maestro") return undefined;
    const id = r.session?.projectId ?? cardProject(r.card?.titulo ?? null, p.projects);
    return p.projects.find((x) => x.id === id);
  };
  const titleOf = (r: CardRow) => {
    const s = r.session?.kind === "maestro" ? null : r.session;
    const card = r.card?.titulo ?? undefined;
    return displayTitle(s && !(card && s.title === s.branch) ? s.title : card ?? r.key, r.key, projectOf(r)?.name, card);
  };
  const originOf = (r: CardRow): CardOrigin | null => {
    const own = r.card && cardOrigin(r.card, known);
    if (own) return own;
    // Enquanto os pais não chegam, vale o PDD ou Bug em que a tarefa foi aberta.
    const w = r.session && whereOf(r.session, p.cards, p.trees);
    return w ? { work: w.work, title: w.workTitle, story: w.story && w.story.key !== r.key ? w.story : null } : null;
  };
  const me = p.rows.find((r) => r.card?.updatedAt)?.card?.responsavelNome ?? p.rows.find((r) => !r.session && r.card)?.card?.responsavelNome ?? null;
  const viewOf = (r: CardRow): CardView => ({
    row: r, title: titleOf(r), project: projectOf(r), origin: originOf(r), busy: r.key in moving,
    news: unseen(p.news[r.key], me, seen, now) ? p.news[r.key] : undefined, comments: p.news[r.key]?.comments, files: p.news[r.key]?.files,
  });

  const sprint = mepro ? currentSprint(p.rows) : null;
  const scoped = (id: string) => p.rows.filter((r) => inScope(r, id === "sprint" ? sprint : null, now));
  const scopeNow = sprint ? scope : "all";
  const isBug = (v: CardView) => v.row.card?.tipo === "Bug" || v.origin?.work.kind === "bug";
  const inView = scoped(scopeNow).map(viewOf);
  const fits = (v: CardView, id: Filter) => id === "all" || (id === "late" ? !!v.row.late : id === "bugs" ? isBug(v) : sectionOf(v.row.group) === id);
  // Só o filtro que tem card; o escolhido que esvaziou volta para todos.
  const tabs = ([...CARD_SECTIONS.map((id) => [id, SECTION_TAB[id] ?? sectionName(id)]), ["late", "Atrasados"], ...(mepro ? [["bugs", "Bugs"]] : [])] as [Filter, string][])
    .map(([id, name]) => ({ id, name, n: inView.filter((v) => fits(v, id)).length })).filter((t) => t.n > 0);
  const cur = tabs.some((t) => t.id === tab) ? tab : "all";
  const views = inView.filter((v) => {
    const from = [v.origin?.title, v.origin?.story?.title, v.origin?.work.key];
    return fits(v, cur)
      && (!query.trim() || matchesSearch({ title: [v.row.key, v.title, v.row.card?.status, ...from].join(" ") } as Session, v.project, query));
  });
  const byKey = new Map(views.map((v) => [v.row.key, v]));
  const rows = views.map((v) => v.row);
  const narrowed = cur !== "all" || !!query.trim();
  const inLane = mepro && group === "work";
  const placeOf = (r: CardRow) => moving[r.key] ?? stageOfGroup(r.group);
  const stages: CardStage[] = mepro ? cardStages(rows) : ["dev", "review", "done"];
  const lanes: (CardLane | null)[] = inLane ? cardLanes(rows, (r) => byKey.get(r.key)!.origin) : [null];

  // Um PDD ou Bug aberto pela faixa pode não ser um card meu.
  const outside = (key: string): CardRow => {
    const card = known(key);
    return { key, card, session: p.sessions.find((s) => s.kind === "maestro" && s.work?.key === key) ?? null, group: groupOf(card, null, null), back: null, late: null, movable: false, here: null, cr: null };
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
    setSeen((s) => saveSeen(s, key));
    if (!read[key]?.reading) load(key, p.rows.find((r) => r.key === key)?.session?.card?.tracker === "jira");
  };
  useEffect(() => {
    if (!p.asked) return;
    if (selected !== p.asked) select(p.asked);
    p.onAsked?.();
  }, [p.asked]);
  const close = useCallback(() => {
    setSelected((key) => {
      if (key) requestAnimationFrame(() => page.current?.querySelector<HTMLElement>(`[data-card="${key}"]`)?.focus());
      return null;
    });
  }, []);

  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if ("cardDrag" in document.body.dataset || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.querySelector(".popover, dialog[open]")) return;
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
  // O card aberto tira largura do quadro: a coluna dele continua à vista.
  useEffect(() => {
    if (selected) page.current?.querySelector(`article [data-card="${selected}"]`)?.closest("article")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /** Pede a mudança e só mostra como feita quando o ME.PRO confirma. */
  const send = async (key: string, find: () => Promise<string | null>, stage: CardStage, undo?: boolean) => {
    const card = p.rows.find((r) => r.key === key)?.card;
    if (!card || key in moving) return;
    setToast(null);
    setMoving((all) => ({ ...all, [key]: stage }));
    const to = await find();
    const done = !!to && await p.onStatus(key, to);
    setMoving(({ [key]: _, ...rest }) => rest);
    if (done) setToast({ text: undo ? `${key} voltou para ${to}` : `${key} foi para ${to}`, undo: undo || !card.status ? undefined : { key, to: card.status } });
  };
  const setStatus = (key: string, to: string, undo?: boolean) => {
    const card = p.rows.find((r) => r.key === key)?.card;
    if (card) void send(key, async () => to, stageOfGroup(groupOf({ ...card, status: to, statusCategoria: categoryOf(to) }, null, null)), undo);
  };
  const grab = useCardDrag((key, stage) => {
    const r = p.rows.find((x) => x.key === key);
    // O que voltou do QA já está em desenvolvimento, mas ainda precisa sair de Return QA.
    if (!r?.card || (placeOf(r) === stage && !(r.back === "qa" && stage === "dev"))) return;
    const card = r.card;
    void send(key, async () => {
      const targets = await p.readStatuses(card);
      const to = targets && dropStatus(card, stage, targets);
      if (!to) setToast({ text: targets ? `O ME.PRO não deixa levar o ${key} para “${CARD_STAGE[stage]}” agora.` : `Não deu para ler os status do ${key} agora. Ele ficou onde estava.` });
      return to;
    }, stage);
  });

  const things = mepro ? "card" : "issue";
  const some = (n: number) => (n ? `${n} ${things}${n === 1 ? "" : "s"}` : mepro ? "nenhum card" : "nenhuma issue");
  const canMove = (r: CardRow) => mepro && r.movable && !(r.key in moving);
  const actions: CardActions = {
    onOpen: p.onOpen, onAgent: p.onAgent, onStart: p.onStart, onMove: p.onMove, onStatus: async (key, to) => { setStatus(key, to); return true; }, onEvidence: p.onEvidence, readStatuses: p.readStatuses,
  };
  const urlOf = (r: CardRow) => r.session?.card?.key === r.key ? r.session.card.url : p.cardUrl(r.key);
  const lead = rows.find((r) => r.session && r.back)?.key;
  const steps = { onOpen: p.onOpen, onAgent: p.onAgent, onMove: p.onMove, onStart: p.onStart };
  const line = (r: CardRow) => (
    <CardLine key={r.key} {...steps} view={byKey.get(r.key)!} inLane={inLane} selected={selected === r.key} now={now} url={urlOf(r)} lead={r.key === lead} onSelect={() => select(r.key)}
      readStatuses={p.readStatuses} onStatus={canMove(r) ? (to) => setStatus(r.key, to) : undefined} />
  );
  const columns = (list: CardRow[]) => (
    <div className="task-columns card-columns">
      {stages.map((stage) => {
        const here = list.filter((r) => placeOf(r) === stage);
        return (
          <section key={stage} className="task-column card-column" data-stage={stage} data-drop={stage !== "other" || undefined} aria-label={`${CARD_STAGE[stage]}, ${some(here.length)}`}>
            {here.map((r) => <CardTile key={r.key} {...steps} view={byKey.get(r.key)!} inLane={inLane} selected={selected === r.key} now={now} lead={r.key === lead} onSelect={() => select(r.key)} onGrab={canMove(r) ? (e) => grab(e, r.key) : undefined} />)}
          </section>
        );
      })}
    </div>
  );
  // Com filtro ou busca, tudo o que foi achado fica à mostra.
  const isOpen = (id: string) => narrowed || !closed.has(id);
  const fold = (id: string, name: string) => (
    <button type="button" className="icon-btn" aria-expanded={isOpen(id)} disabled={narrowed} aria-label={`${isOpen(id) ? "Recolher" : "Mostrar"} ${name}`} onClick={() => {
      const next = new Set(closed);
      if (!next.delete(id)) next.add(id);
      setClosed(next);
      keep("cardsClosed", JSON.stringify([...next]));
    }}><ChevronIcon open={isOpen(id)} /></button>
  );
  /** O PDD ou o Bug: o que é, quanto já está pronto e se ficou para trás das tarefas. */
  const laneHead = (l: CardLane) => {
    const id = l.work?.key ?? "";
    const late = l.work ? lateParents(id, p.cards, p.trees[id] ?? []) : [];
    return (
      <header className="card-lane">
        {fold(id, l.title)}
        {l.work && <span className="card-lane-type">{l.work.kind === "bug" ? <BugIcon /> : <PddIcon />}{l.work.kind === "bug" ? "Bug" : "PDD"}</span>}
        <h2>{l.work ? <button type="button" title={l.title} aria-expanded={selected === id} onClick={() => select(id)}>{l.title}</button> : l.title}</h2>
        {l.work && <span className="mono card-key">{id}</span>}
        <span className="card-lane-count">{l.done} de {l.rows.length} prontos</span>
        {late.map((x) => <button key={x.key} type="button" className="btn btn-ghost btn-small" data-tip={`As tarefas de ${x.title ?? x.key} já chegaram a ${x.to}`} onClick={() => p.onParent(x.key, x.child, x.to)}>Mover {x.key}</button>)}
      </header>
    );
  };
  const has = (s: CardStage) => rows.some((r) => placeOf(r) === s);
  const wide = stages.filter(has).length;
  // Etapa sem card vira uma tira, como em Tarefas; soltar um card nela continua valendo.
  const board = (
    <div className="card-board" style={{ "--cols": stages.map((s) => (has(s) ? "minmax(234px, 1fr)" : "96px")).join(" "), minWidth: wide * 234 + (stages.length - wide) * 96 + 24 } as CSSProperties}>
      <div className="task-columns task-heads" aria-hidden="true">
        {stages.map((s) => { const Icon = SECTION_ICON[s]; return <span key={s} data-stage={s} data-empty={!has(s) || undefined} data-tip={SECTION_HINT[s]}>{has(s) && <span className="stage-icon"><Icon /></span>}{CARD_STAGE[s]} <span>{rows.filter((r) => placeOf(r) === s).length}</span></span>; })}
      </div>
      {lanes.map((l) => l ? <section key={l.work?.key ?? ""} className="card-lane-body" aria-label={l.title}>{laneHead(l)}{isOpen(l.work?.key ?? "") && columns(l.rows)}</section> : <div key="all" className="card-lane-body">{columns(rows)}</div>)}
    </div>
  );
  const list = (
    <div className="card-list" data-plain={!mepro || undefined}>
      <div className="card-row mr-head" aria-hidden="true"><span>{mepro ? "Card" : "Issue"}</span><span>Título</span><span className="card-track">Última mudança</span><span className="card-stage">Status no ME.PRO</span><span className="card-here">Tarefa no Maestro e {p.request ?? "MR"}</span><span /></div>
      {inLane ? lanes.map((l) => l && <section key={l.work?.key ?? ""} aria-label={l.title}>{laneHead(l)}{isOpen(l.work?.key ?? "") && l.rows.map(line)}</section>)
        : CARD_SECTIONS.map((id) => {
          const here = rows.filter((r) => (moving[r.key] ?? sectionOf(r.group)) === id);
          const name = sectionName(id), Icon = SECTION_ICON[id];
          return here.length > 0 && (
            <section key={id} aria-label={name}>
              <header className="mr-group" data-stage={id}>
                {fold(`stage:${id}`, name)}
                <span className="stage-icon"><Icon /></span>
                <h2>{name} <span>{here.length}</span></h2>
                {mepro && <span className="card-hint">{SECTION_HINT[id]}</span>}
              </header>
              {isOpen(`stage:${id}`) && here.map(line)}
            </section>
          );
        })}
    </div>
  );
  const empty = !rows.length;
  const where = row && originOf(row);
  const note = !mepro ? "Entram aqui as issues que têm tarefa aberta no Maestro."
    : scopeNow === "sprint" ? `Cards de ${sprint}, mais os que voltaram do QA.`
    : "Seus cards atualizados nos últimos 60 dias, com os concluídos das duas últimas semanas, e os cards das tarefas abertas aqui.";

  return (
    <div className="list-page cards-page" ref={page} style={p.hidden ? { display: "none" } : undefined}>
      <PageHeader mark={mepro ? <MeMark size={20} /> : <CardNavIcon />} title={p.title} railOnly={p.railOnly}>
        <div className="segmented segmented-sm" role="group" aria-label="Visualização">
          {([["board", "Quadro", <BoardIcon key="i" />], ["list", "Lista", <GroupRowsIcon key="i" />]] as const).map(([id, name, icon]) => (
            <button key={id} type="button" aria-pressed={layout === id} onClick={() => { setLayout(id); keep("cardsLayout", id); }}>{icon}{name}</button>
          ))}
        </div>
        {mepro && (
          <PickMenu label="Agrupar por" options={GROUPS} value={group} onPick={(id) => { setGroup(id); keep("cardsGroup", id); }}>
            <span className="pick-label">Agrupar por</span>{GROUPS.find((g) => g.id === group)!.label}
          </PickMenu>
        )}
        {sprint && (
          <PickMenu label="Quais cards" options={SCOPES} value={scope} tip={scope === "sprint" ? sprint : undefined} onPick={(id) => { setScope(id); keep("cardsScope", id); }}>
            {SCOPES.find((x) => x.id === scope)!.label}
          </PickMenu>
        )}
      </PageHeader>
      {p.readNotice}
      <div className="list-tools">
        <div role="group" aria-label={mepro ? "Filtrar os cards" : "Filtrar as issues"}>
          {[{ id: "all" as Filter, name: mepro ? "Todos" : "Todas", n: inView.length }, ...tabs].map((t) => (
            <button key={t.id} type="button" className="btn btn-quiet btn-small" aria-pressed={cur === t.id} data-tip={t.id === "late" ? "O MR já andou, mas o card não" : undefined} onClick={() => setTab(t.id)}>{t.name} <span>{t.n}</span></button>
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
      <div className="cards-body">
        <div className="list-scroll" onKeyDown={(e) => moveFocus(e, "[data-card]")}>
          {!empty && (layout === "list" ? list : board)}
          {!empty && !narrowed && <p className="list-note cards-scope">{note}</p>}
          {empty && (
            <div className="empty">
              {narrowed && p.rows.length ? <><h1>{mepro ? "Nenhum card" : "Nenhuma issue"} com {query.trim() ? `“${query.trim()}”` : "esses filtros"}</h1><button type="button" className="btn btn-ghost btn-small" onClick={() => { setQuery(""); setTab("all"); }}>Limpar os filtros</button></>
                : mepro && !p.connected ? <><h1>Conecte o ME.PRO</h1><p className="muted">Com a conexão, os seus cards aparecem aqui, na etapa em que cada um está.</p><button type="button" className="btn btn-primary" onClick={p.onConnect}>Abrir Conexões</button></>
                : p.loading ? <h1 role="status">Buscando seus cards…</h1>
                : mepro ? <><h1>Nenhum card aberto</h1><p className="muted">Aparecem aqui os seus cards atualizados nos últimos 60 dias e os das tarefas abertas.</p></>
                : <><h1>Nenhuma issue nas tarefas abertas</h1><p className="muted">Quando uma tarefa nascer de uma issue do Jira, ela aparece aqui.</p></>}
            </div>
          )}
        </div>
        {row && (
          <CardPane key={row.key} {...actions} row={row} title={titleOf(row)} project={projectOf(row)} tracker={p.tracker} request={p.request ?? "MR"} url={urlOf(row)}
            where={where && <><span>{where.work.kind === "bug" ? <><BugIcon /><b>Bug</b></> : <><PddIcon /><b>PDD</b></>} {where.title ?? where.work.key}</span>{where.story && where.story.key !== row.key && <span><StoryIcon /><b>História</b> {where.story.title ?? where.story.key}</span>}</>}
            details={read[row.key]?.details ?? {}} reading={read[row.key]?.reading ?? false} error={read[row.key]?.error ?? null}
            draft={drafts.get(row.key) ?? ""} onDraft={(text) => { if (text) drafts.set(row.key, text); else drafts.delete(row.key); redraw((n) => n + 1); }}
            onRetry={() => load(row.key, row.session?.card?.tracker === "jira")} onClose={close}
            publish={async (key, text) => { await p.publish(key, text); load(key, false); }} />
        )}
      </div>
      {toast && (
        <div className="card-toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button type="button" className="btn btn-small" onClick={() => setStatus(toast.undo!.key, toast.undo!.to, true)}>Desfazer</button>}
          <button type="button" className="icon-btn" aria-label="Fechar aviso" onClick={() => setToast(null)}><CloseIcon /></button>
        </div>
      )}
    </div>
  );
}
