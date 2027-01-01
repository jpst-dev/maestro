/**
 * Situação de entrega de cada sessão, juntando o estado do Claude (hooks)
 * com o do PR/MR da branch (GitHub ou GitLab) e os builds do TeamCity/Jenkins:
 * Parada → Trabalhando → Precisa de você → Em revisão → Pronto para merge.
 */
import { needsYou, lookOf, LOOK_LABEL } from "./attention";
import { backKey, BACK_LABEL } from "./mepro";
import type { ProjectBuilds, Session } from "../types";
import { EDITION } from "./edition";

export const DEFAULT_GITLAB_URL = EDITION.defaults.gitlabUrl;
export const DEFAULT_GITHUB_URL = "https://github.com";

export type Provider = "github" | "gitlab";
export type Ci = "none" | "running" | "passed" | "failed";
export type Review = "pending" | "approved" | "changes";

/** Fio de revisão aberto esperando quem abriu o MR (só o GitLab preenche). */
export type ReviewThread = {
  id: string;
  author: string;
  path: string | null;
  line: number | null;
  /** Primeiro comentário, cortado em 600 caracteres. */
  body: string;
  replies: number;
  /** Id do último comentário: um comentário novo muda o pedido ao Claude. */
  lastNote: number;
  /** Exigida para responder ao fio. */
  lastNoteVersion?: string | null;
  lastAuthor?: string | null;
  lastBody?: string | null;
  webUrl: string;
};

/** A versão autorizada pertence à última fala, nunca ao resumo do início do fio. */
export const completeReplyThread = (thread: ReviewThread | undefined): thread is ReviewThread =>
  !!(thread?.lastNote && thread.lastNoteVersion?.trim() && thread.lastAuthor?.trim() && thread.lastBody?.trim());

export type GitlabIdentity = {
  role: "self" | "other" | "unknown";
  accountId: number;
  instance: string;
  project: string;
  projectId: number;
  iid: number;
  branch: string;
  targetBranch: string;
  headSha: string;
  mergeCommitSha: string | null;
};

/** PR do GitHub ou MR do GitLab, como o backend devolve (`review_status`). */
export type ChangeRequest = {
  gitlab?: GitlabIdentity;
  provider: Provider;
  /** Número do PR (#12) ou iid do MR (!12). */
  number: number;
  title: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  webUrl: string;
  targetBranch: string;
  /** Último commit da branch. */
  headSha: string;
  conflict: boolean;
  /** GitLab has finished checking this version for conflicts. */
  conflictChecked?: boolean;
  /** O que mais segura o merge: "discussions", "rebase" ou uma regra do projeto no GitLab (`mergeRule`). */
  blocker: string | null;
  review: Review;
  approvedBy: string[];
  /** Quem foi chamado para revisar. */
  reviewers?: string[];
  updatedAt?: string | null;
  comments: number;
  /**
   * Fios abertos com o último comentário de outra pessoa. `null`/ausente:
   * não lido (GitHub, falha na consulta ou leitura de uma versão antiga).
   */
  threads?: ReviewThread[] | null;
  ci: Ci;
  ciUnconfirmed?: boolean;
};

export type TokenInfo = { userId?: number; username: string | null; name: string | null; scopes: string[]; expiresAt: string | null };

/** Uma origem sem integração não equivale a uma consulta que não encontrou MR. */
export type ReviewLookup = { cr: ChangeRequest | null; originId: string } | { unsupported: true };
export type ChangeState = { unsupported: true } | { loading: true } | { cr: ChangeRequest | null; originId?: string; readOnly?: boolean; baseNotice?: {key:string; label:string} } | { error: string };

/** O MR de outra pessoa continua visível como referência, sem efeitos de autoria. */
export const observedCr = (state: ChangeState | undefined) => state && "cr" in state ? state.cr : null;
export function crOf(state: ChangeState | undefined): ChangeRequest | null {
  if (!state || !("cr" in state) || state.readOnly) return null;
  const cr = state.cr;
  return cr?.provider === "gitlab" && cr.gitlab?.role !== "self" ? null : cr;
}

export function sameReplyTarget(a: ChangeRequest, b: ChangeRequest | null): boolean {
  return a.provider === "gitlab" && b?.provider === "gitlab" && a.state === "open" && b.state === "open" &&
    a.number === b.number && a.targetBranch === b.targetBranch && sameGitlabMr(a, b);
}

function sameGitlabMr(a: ChangeRequest, b: ChangeRequest) {
  const x = a.gitlab, y = b.gitlab;
  return x?.role === "self" && y?.role === "self" && x.accountId === y.accountId &&
    x.instance === y.instance && x.projectId === y.projectId && x.project === y.project &&
    x.branch === y.branch && x.iid === y.iid && x.targetBranch === y.targetBranch;
}

export function sameReview(a: ChangeRequest | null, b: ChangeRequest | null): boolean {
  if (!a || !b) return a === b;
  if (a.provider !== b.provider || a.number !== b.number || a.headSha !== b.headSha ||
      a.state !== b.state || a.draft !== b.draft || a.targetBranch !== b.targetBranch) return false;
  return a.provider === "github" || (sameGitlabMr(a, b) && a.gitlab?.mergeCommitSha === b.gitlab?.mergeCommitSha);
}

export type BuildProvider = "teamcity" | "jenkins";

/** Último build da branch no TeamCity ou no Jenkins (`build_status`). */
export type Build = {
  provider: BuildProvider;
  /** O que está configurado no projeto (id da configuração ou caminho do job). */
  config: string;
  name: string;
  /** Id do build no TeamCity, URL do build no Jenkins. */
  id: string;
  number: string;
  ci: Ci;
  webUrl: string;
  revision: string | null;
  statusText: string | null;
};

/** Builds de uma sessão: carregando, os achados (e o primeiro erro) ou nada configurado. */
export type BuildState = { loading: true } | { builds: Build[]; error: string | null; expected?: ProjectBuilds };

export const buildsOf = (state: BuildState | undefined): Build[] => (state && "builds" in state ? state.builds : []);

export const BUILD_NAME: Record<BuildProvider, string> = { teamcity: "TeamCity", jenkins: "Jenkins" };

const WAITING_BUILD = "Aguardando build atual";
const UNKNOWN_REVISION = "Revisão não confirmada";

export function fullSha(value: string | null): string | null {
  const sha = value?.trim().toLowerCase();
  return sha && /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(sha) && !/^0+$/.test(sha) ? sha : null;
}

/** Sem SHA completo do commit, a branch sozinha não confirma a revisão. */
export function classifyBuild(build: Build, headSha: string | null): "current" | "stale" | "unknown" {
  const revision = fullSha(build.revision);
  const head = fullSha(headSha);
  if (!revision || !head || revision.length !== head.length) return "unknown";
  return revision === head ? "current" : "stale";
}

export function currentBuilds(cr: ChangeRequest | null, builds: Build[]): Build[] {
  return cr?.state === "open" ? builds.filter((b) => classifyBuild(b, cr.headSha) === "current") : [];
}

export function buildHint(build: Build, cr: ChangeRequest | null): string | null {
  const revision = classifyBuild(build, cr?.state === "open" ? cr.headSha : null);
  return revision === "unknown" ? UNKNOWN_REVISION : revision === "stale" ? WAITING_BUILD : null;
}

export function buildBlocker(open: ChangeRequest, state: BuildState | undefined): string | null {
  if (open.ciUnconfirmed) return UNKNOWN_REVISION;
  if (!state) return null;
  if ("loading" in state) return WAITING_BUILD;
  const { builds, error, expected } = state;
  const revisions = builds.map((b) => classifyBuild(b, open.headSha));
  if (error !== null || revisions.includes("unknown")) return UNKNOWN_REVISION;
  if (revisions.includes("stale") || builds.some((b) => b.ci === "none")) return WAITING_BUILD;
  if (expected) {
    for (const provider of ["teamcity", "jenkins"] as const) {
      const found = new Set(builds.filter((b) => b.provider === provider).map((b) => b.config));
      if (expected[provider].some((job) => job.trim() && !found.has(job.trim()))) return WAITING_BUILD;
    }
  }
  return null;
}

/** O pior entre vários resultados: falhou > rodando > passou > nada. */
export function worstCi(...list: Ci[]): Ci {
  for (const ci of ["failed", "running", "passed"] as const) if (list.includes(ci)) return ci;
  return "none";
}

/**
 * Chave do aviso de CI: PR + commit, mais os builds de fora que falharam
 * (um build novo no TeamCity/Jenkins gera aviso novo). `null` se nada falhou.
 */
export function ciKey(cr: ChangeRequest | null, builds: Build[] = []): string | null {
  if (cr?.state !== "open") return null;
  const failed = currentBuilds(cr, builds).filter((b) => b.ci === "failed");
  if (cr.ci !== "failed" && failed.length === 0) return null;
  const base = feedbackKey("ci", cr);
  return failed.length ? `${base}:b=${failed.map((b) => `${b.provider}#${b.id}`).sort().join(",")}` : base;
}

export type Lane = "idle" | "working" | "action" | "review" | "ready" | "merged";

/** Tom do rótulo do cartão (cor + forma). */
export type Tone = "attention" | "danger" | "working" | "neutral" | "success" | "merged";

export type CardStatus = { lane: Lane; label: string; tone: Tone };

/** Prefixo do número: !12 no GitLab, #12 no GitHub. */
export const crRef = (cr: Pick<ChangeRequest, "provider" | "number">) => `${cr.provider === "gitlab" ? "!" : "#"}${cr.number}`;
export const crKind = (provider: Provider) => (provider === "gitlab" ? "MR" : "PR");

const STATE_LABEL: Record<ChangeRequest["state"], string> = { open: "aberto", merged: "mergeado", closed: "fechado" };

/** Rodapé do cartão: "PR #52 · aberto", "MR !42 · rascunho" ou "sem PR ainda". */
export function crFooter(cr: ChangeRequest | null): string {
  if (!cr) return "sem PR ainda";
  const state = cr.state === "open" && cr.draft ? "rascunho" : STATE_LABEL[cr.state];
  return `${crKind(cr.provider)} ${crRef(cr)} · ${state}`;
}

/** Chave de um aviso ao Claude: tipo + PR + commit (um push novo gera outra). */
export const feedbackKey = (kind: "ci" | "changes" | "conflict", cr: Pick<ChangeRequest, "number" | "headSha">) => `${kind}:${cr.number}:${cr.headSha}`;

/**
 * Chave do pedido pelos comentários abertos: MR + último comentário. Um
 * comentário novo gera outra, mesmo sem push; um push não muda nada.
 */
export function threadsKey(cr: Pick<ChangeRequest, "number" | "threads">): string | null {
  const t = cr.threads;
  if (!t?.length) return null;
  return `comments:${cr.number}:${Math.max(...t.map((x) => x.lastNote))}`;
}

/** "1 comentário a resolver", "3 comentários a resolver" */
export const threadsLabel = (n: number) => `${n} ${n === 1 ? "comentário" : "comentários"} a resolver`;

/** "Marina em FrsService.cs:142" */
export const threadWhere = (t: Pick<ReviewThread, "author" | "path" | "line">) =>
  `${t.author || "alguém"}${t.path ? ` em ${t.path.split("/").pop()}${t.line ? `:${t.line}` : ""}` : ""}`;

/** Fios lidos e todos respondidos, mas o merge espera quem revisa marcar como resolvido. */
export const heldByReviewer = (cr: ChangeRequest) => cr.blocker === "discussions" && !!cr.threads && !cr.threads.length;
export const HELD = "Revisor precisa resolver";

const RULE: Record<string, string> = { ci: "Falta o pipeline", approval: "Falta outra aprovação", rule: "O GitLab segura o merge" };
/** A regra do projeto que ainda segura um MR já aprovado. */
export const mergeRule = (cr: ChangeRequest): string | null => RULE[cr.blocker ?? ""] ?? null;

export const FIXING: Record<"ci" | "build" | "changes" | "conflict" | "comments" | "qa", string> = { ci: "Corrigindo CI", build: "Corrigindo build", qa: "Tratando o retorno", changes: "Ajustando review", conflict: "Resolvendo conflito", comments: "Ajustando comentários" };

/** Raia e rótulo de uma sessão. O que pede ação vem primeiro. */
export function cardStatus(session: Pick<Session, "status" | "unseen" | "feedback" | "mepro">, cr: ChangeRequest | null, buildState?: BuildState | Build[]): CardStatus {
  const look = lookOf(session);
  // O card voltou do QA ou foi reaberto: vale mais que o MR, que já pode estar mergeado.
  const back = session.mepro?.back;
  if (back && session.mepro) {
    if (look === "working" && session.feedback?.key === backKey(session.mepro)) return { lane: "working", label: "Tratando o retorno", tone: "working" };
    if (look !== "error") return { lane: "action", label: BACK_LABEL[back], tone: "attention" };
  }
  if (cr?.state === "merged") return { lane: "merged", label: "Mergeado", tone: "merged" };
  if (look === "input") return { lane: "action", label: "Precisa de você", tone: "attention" };
  if (look === "error") return { lane: "action", label: "Erro", tone: "danger" };

  const open = cr?.state === "open" ? cr : null;
  const state = Array.isArray(buildState) ? { builds: buildState, error: null } : buildState;
  const builds = buildsOf(state);
  const ciFailed = ciKey(open, builds);
  const ciLabel = open?.ci === "failed" ? "CI falhou" : "Build falhou";
  // O Claude recebeu o aviso e está corrigindo: a vez é dele, não sua.
  if (ciFailed) {
    if (look === "working" && session.feedback?.key === ciFailed) return { lane: "working", label: open?.ci === "failed" ? FIXING.ci : FIXING.build, tone: "working" };
    return { lane: "action", label: ciLabel, tone: "danger" };
  }
  if (open) {
    const threads = threadsKey(open);
    const kind = threads ? "comments" : open.review === "changes" ? "changes" : open.conflict ? "conflict" : null;
    const key = kind === "comments" ? threads : kind ? feedbackKey(kind, open) : null;
    if (kind && look === "working" && session.feedback?.key === key) return { lane: "working", label: FIXING[kind], tone: "working" };
    if (open.conflict) return { lane: "action", label: "Conflito", tone: "attention" };
    if (threads) return { lane: "action", label: threadsLabel(open.threads!.length), tone: "attention" };
    if (open.review === "changes") return { lane: "action", label: "Mudanças pedidas", tone: "attention" };
    // Lidos e todos respondidos: a vez é de quem revisa, não sua.
    if (open.blocker === "discussions" && !open.threads) return { lane: "action", label: "Discussões abertas", tone: "attention" };
    if (open.blocker === "rebase") return { lane: "action", label: "Precisa de rebase", tone: "attention" };
  }
  if (look === "working") return { lane: "working", label: "Trabalhando", tone: "working" };
  if (needsYou(session)) return { lane: "action", label: "Terminou", tone: "attention" };
  // Sem PR e com o Claude parado: raia própria, para Trabalhando mostrar só quem trabalha.
  // "Pronta" ali parecia "terminada".
  if (!open) return { lane: "idle", label: look === "ready" ? "Parada" : LOOK_LABEL[look], tone: "neutral" };
  if (open.draft) return { lane: "review", label: "Rascunho", tone: "neutral" };
  if (heldByReviewer(open)) return { lane: "review", label: HELD, tone: "neutral" };
  const blocker = buildBlocker(open, state);
  if (blocker) return { lane: "review", label: blocker, tone: "neutral" };
  const ci = worstCi(open.ci, ...currentBuilds(open, builds).map((b) => b.ci));
  if (ci === "running") return { lane: "review", label: "CI rodando", tone: "neutral" };
  const rule = open.review === "approved" && mergeRule(open);
  if (rule) return { lane: "review", label: rule, tone: "neutral" };
  if (open.review === "approved") return { lane: "ready", label: ci === "passed" ? "Pronto" : "Aprovado", tone: "success" };
  return { lane: "review", label: "Esperando review", tone: "neutral" };
}

/** Só a página Tarefas e a fila de decisões recebem esta projeção. */
export function pendingBase(session: Session, state: ChangeState | undefined) {
  if (session.status === "working") return;
  if (!state || !("cr" in state) || state.readOnly || (state.cr && crOf(state)?.state !== "open")) return;
  return state.baseNotice;
}

/** MR visível com autoria pendente não vira uma decisão de CI, conflito ou revisão. */
export function reviewCardStatus(session: Session, state: ChangeState | undefined, builds?: BuildState): CardStatus {
  const status = cardStatus(session, crOf(state), builds);
  const cr = observedCr(state);
  const base = pendingBase(session, state);
  if (base && (status.lane === "review" || status.lane === "idle" || status.label === "Conflito" || status.label === "Precisa de rebase"))
    return {lane:"action", label:base.label, tone:"attention"};
  if (status.lane === "idle" && cr?.state === "open" && cr.provider === "gitlab" && (cr.gitlab?.role ?? "unknown") === "unknown") {
    return { lane: "review", label: "Autoria não confirmada", tone: "neutral" };
  }
  return status;
}

const DAY = 24 * 60 * 60 * 1000;

/** Dias até o token vencer (vence no fim do dia `expiresAt`, AAAA-MM-DD). */
export function daysToExpire(expiresAt: string | null, now = Date.now()): number | null {
  if (!expiresAt) return null;
  const end = Date.parse(`${expiresAt}T23:59:59`);
  if (Number.isNaN(end)) return null;
  return Math.floor((end - now) / DAY);
}

/** Aviso de vencimento a partir de 14 dias antes. */
export function expiryWarning(expiresAt: string | null, now = Date.now(), name = "GitLab"): string | null {
  const days = daysToExpire(expiresAt, now);
  if (days === null || days > 14) return null;
  if (days < 0) return `O token do ${name} venceu`;
  if (days === 0) return `O token do ${name} vence hoje`;
  return `O token do ${name} vence em ${days} ${days === 1 ? "dia" : "dias"}`;
}

/**
 * Aviso do sistema para comentários novos de revisão no MR da sessão. Na
 * primeira leitura de cada sessão só guarda a chave (abrir o app não avisa
 * de novo o que já estava lá); depois, cada chave nova avisa uma vez.
 */
export function threadNotice(
  seen: Map<string, string | null>,
  s: Pick<Session, "id" | "title">,
  cr: ChangeRequest | null,
  watching: boolean,
  projectName?: string,
): { title: string; body: string } | null {
  const key = cr?.state === "open" ? threadsKey(cr) : null;
  const first = !seen.has(s.id);
  const before = seen.get(s.id);
  seen.set(s.id, key);
  if (first || !key || key === before || watching || !cr?.threads?.length) return null;
  const n = cr.threads.length;
  const last = cr.threads.reduce((a, b) => (b.lastNote > a.lastNote ? b : a));
  return {
    title: projectName ? `${projectName} · ${s.title}` : s.title,
    body: `${n === 1 ? "1 comentário a resolver" : `${n} comentários a resolver`} no ${crKind(cr.provider)} ${crRef(cr)}: ${threadWhere(last)}`,
  };
}
