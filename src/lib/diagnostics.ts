/**
 * Suporte: grava no log do app (src-tauri/src/log.rs) os comandos que
 * falharam e os erros da interface, e monta o texto do diagnóstico
 * das Configurações.
 */

import { EDITION } from "./edition";
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";

export type Tool = {
  version: string | null;
  path: string | null;
  /** Instalado agora há pouco, fora do PATH que o app recebeu: reabrir o app. */
  needsRestart?: boolean;
};

export type Login = { loggedIn: boolean; detail: string | null };

export type EnvReport = {
  os: string;
  claude: Tool | null;
  /** null = não deu para saber (CLI antigo). */
  login?: Login | null;
  git: Tool | null;
  gitBash: string | null;
  longpaths: boolean | null;
  gh: Tool | null;
  glab: Tool | null;
};

/** Comandos que não vão para o log quando falham (o próprio log, para não entrar em laço). */
const SKIP = new Set(["log_write", "log_path"]);
/** O mesmo erro do mesmo comando só entra de novo depois deste tempo (o quadro consulta a cada minuto). */
export const REPEAT_MS = 10 * 60 * 1000;

/** Decide se um erro entra no log: guarda quando cada par comando+erro entrou por último. */
export function shouldLog(seen: Map<string, number>, key: string, now: number): boolean {
  const last = seen.get(key);
  if (last !== undefined && now - last < REPEAT_MS) return false;
  seen.set(key, now);
  if (seen.size > 500) {
    for (const [k, t] of seen) if (now - t >= REPEAT_MS) seen.delete(k);
  }
  return true;
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.stack || `${e.name}: ${e.message}`;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}


const seen = new Map<string, number>();

/** Uma linha no log do app. Repetições do mesmo erro em menos de 10 min ficam de fora. */
export function logLine(level: "error" | "warn" | "info", source: string, message: string): void {
  if (!shouldLog(seen, `${source}\n${message}`, Date.now())) return;
  tauriInvoke("log_write", { level, source, message }).catch(() => {});
}

/**
 * O `invoke` do Tauri, registrando no log os comandos que falharam pelo
 * nome do comando, sem os argumentos (podem ter token ou texto do usuário).
 * O app inteiro importa daqui, não de `@tauri-apps/api/core`.
 */
export async function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  try {
    return await tauriInvoke<T>(cmd, args, options);
  } catch (e) {
    // Transport errors may quote private consultation content.
    if (!SKIP.has(cmd) && !cmd.startsWith("consultation_")) logLine("warn", cmd, errorText(e));
    throw e;
  }
}

/** Erros de JavaScript que ninguém tratou também vão para o log. */
export function installLogging(): void {
  window.addEventListener("error", (ev) => logLine("error", "js", ev.error ? errorText(ev.error) : `${ev.message} (${ev.filename}:${ev.lineno})`));
  window.addEventListener("unhandledrejection", (ev) => logLine("error", "promise", errorText(ev.reason)));
}

export type IntegrationStatus = {
  github: boolean;
  gitlab: boolean;
  jira: boolean;
  teamcity: boolean;
  jenkins: boolean;
  mepro?: boolean;
};

const integrationLabels = {
  github: "GitHub", gitlab: "GitLab", jira: "Jira", teamcity: "TeamCity", jenkins: "Jenkins", mepro: "ME.PRO",
} as const;

// O CLI pode imprimir qualquer texto. Só o número da versão entra no relatório.
function versionNumber(value: string | null): string {
  return value?.match(/^(?:git version |gh version |glab (?:version )?)?v?(\d+\.\d+(?:\.\d+)?)(?:[.\s+-]|$)/i)?.[1] ?? "versão desconhecida";
}

function tool(value: Tool | null): string {
  if (!value) return "não instalado";
  return versionNumber(value.version) + (value.needsRestart ? " (reiniciar o app)" : "");
}

/** Lista fechada de dados compartilháveis. Nunca serializar o EnvReport ou anexar o log. */
export function diagnosticsText(p: {
  version: string;
  env: EnvReport | null;
  integrations: IntegrationStatus;
  now: Date;
}): string {
  const e = p.env;
  const system = e?.os.match(/^(windows|macos|linux) (x86_64|aarch64|x86|arm)\b/)?.[0];
  const keys = Object.keys(integrationLabels) as (keyof IntegrationStatus)[];
  return [
    EDITION.name + " " + versionNumber(p.version),
    "Gerado em " + p.now.toISOString(),
    "",
    "Ambiente",
    ...(e ? [
      "- Sistema: " + (system ?? "desconhecido"),
      "- Claude Code: " + tool(e.claude),
      "- Login do Claude Code: " + (e.login ? (e.login.loggedIn ? "sim" : "não") : "não conferido"),
      "- Git: " + tool(e.git),
      ...(system?.startsWith("windows") ? [
        "- Git Bash: " + (e.gitBash ? "instalado" : "não instalado"),
        "- core.longpaths: " + (e.longpaths === null ? "não definido" : e.longpaths ? "ligado" : "desligado"),
      ] : []),
      "- gh: " + tool(e.gh),
      "- glab: " + tool(e.glab),
    ] : ["- não foi possível conferir"]),
    "",
    "Conexões (configuração local)",
    ...keys.filter((key) => p.integrations[key] !== undefined)
      .map((key) => "- " + integrationLabels[key] + (p.integrations[key] ? ": configurado" : ": não configurado")),
  ].join("\n");
}

export type SupportKind = "diagnostic" | "problem" | "suggestion";

export function supportText(kind: SupportKind, description: string, diagnostic: string): string {
  if (kind === "diagnostic") return diagnostic;
  const title = kind === "problem" ? "Problema" : "Sugestão";
  return [title + "\n" + description.trim(), diagnostic].filter(Boolean).join("\n\n");
}

// Proteção adicional para o texto livre, inclusive depois de editar a prévia.
export function hasSensitiveData(text: string): boolean {
  return [
    /@[^\s@]+\.[^\s@]+|https?:\/\/|www\./i,
    /[a-z]:[\\/]|\\\\|(?:^|[\s"'(])(?:~?\/)[\w.-]+\//im,
    /glpat-|gloas-|gh[pousr]_|github_pat_|mepro_pat_|sk-(?:ant-|proj-)|\b(?:bearer|basic)\s+\S|eyJ[\w-]+\.[\w-]+\./i,
    /\b(?:authorization|(?:access[_-]?)?token|senha|password|api[_-]?key|secret)["']?\s*[:=]\s*\S/i,
  ].some((pattern) => pattern.test(text));
}
