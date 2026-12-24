/**
 * Página de MRs: os MRs da pessoa e os pedidos de revisão de colegas, separados
 * por quem precisa agir. Só o MR conta aqui, com as regras da linha do tempo
 * (`deliverySteps`): o que o Claude pede na conversa é de Precisa de você.
 */
import type { Project, Session } from "../types";
import { BUILD_NAME, buildHint, crKind, crOf, crRef, currentBuilds, buildsOf, heldByReviewer, observedCr, worstCi, type Build, type BuildState, type ChangeRequest, type ChangeState, type Ci } from "./board";
import { currentStep, deliverySteps, type Step } from "./deliverySteps";
import { needsReview, reviewLabel, type ReviewItem } from "./reviewInbox";

export type MrGroup = "back" | "review" | "ready" | "waiting" | "merged";
export const MR_GROUPS: { id: MrGroup; name: string; hint: string }[] = [
  { id: "back", name: "Devolvidos para você", hint: "Comentário, build ou conflito para resolver" },
  { id: "review", name: "Para você revisar", hint: "Colegas pediram a sua revisão" },
  { id: "ready", name: "Prontos para merge", hint: "Aprovados, sem nada segurando" },
  { id: "waiting", name: "Esperando revisão", hint: "Nada a fazer agora" },
  { id: "merged", name: "Mergeados", hint: "Já entraram na branch de destino" },
];

export type CellTone = "success" | "danger" | "attention" | "talk" | "working" | "calm";
export type Cell = { tone: CellTone; icon: "passed" | "failed" | "running" | "waiting" | "comments" | "review" | "merged"; text: string; /** A segunda linha: quem falou o quê, qual build. */ said?: string };

/** MR da pessoa que ainda não tem tarefa aqui (`my_loose_mrs`). */
export type LooseMr = { localProjectId: string | null; change: ChangeRequest };

/** Um MR da pessoa. Os pedidos de colegas vêm de `useIncomingReviews`. */
export type MrRow = {
  id: string;
  /** A tarefa dele, se houver. */
  session: Session | null;
  projectId: string | null;
  /** O projeto no app ou, sem ele, o repositório. */
  repo: string;
  cr: ChangeRequest; ref: string;
  group: Exclude<MrGroup, "review">;
  /** Falso para o MR de outra pessoa que uma tarefa acompanha. */
  mine: boolean;
  steps: Step[];
  review: { who: string; said: string; tone: CellTone };
  talk: Cell; ci: Cell;
  /** A situação em uma frase, para a lista estreita. */
  brief: { tone: CellTone; text: string };
  changedAt: number | null;
  /** `open` abre o MR ao lado; `merge` abre a página dele no GitLab. */
  action: { id: "open" | "merge"; label: string } | null;
};

type Input = {
  sessions: Session[];
  states: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  projects: Project[];
  loose?: LooseMr[];
};

/** "ME.PRO PI-1 - Título" vira "Título": a chave tem coluna própria. */
export const requestTitle = (title: string) => title.replace(/^ME\.PRO\s+\S+\s+-\s+/i, "");

/** Texto de várias linhas em uma só. */
export const line = (text: string) => text.replace(/\s+/g, " ").trim();

function ciCell(cr: ChangeRequest, step: Step | undefined, builds: BuildState | undefined): Cell {
  const seen = currentBuilds(cr, buildsOf(builds));
  const worst = worstCi(cr.ci, ...seen.map((b) => b.ci));
  const build = seen.find((b) => b.ci === worst) ?? seen[0];
  const said = build ? `${BUILD_NAME[build.provider]} #${build.number}` : undefined;
  if (worst === "failed") return step?.state === "run" ? { tone: "working", icon: "running", text: "Corrigindo", said } : { tone: "danger", icon: "failed", text: "Falhou", said };
  if (step?.state === "run") return { tone: "working", icon: "running", text: "Rodando", said };
  if (step?.state === "done" && worst === "passed") return { tone: "success", icon: "passed", text: "Passou", said };
  if (step?.state === "now" || step?.state === "you") return { tone: "calm", icon: "waiting", text: "Aguardando", said };
  return { tone: "calm", icon: "waiting", text: "Sem CI" };
}

const people = (names: string[]) => (names.length > 1 ? `${names[0]} e mais ${names.length - 1}` : names[0]);

function reviewOf(cr: ChangeRequest): MrRow["review"] {
  const asked = people(cr.reviewers ?? []);
  if (cr.review === "changes") return { who: asked ?? "Revisor", said: "Pediu mudanças", tone: "talk" };
  if (cr.approvedBy.length) return { who: people(cr.approvedBy), said: cr.approvedBy.length > 1 ? "Aprovaram" : "Aprovou", tone: "success" };
  if (cr.review === "approved") return { who: asked ?? "Aprovado", said: asked ? "Aprovado" : "", tone: "success" };
  return { who: asked ?? "Sem revisor", said: cr.draft ? "Rascunho" : asked && cr.state === "open" ? "Falta revisar" : "", tone: "calm" };
}

function talkCell(cr: ChangeRequest, step: Step | undefined): Cell {
  const n = cr.threads?.length ?? 0;
  if (step?.state === "run") return { tone: "working", icon: "running", text: "Corrigindo", said: threadSaid(cr) };
  if (n) return { tone: "talk", icon: "comments", text: `${n} a resolver`, said: threadSaid(cr) };
  if (cr.blocker === "discussions" && !cr.threads) return { tone: "talk", icon: "comments", text: "A resolver", said: "" };
  if (heldByReviewer(cr)) return { tone: "calm", icon: "waiting", text: "Com o revisor", said: "Falta fechar a conversa" };
  return { tone: "calm", icon: "comments", text: cr.comments ? countOf(cr.comments) : "Nenhum", said: "" };
}

/**
 * Um ponto da linha do tempo do MR. todo: ainda não. now: é a vez. run: rodando.
 * done: feito. seen: só informa. fail, warn e talk: quebrou, trava ou alguém pediu.
 */
export type TrackPoint = {
  id: "ci" | "comments" | "approval" | "merge"; label: string;
  state: "todo" | "now" | "run" | "done" | "seen" | "fail" | "warn" | "talk";
  count?: number;
  /** O mesmo por extenso. */
  tip: string;
  url?: string;
};
const CI_SAID: Record<Ci, string> = { none: "aguardando", passed: "passou", failed: "falhou", running: "rodando" };
const countOf = (n: number) => `${n} ${n === 1 ? "comentário" : "comentários"}`;

function ciPoint(cr: ChangeRequest, builds: Build[]): TrackPoint {
  const kind = crKind(cr.provider);
  // O resultado de outro commit não vale para este.
  const seen = builds.map((b) => { const hint = buildHint(b, cr); return { b, ci: hint ? "none" as const : b.ci, more: hint ?? b.statusText }; });
  const all: Ci[] = [...(cr.ci === "none" ? [] : [cr.ci]), ...seen.map((x) => x.ci)];
  const worst = worstCi(...all);
  const state = worst === "failed" ? "fail" : worst === "running" ? "run" : all.length && !all.includes("none") && !cr.ciUnconfirmed ? "done" : "todo";
  const said = [...(cr.ci === "none" ? [] : [`CI ${CI_SAID[cr.ci]}`]), ...seen.map(({ b, ci, more }) => `${BUILD_NAME[b.provider]} ${CI_SAID[ci]} (${b.name} #${b.number}${more ? `: ${more}` : ""})`)];
  return { id: "ci", label: "CI", state, tip: said.join(". ") || `Sem CI neste ${kind}`, url: (seen.find((x) => x.ci === worst) ?? seen[0])?.b.webUrl || undefined };
}

/** O acompanhamento do MR aberto em Tarefas: sempre os quatro pontos, na mesma ordem. Mergeado não tem mais o que acompanhar. */
export function crTrack(cr: ChangeRequest, builds: BuildState | undefined, merge?: Step): TrackPoint[] {
  if (cr.state !== "open") return [];
  const open = cr.threads?.length ?? 0;
  const held = open > 0 || (cr.blocker === "discussions" && !cr.threads);
  const by = cr.approvedBy.join(", ");
  const approved = by || cr.review === "approved";
  return [
    ciPoint(cr, buildsOf(builds)),
    { id: "comments", label: "Comentários", state: held ? "talk" : cr.comments ? "seen" : "todo", count: open || cr.comments || undefined,
      tip: open ? `${countOf(open)} a resolver, ${cr.comments} no total` : held ? "Discussões abertas" : cr.comments ? countOf(cr.comments) : "Sem comentários" },
    { id: "approval", label: "Aprovação", state: cr.review === "changes" ? "talk" : approved ? "done" : "todo",
      tip: cr.review === "changes" ? "Mudanças pedidas" : by ? `Aprovado por ${by}` : approved ? "Aprovado" : cr.draft ? "Rascunho, ainda sem aprovação" : "Sem aprovação" },
    { id: "merge", label: "Merge", state: cr.conflict || cr.blocker === "rebase" ? (merge?.state === "run" ? "run" : "warn") : merge?.state === "now" ? "now" : "todo", tip: merge?.hint ?? (conflictSaid(cr) || "Ainda não") },
  ];
}

/** Uma frase de cada motivo que o MR pode ter: quem comentou, o build que caiu e o conflito. */
export const threadSaid = (cr: ChangeRequest) => {
  const [thread] = cr.threads ?? [];
  return thread ? line(`${thread.author || "Alguém"}: ${thread.body}`) : "";
};
export const buildSaid = (cr: ChangeRequest, builds: BuildState | undefined) => {
  const failed = currentBuilds(cr, buildsOf(builds)).find((b) => b.ci === "failed");
  return failed ? line(`${failed.name} #${failed.number}${failed.statusText ? `: ${failed.statusText}` : ""}`) : "";
};
export const conflictSaid = (cr: ChangeRequest) => (cr.conflict ? `Conflito com ${cr.targetBranch}` : cr.blocker === "rebase" ? `Precisa de rebase com ${cr.targetBranch}` : "");

const TONE = { danger: "danger", talk: "talk", attention: "attention" } as const;

function rowOf(id: string, session: Session | null, state: ChangeState | undefined, builds: BuildState | undefined, project: Project | undefined): MrRow | null {
  const cr = observedCr(state);
  if (!cr || cr.state === "closed") return null;
  const mine = !!crOf(state);
  // Pedido ou erro na conversa não é do MR: aqui só interessa se o Claude está corrigindo.
  const steps = deliverySteps({ session: { ...session, id, unseen: false, opening: undefined, status: session?.status === "working" ? "working" : "idle" } as Session, state, builds, qa: false });
  const step = (x: Step["id"]) => steps.find((y) => y.id === x);
  const [talks, merge, ci] = [step("review"), step("merge"), step("ci")];
  const back = [talks, merge, ci].find((x) => x?.state === "you");
  const ready = mine && merge?.state === "now";
  const now = currentStep(steps);
  return {
    id, session, projectId: project?.id ?? null, repo: project?.name ?? cr.gitlab?.project?.split("/").pop() ?? "", cr, ref: crRef(cr), mine, steps,
    group: cr.state === "merged" ? "merged" : back ? "back" : ready ? "ready" : "waiting",
    review: reviewOf(cr), talk: talkCell(cr, talks), ci: ciCell(cr, ci, builds),
    brief: cr.state === "merged" ? { tone: "success", text: `Entrou em ${cr.targetBranch}` }
      : back ? { tone: TONE[back.tone ?? "attention"], text: back.hint ?? "" }
      : ready ? { tone: "success", text: `Pode entrar em ${cr.targetBranch}` }
      : { tone: now?.state === "run" ? "working" : "calm", text: now?.hint ?? "Esperando revisão" },
    changedAt: Date.parse(cr.updatedAt ?? "") || null,
    action: cr.state === "merged" ? null
      : back ? { id: "open", label: back === talks ? (cr.threads?.length === 1 ? "Ver comentário" : "Ver comentários") : back === merge ? "Ver conflito" : cr.ci === "failed" ? "Ver CI" : "Ver build" }
      : ready ? { id: "merge", label: "Fazer merge" } : null,
  };
}

/** "grupo/repo!7", igual em toda leitura do mesmo MR do GitLab. */
export const mrKey = (cr: ChangeRequest) => (cr.gitlab?.project ? `${cr.gitlab.project}!${cr.number}`.toLowerCase() : null);

/** As linhas na ordem da página: por grupo e, no grupo, o que mudou por último primeiro. */
export function changeRows({ sessions, states, builds, projects, loose = [] }: Input): MrRow[] {
  const find = (id: string | null) => projects.find((p) => p.id === id);
  const own = sessions.flatMap((s) => rowOf(s.id, s, states[s.id], builds[s.id], find(s.projectId)) ?? []);
  const known = new Set(own.map((r) => mrKey(r.cr)));
  const rest = loose.filter(({ change }) => !known.has(mrKey(change)))
    .flatMap(({ change, localProjectId }) => rowOf(`mr:${mrKey(change)}`, null, { cr: change }, undefined, find(localProjectId)) ?? []);
  const order = MR_GROUPS.map((g) => g.id);
  return [...own, ...rest].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || (b.changedAt ?? 0) - (a.changedAt ?? 0));
}

/** Situação do pedido de um colega. O app não lê o CI dele. */
export function requestCell(mr: ReviewItem): Cell {
  const label = reviewLabel(mr);
  return { tone: mr.done ? "success" : "talk", icon: mr.done ? "passed" : "review", text: label === "Revisar" ? "Com você" : label };
}

/** MRs em aberto, seus e para revisar: a contagem da barra lateral. */
export const countOpen = (rows: MrRow[], reviews: ReviewItem[]) => rows.filter((r) => r.group !== "merged").length + reviews.filter(needsReview).length;

/**
 * Linha do tempo do MR de um colega. Sem CI: o app não lê o dele, e uma etapa
 * parada diria o contrário. `qa` quando o MR tem card do ME.PRO.
 */
export function requestSteps(mr: ReviewItem, qa: boolean): Step[] {
  const reviewed = mr.done || mr.myApproval === "present";
  const hint = mr.myApproval === "present" ? "Aprovado por você" : mr.done ? "Concluído aqui" : requestCell(mr).text;
  return [
    { id: "code", label: "Código", state: "done" },
    { id: "mr", label: `MR !${mr.iid}`, state: "done" },
    reviewed ? { id: "review", label: "Revisão", state: "done", hint }
      : needsReview(mr) && !mr.stale ? { id: "review", label: "Revisão", state: "you", tone: "talk", hint }
      : { id: "review", label: "Revisão", state: "now", hint },
    { id: "merge", label: "Merge", state: reviewed ? "now" : "todo" },
    ...(qa ? [{ id: "qa", label: "QA", state: "todo" } as Step] : []),
  ];
}
