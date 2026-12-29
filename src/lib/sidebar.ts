import type { Project, Session } from "../types";
import { MAESTRO_PROJECT } from "./maestro";
import type { MeproCard } from "./mepro";
import { isParked, type TaskState } from "./taskState";
import { groupByWork, looseByProject, type WorkGroup } from "./work";

export type SidebarMode = "work" | "project";
type SidebarInput = {
  sessions: Session[];
  projects: Project[];
  cards: Record<string, MeproCard>;
  trees: Record<string, MeproCard[]>;
  stateOf: (session: Session) => TaskState;
  selectedId: string | null;
};
export type SidebarGroup = {
  key: string;
  label: string;
  sessions: Session[];
  work?: WorkGroup;
  project?: Project;
  nested?: Set<string>;
};
export type SidebarTree = { groups: SidebarGroup[]; parked: Session[] };

function byProject(sessions: Session[], projects: Project[]): SidebarGroup[] {
  const result = new Map<string, SidebarGroup>();
  for (const project of [...projects, MAESTRO_PROJECT]) {
    const label = project === MAESTRO_PROJECT ? "Coordenação" : project.name;
    result.set(project.id, { key: "p:" + project.id, label, project, sessions: [] });
  }
  for (const s of sessions) {
    const id = s.kind === "maestro" ? MAESTRO_PROJECT.id : s.projectId;
    if (!result.has(id)) result.set(id, { key: "p:" + id, label: "Projeto indisponível", sessions: [] });
    result.get(id)!.sessions.push(s);
  }
  return [...result.values()].filter(g => g.sessions.length);
}

/** As duas visões compartilham o corte das paradas. O Maestro acompanha as filhas ativas. */
export function sidebarTree(p: SidebarInput, now: number, mode: SidebarMode): SidebarTree {
  const { sessions } = p;
  const still = new Set(sessions.filter(s => s.id !== p.selectedId && isParked(s, p.stateOf(s), now)).map(s => s.id));
  const alive = new Set(sessions.filter(s => !still.has(s.id)).map(s => s.work?.key));
  for (const s of sessions) if (s.kind === "maestro" && alive.has(s.work?.key)) still.delete(s.id);
  const live = (list: Session[]) => list.filter(s => !still.has(s.id));
  const parked = sessions.filter(s => still.has(s.id)).sort((a, b) => (b.statusAt ?? 0) - (a.statusAt ?? 0));
  if (mode === "project") return { groups: byProject(live(sessions), p.projects), parked };

  // As paradas também têm card aberto. Classificar antes de filtrar evita oferecer a mesma tarefa de novo.
  const all = groupByWork(sessions, p.cards, p.trees, false);
  const groups: SidebarGroup[] = [];
  for (const g of [...all.pdds, ...all.bugs]) {
    const direct = live(g.direct);
    const stories = g.stories.map(h => ({ ...h, sessions: live(h.sessions) })).filter(h => h.sessions.length || h.toOpen);
    const members = [...(g.maestro && !still.has(g.maestro.id) ? [g.maestro] : []), ...stories.flatMap(h => h.sessions), ...direct];
    if (members.length) groups.push({ key: "w:" + g.work.key, label: g.work.key, sessions: members, work: { ...g, stories, direct } });
  }
  const loose = looseByProject(live(all.loose));
  const ids = new Set([...p.projects.map(x => x.id), ...loose.keys()]);
  const rows = [...ids].flatMap(id => loose.get(id) ?? []);
  if (rows.length) groups.push({
    key: "loose", label: "Sem PDD ou bug", sessions: rows.map(r => r.session),
    nested: new Set(rows.filter(r => r.depth).map(r => r.session.id)),
  });
  return { groups, parked };
}

export function revealPath(tree: SidebarTree, id: string, collapsed: Set<string>) {
  const next = new Set(collapsed);
  const contains = (s: Session) => s.id === id;
  const group = tree.groups.find(g => g.sessions.some(contains));
  if (group) {
    next.delete(group.key);
    const story = group.work?.stories.find(h => h.sessions.some(contains));
    if (story) next.delete("h:" + story.key);
  }
  if (tree.parked.some(contains)) next.add("open:parked");
  return next;
}

export function sidebarSummary(sessions: Session[], selectedId: string | null, stateOf: SidebarInput["stateOf"]) {
  let errors = 0, pending = 0;
  let attention = false;
  for (const s of sessions) {
    const state = stateOf(s);
    if (state.tone === "danger") errors++;
    else if (state.situation === "you") {
      pending++;
      if (state.tone === "attention") attention = true;
    }
  }
  return { total: sessions.length, holds: sessions.some(s => s.id === selectedId), errors, pending, attention };
}
