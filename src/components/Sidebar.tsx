import { useEffect, useRef, useState } from "react";
import type { Project, Session } from "../types";
import { aggregateLook, latestLimits, limitNow, limitTip, LOOK_LABEL, lookOf, needsYou, resetLabel, statusLabel, usageLevel } from "../lib/attention";
import { matchesSearch } from "../lib/search";
import { groupByWork, looseByProject, type WorkGroup } from "../lib/work";
import { MAESTRO_PROJECT } from "../lib/maestro";
import { displayTitle } from "../lib/projects";
import type { MeproCard } from "../lib/mepro";
import { isMac, shortcutLabel } from "../lib/shortcuts";
import { EDITION } from "../lib/edition";
import { AttentionIcon, BoardIcon, ChevronIcon, CloseIcon, FolderIcon, GearIcon, NewTaskIcon, PlusIcon, SearchIcon, SidebarIcon } from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";
import logoPersonal from "../../src-tauri/icons/32x32.png";
import logoMe from "../../src-tauri/icons-me/32x32.png";

export type Filter = "all" | "attention";

const LOGO = EDITION.id === "me" ? logoMe : logoPersonal;

type Props = {
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  filter: Filter;
  onFilter: (f: Filter) => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onNewTask: () => void;
  /** Nova tarefa já com o projeto escolhido. */
  onNewTaskIn: (projectId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onRevealProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  /** Quadro aberto no centro. */
  boardOpen: boolean;
  onBoard: () => void;
  onSettings: () => void;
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
};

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
  const [query, setQuery] = useState("");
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
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.searchSignal) searchRef.current?.focus();
  }, [p.searchSignal]);

  if (p.railOnly) return <SidebarRail {...p} />;

  const pending = p.sessions.filter(needsYou).length;
  const searching = query.trim() !== "";
  const projectOf = (s: Session) => (s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId));
  const visible = p.sessions.filter((s) => (p.filter === "all" || needsYou(s)) && matchesSearch(s, projectOf(s), query));
  const narrowed = p.filter === "attention" || searching;
  const groups = groupByWork(visible, p.cards, p.trees, narrowed);
  // Filtro ou busca sempre mostram as sessões achadas, mesmo em grupo recolhido.
  const folded = (key: string) => collapsed.has(key) && !narrowed;

  const row = (s: Session, depth = 0) => {
    const proj = projectOf(s);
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
      <button
        key={s.id}
        type="button"
        className="session-row"
        data-depth={depth || undefined}
        data-attention={needsYou(s)}
        aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
        title={[s.title, s.summary, s.branch, proj?.name, "Duplo clique ou F2 para renomear"].filter(Boolean).join("\n")}
        onClick={() => p.onSelect(s.id)}
        onDoubleClick={() => startRename(s.id)}
        onKeyDown={(e) => e.key === "F2" && startRename(s.id)}
      >
        <StatusIcon look={lookOf(s)} size={12} label={statusLabel(s)} />
        {proj && <Monogram project={proj} size={14} />}
        <span className="session-title">{s.kind === "maestro" ? s.title : displayTitle(s.title, s.card?.key, proj?.name)}</span>
        {s.card && s.kind !== "maestro" && <span className="session-key mono">{s.card.key}</span>}
      </button>
    );
  };

  /** Linha de um PDD ou Bug, com o maestro, as abas diretas e as histórias embaixo. */
  const workGroup = (g: WorkGroup) => {
    const key = g.work.key;
    const fold = folded(`w:${key}`);
    const look = fold ? aggregateLook(sessionsOf(g)) : null;
    const name = [key, g.title].filter(Boolean).join(" · ");
    return (
      <section key={key} className="project" aria-label={name}>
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
        {!fold && (
          <>
            {g.maestro
              ? row(g.maestro)
              : g.work.kind === "pdd" &&
                !narrowed && (
                  <button type="button" className="session-row work-open" onClick={() => p.onOpenMaestro(key)} title={`Abrir a aba maestro de ${key}`}>
                    <PlusIcon />
                    <span className="session-title">Abrir maestro</span>
                  </button>
                )}
            {g.direct.map((s) => row(s))}
            {g.stories.map((h) => {
              const empty = h.sessions.length === 0;
              const hFold = empty || folded(`h:${h.key}`);
              const hName = [h.key, h.title].filter(Boolean).join(" · ");
              return (
                <div key={h.key} className="story" role="group" aria-label={hName}>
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
                  {!hFold && h.sessions.map((s) => row(s, 1))}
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
            if (e.key === "Enter" && visible[0]) {
              p.onSelect(visible[0].id);
              e.currentTarget.blur();
            }
          }}
        />
        {searching ? (
          <button type="button" className="icon-btn" aria-label="Limpar a busca" onClick={() => setQuery("")}>
            <CloseIcon />
          </button>
        ) : (
          <kbd>{shortcutLabel("K")}</kbd>
        )}
      </label>

      <div className="sidebar-nav">
        <button type="button" className="nav-row" onClick={p.onNewTask} disabled={p.projects.length === 0}>
          <NewTaskIcon /> Nova tarefa <kbd>{shortcutLabel("T")}</kbd>
        </button>
        <button type="button" className="nav-row" aria-pressed={p.boardOpen} onClick={p.onBoard}>
          <BoardIcon /> Quadro <kbd>{shortcutLabel("B")}</kbd>
        </button>
        <button
          type="button"
          className="nav-row"
          aria-pressed={p.filter === "attention"}
          data-tip={`Sessões que pediram algo ou terminaram e você ainda não viu (${shortcutLabel("E")})`}
          data-tip-side="right"
          onClick={() => p.onFilter(p.filter === "all" ? "attention" : "all")}
        >
          <AttentionIcon /> Precisa de você
          {pending > 0 && <span className="nav-count">{pending}</span>}
        </button>
      </div>

      <div className="project-list">
        {narrowed && visible.length === 0 && (
          <p className="muted small empty-filter">{searching ? "Nenhuma sessão com esse nome." : "Nada esperando por você agora."}</p>
        )}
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
              <section key={proj.id} className="project" aria-label={proj.name}>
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
      </div>

      <SidebarFooter sessions={p.sessions} onSettings={p.onSettings} />
    </nav>
  );
}

type LimitDef = { key: "fiveHour" | "sevenDay"; label: string; short: string; name: string };
const LIMITS: LimitDef[] = [
  { key: "fiveHour", label: "Sessão (5 h)", short: "5 h", name: "Limite de 5 horas" },
  { key: "sevenDay", label: "Semana", short: "Sem", name: "Limite semanal" },
];

/** Os limites do plano que a statusLine já mandou, com o uso de agora. */
function usageLimits(sessions: Session[]) {
  const limits = latestLimits(sessions);
  if (!limits) return [];
  return LIMITS.flatMap((def) => {
    const l = limits[def.key];
    if (!l) return [];
    const { pct } = limitNow(l);
    return [{ def, limit: l, pct, level: usageLevel(pct), tip: limitTip(def.name, l, limits.receivedAt) }];
  });
}

/** Barra fina de uso: nome e % na linha de cima, reinício embaixo, detalhe na dica. */
function UsageBar({ item }: { item: ReturnType<typeof usageLimits>[number] }) {
  const reset = resetLabel(item.limit.resetsAt);
  return (
    <div className="usage-limit" data-level={item.level} data-tip={item.tip} data-tip-side="above-start" tabIndex={0} role="img" aria-label={item.tip}>
      <span className="usage-limit-head">
        <span className="usage-limit-label">{item.def.label}</span>
        <span className="usage-limit-value">{Math.round(item.pct)}%</span>
      </span>
      <span className="usage-bar" aria-hidden="true">
        <span style={{ width: `${item.pct}%` }} />
      </span>
      {reset && <span className="usage-limit-reset">{reset}</span>}
    </div>
  );
}

/** Rodapé: título "Uso do plano" com a engrenagem na mesma linha e as barras embaixo,
 *  na largura toda. Sem dados de uso, só a engrenagem à direita. */
function SidebarFooter({ sessions, onSettings }: { sessions: Session[]; onSettings: () => void }) {
  const items = usageLimits(sessions);
  return (
    <div className="sidebar-footer">
      <div className="sidebar-footer-head">
        {items.length > 0 && <span className="usage-title">Uso do plano</span>}
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="above-end" onClick={onSettings}>
          <GearIcon />
        </button>
      </div>
      {items.length > 0 && (
        <div className="usage-limits" aria-label="Limites de uso do plano">
          {items.map((it) => <UsageBar key={it.def.key} item={it} />)}
        </div>
      )}
    </div>
  );
}

/** Trilho: cada limite com rótulo curto, barra de 32 px e %; detalhe na dica. */
function RailUsage({ sessions }: { sessions: Session[] }) {
  const items = usageLimits(sessions);
  if (items.length === 0) return null;
  return (
    <div className="rail-usage" aria-label="Limites de uso do plano">
      {items.map((it) => (
        <div key={it.def.key} className="rail-usage-item" data-level={it.level} data-tip={it.tip} data-tip-side="right" tabIndex={0} role="img" aria-label={it.tip}>
          <span className="usage-limit-label">{it.def.short}</span>
          <span className="usage-bar" aria-hidden="true">
            <span style={{ width: `${it.pct}%` }} />
          </span>
          <span className="usage-limit-value">{Math.round(it.pct)}%</span>
        </div>
      ))}
    </div>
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
      <div className="rail-scroll">
        {railGroups(p).map(({ label, sessions }) => (
          <div key={label} className="rail-group" role="group" aria-label={label}>
            {sessions.map((s) => {
              const look = lookOf(s);
              const proj = s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId);
              if (!proj) return null;
              return (
                <button
                  key={s.id}
                  type="button"
                  className="rail-session"
                  aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
                  aria-label={`${proj.name} · ${s.title}: ${LOOK_LABEL[look]}`}
                  data-tip={`${proj.name} · ${s.title}`}
                  data-tip-side="right"
                  onClick={() => p.onSelect(s.id)}
                >
                  <Monogram project={proj} size={24} />
                  {look !== "ready" && <StatusIcon look={look} size={12} label="" />}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <RailUsage sessions={p.sessions} />
      <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="right" onClick={p.onSettings}>
        <GearIcon />
      </button>
    </nav>
  );
}

/** Grupos do trilho, na mesma ordem das seções: cada PDD, cada Bug e cada projeto. */
function railGroups(p: Props): { label: string; sessions: Session[] }[] {
  const own = p.sessions.filter((s) => p.filter === "all" || needsYou(s));
  const g = groupByWork(own, p.cards, p.trees, true);
  const loose = looseByProject(g.loose);
  return [
    ...[...g.pdds, ...g.bugs].map((w) => ({ label: w.work.key, sessions: sessionsOf(w) })),
    ...p.projects.filter((x) => loose.has(x.id)).map((x) => ({ label: x.name, sessions: loose.get(x.id)!.map((r) => r.session) })),
  ];
}
