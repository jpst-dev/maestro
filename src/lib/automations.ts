import type { Project } from "../types";
import type { MeproFlow } from "./mepro";
import type { ReviewRun } from "./reviewSession";
import type { Settings } from "./storage";
import type { HistoryEvent } from "./sessionHistory";
import type { FixedReport } from "./teamReport";

export type Capabilities = { me: boolean; reviews: boolean; mepro: boolean };
type Key = "feedbackMode" | "meproFlow";
export type Automation = {
  id: "comments" | "qa" | "status";
  key: Key;
  title: string;
  detail: string;
  impact: string;
  scope: string;
  mode: MeproFlow;
  disabled?: string;
};

export function listAutomations(settings: Pick<Settings, Key>, projects: Pick<Project, "id">[], caps: Capabilities): Automation[] {
  const scope = "Todos os projetos";
  const empty = projects.length ? undefined : "Adicione um projeto para usar esta automação.";
  const feedback = {
    scope, key: "feedbackMode" as const,
    mode: settings.feedbackMode === "button" ? "ask" as const : settings.feedbackMode,
    impact: caps.me
      ? "O mesmo modo vale para comentários, pedidos de ajuste, falhas de CI, conflitos, retorno do QA, reaberturas e avisos ao coordenador do PDD. No automático, o Claude pode corrigir e fazer push."
      : "O mesmo modo vale para comentários, pedidos de ajuste, falhas de CI e conflitos. No automático, o Claude pode corrigir e fazer push.",
  };
  const rows: Automation[] = [{
    ...feedback, id: "comments", title: caps.me ? "Comentários no meu MR" : "Comentários no meu PR ou MR",
    detail: "Levar o pedido de ajuste à sessão da tarefa.",
    disabled: empty ?? (caps.reviews ? undefined : "Conecte o GitLab ou o GitHub nas Configurações."),
  }];
  if (caps.me) {
    const disabled = empty ?? (caps.mepro ? undefined : "Conecte o ME.PRO nas Configurações.");
    rows.push({
      ...feedback, id: "qa", title: "Retorno do QA ou reabertura",
      detail: "Pedir à sessão um plano de correção para o card.", disabled,
    }, {
      id: "status", key: "meproFlow", title: "Status do card no ME.PRO",
      detail: "Mover o card conforme a tarefa e o MR avançam.", scope, mode: settings.meproFlow, disabled,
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
  target?: { session: string } | ReviewTarget;
};
const reportTitles = { sprint: "Resumo da sprint", attention: "Impedimentos", myHygiene: "Meus cards" };
export function reportActivity(kind: FixedReport["kind"], state: "Concluído" | "Parcial" | "Falha"): Activity {
  return { at: Date.now(), title: reportTitles[kind], state };
}

const states = { running: "Executando", complete: "Concluído", partial: "Parcial", failed: "Falha", interrupted: "Interrompido" };
type Run = Pick<ReviewRun, "reviewId" | "revision" | "createdAt" | "state" | "turn">;

// Only the version already visible to the reviewer. Never retain findings, questions or card data.
export function reviewActivity(review: string, revision: string, runs: Run[]): Activity[] {
  return runs.flatMap(run => {
    if (run.reviewId !== review || run.revision !== revision || run.state === "not_requested" || run.state === "stale") return [];
    return [{ at: run.createdAt, title: run.turn ? "Pergunta privada" : "Análise privada",
      state: states[run.state], target: { review, revision, panel: run.turn ? "conversation" : "findings" } }];
  });
}

const notices = { ci: "Falha de CI", changes: "Pedido de ajustes", conflict: "Conflito de merge", comments: "Comentários de revisão", mepro: "Retorno do card" };

export function recentActivity(events: HistoryEvent[], runs: Activity[]): Activity[] {
  const rows = [...runs];
  for (const event of events) {
    if (event.type !== "delivery") continue;
    rows.push({ at: event.at, title: event.kind ? notices[event.kind] : "Aviso à sessão",
      state: event.result === "sent" ? "Entregue" : event.result === "failed" ? "Falha" : "Incerto",
      target: { session: event.sessionId } });
  }
  return rows.sort((a, b) => b.at - a.at);
}
