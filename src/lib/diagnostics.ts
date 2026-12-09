/**
 * Suporte: grava no log do app (src-tauri/src/log.rs) os comandos que
 * falharam e os erros da interface, e monta o texto do "Copiar diagnóstico"
 * das Configurações.
 */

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
const SKIP = new Set(["log_write", "log_tail", "log_path"]);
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
    if (!SKIP.has(cmd)) logLine("warn", cmd, errorText(e));
    throw e;
  }
}

/** Erros de JavaScript que ninguém tratou também vão para o log. */
export function installLogging(): void {
  window.addEventListener("error", (ev) => logLine("error", "js", ev.error ? errorText(ev.error) : `${ev.message} (${ev.filename}:${ev.lineno})`));
  window.addEventListener("unhandledrejection", (ev) => logLine("error", "promise", errorText(ev.reason)));
}

const tool = (t: Tool | null, missing: string) =>
  t ? [t.version ?? "versão desconhecida", t.path].filter(Boolean).join(" · ") : missing;

/** Texto do "Copiar diagnóstico": cabe numa mensagem do Teams/Slack. */
export function diagnosticsText(p: {
  app: string;
  version: string;
  env: EnvReport | null;
  logPath: string | null;
  log: string[];
  now: Date;
}): string {
  const e = p.env;
  const lines = [
    `${p.app} ${p.version}`,
    `Gerado em ${p.now.toISOString()}`,
    "",
    "Ambiente",
    e
      ? [
          `- Sistema: ${e.os}`,
          `- Claude Code: ${tool(e.claude, "não encontrado")}`,
          `- Login do Claude Code: ${e.login ? (e.login.loggedIn ? `sim${e.login.detail ? ` (${e.login.detail})` : ""}` : "não") : "não conferido"}`,
          `- Git: ${tool(e.git, "não encontrado")}`,
          ...(e.os.startsWith("windows") ? [`- Git Bash: ${e.gitBash ?? "não encontrado"}`] : []),
          `- core.longpaths: ${e.longpaths === null ? "não definido" : e.longpaths ? "ligado" : "desligado"}`,
          `- gh: ${tool(e.gh, "não instalado")}`,
          `- glab: ${tool(e.glab, "não instalado")}`,
        ].join("\n")
      : "- não foi possível conferir",
    "",
    `Log (${p.log.length} linhas mais recentes${p.logPath ? ` em ${p.logPath}` : ""})`,
    p.log.length ? p.log.join("\n") : "(vazio)",
  ];
  return lines.join("\n");
}
