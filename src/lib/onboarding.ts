/**
 * Tela de primeiro uso: quando aparece e o que a etapa "Ambiente" mostra a
 * partir do `env_check` (src-tauri/src/env.rs).
 */
import type { EnvReport } from "./diagnostics";

/** Aparece na primeira abertura, sem projetos. Quem já usa o app não vê. */
export function shouldOnboard(onboarded: boolean | undefined, projectCount: number): boolean {
  return !onboarded && projectCount === 0;
}

export type CheckState = "ok" | "warn" | "missing" | "optional" | "pending";

/** O que a linha oferece para resolver. */
export type CheckAction = "install-claude" | "restart" | "login" | "download-git" | "longpaths" | "download-gh";

export type Check = {
  id: "claude" | "login" | "git" | "gitBash" | "longpaths" | "gh";
  state: CheckState;
  title: string;
  detail: string;
  action?: CheckAction;
  /** Opcional: aparece com a etiqueta "Opcional" e nunca segura o Continuar. */
  optional?: boolean;
};

export const CLAUDE_INSTALL = {
  windows: "irm https://claude.ai/install.ps1 | iex",
  unix: "curl -fsSL https://claude.ai/install.sh | bash",
};

const isWindows = (os: string) => os.startsWith("windows");

export function envChecks(env: EnvReport): Check[] {
  const win = isWindows(env.os);
  const checks: Check[] = [];
  const c = env.claude;
  if (!c) checks.push({ id: "claude", state: "missing", title: "Claude Code", detail: "Não encontrado. É o que roda em cada sessão.", action: "install-claude" });
  else if (c.needsRestart)
    checks.push({ id: "claude", state: "warn", title: "Claude Code", detail: `Instalado${c.version ? ` (${c.version})` : ""}. Feche e abra o app para as sessões acharem.`, action: "restart" });
  else checks.push({ id: "claude", state: "ok", title: "Claude Code", detail: [c.version, c.path].filter(Boolean).join(" · ") || "Instalado" });

  if (!c) checks.push({ id: "login", state: "pending", title: "Login no Claude Code", detail: "Depois de instalar." });
  else if (!env.login) checks.push({ id: "login", state: "optional", title: "Login no Claude Code", detail: "Não deu para conferir. Se faltar, a primeira sessão pede o login." });
  else if (env.login.loggedIn)
    checks.push({ id: "login", state: "ok", title: "Login no Claude Code", detail: env.login.detail ? `Conectado: ${env.login.detail}` : "Conectado" });
  else
    checks.push({ id: "login", state: "warn", title: "Login no Claude Code", detail: "Ainda sem login. Precisa de um plano Pro, Max, Team ou Enterprise.", action: "login" });

  const g = env.git;
  checks.push(
    g
      ? { id: "git", state: "ok", title: "Git", detail: g.version ?? "Instalado" }
      : { id: "git", state: "missing", title: "Git", detail: "Não encontrado. O app usa o Git para branches e worktrees.", action: "download-git" },
  );

  if (win)
    checks.push(
      !g
        ? { id: "gitBash", state: "pending", title: "Git Bash", detail: "Vem junto com o Git para Windows." }
        : env.gitBash
          ? { id: "gitBash", state: "ok", title: "Git Bash", detail: `${env.gitBash} · usado pelos comandos do Claude` }
          : { id: "gitBash", state: "warn", title: "Git Bash", detail: "Não encontrado. Sem ele, o Claude roda os comandos pelo PowerShell." },
    );

  if (win)
    checks.push(
      !g
        ? { id: "longpaths", state: "pending", title: "Caminhos longos no Git", detail: "Depois de instalar o Git." }
        : env.longpaths
          ? { id: "longpaths", state: "ok", title: "Caminhos longos no Git", detail: "Ligado (core.longpaths)" }
          : { id: "longpaths", state: "warn", title: "Caminhos longos no Git", detail: "Desligado. Repositórios grandes passam de 260 caracteres no Windows.", action: "longpaths" },
    );

  checks.push(
    env.gh
      ? { id: "gh", state: "ok", title: "GitHub CLI (gh)", detail: env.gh.version ?? "Instalado", optional: true }
      : { id: "gh", state: "optional", title: "GitHub CLI (gh)", detail: "Não encontrado. Só para projetos no GitHub.", action: "download-gh", optional: true },
  );
  return checks;
}

/** Só Claude Code e Git seguram o Continuar; o resto dá para resolver depois. */
export function canContinue(env: EnvReport | null): boolean {
  return !!env?.claude && !!env.git;
}

/** Resumo de uma etapa na lista da esquerda: ✓ tudo certo, ! algo pendente. */
export function envSummary(env: EnvReport | null): "ok" | "warn" | null {
  if (!env) return null;
  return envChecks(env).some((c) => !c.optional && (c.state === "warn" || c.state === "missing")) ? "warn" : "ok";
}

/**
 * Linha do ambiente na etapa Pronto. Sem resultado (a conferência falhou ou
 * ainda não voltou) nunca diz "pronto": quem pulou a etapa vê o estado real.
 */
export function envDoneRow(env: EnvReport | null, error: string | null): Check {
  if (!env)
    return error
      ? { id: "claude", state: "warn", title: "Ambiente", detail: "Não deu para conferir o Claude Code e o Git. Verifique de novo." }
      : { id: "claude", state: "pending", title: "Ambiente", detail: "Conferindo o Claude Code e o Git…" };
  const pending = envChecks(env).filter((c) => !c.optional && (c.state === "warn" || c.state === "missing"));
  return pending.length === 0
    ? { id: "claude", state: "ok", title: "Ambiente", detail: "Claude Code e Git prontos." }
    : { id: "claude", state: "warn", title: "Ambiente", detail: `Pendente: ${pending.map((c) => c.title.toLowerCase()).join(", ")}.` };
}

/** "A", "A e B", "A, B e C". */
export function listPt(items: string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}
