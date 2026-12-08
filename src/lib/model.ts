import type { SessionStatus } from "../types";

/** Modelos que dá para escolher (apelidos do `claude --model` e do `/model`). */
export const MODELS: { alias: string; label: string; description: string }[] = [
  { alias: "opus", label: "Opus", description: "Para trabalho complexo e do dia a dia" },
  { alias: "sonnet", label: "Sonnet", description: "Mais eficiente para tarefas simples" },
  { alias: "fable", label: "Fable", description: "Para os desafios mais difíceis" },
  { alias: "haiku", label: "Haiku", description: "O mais rápido para respostas curtas" },
];

/** Níveis de esforço do `--effort` e do `/effort`, do menor para o maior. */
export const EFFORTS: { level: string; label: string }[] = [
  { level: "low", label: "Baixo" },
  { level: "medium", label: "Médio" },
  { level: "high", label: "Alto" },
  { level: "xhigh", label: "Muito alto" },
  { level: "max", label: "Máximo" },
];

const MODEL_ALIASES = new Set(MODELS.map((m) => m.alias).concat("default", "best", "opusplan"));
const EFFORT_LEVELS = new Set(EFFORTS.map((e) => e.level));

/** Apelido do modelo a partir do nome que a statusLine mostra ("Opus 5.5 (1M context)" → "opus"). */
export function modelAlias(displayName: string | null | undefined): string | null {
  const name = (displayName ?? "").toLowerCase();
  return MODELS.find((m) => name.includes(m.alias))?.alias ?? null;
}

/** Nome curto do nível ("medium" → "médio"). */
export function effortShort(level: string): string {
  return EFFORTS.find((e) => e.level === level)?.label.toLowerCase() ?? level;
}

/** Texto para mandar ao Claude da sessão. Nada se o valor não for conhecido. */
export function modelCommand(alias: string): string | null {
  return MODEL_ALIASES.has(alias) ? `/model ${alias}` : null;
}

export function effortCommand(level: string): string | null {
  return EFFORT_LEVELS.has(level) || level === "auto" ? `/effort ${level}` : null;
}

/** Trocar agora? Só com o Claude aberto e esperando um pedido. */
export function switchBlocked(status: SessionStatus): string | null {
  if (status === "exited") return "O Claude não está rodando nesta sessão";
  if (status === "working" || status === "input") return "Espere o Claude terminar para trocar";
  return null;
}

/**
 * Argumentos das sessões novas: o modelo e o esforço padrão das Configurações
 * entram antes dos argumentos extras, a não ser que eles já escolham o mesmo.
 */
export function sessionArgs(extra: string, model: string, effort: string): string {
  const has = (flag: string) => new RegExp(`(^|\\s)${flag}(=|\\s|$)`).test(extra);
  const parts: string[] = [];
  if (model && MODEL_ALIASES.has(model) && !has("--model")) parts.push(`--model ${model}`);
  if (effort && EFFORT_LEVELS.has(effort) && !has("--effort")) parts.push(`--effort ${effort}`);
  if (extra.trim()) parts.push(extra.trim());
  return parts.join(" ");
}
