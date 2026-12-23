import { EDITION } from "./edition";
import type { OptionGroup } from "./reportApi";
import type { FixedReport } from "./teamReport";

type Kind = FixedReport["kind"];
type Grouping = "stage" | "assignee";
export type ReportScope = {
  team: string; projects: string; sprints: Record<string, string>; types: string;
  mode: "include" | "exclude"; all: boolean; days: number;
};

export function initialScope(): ReportScope {
  const preview = import.meta.env.DEV && typeof location !== "undefined" && location.pathname === "/dev/preview.html" && !new URLSearchParams(location.search).has("semFiltros");
  return {
    team: preview ? "Time Exemplo" : "", projects: preview ? "ALFA, BETA, GAMA" : "",
    sprints: preview ? { ALFA: "Sprint 12", BETA: "Sprint 12", GAMA: "Sprint 12" } : {},
    types: "Caso de teste, Ideia, Consolidador", mode: "exclude", days: 3, all: false,
  };
}
export const split = (text: string) => [...new Set(text.split(/[,;]+/).map(v => v.trim()).filter(Boolean))];
const valid = (v?: string) => typeof v === "string" && !!v.trim() && v.trim() !== "(vazio)" &&
  /^[\p{L}\p{N} ._()/&+,\[\]\-]{1,120}$/u.test(v);
export const codes = (s: ReportScope) => split(s.projects.toUpperCase());
export const codeValid = (v: string) => /^[A-Z][A-Z0-9_]{0,31}$/.test(v);

export function requestFor(kind: Kind, s: ReportScope, groupBy: Grouping = "stage"): FixedReport | null {
  const projectCodes = codes(s);
  const types = { mode: s.mode, values: split(s.types) };
  if (!projectCodes.length || projectCodes.length > 20 || !projectCodes.every(codeValid) ||
    (s.mode === "include" && !types.values.length) || types.values.length > 30 || !types.values.every(valid)) return null;
  if (kind === "myHygiene") return { kind, types, projectCodes };
  const all = kind === "attention" && s.all;
  if (!valid(s.team) || (!all && !projectCodes.every(p => valid(s.sprints[p]))) ||
      !Number.isInteger(s.days) || s.days < 1 || s.days > 365) return null;
  const byProject = Object.fromEntries(projectCodes.map(p => [p, s.sprints[p]]));
  return { kind, groupBy, staleDays: s.days, types,
    selection: { kind: "team", team: s.team, projectCodes, sprint: all ? { kind: "all" } : { kind: "selected", byProject } } };
}


// Só somamos grupos de projetos distintos, nunca os totais de times sobrepostos.
export function optionNames(groups: OptionGroup[], selected: string[]) {
  const counts = new Map<string, number>();
  for (const { project, value, total } of groups) {
    if (project && value && selected.includes(project)) counts.set(value, (counts.get(value) ?? 0) + total);
  }
  return Array.from(counts.keys()).sort((a,b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b, "pt-BR"));
}

export function projectOptions(groups: OptionGroup[]) {
  const projects = [...new Set(groups.flatMap(g => g.project ? [g.project] : []))].sort();
  return Object.fromEntries(projects.map(code => [code, optionNames(groups, [code])]));
}

export function commonSprints(projects: string[], lists: Record<string, string[]>, groups?: OptionGroup[]): string[] {
  const names = groups ? optionNames(groups, projects) : lists[projects[0]] ?? [];
  return names.filter(name => projects.every(code => lists[code]?.includes(name)));
}

export function suggestedProjects(prior: string[], found: string[]) {
  return !prior.length && found.length === 1 ? found : prior;
}

export function selectProjects(scope: ReportScope, projects: string[]): ReportScope {
  const selected = projects.filter(p => scope.sprints[p]);
  return { ...scope, projects: projects.join(", "),
    sprints: Object.fromEntries(selected.map(p => [p, scope.sprints[p]])) };
}

export function freshTeam(scope: ReportScope, team: string): ReportScope {
  return { ...scope, team, projects: "", sprints: {}, all: false };
}

export type ReportDraft = { team: ReportScope; mine: ReportScope };
const preference = (personal: boolean) => personal ? "mepro.myFilters.v1" : "mepro.teamFilters.v1";

// Só os filtros da última leitura confirmada. O rascunho pertence ao Quadro.
export function confirmedScope(scope: ReportScope, personal: boolean): string {
  const { projects, sprints } = selectProjects(scope, codes(scope));
  return JSON.stringify({ team: personal ? "" : scope.team, projects,
    sprints: personal ? {} : sprints, types: scope.types, mode: scope.mode, days: scope.days, all: false });
}

export function parseScope(value: string | null, personal: boolean): ReportScope | null {
  if (!value) return null;
  try {
    const s = JSON.parse(value);
    if (typeof s.team !== "string" || typeof s.projects !== "string" || typeof s.types !== "string" ||
      !s.sprints || typeof s.sprints !== "object" || !["include","exclude"].includes(s.mode) ||
      !Number.isInteger(s.days) || s.days < 1 || s.days > 365) return null;
    if (!requestFor(personal ? "myHygiene" : "sprint", s)) return null;
    return JSON.parse(confirmedScope(s, personal));
  } catch { return null; }
}

export function loadFilters(personal: boolean): ReportScope {
  const base = initialScope();
  if (EDITION.mepro && typeof window !== "undefined") {
    try {
      const saved = parseScope(localStorage.getItem(preference(personal)), personal);
      if (saved) return saved;
    } catch { /* armazenamento indisponível */ }
  }
  return personal ? { ...base, sprints: {}, team: "" } : base;
}

export function saveFilters(scope: ReportScope, personal: boolean) {
  if (!EDITION.mepro || !requestFor(personal ? "myHygiene" : "sprint", scope)) return;
  try { localStorage.setItem(preference(personal), confirmedScope(scope, personal)); }
  catch { /* o rascunho continua disponível durante a sessão */ }
}

export function clearReportFilters() {
  if (!EDITION.mepro) return;
  try {
    localStorage.removeItem(preference(false));
    localStorage.removeItem(preference(true));
  } catch { /* armazenamento indisponível */ }
}
