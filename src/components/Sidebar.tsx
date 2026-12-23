import { useEffect, useRef, useState, type CSSProperties } from "react";
import { isCodex } from "../lib/codex";
import type { Project, Session } from "../types";
import { aggregateLook, LOOK_LABEL, lookOf, needsYou, statusLabel } from "../lib/attention";
import type { ReviewItem } from "../lib/reviewInbox";
import { DecisionList } from "./DecisionList";
import type { DecisionRow } from "../lib/decisionQueue";
import { matchesSearch } from "../lib/search";
import { glanceOf, hideRepeatedNow, railLabel } from "../lib/glance";
import { useNow } from "../lib/useNow";
import { groupByWork, looseByProject, storyState, type WorkGroup } from "../lib/work";
import { MAESTRO_PROJECT } from "../lib/maestro";
import { displayTitle } from "../lib/projects";
import type { MeproCard } from "../lib/mepro";
import { isMac, shortcutLabel } from "../lib/shortcuts";
import { EDITION } from "../lib/edition";
import { ActionMenu, ContextMenu, type MenuItem } from "./ActionMenu";
import { AttentionIcon, AutomationIcon, BoardIcon, ChevronIcon, CloseIcon, EditIcon, FolderIcon, NewTaskIcon, PlusIcon, SearchIcon, SidebarIcon } from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";
import { LOGO } from "../lib/logo";

export type Filter = "all" | "attention";


type Props = {
  readNotice?: React.ReactNode;
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  filter: Filter;
  query: string;
  onQuery: (query: string) => void;
  decisions: DecisionRow[];
  proposals?: import("../lib/routineSchedule").Proposal[];
  reviews?: ReviewItem[];
  activeReview?: string | null;
  onReview?: (id: string) => void;
  pending: number;
  onDecision: (id: string, key: string) => void;
  /** Último fato do histórico de uma sessão, para a fila. */
  lastFact: (id: string) => { text: string; at: number } | undefined;
  onFilter: (f: Filter) => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  /** Opções da sessão (as mesmas do "…" do cabeçalho). */
  menuFor: (s: Session) => MenuItem[];
  onNewTask: () => void;
  /** Nova tarefa já com o projeto escolhido. */
  onNewTaskIn: (projectId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onRevealProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  /** Quadro aberto no centro. */
  automationsOpen: boolean;
  onAutomations: () => void;
  boardOpen: boolean;
  onBoard: () => void;
  onToggle: () => void;
  /** Muda a cada atalho de busca: foca o campo. */
  searchSignal: number;
  /** Recolhida: só um trilho com a sigla e o estado de cada sessão. */
  railOnly?: boolean;
  width?: number;
  /** Cards do ME.PRO (título do PDD e das histórias). */
  cards: Record<string, MeproCard>;
  /** Filhos e netos de cada PDD no ME.PRO (histórias "a abrir" e progresso). */
  trees: Record<string, MeproCard[]>;
  onOpenMaestro: (key: string) => void;
  /** Motivo do MR que pede você ("2 comentários a resolver no MR !418"), por sessão. */
  mrNotes?: Record<string, string>;
};

/** Segunda linha do maestro: quantas abas ele coordena (ou o que está fazendo, se trabalha). */
function maestroSub(g: WorkGroup): string | undefined {
  const n = g.direct.length + g.stories.reduce((t, h) => t + h.sessions.length, 0);
  if (g.maestro && ["working", "input", "error"].includes(lookOf(g.maestro))) return undefined;
  return n === 0 ? "Nenhuma aba aberta ainda" : n === 1 ? "Coordenando 1 aba" : `Coordenando ${n} abas`;
}

const sessionsOf = (g: WorkGroup) => [...(g.maestro ? [g.maestro] : []), ...g.direct, ...g.stories.flatMap((h) => h.sessions)];

/** Grupos recolhidos: `w:CHAVE` (PDD/Bug), `h:CHAVE` (história) e `projects` (fica salvo entre aberturas do app). */
function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem("collapsedProjects") ?? "[]"));
  } catch {
    return new Set();
  }
}

/** Topo da barra: botão de recolher (e espaço para os botões do macOS). */
function SidebarTop({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div className="sidebar-top" data-tauri-drag-region data-mac={isMac || undefined}>
      <button
        type="button"
        className="icon-btn"
        aria-label={open ? "Recolher a barra lateral" : "Mostrar a barra lateral"}
        data-tip={`${open ? "Recolher" : "Mostrar"} a barra lateral (${shortcutLabel("L")})`}
        data-tip-side={open ? "below-start" : "right"}
        onClick={onToggle}
      >
        <SidebarIcon open={open} />
      </button>
    </div>
  );
}

export function Sidebar(p: Props) {
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem("collapsedProjects", JSON.stringify([...next]));
      return next;
    });
  const { query, onQuery: setQuery, pending } = p;
  const now = useNow();
  const [renaming, setRenaming] = useState<string | null>(null);
  const cancelRename = useRef(false);
  const startRename = (id: string) => {
    cancelRename.current = false;
    setRenaming(id);
  };
  const finishRename = (id: string, title: string) => {
    if (!cancelRename.current && title.trim()) p.onRename(id, title.trim());
    setRenaming(null);
  };
  const [menuAt, setMenuAt] = useState<{ id: string; x: number; y: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const firstReviewRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (p.searchSignal) searchRef.current?.focus();
  }, [p.searchSignal]);

  if (p.railOnly) return <SidebarRail {...p} />;

  const searching = query.trim() !== "";
  const projectOf = (s: Session) => (s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId));
  const queue = p.filter === "attention";
  const proposals = p.proposals ?? [];
  const reviews = p.reviews ?? [];
  const visible = queue ? p.decisions.map(row => row.session) : p.sessions.filter(s => matchesSearch(s, projectOf(s), query));
  const compactTimes = !queue && hideRepeatedNow(visible, now);
  const narrowed = p.filter === "attention" || searching;
  const groups = groupByWork(visible, p.cards, p.trees, narrowed);
  // Filtro ou busca sempre mostram as sessões achadas, mesmo em grupo recolhido.
  const folded = (key: string) => collapsed.has(key) && !narrowed;

  /**
   * Linha de uma aba em duas linhas, como no protótipo Regência: o título em cima
   * e, embaixo, o que ela está fazendo. Dentro de um PDD ou Bug a sigla do
   * projeto e a chave do card descem para a segunda linha, para saber de
   * relance que agente é cada aba.
   */
  /** Renomear (só aqui na lateral, onde o nome é editado) + as opções do cabeçalho. */
  const sessionItems = (s: Session): MenuItem[] => [
    ...(s.kind === "maestro" ? [] : [{ icon: <EditIcon />, label: "Renomear", hint: "F2", onClick: () => startRename(s.id) }]),
    ...p.menuFor(s),
  ];

  const row = (s: Session, depth = 0, inWork = false, sub?: string) => {
    const proj = projectOf(s);
    const glance = glanceOf(s, now);
    // Com o Claude parado, o que o MR pede vale mais que o último "Terminou".
    const mrNote = !sub && !["input", "error", "working"].includes(lookOf(s)) ? p.mrNotes?.[s.id] : undefined;
    const g = mrNote ? { ...glance, detail: mrNote, tone: "attention" as const } : glance;
    // "Pronta" não se escreve: o ícone já diz. Só o que foge disso vira texto.
    const detail = sub ?? g.detail ?? (lookOf(s) === "ready" && !s.opening ? "" : statusLabel(s));
    const key = s.kind === "maestro" ? null : s.card?.key ?? null;
    const subMono = inWork && s.kind !== "maestro" && !!proj;
    return s.id === renaming ? (
      <div key={s.id} className="session-row" data-depth={depth || undefined} aria-current="page">
        <StatusIcon look={lookOf(s)} size={12} label={statusLabel(s)} />
        <input
          className="session-title"
          autoFocus
          defaultValue={s.title}
          aria-label="Nome da sessão"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => finishRename(s.id, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              cancelRename.current = true;
              e.currentTarget.blur();
            }
          }}
        />
      </div>
    ) : (
      <div key={s.id} className="session-row-wrap">
        <button
          type="button"
          className="session-row"
          data-depth={depth || undefined}
          data-kind={s.kind === "maestro" ? "maestro" : undefined}
          data-attention={needsYou(s)}
          aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
          data-detail=""
          data-work-row={inWork || undefined}
          title={[s.title, s.card && s.kind !== "maestro" ? s.card.key : null, s.summary, s.branch, proj?.name].filter(Boolean).join("\n")}
          onClick={() => p.onSelect(s.id)}
          onDoubleClick={() => startRename(s.id)}
          onKeyDown={(e) => e.key === "F2" && startRename(s.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuAt({ id: s.id, x: e.clientX, y: e.clientY });
          }}
        >
          <StatusIcon look={lookOf(s)} size={12} label={statusLabel(s)} />
          {s.kind === "maestro" ? (
            <img className="maestro-baton" src={LOGO} alt="" width={16} height={16} />
          ) : (
            !inWork && proj && <Monogram project={proj} size={14} />
          )}
          <span className="session-main">
            <span className="session-line">
              <span className="session-title">{s.kind === "maestro" ? "Maestro do PDD" : displayTitle(s.title, s.card?.key, proj?.name, s.card ? p.cards[s.card.key]?.titulo : null)}</span>
              {g.age && <span className={compactTimes ? "sr-only" : "session-age"} data-tone={g.tone}>{g.age}</span>}
            </span>
            {(subMono || key || detail || isCodex(s)) && (
              <span className="session-sub">
                {subMono && <Monogram project={proj} size={14} />}
                {key && <span className="session-sub-key mono" data-tone={g.tone}>{key}</span>}
                {isCodex(s) && <span className="session-agent">{key ? "· Codex" : "Codex"}</span>}
                {detail && <span className="session-detail" data-tone={g.tone}>{detail}</span>}
              </span>
            )}
          </span>
        </button>
        <span className="session-actions">
          <ActionMenu label="Opções da sessão" tip="Opções da sessão" items={sessionItems(s)} />
        </span>
        {menuAt?.id === s.id && <ContextMenu label="Opções da sessão" items={sessionItems(s)} at={menuAt} onClose={() => setMenuAt(null)} />}
      </div>
    );
  };

  /** Linha de um PDD ou Bug, com o maestro, as abas diretas e as histórias embaixo. */
  const workGroup = (g: WorkGroup) => {
    const key = g.work.key;
    const fold = folded(`w:${key}`);
    const look = fold ? aggregateLook(sessionsOf(g)) : null;
    const name = [key, g.title].filter(Boolean).join(" · ");
    return (
      <section key={key} className="project work-group" data-work={g.work.kind} aria-label={name}>
        <header className="project-header" data-folded={fold || undefined}>
          <button type="button" className="project-toggle" aria-expanded={!fold} title={name} onClick={() => toggle(`w:${key}`)}>
            <span className="work-key mono">{key}</span>
            <span className="project-name">{g.title ?? ""}</span>
            {g.total > 0 && (
              <span className="work-progress" aria-label={`${g.done} de ${g.total} tarefas com o dev concluído`}>
                {g.done}/{g.total}
              </span>
            )}
            <span className="project-chevron">
              <ChevronIcon open={!fold} />
            </span>
          </button>
          {look && <StatusIcon look={look} size={12} label={`${key}: ${LOOK_LABEL[look]}`} />}
        </header>
        {g.work.kind === "pdd" && g.stories.length > 0 && (
          <span className="work-segs" aria-hidden="true">
            {g.stories.map((h) => (
              <i key={h.key} data-state={storyState(h)} />
            ))}
          </span>
        )}
        {!fold && (
          <>
            {g.maestro
              ? row(g.maestro, 0, true, maestroSub(g))
              : g.work.kind === "pdd" &&
                !narrowed && (
                  <button type="button" className="session-row work-open" onClick={() => p.onOpenMaestro(key)} title={`Abrir a aba maestro de ${key}`}>
                    <PlusIcon />
                    <span className="session-title">Abrir maestro</span>
                  </button>
                )}
            {g.direct.map((s) => row(s, 0, true))}
            {g.stories.map((h) => {
              const empty = h.sessions.length === 0;
              const hFold = empty || folded(`h:${h.key}`);
              const hName = [h.key, h.title].filter(Boolean).join(" · ");
              return (
                <div key={h.key} className="story" role="group" aria-label={hName} data-state={storyState(h)}>
                  <button
                    type="button"
                    className="session-row story-toggle"
                    aria-expanded={empty ? undefined : !hFold}
                    disabled={empty}
                    title={empty ? `${hName}\nAinda sem aba aberta` : hName}
                    onClick={() => toggle(`h:${h.key}`)}
                  >
                    <span className="project-chevron">
                      <ChevronIcon open={!hFold} />
                    </span>
                    <span className="session-key mono">{h.key}</span>
                    <span className="session-title">{h.title ?? ""}</span>
                    {empty && <span className="story-pending">a abrir</span>}
                    {hFold && !empty && aggregateLook(h.sessions) && (
                      <StatusIcon look={aggregateLook(h.sessions)!} size={12} label={`${h.key}: ${LOOK_LABEL[aggregateLook(h.sessions)!]}`} />
                    )}
                  </button>
                  {!hFold && h.sessions.map((s) => row(s, 1, true))}
                </div>
              );
            })}
          </>
        )}
      </section>
    );
  };

  // Abas sem PDD nem Bug moram no projeto delas, com as subtarefas embaixo da mãe.
  const looseRows = looseByProject(groups.loose);
  const projectsFolded = folded("projects");
  const projectsLook = projectsFolded ? aggregateLook(groups.loose) : null;
  const shownProjects = p.projects.filter((x) => !narrowed || looseRows.has(x.id));

  return (
    <nav className="sidebar" aria-label="Projetos e sessões" style={p.width ? { width: p.width } : undefined}>
      <SidebarTop open onToggle={p.onToggle} />
      <div className="sidebar-brand">
        <img src={LOGO} alt="" width={20} height={20} />
        <span>{EDITION.name}</span>
      </div>

      <label className="sidebar-search">
        <SearchIcon />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder="Buscar sessão"
          aria-label="Buscar sessão por título, branch, chave ou projeto"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setQuery("");
              e.currentTarget.blur();
            }
            if (e.key === "Enter" && queue && reviews.length && (!visible[0] || p.decisions[0].group === 2)) {
              // O mesmo Enter não pode acionar o botão Fechar quando o diálogo recebe foco.
              e.preventDefault();
              firstReviewRef.current?.focus();
              p.onReview?.(reviews[0].id);
            } else if (e.key === "Enter" && visible[0]) {
              if (queue) p.onDecision(visible[0].id, p.decisions[0].reasons[0].key);
              else p.onSelect(visible[0].id);
              e.currentTarget.blur();
            }
          }}
        />
        {searching && (
          <button type="button" className="icon-btn" aria-label="Limpar a busca" onClick={() => setQuery("")}>
            <CloseIcon />
          </button>
        )}
      </label>

      <div className="sidebar-nav">
        <button type="button" className="nav-row nav-new" onClick={p.onNewTask} disabled={p.projects.length === 0}>
          <NewTaskIcon /> Nova tarefa
        </button>
        <button
          type="button"
          className="nav-row"
          aria-pressed={p.boardOpen}
          data-tip={p.boardOpen ? "Fechar o Quadro e voltar à sessão" : "Todas as sessões por estado: trabalhando, precisa de você, em revisão"}
          data-tip-side="right"
          onClick={p.onBoard}
        >
          <BoardIcon /> Quadro
        </button>
        <button type="button" className="nav-row nav-automations" aria-pressed={p.automationsOpen} onClick={p.onAutomations}>
          <AutomationIcon /> Automações
        </button>
        <button
          type="button"
          className="nav-row nav-attention"
          aria-pressed={p.filter === "attention"}
          data-tip={`Decisões, revisões e resultados novos (${shortcutLabel("E")})`}
          data-tip-side="right"
          onClick={() => p.onFilter(p.filter === "all" ? "attention" : "all")}
        >
          <AttentionIcon /> Precisa de você
          {pending > 0 && <span className="nav-count">{queue && searching ? p.decisions.length + reviews.length + proposals.length + "/" + pending : pending}</span>}
        </button>
      </div>

      <div className="project-list" key={p.filter}>
        {p.readNotice}
        {narrowed && visible.length === 0 && !(queue && (reviews.length || proposals.length)) && (
          <p className="muted small empty-filter">{searching ? "Nenhuma sessão com esse nome." : "Nada esperando por você agora."}</p>
        )}
        {queue ? (
          <DecisionList proposals={proposals} activeReview={p.activeReview} reviews={reviews} firstReviewRef={firstReviewRef} onReview={p.onReview} rows={p.decisions} selectedId={p.boardOpen ? null : p.selectedId}
            projectName={s => projectOf(s)?.name ?? s.projectId} onOpen={p.onDecision} lastFact={p.lastFact} />
        ) : <>
        {groups.pdds.length > 0 && (
          <>
            <div className="sidebar-section">
              <span>PDDs</span>
            </div>
            {groups.pdds.map(workGroup)}
          </>
        )}
        {groups.bugs.length > 0 && (
          <>
            <div className="sidebar-section">
              <span>Bugs</span>
            </div>
            {groups.bugs.map(workGroup)}
          </>
        )}
        {(!narrowed || shownProjects.length > 0) && (
          <div className="sidebar-section">
            <button type="button" className="section-toggle" aria-expanded={!projectsFolded} onClick={() => toggle("projects")}>
              Projetos
              <ChevronIcon open={!projectsFolded} />
              {projectsLook && <StatusIcon look={projectsLook} size={12} label={`Projetos: ${LOOK_LABEL[projectsLook]}`} />}
            </button>
            <button type="button" className="icon-btn" aria-label="Adicionar projeto" data-tip="Adicionar projeto" onClick={p.onAddProject}>
              <PlusIcon />
            </button>
          </div>
        )}
        {p.projects.length === 0 && (
          <button type="button" className="nav-row" onClick={p.onAddProject}>
            <FolderIcon /> Adicionar projeto
          </button>
        )}
        {!projectsFolded &&
          shownProjects.map((proj) => {
            const rows = looseRows.get(proj.id) ?? [];
            const fold = rows.length > 0 && folded(proj.id);
            const look = fold ? aggregateLook(rows.map((r) => r.session)) : null;
            const name = (
              <>
                <Monogram project={proj} size={18} />
                <span className="project-name">{proj.name}</span>
              </>
            );
            return (
              <section key={proj.id} className="project" aria-label={proj.name} style={{ "--pc": proj.color } as CSSProperties}>
                <header className="project-header" data-folded={fold || undefined} title={proj.path}>
                  {rows.length > 0 ? (
                    <button
                      type="button"
                      className="project-toggle"
                      aria-expanded={!fold}
                      title={`${proj.path}
${fold ? "Mostrar" : "Recolher"} as sessões`}
                      onClick={() => toggle(proj.id)}
                    >
                      {name}
                      <span className="project-chevron">
                        <ChevronIcon open={!fold} />
                      </span>
                    </button>
                  ) : (
                    <span className="project-toggle">{name}</span>
                  )}
                  {look && <StatusIcon look={look} size={12} label={`${proj.name}: ${LOOK_LABEL[look]}`} />}
                  <span className="project-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Nova tarefa em ${proj.name}`}
                      data-tip={`Nova tarefa em ${proj.name}`}
                      onClick={() => p.onNewTaskIn(proj.id)}
                    >
                      <PlusIcon />
                    </button>
                    <ProjectMenu
                      name={proj.name}
                      sessions={p.sessions.filter((s) => s.projectId === proj.id).length}
                      onEdit={() => p.onEditProject(proj.id)}
                      onReveal={() => p.onRevealProject(proj.id)}
                      onRemove={() => p.onRemoveProject(proj.id)}
                    />
                  </span>
                </header>
                {!fold && rows.map((r) => row(r.session, r.depth))}
              </section>
            );
          })}
        </>}
      </div>

    </nav>
  );
}

/** Barra lateral recolhida: nova tarefa, quadro, uma sigla por sessão e configurações. */
function SidebarRail(p: Props) {
  return (
    <nav className="sidebar" data-collapsed aria-label="Projetos e sessões">
      <SidebarTop open={false} onToggle={p.onToggle} />
      <button
        type="button"
        className="icon-btn"
        aria-label="Nova tarefa"
        data-tip={`Nova tarefa (${shortcutLabel("T")})`}
        data-tip-side="right"
        onClick={p.onNewTask}
        disabled={p.projects.length === 0}
      >
        <NewTaskIcon />
      </button>
      <button type="button" className="icon-btn" aria-label="Quadro" aria-pressed={p.boardOpen} data-tip={`Quadro (${shortcutLabel("B")})`} data-tip-side="right" onClick={p.onBoard}>
        <BoardIcon />
      </button>
      <button type="button" className="icon-btn nav-automations" aria-label="Automações" aria-pressed={p.automationsOpen}
        data-tip="Automações" data-tip-side="right" onClick={p.onAutomations}>
        <AutomationIcon />
      </button>
      {(!!p.reviews?.length || !!p.proposals?.length) && <button type="button" className="icon-btn" aria-label="Precisa de você" data-tip="Precisa de você"
        data-tip-side="right" onClick={() => { p.onFilter("attention"); p.onToggle(); }}><AttentionIcon /></button>}
      <div className="rail-scroll">
        {railGroups(p).map(({ label, sessions }) => (
          <div key={label} className="rail-group" role="group" aria-label={label}>
            {sessions.map((s) => {
              const look = lookOf(s);
              const decision = p.filter === "attention" && p.decisions.find(row => row.sessionId === s.id);
              const proj = s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId);
              if (!proj) return null;
              return (
                <button
                  key={s.id}
                  type="button"
                  className="rail-session"
                  aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
                  aria-label={`${proj.name} · ${s.title}: ${LOOK_LABEL[look]}`}
                  data-tip={[`${proj.name} · ${s.title}`, glanceOf(s).detail].filter(Boolean).join("\n")}
                  data-tip-side="right"
                  onClick={() => decision ? p.onDecision(s.id, decision.reasons[0].key) : p.onSelect(s.id)}
                >
                  <Monogram project={proj} size={24} />
                  <span className="rail-label mono" aria-hidden="true">{railLabel(s)}</span>
                  {look !== "ready" && <StatusIcon look={look} size={14} label="" />}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

/** Grupos do trilho, na mesma ordem das seções: cada PDD, cada Bug e cada projeto. */
function railGroups(p: Props): { label: string; sessions: Session[] }[] {
  if (p.filter === "attention") return [{ label: "Precisa de você", sessions: p.decisions.map(row => row.session) }];
  const g = groupByWork(p.sessions, p.cards, p.trees, true);
  const loose = looseByProject(g.loose);
  return [
    ...[...g.pdds, ...g.bugs].map((w) => ({ label: w.work.key, sessions: sessionsOf(w) })),
    ...p.projects.filter((x) => loose.has(x.id)).map((x) => ({ label: x.name, sessions: loose.get(x.id)!.map((r) => r.session) })),
  ];
}

