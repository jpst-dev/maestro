import type { Project, Session } from "../types";

/** Texto sem acento e em minúsculas, para a busca não depender disso. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * A sessão aparece na busca da barra lateral quando todas as palavras da
 * busca estão no título, no resumo, na branch, na chave da tarefa, na chave
 * do PDD/Bug e da história, ou no nome do projeto.
 */
export function matchesSearch(session: Session, project: Project | undefined, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(
    [session.title, session.summary, session.branch, session.card?.key, session.work?.key, session.parent, project?.name, project?.mono].filter(Boolean).join(" "),
  );
  return words.every((w) => haystack.includes(w));
}
