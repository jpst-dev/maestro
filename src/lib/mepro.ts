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
};

/** O que fazer com o status do card ao abrir a aba e ao mergear o MR. */
export type MeproFlow = "ask" | "auto" | "off";
export const MEPRO_FLOWS: [MeproFlow, string][] = [
  ["ask", "Perguntar antes de mover"],
  ["auto", "Mover sozinho"],
  ["off", "Não mexer no status"],
];

export const IN_DEV = "In Development";
export const WAITING_BUILD = "Waiting for Build";
/** Status de onde o merge do MR leva o card para Waiting for Build. */
const BEFORE_BUILD = [IN_DEV, "Revisão de Código", "Em Andamento"];

/** Chave do ME.PRO da sessão (cards do Jira ficam de fora). */
export const meproKey = (s: Session) => (s.card && s.card.tracker !== "jira" ? s.card.key : null);

/** Para onde o card deve ir neste momento, ou null para não mexer. */
export function nextStatus(card: MeproCard | undefined, event: "open" | "merged"): string | null {
  if (!card) return null;
  if (event === "open") return card.statusCategoria === "todo" ? IN_DEV : null;
  return card.statusCategoria === "todo" || BEFORE_BUILD.includes(card.status ?? "") ? WAITING_BUILD : null;
}

/** "In Development · Ana Souza" */
export const cardLine = (c: MeproCard) => [c.status, c.responsavelNome].filter(Boolean).join(" · ");
