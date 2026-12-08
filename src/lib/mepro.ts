import type { Session } from "../types";

/** Card como a API do ME.PRO devolve (campos que o app pede). */
export type MeproCard = {
  key: string;
  titulo: string | null;
  tipo: string | null;
  status: string | null;
  /** todo, in_progress ou done. */
  statusCategoria: string | null;
  responsavelNome: string | null;
  paiKey: string | null;
  /** Projeto do card (PI, PD, PF, CP…). */
  macro: string | null;
  /** Nível na hierarquia (iniciativa, subprojeto, tarefa, subtarefa…); a Ideia do PI vem sem. */
  profundidade: string | null;
  raizKey: string | null;
  /** Só na leitura de um card (`mepro_issue`). */
  descricao?: string | null;
};

/** O que fazer com o status do card ao abrir a aba e ao mergear o MR. */
export type MeproFlow = "ask" | "auto" | "off";
export const MEPRO_FLOWS: [MeproFlow, string][] = [
  ["ask", "Perguntar antes de mover"],
  ["auto", "Mover sozinho"],
  ["off", "Não mexer no status"],
];

export const IN_DEV = "In Development";
export const IN_REVIEW = "Revisão de Código";
export const WAITING_BUILD = "Waiting for Build";
/** Status de onde o merge do MR leva o card para Waiting for Build. */
const BEFORE_BUILD = [IN_DEV, IN_REVIEW, "Em Andamento"];

/**
 * Chave do ME.PRO da sessão: a do card de onde nasceu ou, se abriu por uma
 * branch (`feature/PI-6037`), a que está no nome dela. Issues do Jira ficam de
 * fora, e a aba maestro também: ela nunca move o status do PDD.
 */
export function meproKey(s: Pick<Session, "card" | "branch" | "kind">): string | null {
  if (s.kind === "maestro") return null;
  if (s.card) return s.card.tracker === "jira" ? null : s.card.key;
  return s.branch?.match(/(?:^|\/)([A-Z][A-Z0-9]*-\d+)(?![\w])/)?.[1] ?? null;
}

/** O que aconteceu: aba aberta, MR aberto para revisão ou MR mergeado. */
export type MeproEvent = "open" | "review" | "merged";

/** Evento do MR (rascunho ainda não é revisão). */
export function mrEvent(cr: { state: string; draft: boolean } | null | undefined): MeproEvent | null {
  if (cr?.state === "merged") return "merged";
  return cr?.state === "open" && !cr.draft ? "review" : null;
}

/** Para onde o card deve ir neste momento, ou null para não mexer. Nunca volta um card. */
export function nextStatus(card: MeproCard | undefined, event: MeproEvent): string | null {
  if (!card) return null;
  const todo = card.statusCategoria === "todo";
  if (event === "open") return todo ? IN_DEV : null;
  if (event === "review") return todo || card.status === IN_DEV ? IN_REVIEW : null;
  return todo || BEFORE_BUILD.includes(card.status ?? "") ? WAITING_BUILD : null;
}

/** "In Development · Ana Souza" */
export const cardLine = (c: MeproCard) => [c.status, c.responsavelNome].filter(Boolean).join(" · ");
