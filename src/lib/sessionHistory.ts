/**
 * Histórico observado por sessão: fatos que o Maestro viu mudar (Claude, PR,
 * CI, builds, QA, envio ao terminal), tirados da diferença entre duas leituras
 * dos dados que o app já tem. Não consulta nada e guarda só metadados: sem
 * título, texto, caminho, URL, nome de arquivo ou de pessoa.
 */
import type { MeproBack, Session, SessionStatus } from "../types";
import { buildsOf, crKind, crRef, currentBuilds, worstCi, type BuildProvider, type BuildState, type ChangeState, type Ci, type Provider, type Review } from "./board";
import { BACK_LABEL } from "./mepro";

type PrSeen = { provider: Provider; number: number; state: "open" | "merged" | "closed"; review: Review; conflict: boolean; sha: string; ci?: Ci };
type DeliveryKind = "ci" | "changes" | "conflict" | "comments" | "mepro";

/**
 * O que foi visto de uma sessão numa leitura. O estado do Claude e o envio são
 * locais e valem sempre; as fontes de fora ficam ausentes quando a consulta
 * falhou ou ainda não respondeu, para a última leitura válida continuar valendo.
 */
export type Observation = {
  claude: SessionStatus;
  /** Quando o Claude entrou nesse estado: distingue dois términos seguidos que a tela juntou. */
  claudeAt?: number;
  /** `null` = lido e sem PR. */
  pr?: PrSeen | null;
  /** Pior resultado dos builds da revisão atual do PR aberto, por servidor. */
  builds?: { sha: string } & Partial<Record<BuildProvider, Ci>>;
  qa?: { returns: number; back: MeproBack | null };
  /** HEAD local, só quando um SHA foi lido (comparação entre sessões). */
  head?: string;
  sent?: { at: number; kind?: DeliveryKind };
  issue?: "failed" | "uncertain";
  /** Fontes cuja base veio do disco e ainda não foram relidas nesta execução. */
  old?: Remote[];
};
const REMOTE = ["pr", "builds", "qa", "head"] as const;
type Remote = (typeof REMOTE)[number];

type ClaudeState = "input" | "finished" | "error" | "exited";
type Fact =
  | { type: "opened" | "closed"; origin: "app" }
  | { type: "claude"; origin: "claude"; state: ClaudeState }
  | { type: "mr"; origin: Provider; number: number; state: "open" | "reopened" | "merged" | "closed" }
  | { type: "revision"; origin: Provider; number: number; sha: string }
  | { type: "review"; origin: Provider; number: number; review: Review }
  | { type: "conflict"; origin: Provider; number: number; conflict: boolean }
  | { type: "ci"; origin: Provider; number: number; ci: Ci }
  | { type: "build"; origin: BuildProvider; ci: Ci }
  | { type: "head"; origin: "git"; sha: string }
  | { type: "qa"; origin: "mepro"; back: MeproBack }
  | { type: "delivery"; origin: "app"; result: "sent" | "failed" | "uncertain"; kind?: DeliveryKind };
/**
 * Um fato e quando o Maestro o observou (não quando aconteceu). `gap`: visto ao
 * reabrir o app, comparando com a leitura de antes de ele fechar.
 */
export type HistoryFact = Fact & { at: number; gap?: true };

const SHA = /^[a-f0-9]{7,64}$/i;
const short = (sha: string | null | undefined) => (sha && SHA.test(sha.trim()) ? sha.trim().toLowerCase().slice(0, 12) : undefined);
const known = (ci: Ci | undefined) => (ci && ci !== "none" ? ci : undefined);
const KINDS: readonly string[] = ["ci", "changes", "conflict", "comments", "mepro"];
const CLAUDE: readonly string[] = ["input", "finished", "error", "exited"];

export type ObserveInput = {
  session: Session;
  change?: ChangeState;
  build?: BuildState;
  /** O card da sessão foi lido no ME.PRO nesta execução (o `mepro` salvo pode ser de antes). */
  cardRead?: boolean;
  head?: string | null;
};

/** Só os campos permitidos saem daqui: é a única porta de entrada do histórico. */
export function observe({ session, change, build, cardRead, head }: ObserveInput): Observation {
  const seen: Observation = { claude: session.status, claudeAt: session.statusAt };
  if (change && "cr" in change) {
    const cr = change.cr;
    const sha = short(cr?.headSha);
    // PR sem SHA legível não é "sem PR": a leitura só não conta.
    if (!cr) seen.pr = null;
    else if (sha) seen.pr = { provider: cr.provider, number: cr.number, state: cr.state, review: cr.review, conflict: cr.conflict, sha, ci: cr.ciUnconfirmed ? undefined : known(cr.ci) };
    if (cr?.state === "open" && sha && build && "builds" in build && build.error === null) {
      seen.builds = { sha };
      const current = currentBuilds(cr, buildsOf(build));
      for (const provider of ["teamcity", "jenkins"] as const) {
        const ci = known(worstCi(...current.filter((b) => b.provider === provider).map((b) => b.ci)));
        if (ci) seen.builds[provider] = ci;
      }
    }
  }
  if (cardRead && session.mepro) seen.qa = { returns: session.mepro.returns, back: session.mepro.back ?? null };
  seen.head = short(head);
  if (session.feedback) {
    const kind = session.feedback.key.split(":")[0];
    seen.sent = { at: session.feedback.at, kind: KINDS.includes(kind) ? (kind as DeliveryKind) : undefined };
  }
  seen.issue = session.deliveryIssue;
  return seen;
}

function prFacts(before: PrSeen | null, now: PrSeen): Fact[] {
  const { provider: origin, number } = now;
  const same = before?.number === number && before.provider === origin;
  if (!same || before.state !== now.state) {
    const state = same && now.state === "open" ? "reopened" : now.state;
    return [{ type: "mr", origin, number, state }];
  }
  if (now.state !== "open") return [];
  const facts: Fact[] = [];
  if (before.sha !== now.sha) facts.push({ type: "revision", origin, number, sha: now.sha });
  if (before.review !== now.review) facts.push({ type: "review", origin, number, review: now.review });
  if (before.conflict !== now.conflict) facts.push({ type: "conflict", origin, number, conflict: now.conflict });
  if (now.ci && (before.ci !== now.ci || before.sha !== now.sha)) facts.push({ type: "ci", origin, number, ci: now.ci });
  return facts;
}

/**
 * Fatos entre duas leituras da mesma sessão. Sem leitura anterior de uma fonte,
 * a de agora só vira a base: o Maestro não sabe quando aquilo aconteceu.
 */
export function diffObservation(previous: Observation | undefined, next: Observation, at: number): HistoryFact[] {
  if (!previous) return [];
  const facts: (Fact & { gap?: true })[] = [];
  const remote = (source: Remote, found: Fact[]) => facts.push(...(previous.old?.includes(source) ? found.map((fact) => ({ ...fact, gap: true as const })) : found));
  if (previous.pr !== undefined && next.pr) remote("pr", prFacts(previous.pr, next.pr));
  if (previous.builds && next.builds) {
    for (const origin of ["teamcity", "jenkins"] as const) {
      const ci = next.builds[origin];
      if (ci && (previous.builds[origin] !== ci || previous.builds.sha !== next.builds.sha)) remote("builds", [{ type: "build", origin, ci }]);
    }
  }
  if (previous.head && next.head && previous.head !== next.head) remote("head", [{ type: "head", origin: "git", sha: next.head }]);
  if (previous.qa && next.qa?.back && next.qa.returns > previous.qa.returns) remote("qa", [{ type: "qa", origin: "mepro", back: next.qa.back }]);
  const again = previous.claudeAt !== undefined && next.claudeAt !== undefined && previous.claudeAt !== next.claudeAt;
  if ((next.claude !== previous.claude || again) && CLAUDE.includes(next.claude)) facts.push({ type: "claude", origin: "claude", state: next.claude as ClaudeState });
  if (next.sent && next.sent.at !== previous.sent?.at) facts.push({ type: "delivery", origin: "app", result: "sent", kind: next.sent.kind });
  if (next.issue && next.issue !== previous.issue) facts.push({ type: "delivery", origin: "app", result: next.issue });
  return facts.map((fact) => ({ ...fact, at }));
}

/** A base da próxima comparação: o que a leitura de agora não trouxe continua como estava. */
export function mergeObservation(previous: Observation | undefined, next: Observation): Observation {
  if (!previous) return next;
  let { pr, builds } = next;
  // CI sem confirmação na mesma revisão: vale o último resultado confirmado.
  if (pr && !pr.ci && previous.pr?.number === pr.number && previous.pr.sha === pr.sha) pr = { ...pr, ci: previous.pr.ci };
  if (builds && previous.builds?.sha === builds.sha) builds = { ...previous.builds, ...builds };
  const old = previous.old?.filter((source) => next[source] === undefined);
  return {
    ...next,
    pr: pr !== undefined ? pr : previous.pr,
    builds: builds ?? previous.builds,
    qa: next.qa ?? previous.qa,
    head: next.head ?? previous.head,
    sent: next.sent ?? previous.sent,
    old: old?.length ? old : undefined,
  };
}

type Stored = HistoryFact & { seq: number };
/** Histórico de uma sessão. Sem `seen`, ela já foi fechada e só resta a consulta. */
export type SessionLog = {
  projectId: string;
  /** Desde quando o Maestro observa a sessão. */
  since: number;
  seen?: Observation;
  events: Stored[];
  /** Sequência do fato mais novo já removido pela retenção. */
  cut?: number;
  /** Visto até esta sequência. Ausente = a aba ainda não foi visitada. */
  read?: number;
};
export type History = { version: 1; seq: number; sessions: Record<string, SessionLog> };
/** Fato com a sequência local, que ordena o que foi visto no mesmo milissegundo. */
export type HistoryEvent = Stored & { sessionId: string; projectId: string };

export const emptyHistory = (): History => ({ version: 1, seq: 0, sessions: {} });

const same = (a: unknown, b: unknown): boolean =>
  a === b || (!!a && !!b && typeof a === "object" && typeof b === "object" &&
    Object.keys({ ...a, ...b }).every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])));

/**
 * Uma passada da coleta sobre as sessões abertas. `known` são as que já existiam
 * antes de o histórico começar a olhar (abas reabertas com o app): elas ganham
 * a base sem o fato de abertura. Sem novidade, devolve o mesmo objeto.
 *
 * `watching` é a sessão na tela com a janela em foco. A primeira visita define a
 * marca de leitura; depois disso, só o que o Claude faz na frente da pessoa
 * avança a marca sozinho. O que vem de fora espera o "Marcar como visto".
 */
export function collect(history: History, inputs: ObserveInput[], at: number, known: ReadonlySet<string>, watching?: string): History {
  let { seq, sessions } = history;
  const put = (id: string, log: SessionLog) => {
    if (sessions === history.sessions) sessions = { ...sessions };
    sessions[id] = log;
  };
  const stamp = (facts: HistoryFact[]) => facts.map((fact) => ({ seq: ++seq, ...fact }));
  const open = new Set<string>();
  for (const input of inputs) {
    const { id, projectId } = input.session;
    open.add(id);
    const log = sessions[id];
    const next = observe(input);
    if (!log?.seen) {
      const opened: HistoryFact[] = log || known.has(id) ? [] : [{ type: "opened", origin: "app", at }];
      const events = [...(log?.events ?? []), ...stamp(opened)];
      put(id, { ...log, projectId, since: log?.since ?? at, seen: next, events, read: log?.read ?? (id === watching ? seq : undefined) });
      continue;
    }
    const facts = diffObservation(log.seen, next, at);
    const seen = mergeObservation(log.seen, next);
    const events = facts.length ? [...log.events, ...stamp(facts)] : log.events;
    let { read } = log;
    if (id === watching) {
      const upToDate = read !== undefined && read >= (log.events[log.events.length - 1]?.seq ?? 0);
      if (read === undefined || (upToDate && facts.length && facts.every((fact) => fact.type === "claude"))) read = seq;
    }
    if (facts.length || read !== log.read || !same(seen, log.seen)) put(id, { ...log, seen, events, read });
  }
  for (const [id, { seen, ...log }] of Object.entries(history.sessions)) {
    if (seen && !open.has(id)) put(id, { ...log, events: [...log.events, ...stamp([{ type: "closed", origin: "app", at }])] });
  }
  return sessions === history.sessions ? history : { ...history, seq, sessions };
}

/** Fatos de uma sessão, ou de todas, na ordem em que foram observados. */
export function eventsOf(history: History, sessionId?: string): HistoryEvent[] {
  return Object.entries(history.sessions)
    .filter(([id]) => sessionId === undefined || id === sessionId)
    .flatMap(([id, log]) => log.events.map((event) => ({ ...event, sessionId: id, projectId: log.projectId })))
    .sort((a, b) => a.seq - b.seq);
}

/** O último fato de fora do Claude: o estado dele a Central já mostra. */
export function lastFact(history: History, sessionId: string): HistoryEvent | undefined {
  return eventsOf(history, sessionId).reverse().find((e) => e.type !== "claude" && e.type !== "opened" && e.type !== "closed");
}

const SOURCE: Record<HistoryFact["origin"], string> = {
  app: "Maestro", claude: "Claude Code", github: "GitHub", gitlab: "GitLab", teamcity: "TeamCity", jenkins: "Jenkins", mepro: "ME.PRO", git: "Git local",
};
const CI_DID: Record<Ci, string> = { none: "sem resultado", running: "rodando", passed: "passou", failed: "falhou" };
const CLAUDE_DID: Record<ClaudeState, string> = { input: "Claude pediu sua resposta", finished: "Claude terminou", error: "Claude parou com erro", exited: "Claude saiu" };
const PR_STATE = { open: "aberto", reopened: "reaberto", merged: "mergeado", closed: "fechado" };
const NOTICE: Record<DeliveryKind, string> = { ci: " de CI", changes: " de revisão", conflict: " de conflito", comments: " dos comentários", mepro: " do retorno do card" };

function factText(e: HistoryFact): string {
  const pr = "number" in e ? `${crKind(e.origin)} ${crRef({ provider: e.origin, number: e.number })}` : "";
  switch (e.type) {
    case "opened": return "Sessão aberta";
    case "closed": return "Sessão fechada";
    case "claude": return CLAUDE_DID[e.state];
    case "mr": return `${pr} ${PR_STATE[e.state]}`;
    case "revision": return `Novo commit no ${pr}`;
    case "review": return e.review === "approved" ? `${pr} aprovado` : e.review === "changes" ? `Mudanças pedidas no ${pr}` : `Revisão do ${pr} voltou a pendente`;
    case "conflict": return e.conflict ? `Conflito no ${pr}` : `Conflito do ${pr} resolvido`;
    case "ci": return `CI do ${pr} ${CI_DID[e.ci]}`;
    case "build": return `Build ${CI_DID[e.ci]}`;
    case "head": return "Novo commit local";
    case "qa": return BACK_LABEL[e.back];
    case "delivery":
      if (e.result === "sent") return `Aviso${e.kind ? NOTICE[e.kind] : ""} entregue ao Claude`;
      return e.result === "failed" ? "Aviso ao Claude não foi entregue" : "Envio ao Claude incerto";
  }
}

/** Texto e fonte de um fato, montados na hora: o histórico não guarda rótulos. */
export function describeFact(event: HistoryFact): { text: string; source: string } {
  return { text: factText(event), source: SOURCE[event.origin] };
}

const DAY = 24 * 60 * 60 * 1000;
/** Vale o primeiro limite atingido. */
export const RETENTION = { days: 14, perSession: 300, total: 3000 };

/** Aplica a retenção. A sequência não volta: `cut` marca até onde a sessão perdeu fatos. */
export function prune(history: History, now: number): History {
  const kept = new Map<string, Stored[]>();
  for (const [id, log] of Object.entries(history.sessions))
    kept.set(id, log.events.filter((e) => e.at >= now - RETENTION.days * DAY).slice(-RETENTION.perSession));
  const all = [...kept.values()].flat().map((e) => e.seq).sort((a, b) => a - b);
  const floor = all.length > RETENTION.total ? all[all.length - RETENTION.total] : 0;
  let sessions = history.sessions;
  for (const [id, log] of Object.entries(history.sessions)) {
    const events = kept.get(id)!.filter((e) => e.seq >= floor);
    if (events.length === log.events.length && (events.length || log.seen)) continue;
    if (sessions === history.sessions) sessions = { ...sessions };
    const removed = log.events[log.events.length - events.length - 1];
    if (events.length || log.seen) sessions[id] = { ...log, events, cut: removed?.seq ?? log.cut };
    else delete sessions[id];
  }
  return sessions === history.sessions ? history : { ...history, sessions };
}

/** Fatos que chegaram depois da marca de leitura. Antes da primeira visita, nada é novo. */
export function unread(log: SessionLog | undefined): number {
  const read = log?.read;
  return read === undefined ? 0 : log!.events.filter((event) => event.seq > read).length;
}

/** "Marcar como visto": avança a marca até a sequência apresentada, nunca além do que existe nem para trás. */
export function markRead(history: History, sessionId: string, through: number): History {
  const log = history.sessions[sessionId];
  const read = Math.min(through, history.seq);
  if (!log || read <= (log.read ?? -1)) return history;
  return { ...history, sessions: { ...history.sessions, [sessionId]: { ...log, read } } };
}

/** Apaga fatos, bases e marcas de leitura; as abas abertas voltam a ser observadas do zero. A sequência continua. */
export const clearHistory = (history: History): History => ({ version: 1, seq: history.seq, sessions: {} });

type Rule = ((value: unknown) => boolean) | Shape;
/** Chave terminada em "?" é opcional: se vier fora da forma, só ela é descartada. */
type Shape = { [key: string]: Rule };

function clean<T>(shape: Shape, raw: unknown): T | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(shape)) {
    const key = name.replace(/\?$/, "");
    const value = (raw as Record<string, unknown>)[key];
    const ok = typeof rule === "function" ? (rule(value) ? value : undefined) : clean(rule, value);
    if (ok !== undefined) out[key] = ok;
    else if (key === name) return undefined;
  }
  return out as T;
}

const one = (...values: unknown[]) => (value: unknown) => values.includes(value);
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const sha = (value: unknown) => typeof value === "string" && SHA.test(value);
const provider = one("github", "gitlab");
const ci = one("running", "passed", "failed");
const stamp = { seq: count, at: count, "gap?": one(true) };
const EVENTS: Record<Fact["type"], Shape> = {
  opened: { origin: one("app") },
  closed: { origin: one("app") },
  claude: { origin: one("claude"), state: one(...CLAUDE) },
  mr: { origin: provider, number: count, state: one("open", "reopened", "merged", "closed") },
  revision: { origin: provider, number: count, sha },
  review: { origin: provider, number: count, review: one("pending", "approved", "changes") },
  conflict: { origin: provider, number: count, conflict: one(true, false) },
  ci: { origin: provider, number: count, ci },
  build: { origin: one("teamcity", "jenkins"), ci },
  head: { origin: one("git"), sha },
  qa: { origin: one("mepro"), back: one("qa", "reopened") },
  delivery: { origin: one("app"), result: one("sent", "failed", "uncertain"), "kind?": one(...KINDS) },
};
const SEEN: Shape = {
  claude: one("idle", "working", "input", "finished", "error", "exited", "paused"),
  "claudeAt?": count,
  "pr?": { provider, number: count, state: one("open", "merged", "closed"), review: one("pending", "approved", "changes"), conflict: one(true, false), sha, "ci?": ci },
  "builds?": { sha, "teamcity?": ci, "jenkins?": ci },
  "qa?": { returns: count, back: one("qa", "reopened", null) },
  "head?": sha,
  "sent?": { at: count, "kind?": one(...KINDS) },
  "issue?": one("failed", "uncertain"),
};

function readLog(raw: unknown): SessionLog | undefined {
  const log = clean<{ projectId: string; since: number; cut?: number; read?: number }>({ projectId: (v) => typeof v === "string", since: count, "cut?": count, "read?": count }, raw);
  if (!log) return undefined;
  const { seen: rawSeen, events } = raw as { seen?: { pr?: unknown }; events?: unknown };
  const seen = clean<Observation>(SEEN, rawSeen);
  if (seen && rawSeen?.pr === null) seen.pr = null;
  // A base vem de antes de o app fechar: o que mudar na primeira releitura entra marcado.
  if (seen) seen.old = REMOTE.filter((source) => seen[source] !== undefined);
  return {
    ...log,
    ...(seen && { seen }),
    events: (Array.isArray(events) ? events : []).flatMap((event) => {
      const type = (event as { type?: Fact["type"] } | null)?.type;
      const read = type && Object.prototype.hasOwnProperty.call(EVENTS, type) ? clean<Stored>({ ...stamp, type: one(type), ...EVENTS[type] }, event) : undefined;
      return read ? [read] : [];
    }).sort((a, b) => a.seq - b.seq),
  };
}

/**
 * Histórico lido do disco, refeito campo a campo: o que não tem a forma certa
 * fica de fora. `null` = gravado por uma versão mais nova (não regravar por cima).
 */
export function readHistory(saved: unknown): History | null {
  const { version, seq, sessions } = (saved && typeof saved === "object" ? saved : {}) as { version?: unknown; seq?: unknown; sessions?: unknown };
  if (typeof version === "number" && version > 1) return null;
  const history = emptyHistory();
  if (version !== 1 || !sessions || typeof sessions !== "object") return history;
  for (const [id, raw] of Object.entries(sessions)) {
    const log = readLog(raw);
    if (log) history.sessions[id] = log;
  }
  history.seq = Math.max(count(seq) ? (seq as number) : 0, ...Object.values(history.sessions).map((log) => log.events[log.events.length - 1]?.seq ?? 0));
  return history;
}
