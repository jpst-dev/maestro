import type { Overlap } from "./overlap";
import type { Session } from "../types";
import { pendingBase, buildsOf, ciKey, crOf, feedbackKey, threadsKey, threadsLabel, type BuildState, type ChangeState } from "./board";
import { BACK_LABEL, backKey } from "./mepro";

export type SummaryTarget = "task" | "pr" | "feedback" | "overlap" | "base";
type Target = "terminal" | "chat" | "session" | "opinion" | SummaryTarget;
export type DecisionKind = "input" | "opinion" | "uncertain" | "opening" | "error" | "failed" | "qa" | "review" | "base" | "conflict" | "ci" | "overlap" | "opinionResult" | "result";
type Reason = {
  kind: DecisionKind;
  key: string;
  label: string;
  action: string;
  target: Target;
  since?: number;
};
export type DecisionRow = {
  sessionId: string;
  session: Session;
  reasons: Reason[];
  target: Target;
  since?: number;
  /** 0: decidir. 1: revisar. 2: resultado novo. */
  group: 0 | 1 | 2;
};
export type DecisionInput = {
  sessions: Session[];
  mrs?: Record<string, ChangeState>;
  builds?: Record<string, BuildState>;
  checkedAt?: Record<string, number>;
  requests?: ReadonlyMap<string, "card" | "terminal">;
  opinions?: ReadonlyMap<string, { request?: string; waiting?: boolean; sent?: boolean; result?: string }>;
  comparison?: { at: number; pairs: Overlap[] };
  previous?: DecisionRow[];
  now?: number;
};

const priority: Record<DecisionKind, number> = {
  input: 0, opinion: 1, uncertain: 2, opening: 3, error: 3, failed: 3,
  qa: 4, review: 5, base: 6, conflict: 6, ci: 7, overlap: 8, opinionResult: 9, result: 9,
};

/** Só projeta sinais já disponíveis. O horário acompanha a causa, não a linha ou o último refresh. */
export function decisionQueue({ sessions, mrs, builds, checkedAt, requests, opinions, comparison, previous, now }: DecisionInput): DecisionRow[] {
  const old = new Map(previous?.map(row => [row.sessionId, row.reasons]));
  const rows: DecisionRow[] = [];
  const shared = new Map<string, boolean>();
  for (const pair of comparison?.pairs ?? []) {
    for (const id of [pair.left, pair.right]) shared.set(id, pair.shared || !!shared.get(id));
  }
  for (const session of sessions) {
    const { id, status, opening, mepro } = session;
    const reasons: Reason[] = [];
    const add = (kind: DecisionKind, label: string, action: string, target: Target, key: string, at?: number) => {
      const prior = old.get(id)?.find(r => r.kind === kind && r.key === key);
      reasons.push({ kind, label, action, target, key, since: prior?.since ?? at ?? now });
    };
    const pending = requests?.get(id);
    if (status === "input" || pending) {
      const card = pending === "card";
      add("input", "Claude aguarda resposta", card ? "Abrir pedido" : "Ver no terminal", card ? "chat" : "terminal",
        "input", session.attentionAt ?? session.statusAt);
    }
    const opinion = opinions?.get(id);
    if (opinion?.request)
      add("opinion", opinion.waiting ? "Consulta ocupada" : opinion.sent ? "Consulta espera outra aba" : "Pede opinião", "Ver pedido de opinião", "opinion",
        (opinion.waiting ? "retry:" : opinion.sent ? "sent:" : "opinion:") + opinion.request);
    const inactive = status === "paused" || status === "exited";
    if (session.deliveryIssue === "uncertain")
      add("uncertain", "Envio incerto", inactive ? "Ver sessão" : "Conferir terminal", inactive ? "session" : "terminal", "uncertain");
    if (opening?.error) add("opening", "Tarefa não abriu", "Ver erro", "session", "opening", opening.steps.find(step => step.state === "error")?.at);
    else if (status === "error") add("error", "Erro na sessão", "Ver erro", "session", "error", session.statusAt);
    if (session.deliveryIssue === "failed") add("failed", "Falha no envio", "Ver envio", "feedback", "failed");

    const handling = (key: string) => status === "working" && session.feedback?.key === key;
    if (mepro?.back && !handling(backKey(mepro)))
      add("qa", BACK_LABEL[mepro.back], "Ver retorno", "task", backKey(mepro), session.attentionAt);

    const cr = crOf(mrs?.[id]);
    const base = pendingBase(session, mrs?.[id]);
    if (base && !cr) add("base", base.label, "Abrir Detalhes", "base", base.key);
    if (cr?.state === "open") {
      const checked = checkedAt?.[id];
      const review = feedbackKey("changes", cr);
      const conflict = feedbackKey("conflict", cr);
      const ci = ciKey(cr, buildsOf(builds?.[id]));
      const comments = threadsKey(cr);
      if (comments) {
        if (!handling(comments)) add("review", threadsLabel(cr.threads!.length), "Ver comentários", "pr", comments, checked);
      } else if (cr.review === "changes" && !handling(review))
        add("review", "Mudanças pedidas", "Ver revisão", "pr", review, checked);
      else if (cr.blocker === "discussions" && !cr.threads)
        add("review", "Discussões abertas", "Ver revisão", "pr", review + ":discussions", checked);
      if (base) add("base", base.label, "Abrir Detalhes", "base", base.key);
      else if (cr.conflict && !handling(conflict))
        add("conflict", "Conflito de merge", "Ver conflito", "pr", conflict, checked);
      else if (cr.blocker === "rebase")
        add("conflict", "Precisa de rebase", "Ver revisão", "pr", conflict + ":rebase", checked);
      if (ci && !handling(ci)) add("ci", cr.ci === "failed" ? "CI falhou" : "Build falhou", "Ver build", "pr", ci, checked);
    }
    if (comparison && shared.has(id))
      add("overlap", shared.get(id) ? "Pasta compartilhada" : "Arquivos em comum", "Ver comparação", "overlap", "overlap:" + comparison.at, comparison.at);
    if (opinion?.result) add("opinionResult", "Parecer disponível", "Ver parecer", "opinion", "kept:" + opinion.result);
    if (status === "finished" && session.unseen)
      add("result", "Claude terminou", "Ver resultado", "session", "finished", session.attentionAt ?? session.statusAt);
    if (!reasons.length) continue;
    const { kind, target, since } = reasons[0];
    rows.push({ sessionId: id, session, reasons, target, since, group: priority[kind] < priority.qa ? 0 : priority[kind] === priority.result ? 2 : 1 });
  }
  return rows.sort((a, b) => priority[a.reasons[0].kind] - priority[b.reasons[0].kind]
    || (a.since ?? Infinity) - (b.since ?? Infinity) || a.sessionId.localeCompare(b.sessionId));
}

export function nextDecision(rows: DecisionRow[], currentId: string | null): DecisionRow | null {
  const index = rows.findIndex(row => row.sessionId === currentId);
  if (!rows.length || (rows.length === 1 && index === 0)) return null;
  return rows[(index + 1) % rows.length];
}
