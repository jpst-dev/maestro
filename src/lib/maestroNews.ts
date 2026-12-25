/**
 * Avisos das abas de um PDD para o maestro dele (fase 2 do desenho do chat
 * maestro): MR aberto para revisão, MR mergeado, CI/build falhando, comentário
 * de revisão aberto e card que voltou do QA. Cada evento tem uma chave para ir uma vez só.
 */
import type { Session } from "../types";
import { ciKey, crKind, crRef, threadsKey, threadWhere, type Build, type ChangeRequest } from "./board";
import { backKey, BACK_LABEL, meproKey } from "./mepro";

export type MaestroNews = { key: string; text: string; /** Assunto com modo próprio em Automações. */ subject?: "comments" | "ci" | "qa" };

/** O que aconteceu nas abas filhas do PDD agora (estado atual, não histórico). */
export function childNews(
  children: Session[], crOf: (s: Session) => ChangeRequest | null, buildsOf: (s: Session) => Build[] = () => [],
  allowed: (s: Session, trigger: "comment" | "ci" | "qa" | "merged", key: string) => boolean = () => true,
): MaestroNews[] {
  const out: MaestroNews[] = [];
  for (const s of children) {
    const who = meproKey(s) ?? s.title;
    const cr = crOf(s);
    if (cr?.state === "open" && !cr.draft) out.push({ key: `${s.id}:review:${cr.number}`, text: `${who}: ${crKind(cr.provider)} ${crRef(cr)} aberto para revisão` });
    if (cr?.state === "merged" && allowed(s, "merged", `merged:${cr.number}`)) out.push({ key: `${s.id}:merged:${cr.number}`, text: `${who}: ${crKind(cr.provider)} ${crRef(cr)} mergeado` });
    const ci = ciKey(cr?.state === "open" ? cr : null, buildsOf(s));
    if (ci && allowed(s, "ci", ci)) out.push({ subject: "ci", key: `${s.id}:${ci}`, text: `${who}: CI ou build falhando` });
    const comments = cr?.state === "open" ? threadsKey(cr) : null;
    if (comments && cr?.threads && allowed(s, "comment", comments)) {
      const n = cr.threads.length;
      const where = cr.threads.slice(0, 2).map(threadWhere).join("; ");
      out.push({ subject: "comments", key: `${s.id}:${comments}`, text: `${who}: ${n} ${n === 1 ? "comentário aberto" : "comentários abertos"} no ${crKind(cr.provider)} ${crRef(cr)} (${where}${n > 2 ? "…" : ""})` });
    }
    if (s.mepro?.back && allowed(s, "qa", backKey(s.mepro))) out.push({ subject: "qa", key: `${s.id}:${backKey(s.mepro)}`, text: `${who}: ${BACK_LABEL[s.mepro.back]} (${s.mepro.status})` });
  }
  return out;
}

/** Abas filhas de um maestro: as do mesmo PDD, fora ele. */
export const childrenOf = (maestro: Session, sessions: Session[]) =>
  sessions.filter((s) => s.kind !== "maestro" && s.work?.key === maestro.work?.key);

const NEWS = /^Novidades nas abas do PDD \S+:\n((?:- .+\n)+)/;

/** As novidades de uma mensagem que o app mandou ao maestro (`newsMessage`), para a conversa mostrar como aviso. */
export function newsLines(text: string): string[] | null {
  const found = NEWS.exec(text);
  return found && found[1].trim().split("\n").map((l) => l.slice(2));
}

/** Mensagem ao maestro com as novidades, ou null se não há nada novo. */
export function newsMessage(pdd: string, news: MaestroNews[]): string | null {
  if (!news.length) return null;
  return (
    `Novidades nas abas do PDD ${pdd}:\n${news.map((n) => `- ${n.text}`).join("\n")}\n` +
    "Use send_to_session apenas como coordenador com concessão aplicada nas duas abas e dentro do escopo autorizado. Sem concessão, apresente o aviso aqui. " +
    "Não mude status de card nem o escopo de uma aba sem me perguntar."
  );
}
