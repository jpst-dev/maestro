/**
 * Edição do app, escolhida na hora do build (`VITE_EDITION`):
 * - personal (padrão): Maestro genérico, para qualquer pessoa (GitHub, GitLab, Jira)
 * - me: ME.Maestro, com o ambiente da ME pronto (ME.PRO, GitLab da empresa,
 *   receita do meweb)
 *
 * O código é o mesmo; a edição só muda nome, ícone (tauri.me.conf.json) e os
 * valores iniciais das Configurações. O que a pessoa salvar vale mais que eles.
 */

export type EditionId = "personal" | "me";

export type Edition = {
  id: EditionId;
  /** Nome na barra do app e nos textos. */
  name: string;
  defaults: {
    /** Endereço do ME.PRO; vazio = sem ME.PRO. */
    meproUrl: string;
    gitlabUrl: string;
    /** Sigla do time nos commits de card. */
    teamTag: string;
  };
  /** Mostra o ME.PRO nas Configurações mesmo sem endereço salvo. */
  mepro: boolean;
  /** Oferece o rascunho de receita do meweb no projeto. */
  mewebRecipe: boolean;
  /** Abas com o Codex CLI além do Claude Code (uso pessoal; a ME só tem o plano do Claude). */
  codex: boolean;
};

export const ME_MEPRO_URL = "https://me.pro.mercadoe.rocks";
export const ME_GITLAB_URL = "https://gitlab.miisy.me";

const EDITIONS: Record<EditionId, Edition> = {
  personal: {
    id: "personal",
    name: "Maestro",
    defaults: { meproUrl: "", gitlabUrl: "https://gitlab.com", teamTag: "" },
    mepro: false,
    mewebRecipe: false,
    codex: true,
  },
  me: {
    id: "me",
    name: "ME.Maestro",
    defaults: { meproUrl: ME_MEPRO_URL, gitlabUrl: ME_GITLAB_URL, teamTag: "APIA" },
    mepro: true,
    mewebRecipe: true,
    codex: false,
  },
};

export function editionOf(id: string | undefined): Edition {
  return id === "me" ? EDITIONS.me : EDITIONS.personal;
}

export const EDITION: Edition = editionOf(import.meta.env.VITE_EDITION);
