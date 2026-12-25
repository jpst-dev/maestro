/** O MR aberto na página de MRs: o que falta para o merge e as conversas com o trecho comentado. */
import type { BuildState, ChangeRequest, Ci } from "./board";
import { READY, type Step } from "./deliverySteps";
import { crTrack, type TrackPoint } from "./mrList";
import type { Patch } from "./reviewSession";

export type Talk = {
  id: string; path: string | null; line: number | null; side: "new" | "old";
  /** Comentário solto não se resolve. */
  resolvable: boolean; resolved: boolean;
  notes: { id: number; author: string; mine: boolean; body: string; at: string }[];
  webUrl: string;
};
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
 * `unresolved`: todas as conversas abertas, inclusive as que esperam o revisor.
 */
export function mergeBox(cr: ChangeRequest, builds: BuildState | undefined, steps: Step[], unresolved = 0): { lines: BoxLine[]; ready: boolean; why: string } {
  const merge = steps.find((s) => s.id === "merge");
  const [ci, talk, approval, end] = crTrack(cr, builds, merge);
  if (!ci) return { lines: [], ready: false, why: "" };
  const open = cr.threads?.length ?? 0;
  const total = Math.max(open, unresolved);
  const waiting = [...new Set((cr.threads ?? []).map((t) => t.author || "Alguém"))];
  const held = cr.blocker === "discussions" && !!cr.threads && !open;
  const missing = (cr.reviewers ?? []).filter((name) => !cr.approvedBy.includes(name));
  const conflict = cr.conflict || cr.blocker === "rebase";
  const ciTitle = CI_TITLE[ci.state] ?? (cr.ci === "none" && ci.tip.startsWith("Sem CI") ? ci.tip : "CI aguardando");
  const lines: BoxLine[] = [
    { id: "ci", state: ci.state, title: ciTitle, said: (ci.tip === ciTitle ? "" : ci.tip.replace(`${ciTitle}. `, "")) || undefined, url: ci.url },
    { id: "comments", state: held ? "now" : talk.state === "seen" ? "todo" : talk.state,
      title: open ? `${total} ${total === 1 ? "conversa aberta" : "conversas abertas"}` : talk.state === "talk" ? "Conversas abertas" : held ? "Conversa com o revisor" : cr.threads ? "Nenhuma conversa aberta" : talk.tip,
      said: open ? `${listed(waiting)} ${waiting.length > 1 ? "esperam" : "espera"} você` : held ? "Falta o revisor fechar a conversa" : undefined },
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

/** A linha comentada e as três de antes. Sem ela nesta versão do diff, nada. */
export function snippet(diff: MrPage["diff"], talk: Talk): Patch | null {
  const file = diff?.files.find((f) => (talk.side === "old" ? f.oldPath : f.newPath) === talk.path);
  const at = file && talk.line != null ? file.lines.findIndex((l) => l[talk.side] === talk.line) : -1;
  return file && at >= 0 ? { ...file, lines: file.lines.slice(Math.max(0, at - 3), at + 1) } : null;
}

export const fileCount = (file: Patch) => ({ added: file.lines.filter((l) => l.old === null).length, removed: file.lines.filter((l) => l.new === null).length });

/** Linhas do MR inteiro; com algum arquivo de fora, a soma enganaria. */
export function diffCount(diff: MrPage["diff"]): { added: number; removed: number } | null {
  if (!diff || diff.omitted.length || diff.files.some((f) => f.reason)) return null;
  return diff.files.map(fileCount).reduce((a, b) => ({ added: a.added + b.added, removed: a.removed + b.removed }), { added: 0, removed: 0 });
}
