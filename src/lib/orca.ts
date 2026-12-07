/**
 * `orca.yaml` e `.worktreeinclude` do repositório (formato do Orca), lidos
 * pelo backend em `orca_config_read`. Somam-se à receita do projeto:
 * `.worktreeinclude` copia, `worktree.sharedDirectories` liga, e os
 * scripts de setup/archive rodam como no Orca.
 */
export type OrcaConfig = {
  found: boolean;
  setup: string | null;
  archive: string | null;
  waitForSetup: boolean;
  sharedDirectories: string[];
  include: string[];
  warnings: string[];
};

export const EMPTY_ORCA: OrcaConfig = {
  found: false,
  setup: null,
  archive: null,
  waitForSetup: false,
  sharedDirectories: [],
  include: [],
  warnings: [],
};

export function hasOrcaSteps(cfg: OrcaConfig): boolean {
  return !!cfg.setup || cfg.include.length > 0 || cfg.sharedDirectories.length > 0;
}

/** Resumo de uma linha do que o repositório traz, para o lápis do projeto. */
export function orcaSummary(cfg: OrcaConfig): string | null {
  if (!cfg.found) return null;
  const parts: string[] = [];
  if (cfg.setup) parts.push(cfg.waitForSetup ? "setup (o Claude espera terminar)" : "setup");
  if (cfg.archive) parts.push("archive antes de remover");
  if (cfg.sharedDirectories.length) parts.push(`${cfg.sharedDirectories.length} pasta(s) compartilhada(s) por link`);
  if (cfg.include.length) parts.push(`${cfg.include.length} item(ns) copiado(s) do .worktreeinclude`);
  return parts.length ? parts.join(" · ") : "nada que o app use";
}

/**
 * Comandos que vêm do repositório (e não da própria pessoa) precisam de
 * aprovação antes de rodar, como no Orca: qualquer um com acesso ao git
 * pode mudá-los. A aprovação vale para aquele texto naquele projeto; se o
 * script mudar, pergunta de novo.
 */
const TRUST_KEY = "trustedScripts";

/** Hash curto (FNV-1a 32 bits) do texto do script. */
export function scriptHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function trusted(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TRUST_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const trustId = (repo: string, text: string) => `${repo}\n${scriptHash(text.trim())}`;

export function isTrusted(repo: string, text: string): boolean {
  return !text.trim() || trusted().includes(trustId(repo, text));
}

export function trustScript(repo: string, text: string) {
  const list = trusted().filter((t) => t !== trustId(repo, text));
  // Guarda as 200 mais recentes.
  localStorage.setItem(TRUST_KEY, JSON.stringify([trustId(repo, text), ...list].slice(0, 200)));
}

/** Texto mostrado ao pedir aprovação. */
export function approvalText(repoName: string, what: string, script: string): string {
  const body = script.length > 1200 ? `${script.slice(0, 1200)}\n…` : script;
  return `O repositório ${repoName} pede para rodar estes comandos ${what}:\n\n${body}\n\nEles vêm de arquivos versionados (orca.yaml ou .claude-workspace.json). Rodar?`;
}
