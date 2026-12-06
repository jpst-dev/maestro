/**
 * Receita de preparo de worktree de um projeto. Os campos de lista são
 * texto, uma linha por item; linhas com `#` são comentários.
 */
export type Recipe = {
  /** Modelo da pasta da worktree; vazio usa o padrão das Configurações. */
  worktreePath: string;
  /** Caminhos (relativos ao repo) copiados do checkout principal. */
  copy: string;
  /** Caminhos ligados ao checkout principal (junction no Windows). */
  link: string;
  /** Variáveis da sessão, `NOME=valor`. */
  env: string;
  /** Comandos rodados na worktree depois de copiar e ligar. */
  setup: string;
};

export const EMPTY_RECIPE: Recipe = { worktreePath: "", copy: "", link: "", env: "", setup: "" };

export const DEFAULT_WORKTREE_TEMPLATE =
  typeof navigator !== "undefined" && /Win/i.test(navigator.platform) ? "C:/wt/{tarefa}/{repo}" : "~/wt/{tarefa}/{repo}";

/**
 * Rascunho para o meweb, a partir do levantamento na máquina do João.
 * Precisa ser validado: caminhos exatos do código gerado e se o MEBuild
 * fica mesmo dois níveis acima do repositório.
 */
export const MEWEB_DRAFT: Recipe = {
  worktreePath: "C:/wt/{tarefa}/s/meweb",
  copy: [
    "# Código gerado fora do git (confira os caminhos exatos)",
    "dotNET/Data",
    "dotNET/Flags",
    "dotNET/BrokerWebService/Model",
  ].join("\n"),
  link: ["# Pacotes NuGet (1,7 GB): junction para o checkout principal", "dotNET/packages", "dotNET/Web/packages"].join("\n"),
  env: [
    "# MEBuild fica dois níveis acima do repo: com a pasta em C:/wt/<CHAVE>/s/meweb, ele vai para C:/wt/<CHAVE>/MEBuild",
    "ME_HOME={raiz}",
    "ME_MEWEB={worktree}",
  ].join("\n"),
  setup: "# Para regenerar em vez de copiar (3,5 a 8 min):\n# msbuild schema.MEProd.proj",
};

export function recipeLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export type RecipeVars = { worktree: string; main: string; raiz: string; tarefa: string };

export function fillVars(text: string, vars: RecipeVars): string {
  return text.replace(/\{(worktree|main|raiz|tarefa)\}/g, (_, k: keyof RecipeVars) => vars[k]);
}

/** Variáveis `NOME=valor` com os marcadores preenchidos. */
export function recipeEnv(recipe: Recipe | undefined, vars: RecipeVars): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of recipeLines(recipe?.env ?? "")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    env[line.slice(0, eq).trim()] = fillVars(line.slice(eq + 1).trim(), vars);
  }
  return env;
}

/** O que o backend recebe em `worktree_prepare`. */
export function backendRecipe(recipe: Recipe, vars: RecipeVars) {
  return {
    copy: recipeLines(recipe.copy),
    link: recipeLines(recipe.link),
    setup: recipeLines(recipe.setup).map((l) => fillVars(l, vars)),
    env: recipeEnv(recipe, vars),
  };
}

export function hasPrepareSteps(recipe: Recipe | undefined): boolean {
  return !!recipe && [recipe.copy, recipe.link, recipe.setup].some((t) => recipeLines(t).length > 0);
}

/** Formato de `.claude-workspace.json` (versionado no repositório). */
export type RepoConfig = {
  worktree?: {
    path?: string;
    copy?: string[];
    link?: string[];
    env?: Record<string, string>;
    setup?: string[];
  };
};

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Receita a partir do arquivo do repositório (campos ausentes ficam vazios). */
export function recipeFromRepo(config: RepoConfig | null | undefined): Recipe | null {
  const wt = config?.worktree;
  if (!wt || typeof wt !== "object") return null;
  const env = wt.env && typeof wt.env === "object" ? Object.entries(wt.env).map(([k, v]) => `${k}=${String(v)}`) : [];
  return {
    worktreePath: typeof wt.path === "string" ? wt.path : "",
    copy: strList(wt.copy).join("\n"),
    link: strList(wt.link).join("\n"),
    env: env.join("\n"),
    setup: strList(wt.setup).join("\n"),
  };
}

/** Arquivo do repositório a partir da receita (comentários `#` ficam de fora). */
export function recipeToRepo(recipe: Recipe): RepoConfig {
  const env: Record<string, string> = {};
  for (const line of recipeLines(recipe.env)) {
    const eq = line.indexOf("=");
    if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return {
    worktree: {
      path: recipe.worktreePath.trim() || undefined,
      copy: recipeLines(recipe.copy),
      link: recipeLines(recipe.link),
      env,
      setup: recipeLines(recipe.setup),
    },
  };
}
