import type { SessionStatus } from "../types";
import type { Provider } from "./board";
import type { CenterTab } from "./centerTabs";
import type { Step } from "./deliverySteps";

/** agent: ir ao agente. return: o retorno do QA nos Detalhes. review: Detalhes do MR. merge: abrir o MR lá fora. changes: aba Alterações. */
export type NextAction = { id: "agent" | "return" | "review" | "merge" | "changes" | "archive" | "opinion"; label: string; urgent?: boolean };

type Input = {
  status: SessionStatus;
  tab: CenterTab;
  opinion?: boolean;
  /** Na aba Terminal, olhando um terminal que não é o do agente. */
  extraShell?: boolean;
  steps: Step[];
  /** Onde está o MR aberto da pessoa (null = sem MR). */
  provider: Provider | null;
  /** Arquivos alterados e ainda não commitados. */
  changes: number;
  /** A tarefa entrega por MR (tem branch e não é a aba do maestro). */
  canShip: boolean;
  canArchive: boolean;
  request: "MR" | "PR";
};

/** O botão ao lado das abas: um passo por vez, e nenhum quando a pessoa já está no lugar certo. */
export function nextAction({ status, tab, opinion, extraShell, steps, provider, changes, canShip, canArchive, request }: Input): NextAction | null {
  if (opinion) return tab === "opinion" ? null : { id: "opinion", label: "Ver pedido de opinião", urgent: true };
  const onAgent = tab === "chat" || (tab === "terminal" && !extraShell);
  if (status === "input" || status === "error") {
    if (onAgent) return null;
    return { id: "agent", label: status === "input" ? "Responder" : "Ver o erro", urgent: status === "input" };
  }
  if (status === "working") return null;
  const step = (id: Step["id"]) => steps.find((s) => s.id === id);
  // Na ordem de `decisionQueue`: o botão e o estado da tarefa falam do mesmo motivo.
  if (step("qa")?.state === "you") return { id: "return", label: "Ver retorno" };
  if (step("review")?.state === "you") return { id: "review", label: "Ver comentários" };
  if (step("merge")?.state === "you") return { id: "review", label: "Ver conflito" };
  if (step("ci")?.state === "you") return { id: "review", label: "Ver o erro" };
  if (step("merge")?.state === "now" && provider) return { id: "merge", label: `Fazer merge no ${provider === "gitlab" ? "GitLab" : "GitHub"}` };
  if (canArchive) return { id: "archive", label: "Arquivar e limpar" };
  if (canShip && changes > 0 && tab !== "changes") return { id: "changes", label: provider ? "Revisar e enviar" : `Revisar e abrir ${request}` };
  return null;
}
