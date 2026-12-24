import type { Project } from "../types";
import type { MeproFlow } from "./mepro";
import type { ReviewRun } from "./reviewSession";
import type { Settings } from "./storage";
import type { HistoryEvent } from "./sessionHistory";
import type { FixedReport } from "./teamReport";
import type { Proposal } from "./routineSchedule";

export type Capabilities = { me: boolean; reviews: boolean; mepro: boolean; /** "PR" ou "MR", como a pessoa vê nas outras páginas. */ request?: string };
type Key = "feedbackMode" | "meproFlow";
/** Os assuntos da página, na ordem em que aparecem. */
export type AutomationGroup = "mr" | "card" | "review" | "time";
export type Automation = {
  id: "comments" | "ci" | "qa" | "status";
  group: AutomationGroup;
  key: Key;
  title: string;
  detail: string;
  impact: string;
  scope: string;
  /** Com quem divide o modo: trocar um troca os outros. */
  shared?: string;
  mode: MeproFlow;
  disabled?: string;
};

export function listAutomations(settings: Pick<Settings, Key>, projects: Pick<Project, "id">[], caps: Capabilities): Automation[] {
  const scope = "Todos os projetos";
  const request = caps.request ?? (caps.me ? "MR" : "PR ou MR");
  const empty = projects.length ? undefined : "Adicione um projeto para usar esta automação.";
  const feedback = {
    scope, key: "feedbackMode" as const,
    mode: settings.feedbackMode === "button" ? "ask" as const : settings.feedbackMode,
    detail: "Leva o pedido à sessão da tarefa",
    impact: caps.me
      ? "O mesmo modo vale para comentários, pedidos de ajuste, falhas de CI, conflitos, retorno do QA, reaberturas e avisos ao coordenador do PDD. No automático, o Claude pode corrigir e fazer push."
      : "O mesmo modo vale para comentários, pedidos de ajuste, falhas de CI e conflitos. No automático, o Claude pode corrigir e fazer push.",
  };
  const sameAs = (me: string, personal: string) => `Mesmo modo de ${caps.me ? me : personal}`;
  const host = empty ?? (caps.reviews ? undefined : "Conecte o GitLab ou o GitHub nas Configurações.");
  const rows: Automation[] = [{
    ...feedback, id: "comments", group: "mr", title: `Alguém comenta ou pede ajuste no meu ${request}`,
    shared: sameAs("CI, conflitos e QA", "CI e conflitos"), disabled: host,
  }, {
    ...feedback, id: "ci", group: "mr", title: "O CI falha ou aparece um conflito",
    shared: sameAs("comentários e QA", "comentários"), disabled: host,
  }];
  if (caps.me) {
    const disabled = empty ?? (caps.mepro ? undefined : "Conecte o ME.PRO nas Configurações.");
    rows.push({
      ...feedback, id: "qa", group: "card", title: "O QA devolve ou reabre um card",
      detail: "Pede à sessão um plano de correção", shared: "Mesmo modo de comentários, CI e conflitos", disabled,
    }, {
      id: "status", group: "card", key: "meproFlow", title: `A tarefa ou o ${request} avança`,
      detail: "Move o card no ME.PRO", scope, mode: settings.meproFlow, disabled,
      impact: "Vale para tarefas de desenvolvimento. No GitLab, só MRs de sua autoria movem o card. A mudança do pai do PDD exige confirmação. Cards com QA ou suporte ficam de fora.",
    });
  }
  return rows;
}

export function updateLegacy(key: Key, mode: MeproFlow): Partial<Pick<Settings, Key>> {
  return key === "feedbackMode" ? { feedbackMode: mode === "ask" ? "button" : mode } : { meproFlow: mode };
}

export type ReviewTarget = { review: string; revision: string; panel: "conversation" | "findings" };
export type Activity = {
  at: number;
  title: string;
  state: string;
  target?: { session: string } | { inbox: string } | ReviewTarget;
  /** Automação que agiu: o assunto global ou o id da agenda. */
  source?: string;
  waiting?: boolean;
  failed?: boolean;
};
export const REPORTS = { sprint: "Resumo da sprint", attention: "Impedimentos", myHygiene: "Meus cards" } satisfies Record<FixedReport["kind"], string>;
export function reportActivity(kind: FixedReport["kind"], state: "Concluído" | "Parcial" | "Falha"): Activity {
  return { at: Date.now(), title: REPORTS[kind], state, failed: state === "Falha" || undefined };
}

const states = { running: "Executando", complete: "Concluído", partial: "Parcial", failed: "Falha", interrupted: "Interrompido" };
type Run = Pick<ReviewRun, "reviewId" | "revision" | "createdAt" | "state" | "turn">;

// Only the version already visible to the reviewer. Never retain findings, questions or card data.
export function reviewActivity(review: string, revision: string, runs: Run[]): Activity[] {
  return runs.flatMap(run => {
    if (run.reviewId !== review || run.revision !== revision || run.state === "not_requested" || run.state === "stale") return [];
    return [{ at: run.createdAt, title: run.turn ? "Pergunta privada" : "Análise privada",
      state: states[run.state], failed: run.state === "failed" || run.state === "interrupted" || undefined, target: { review, revision, panel: run.turn ? "conversation" : "findings" } }];
  });
}

const notices = { ci: "Falha de CI", changes: "Pedido de ajustes", conflict: "Conflito de merge", comments: "Comentários de revisão", mepro: "Retorno do card" };
const subject = { ci: "ci", conflict: "ci", changes: "comments", comments: "comments", mepro: "qa" } as const;

export function recentActivity(events: HistoryEvent[], runs: Activity[]): Activity[] {
  const rows = [...runs];
  for (const event of events) {
    if (event.type !== "delivery") continue;
    rows.push({ at: event.at, title: event.kind ? notices[event.kind] : "Aviso à sessão",
      state: event.result === "sent" ? "Entregue" : event.result === "failed" ? "Falha" : "Incerto",
      failed: event.result !== "sent" || undefined, source: event.kind && subject[event.kind],
      target: { session: event.sessionId } });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** O que a pessoa decide em Precisa de você. A linha só leva até lá: a fila é uma só. */
export function waitingActivity(proposals: Proposal[]): Activity[] {
  return proposals.map((p) => ({ at: p.at, title: p.title, state: "Aguardando você", waiting: true, source: p.id, target: { inbox: "routine:" + p.id } }));
}

/** Última vez de cada automação, só quando o histórico sabe qual foi. */
export function lastTimes(rows: Activity[]): Record<string, number> {
  const last: Record<string, number> = {};
  for (const { source, at, waiting } of rows) if (source && !waiting) last[source] = Math.max(last[source] ?? 0, at);
  return last;
}

export type ActivityFilter = "all" | "waiting" | "failed";
export function filterActivity<T extends Activity>(rows: T[], filter: ActivityFilter, source?: string | null): T[] {
  return rows.filter((r) => (!source || r.source === source) && (filter === "all" || (filter === "waiting" ? r.waiting : r.failed)));
}
