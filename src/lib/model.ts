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

/** Mesma separação por espaço usada pelo lançador do terminal. */
export function launchOverrides(extra: string) {
  const tokens = extra.trim().split(/\s+/);
  const flags: string[] = [];
  const value = (flag: string) => {
    let result = "";
    tokens.forEach((token, i) => {
      if (token !== flag && !token.startsWith(flag + "=")) return;
      if (!flags.includes(flag)) flags.push(flag);
      const next = token === flag ? tokens[i + 1] : token.slice(flag.length + 1);
      result = next && !next.startsWith("-") ? next : "";
    });
    return result;
  };
  const model = value("--model"), effort = value("--effort"), mode = value("--permission-mode");
  const bypass = "--dangerously-skip-permissions";
  if (tokens.includes(bypass)) flags.push(bypass);
  return { model, effort, mode: tokens.includes(bypass) ? "bypassPermissions" : mode, flags };
}

/** Modos que a Nova tarefa oferece (o MCP do app não escolhe modo: "Acesso total" só pela tela). */
export const LAUNCH_MODES = ["default", "plan", "acceptEdits", "auto", "bypassPermissions"] as const;

/**
 * Argumentos de uma sessão: o que a Nova tarefa escolheu vale mais que o
 * padrão das Configurações; argumentos extras que já escolhem ganham de tudo.
 */
export function launchArgs(extra: string, settings: { model: string; effort: string }, launch?: { model?: string | null; effort?: string | null; mode?: string | null } | null): string {
  const args = sessionArgs(extra, launch?.model || settings.model, launch?.effort || settings.effort);
  const mode = launch?.mode;
  const has = /(^|\s)--permission-mode(=|\s|$)/.test(extra);
  // "default" é Pedir aprovação. Omitir a opção deixaria valer o padrão local do Claude.
  if (!mode || has || /(^|\s)--dangerously-skip-permissions(\s|$)/.test(extra) || !(LAUNCH_MODES as readonly string[]).includes(mode)) return args;
  return [`--permission-mode ${mode}`, args].filter(Boolean).join(" ");
}
