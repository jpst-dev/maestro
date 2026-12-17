/**
 * Aba que acabou de ser pedida na Nova tarefa e ainda está abrindo: a tarefa
 * no ME.PRO, a worktree e o Claude, uma etapa de cada vez, à vista na aba.
 */
export type StepKey = "mepro" | "worktree" | "claude";
export type StepState = "wait" | "run" | "done" | "error";
export type OpeningStep = { key: StepKey; label: string; state: StepState; detail?: string; at?: number };
export type Opening = { steps: OpeningStep[]; error?: string };

/** Etapas da aba: ME.PRO só para Bug; worktree só quando cria uma (`worktree` = branch). */
export function openingSteps({ bug, worktree }: { bug: string | null; worktree: string | null }): Opening {
  const steps: OpeningStep[] = [];
  if (bug) steps.push({ key: "mepro", label: `Criando a tarefa sob o Bug ${bug} no ME.PRO`, state: "wait" });
  if (worktree) steps.push({ key: "worktree", label: "Criando a worktree", state: "wait", detail: worktree });
  steps.push({ key: "claude", label: "Abrindo o Claude", state: "wait" });
  return { steps };
}

export function setStep(o: Opening, key: StepKey, patch: Partial<OpeningStep>): Opening {
  return { ...o, steps: o.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) };
}

/** Marca o erro na etapa em andamento (ou na primeira que falta). */
export function failOpening(o: Opening, message: string): Opening {
  const i = o.steps.findIndex((s) => s.state === "run");
  const at = i >= 0 ? i : o.steps.findIndex((s) => s.state === "wait");
  return { error: message, steps: o.steps.map((s, n) => (n === at ? { ...s, state: "error", detail: message } : s)) };
}
