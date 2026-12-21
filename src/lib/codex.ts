import type { Launch, Session } from "../types";

/**
 * Abas com o Codex CLI (OpenAI) no lugar do Claude Code: mesmo terminal, status
 * pelos hooks do Codex e o MCP do Maestro (ver src-tauri/src/codex.rs).
 */

/** Esforços do Codex (`model_reasoning_effort`). */
export const CODEX_EFFORTS: { level: string; label: string }[] = [
  { level: "minimal", label: "Mínimo" },
  { level: "low", label: "Baixo" },
  { level: "medium", label: "Médio" },
  { level: "high", label: "Alto" },
  { level: "xhigh", label: "Extra alto" },
];

export const isCodex = (s: Pick<Session, "agent">) => s.agent === "codex";

/** Nome do agente da aba, para os textos ("o Codex da sessão"). */
export const agentName = (s: Pick<Session, "agent">) => (isCodex(s) ? "Codex" : "Claude");

/** Id de modelo que o app aceita mandar ao `codex -m`. */
export const validCodexModel = (m: string) => /^[A-Za-z0-9._:/-]{1,80}$/.test(m);

/** Pedido ao backend para abrir o Codex: o da Nova tarefa vale mais que o das Configurações. */
export function codexLaunch(
  settings: { codexModel: string; codexEffort: string; codexHookTrust: boolean },
  launch?: Pick<Launch, "model" | "effort"> | null,
): { model: string | null; effort: string | null; bypassHookTrust: boolean } {
  const model = (launch?.model || settings.codexModel || "").trim();
  const effort = launch?.effort || settings.codexEffort || "";
  return {
    model: model && validCodexModel(model) ? model : null,
    effort: CODEX_EFFORTS.some((e) => e.level === effort) ? effort : null,
    bypassHookTrust: settings.codexHookTrust,
  };
}

/** Rótulo de esforço do Codex. */
export const codexEffortLabel = (level: string | null | undefined) => CODEX_EFFORTS.find((e) => e.level === level)?.label ?? null;
