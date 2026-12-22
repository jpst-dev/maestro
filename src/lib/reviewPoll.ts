import type { Project, ProjectBuilds, Session } from "../types";
import { meproKey, type MeproEvent, type MeproFlow } from "./mepro";
import { crOf, type Build, type BuildState, type ChangeState } from "./board";

export type TaskOrigin = "new" | "reused" | "investigation";

/** Mudar a versão por push mantém o vínculo. Mudar tarefa, conta, branch ou MR o invalida. */
export function taskMrKey(session: Session, state: ChangeState | undefined): string | null {
  const mr = crOf(state)?.gitlab;
  if (!mr || !session.branch || mr.branch !== session.branch) return null;
  return JSON.stringify([session.projectId, session.cwd, meproKey(session), mr.instance, mr.projectId, mr.project,
    mr.accountId, mr.iid, mr.branch, mr.targetBranch]);
}

export function requiresMoveApproval(
  flow: MeproFlow, origin: TaskOrigin, state: ChangeState | undefined, event: MeproEvent, observedOpen = false,
) {
  if (flow !== "auto") return flow === "ask";
  if (origin !== "reused" || !state || !("cr" in state)) return false;
  if (event === "open") return state.cr === null;
  return !observedOpen && (event === "merged" || event === "deployed") && crOf(state)?.provider === "gitlab";
}

export function canApplyTaskEffect(origin: TaskOrigin, state: ChangeState | undefined, event: MeproEvent, connected = true) {
  if (origin === "investigation") return false;
  if (!state) return !connected && origin === "new" && event === "open";
  if ("unsupported" in state) return origin === "new" && event === "open";
  if (!("cr" in state) || state.readOnly) return false;
  if (state.cr === null) return event === "open";
  const cr = crOf(state);
  if (!cr) return false;
  if (event === "review") return cr.state === "open" && !cr.draft;
  if (event === "open") return cr.state === "open";
  return cr.state === "merged" && (event !== "deployed" || cr.provider === "gitlab");
}

export type ReviewSource = {
  connected: boolean; githubUrl: string; gitlabUrl: string;
  teamcity: boolean; jenkins: boolean; teamcityUrl: string; jenkinsUrl: string;
};
export type ReviewTarget = {
  id: string;
  cwd: string;
  branch: string | null;
  context: string;
  source: ReviewSource;
  jobs?: ProjectBuilds;
  readOnly?: boolean;
};
export type ReviewResult = { change: ChangeState | null; build: BuildState | null };
export type ReviewRow = ReviewTarget & ReviewResult & { at: number };
type Plan = Map<string, ReviewTarget>;
type Rows = Map<string, ReviewRow>;
type BranchUpdates = Map<string, { previous: ReviewTarget; branch: string }>;

export function planReviews(
  sessions: Pick<Session, "id" | "projectId" | "cwd" | "branch" | "restarts" | "kind" | "opening">[],
  projects: Pick<Project, "id" | "builds">[],
  source: ReviewSource,
): Plan {
  const plan: Plan = new Map();
  for (const { id, projectId, cwd, branch, restarts, kind, opening } of sessions) {
    if (opening) continue;
    const expected = projects.find(p => p.id === projectId)?.builds;
    const jobs = expected && (expected.teamcity.length || expected.jenkins.length) ? expected : undefined;
    const context = JSON.stringify([projectId, cwd, restarts, jobs, kind]);
    plan.set(id, { id, cwd, branch, context, jobs, source, readOnly: kind === "investigation" });
  }
  return plan;
}

// A referência da conexão muda inclusive ao trocar de conta no mesmo endereço.
function matches(a: ReviewTarget, b: ReviewTarget) {
  return a.source === b.source && a.context === b.context && a.branch === b.branch;
}

/** Invalida a linha já na renderização. Um job sem leitura válida ainda bloqueia o merge. */
export function visibleReviews(plan: Plan, rows: Rows = new Map()) {
  const mrs: Record<string, ChangeState> = {};
  const builds: Record<string, BuildState> = {};
  const checkedAt: Record<string, number> = {};
  for (const [id, target] of plan) {
    const row = rows.get(id);
    if (target.jobs) builds[id] = { loading: true };
    if (!row || !matches(row, target)) continue;
    if (row.change) mrs[id] = target.readOnly && "cr" in row.change ? { ...row.change, readOnly: true } : row.change;
    if (row.build) builds[id] = row.build;
    checkedAt[id] = row.at;
  }
  return { mrs, builds, checkedAt };
}

// Uma aba "finished" pode receber uma correção. Mesmo ociosa, uma filha pode
// avisar o maestro do PDD ou mover um card do ME.PRO.
export function quietSession(s: Session) {
  return s.status === "idle" && !!s.branch && s.kind !== "maestro" && !s.work &&
    !s.mepro && !meproKey(s) && !s.pendingFeedback && !s.deliveryIssue;
}

export function emptyReview(change?: ChangeState | null, build?: BuildState | null) {
  return !!change && "cr" in change && change.cr === null &&
    (build === null || (!!build && "builds" in build && build.error === null && !build.builds.length));
}

type Entry = {
  target: ReviewTarget;
  pending?: () => void;
  row?: ReviewRow;
  slot: number;
  quiet: boolean;
  deferred: boolean;
};

/** Uma solicitação por sessão. Outra aba pode sair ou mudar sem invalidar as demais. */
export function createReviewPoll(
  readBranch: (cwd: string) => Promise<string | null>,
  readStatus: (target: ReviewTarget, branch: string) => Promise<ReviewResult>,
  publish: (rows: Rows, branches: BranchUpdates) => void,
  setRefreshing: (busy: boolean) => void = () => {},
) {
  const entries = new Map<string, Entry>();
  let selected: string | null = null;
  let nextSlot = 0;
  let minute = 0;
  function notify(branches: BranchUpdates = new Map()) {
    const rows: Rows = new Map();
    for (const [id, entry] of entries) if (entry.row) rows.set(id, entry.row);
    publish(rows, branches);
  }
  function busy() {
    setRefreshing([...entries.values()].some(entry => entry.pending));
  }

  async function read(entry: Entry, timer: boolean, current: () => boolean) {
    const { target } = entry;
    // Só a parte remota pode esperar. O Git local detecta trocas de branch.
    entry.deferred = timer && entry.quiet && target.id !== selected && entry.slot !== minute % 3 &&
      emptyReview(entry.row?.change, entry.row?.build);
    const branch = await readBranch(target.cwd).catch(() => null);
    if (!current()) return;
    if (entry.deferred && branch === target.branch) {
      entry.pending = undefined;
      return;
    }
    entry.deferred = false;
    if (!branch || branch === "HEAD") return { entry, current, target, result: { change: null, build: null } };
    const result = await readStatus(target, branch);
    return { entry, current, target: { ...target, branch }, result };
  }

  async function run(batch: Entry[], timer = false) {
    if (!batch.length) return;
    const requests = batch.map(entry => {
      // Cancelar a publicação também libera a rodada se o provedor ainda não respondeu.
      entry.pending?.();
      let release!: () => void;
      const cancelled = new Promise<undefined>(resolve => { release = () => resolve(undefined); });
      entry.pending = release;
      const current = () => entries.get(entry.target.id) === entry && entry.pending === release;
      return Promise.race([read(entry, timer, current), cancelled]);
    });
    busy();
    const results = await Promise.all(requests);
    const at = Date.now();
    const branches: BranchUpdates = new Map();
    let changed = false;
    for (const response of results) {
      if (!response?.current()) continue;
      const { entry, target, result } = response;
      entry.pending = undefined;
      if (target.branch && entry.target.branch !== target.branch) {
        branches.set(target.id, { previous: entry.target, branch: target.branch });
      }
      entry.target = target;
      entry.row = { ...target, ...result, at };
      changed = true;
    }
    if (changed) notify(branches);
    busy();
  }

  return {
    sync(plan: Plan, sessions: Session[], focus: string | null) {
      // Ao fechar a aba selecionada, o app seleciona a próxima automaticamente.
      const focused = selected !== focus && (!selected || plan.has(selected));
      selected = focus;
      const batch: Entry[] = [];
      let invalidated = false;
      for (const [id, entry] of entries) {
        const target = plan.get(id);
        if (!target || !matches(entry.target, target)) {
          entry.pending?.();
          entries.delete(id);
          invalidated = true;
        }
      }
      for (const session of sessions) {
        const target = plan.get(session.id);
        if (!target) continue;
        const { connected, teamcity, jenkins } = target.source;
        if (!(connected || teamcity || jenkins)) continue;
        const quiet = quietSession(session);
        const existing = entries.get(session.id);
        if (existing) {
          existing.quiet = quiet;
          if (existing.deferred && (!quiet || (focused && selected === session.id))) batch.push(existing);
          continue;
        }
        const entry = { target, quiet, slot: nextSlot++ % 3, deferred: false };
        entries.set(session.id, entry);
        batch.push(entry);
      }
      if (invalidated) {
        notify();
        busy();
      }
      return run(batch);
    },
    tick() {
      minute++;
      return run([...entries.values()].filter(entry => !entry.pending), true);
    },
    refresh: (id?: string) => run([...entries.values()].filter(entry => id === undefined || entry.target.id === id)),
    cancel() {
      for (const entry of entries.values()) entry.pending?.();
      entries.clear();
    },
  };
}

export async function readBuilds(
  expected: ProjectBuilds | undefined,
  teamcity: boolean,
  jenkins: boolean,
  load: (jobs: ProjectBuilds) => Promise<{ builds: Build[]; error: string | null }>,
): Promise<BuildState | null> {
  if (!expected || (!expected.teamcity.length && !expected.jenkins.length)) return null;
  const jobs = { teamcity: teamcity ? expected.teamcity : [], jenkins: jenkins ? expected.jenkins : [] };
  const offline = jobs.teamcity.length !== expected.teamcity.length || jobs.jenkins.length !== expected.jenkins.length;
  try {
    const result = jobs.teamcity.length || jobs.jenkins.length ? await load(jobs) : { builds: [], error: null };
    return { expected, builds: result.builds, error: result.error ?? (offline ? "Servidor de build desconectado" : null) };
  } catch (e) {
    return { expected, builds: [], error: String(e) };
  }
}
