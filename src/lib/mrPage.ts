/** O MR aberto na página de MRs: o que falta para o merge e onde está cada conversa. */
import { buildsOf, currentBuilds, type BuildState, type ChangeRequest, type Ci } from "./board";
import { agentName } from "./codex";
import { READY, type Step } from "./deliverySteps";
import { conflictSaid, crTrack, hasParts, type CellTone, type MrRow, type MrTab, type TrackPoint } from "./mrList";
import type { Patch, Position } from "./reviewSession";

export type Talk = {
  id: string; path: string | null; line: number | null; side: "new" | "old";
  /** Comentário solto não se resolve. */
  resolvable: boolean; resolved: boolean;
  notes: { id: number; author: string; mine: boolean; body: string; at: string }[];
  /** Versão do texto integral da última fala, conferida no GitLab antes da escrita. */
  lastNoteVersion: string | null;
  webUrl: string;
};

/** A leitura fica em memória. Só o ID e a versão voltam ao Rust com a resposta. */
export function lastRead(talk: Talk) {
  const last = talk.notes[talk.notes.length - 1];
  return { id: last?.id ?? 0, body: last?.body ?? "", version: talk.lastNoteVersion };
}
export type ReadNote = ReturnType<typeof lastRead>;
export const sameNote = (seen: ReadNote, current: ReadNote) =>
  !!current.id && !!current.version && seen.id === current.id && seen.version === current.version && seen.body === current.body;

/** `my_mr_page`. `null` na parte que o GitLab não entregou. */
export type MrPage = {
  headSha: string; title: string; description: string; author: string; sourceBranch: string; targetBranch: string; createdAt: string; updatedAt: string;
  reviewers: { name: string; state: string | null }[];
  commits: number | null;
  talks: Talk[] | null;
  pipelines: { id: number; ci: Ci; sha: string; at: string; webUrl: string }[] | null;
  diff: { files: Patch[]; omitted: string[] } | null;
};

export type BoxLine = { id: TrackPoint["id"]; state: TrackPoint["state"]; title: string; said?: string; url?: string };

/** "Ana", "Ana e Rui", "Ana, Rui e Bia". */
export const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}` : names[0] ?? "");

const CI_TITLE: Partial<Record<TrackPoint["state"], string>> = { fail: "CI falhou", run: "CI rodando", done: "CI passou" };

/**
 * Os mesmos pontos da linha do tempo de Tarefas, por extenso, e o que ainda segura o merge.
 * `unresolved`: todas as conversas abertas, inclusive as que esperam o revisor. O título
 * conta só as que esperam a pessoa, como a aba e a lista.
 */
export function mergeBox(cr: ChangeRequest, builds: BuildState | undefined, steps: Step[], unresolved = 0): { lines: BoxLine[]; ready: boolean; why: string } {
  const merge = steps.find((s) => s.id === "merge");
  const [ci, talk, approval, end] = crTrack(cr, builds, merge);
  if (!ci) return { lines: [], ready: false, why: "" };
  const open = cr.threads?.length ?? 0;
  const theirs = Math.max(0, unresolved - open);
  const waiting = [...new Set((cr.threads ?? []).map((t) => t.author || "Alguém"))];
  const held = cr.blocker === "discussions" && !!cr.threads && !open;
  const missing = (cr.reviewers ?? []).filter((name) => !cr.approvedBy.includes(name));
  const conflict = cr.conflict || cr.blocker === "rebase";
  const ciTitle = CI_TITLE[ci.state] ?? (cr.ci === "none" && ci.tip.startsWith("Sem CI") ? ci.tip : "CI aguardando");
  const lines: BoxLine[] = [
    { id: "ci", state: ci.state, title: ciTitle, said: (ci.tip === ciTitle ? "" : ci.tip.replace(`${ciTitle}. `, "")) || undefined, url: ci.url },
    { id: "comments", state: held ? "now" : talk.state === "seen" ? "todo" : talk.state,
      title: open ? `${open} ${open === 1 ? "conversa espera você" : "conversas esperam você"}` : talk.state === "talk" ? "Conversas abertas" : held ? "Conversa com o revisor" : cr.threads ? "Nenhuma conversa aberta" : talk.tip,
      said: open ? `De ${listed(waiting)}${theirs ? `. Mais ${theirs} ${theirs > 1 ? "esperam" : "espera"} o revisor.` : ""}` : held ? "Falta o revisor fechar a conversa" : undefined },
    { id: "approval", state: approval.state, title: approval.state === "talk" ? "Mudanças pedidas" : approval.state === "done" ? "Aprovado" : "Falta aprovação",
      said: approval.state === "done" ? listed(cr.approvedBy) || undefined : missing.length ? `${listed(missing)} ainda não ${missing.length > 1 ? "aprovaram" : "aprovou"}` : "Nenhum revisor neste pedido" },
    ...(conflict ? [{ id: "merge" as const, state: end.state, title: cr.conflict ? `Conflito com ${cr.targetBranch}` : `Precisa de rebase com ${cr.targetBranch}` }] : []),
  ];
  const ready = merge?.state === "now" && merge.hint === READY && !conflict;
  const needs = [
    cr.draft && "ele sair de rascunho",
    ci.state === "fail" ? "o CI passar" : ci.state === "run" ? "o CI terminar" : cr.blocker === "ci" && "o pipeline que o projeto exige passar",
    talk.state === "talk" ? "as conversas forem resolvidas" : held && "o revisor fechar a conversa",
    conflict && (cr.conflict ? "o conflito for resolvido" : "o rebase for feito"),
    approval.state !== "done" ? "alguém aprovar" : cr.blocker === "approval" && "mais alguém aprovar",
    cr.blocker === "rule" && "a regra que segura o merge no GitLab for cumprida",
  ].filter((x): x is string => !!x);
  return { lines, ready, why: ready ? "" : needs.length ? `Libera quando ${listed(needs)}.` : "Ainda não está liberado." };
}

/** Onde está a linha comentada em Alterações. Sem ela nesta versão do diff, nada. */
export function lineTarget(diff: MrPage["diff"], talk: Talk): Position | null {
  const { side, line } = talk;
  const file = diff?.files.find((f) => (side === "old" ? f.oldPath : f.newPath) === talk.path);
  return file && line != null && file.lines.some((l) => l[side] === line) ? { oldPath: file.oldPath, newPath: file.newPath, side, line } : null;
}

/**
 * As falas de uma conversa. Ficam à vista a primeira e todas as que vieram depois da
 * última da pessoa: é a elas que a resposta responde. As do meio recolhem.
 */
export function splitNotes({ notes }: Pick<Talk, "notes">): { earlier: Talk["notes"]; recent: Talk["notes"] } {
  const mine = notes.map((n) => n.mine).lastIndexOf(true);
  const from = mine === notes.length - 1 ? notes.length : Math.max(1, mine + 1);
  return { earlier: notes.slice(1, from), recent: notes.slice(from) };
}

/** `tab`: a parte do MR que explica o aviso. */
export type Context = { id: "ci" | "conflict" | "agent" | "approval"; tone: CellTone; text: string; tab?: MrTab };

/** O que está em volta do MR aberto, para não ficar escondido numa aba. */
export function contextOf(row: MrRow, builds: BuildState | undefined): Context[] {
  const { cr, session, steps } = row;
  if (cr.state !== "open") return [];
  const tab = (id: MrTab) => (hasParts(row) ? { tab: id } : {});
  const broken = currentBuilds(cr, buildsOf(builds)).find((b) => b.ci === "failed");
  const failed = cr.ci === "failed" || !!broken;
  const running = (id: Step["id"]) => steps.some((s) => s.id === id && s.state === "run");
  const conflict = conflictSaid(cr);
  const fixing = session && (running("review") || running("merge") || (failed && running("ci")));
  return [
    ...(failed ? [{ id: "ci" as const, tone: "danger" as const, text: broken?.statusText?.trim() || "CI falhou", ...tab("runs") }]
      : running("ci") ? [{ id: "ci" as const, tone: "working" as const, text: "CI rodando", ...tab("runs") }] : []),
    ...(conflict ? [{ id: "conflict" as const, tone: "attention" as const, text: conflict, ...tab("details") }] : []),
    ...(fixing ? [{ id: "agent" as const, tone: "working" as const, text: `${agentName(session)} corrigindo` }] : []),
    ...(cr.review === "changes" ? [{ id: "approval" as const, tone: "talk" as const, text: "Mudanças pedidas", ...tab("details") }]
      : cr.review !== "approved" && !cr.approvedBy.length ? [{ id: "approval" as const, tone: "calm" as const, text: "Falta aprovação", ...tab("details") }] : []),
  ];
}

export const fileCount = (file: Patch) => ({ added: file.lines.filter((l) => l.old === null).length, removed: file.lines.filter((l) => l.new === null).length });

/** Linhas do MR inteiro; com algum arquivo de fora, a soma enganaria. */
export function diffCount(diff: MrPage["diff"]): { added: number; removed: number } | null {
  if (!diff || diff.omitted.length || diff.files.some((f) => f.reason)) return null;
  return diff.files.map(fileCount).reduce((a, b) => ({ added: a.added + b.added, removed: a.removed + b.removed }), { added: 0, removed: 0 });
}
