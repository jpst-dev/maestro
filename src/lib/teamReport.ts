export type TeamSelection = {
  kind: "team"; team: string; projectCodes: string[];
  sprint: { kind: "selected"; byProject: Record<string, string> } | { kind: "all" };
};
export type TypeFilter = { mode: "include" | "exclude"; values: string[] };
export type FixedReport =
  | { kind: "sprint" | "attention"; selection: TeamSelection; types: TypeFilter; groupBy: "stage" | "assignee"; staleDays: number }
  | { kind: "myHygiene"; projectCodes: string[]; types: TypeFilter };
export type ReportRow = {
  key: string; project: string; version: number; title: string | null; parent: string | null;
  type: string; status: string; category: string; updatedAt: string | null;
  sprint?: unknown; team?: unknown; blocked?: unknown; assignee?: string | null;
};
export type TeamSnapshot = { total: number; checkedAt: number; localProjectCounts?: boolean; sprintCountsVerified?: boolean; rows: ReportRow[] };

export function reportKey(request: FixedReport) {
  return JSON.stringify(request.kind === "myHygiene" ? request : [request.selection, request.types, request.groupBy]);
}

const stages = [
  ["Pendentes", "to do", "tarefas pendentes", "ready for development", "backlog", "pendente",
    "selected for development", "backlog de produtos", "planejado"],
  ["Refinamento", "refinement"],
  ["Desenho", "desenho"],
  ["Desenvolvimento", "in development", "em andamento", "in progress", "em desenvolvimento", "desenvolvimento"],
  ["Revisão", "code review", "revisão de código", "in review"],
  ["Aguardando build", "waiting for build"],
  ["Preparação para QA", "preparação para qa"],
  ["QA", "ready for testing", "ready for testing qa", "qa", "testing", "in testing", "teste", "em teste", "em testes"],
  ["Retorno do QA", "return qa"],
  ["Devolvido ao solicitante", "devolvido solicitante"],
  ["Preparação para STG", "preparação para stg"],
  ["STG", "liberado em stg", "stg"],
  ["Preparação para produção", "preparation for production", "preparação para produção"],
  ["Produção", "produção", "production"],
];
type Mapping = Record<string, Record<string, Record<string, string>>>;
function stage(row: ReportRow, mapping: Mapping) {
  const name = row.status.trim().toLowerCase();
  return mapping[row.project]?.[row.category]?.[row.status] ??
    stages.find(([, ...aliases]) => aliases.includes(name))?.[0] ?? "Sem classificação";
}

// Um campo ausente ou oculto não é um valor vazio confirmado.
function values(value: unknown): string[] | null {
  if (typeof value === "string") return value.trim() === "(vazio)" ? null : value.trim() ? [value] : [];
  if (Array.isArray(value) && value.every(x => typeof x === "string")) return value.filter(x => x.trim());
  return null;
}
function flag(value: unknown) {
  if (typeof value === "boolean") return value;
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return text === "true" ? true : text === "false" ? false : null;
}
function age(updatedAt: string | null, now: number) {
  if (!updatedAt || !/(Z|[+-]\d\d:\d\d)$/i.test(updatedAt)) return null;
  const time = Date.parse(updatedAt);
  return Number.isFinite(time) && time <= now ? Math.floor((now - time) / 86_400_000) : null;
}

export function buildTeamReport(snapshot: TeamSnapshot, request: FixedReport, now: number, mapping: Mapping = {}) {
  const unique = new Map<string, ReportRow>();
  const personal = request.kind === "myHygiene";
  const people = !personal && request.groupBy === "assignee";
  const projects = Object.fromEntries((personal ? request.projectCodes : request.selection.projectCodes)
    .map(key => [key, { total: 0, selected: 0, work: 0 }]));
  for (const row of snapshot.rows) {
    const prior = unique.get(row.key);
    if (prior && JSON.stringify(prior) !== JSON.stringify(row)) throw Error("Versões divergentes do mesmo card.");
    if (!Object.prototype.hasOwnProperty.call(projects, row.project) || row.category === "done") throw Error("Card fora da seleção.");
    unique.set(row.key, row);
  }
  if (unique.size !== snapshot.total) throw Error("O total não confere com a lista de cards.");
  const selection = personal ? null : request.selection.sprint;
  const selected = new Map<string, ReportRow>();
  let omittedSprints = 0;
  for (const row of unique.values()) {
    projects[row.project].total++;
    if (selection?.kind === "selected") {
      const names = values(row.sprint);
      const expected = selection.byProject[row.project];
      if (expected && snapshot.sprintCountsVerified && (row.sprint == null ||
          (typeof row.sprint === "string" && (!row.sprint.trim() || row.sprint.trim() === "(vazio)")))) {
        omittedSprints++;
        continue;
      }
      if (!expected || !names) throw Error("Não foi possível conferir a sprint de todos os cards em " + row.project + ".");
      if (!names.includes(expected)) continue;
    }
    projects[row.project].selected++;
    selected.set(row.key, row);
  }

  // Uma sprint digitada pode não existir. Não escolher outra automaticamente.
  const sprintMisses = selection?.kind === "selected"
    ? Object.entries(projects).filter(([, p]) => p.total > 0 && p.selected === 0)
        .map(([project]) => ({ project, sprint: selection.byProject[project] }))
    : [];
  const parents = new Set<string>();
  const checked = new Set<string>();
  for (const card of selected.values()) {
    const path = new Set<string>();
    let at: ReportRow | undefined = card;
    while (at && !checked.has(at.key)) {
      if (path.has(at.key)) throw Error("Ciclo na hierarquia do ME.PRO.");
      path.add(at.key);
      at = at.parent ? selected.get(at.parent) : undefined;
      if (at) parents.add(at.key);
    }
    for (const key of path) checked.add(key);
  }
  const rows = Array.from(selected.values(), row => {
    const days = age(row.updatedAt, now);
    const blocked = flag(row.blocked);
    const team = values(row.team), sprint = values(row.sprint);
    const inProgress = row.category === "in_progress";
    const aged = !personal && days !== null && days >= request.staleDays;
    const noTeam = personal && team?.length === 0;
    const noSprint = personal && inProgress && sprint?.length === 0;
    return {
      key: row.key, project: row.project, title: row.title || row.type, parent: row.parent,
      status: row.status, stage: stage(row, mapping), days, blocked, aged, noTeam, noSprint,
      assignee: people ? row.assignee?.trim() || "Responsável não informado" : null,
      unknownTeam: personal && team === null, unknownSprint: personal && inProgress && sprint === null,
      group: parents.has(row.key),
    };
  });
  const work = rows.filter(r => !r.group);
  for (const item of work) projects[item.project].work++;
  const signals = rows.filter(r => personal ? r.noTeam || r.noSprint : r.blocked || r.aged);
  const groups = new Map<string, typeof rows>();
  for (const item of request.kind === "sprint" ? work : signals) {
    const name = item.assignee ?? item.stage;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(item);
  }
  const rank = (name: string) => {
    const i = stages.findIndex(s => s[0] === name);
    return i < 0 ? stages.length : i;
  };
  return {
    localProjectCounts: !personal && !!snapshot.localProjectCounts,
    checkedAt: snapshot.checkedAt, total: unique.size, selected: rows.length, projects, sprintMisses, omittedSprints, work, signals,
    groups: Array.from(groups, ([name, items]) => ({ name, items }))
      .sort((a, b) => people ? a.name.localeCompare(b.name, "pt-BR") : rank(a.name) - rank(b.name)),
    blocked: rows.filter(r => r.blocked), aged: rows.filter(r => r.aged),
    noTeam: rows.filter(r => r.noTeam), noSprint: rows.filter(r => r.noSprint),
    unknownBlock: rows.filter(r => r.blocked === null).length, unknownDate: rows.filter(r => r.days === null).length,
    unknownTeam: rows.filter(r => r.unknownTeam).length, unknownSprint: rows.filter(r => r.unknownSprint).length,
  };
}
export type ReportResult = ReturnType<typeof buildTeamReport>;
export type ReportItem = ReportResult["work"][number];
