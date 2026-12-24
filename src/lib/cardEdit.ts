/** Editar o card no ME.PRO sem gravar por cima do que outra pessoa mudou. */
import type { CardPage } from "./cardPage";

export type CardField = "title" | "description" | "assignee" | "sprint";
/** O que a pessoa pode mudar neste card. */
export type CanEdit = Record<CardField | "files", boolean>;
/** `token` é como a pessoa ou o card vem escrito na descrição. */
export type Mention = { token: string; name: string };

const every = (yes: boolean): CanEdit => ({ title: yes, description: yes, assignee: yes, sprint: yes, files: yes });

/** Sem saber das permissões, deixa tentar. Sem a versão, não há como saber se alguém mudou o card antes. */
export function canEdit(page: CardPage | undefined): CanEdit {
  if (!page) return every(false);
  const can = page.can ?? every(true);
  return page.version == null ? { ...every(false), files: can.files } : { ...can, sprint: can.sprint && !!page.fields };
}

/** O campo como está no ME.PRO; vazio quando não há. */
export function valueOf(page: CardPage, field: CardField): string {
  const { card, fields } = page;
  return (field === "title" ? card.titulo : field === "description" ? card.descricao : field === "assignee" ? card.responsavelNome : fields?.sprint) ?? "";
}

export type Edit = { field: CardField; value: string; /** O valor e a versão de quando a edição começou. */ from: string; version: number };
/** `clash`: outra pessoa mudou o mesmo campo; nada foi gravado, e este é o card de agora. */
export type Saved = { notice: string | null; clash?: undefined } | { clash: CardPage; notice?: undefined };
const NAME: Record<CardField, string> = { title: "o título", description: "a descrição", assignee: "o responsável", sprint: "a sprint" };

/**
 * Grava um campo e lê o card de novo para conferir. `send` recusa com
 * "conflict" quando o card mudou depois da versão: se foi outro campo, grava
 * com a versão nova; se foi o mesmo, quem decide é a pessoa.
 */
export async function saveField({ field, value, from, version }: Edit, send: (version: number) => Promise<string | null>, read: () => Promise<CardPage | null>): Promise<Saved> {
  let notice: string | null;
  try {
    notice = await send(version);
  } catch (e) {
    if (e !== "conflict") throw e;
    const now = await read();
    if (now?.version == null) throw new Error("Alguém mudou o card enquanto você editava, e não consegui ler como ele está agora. Nada foi salvo.");
    // O pedido que ficou sem resposta pode ter sido gravado.
    if (valueOf(now, field) === value) return { notice: null };
    if (valueOf(now, field) !== from) return { clash: now };
    notice = await send(now.version).catch((again) => {
      throw again === "conflict" ? new Error("Estão mudando o card agora. Nada foi salvo. Tente de novo.") : again;
    });
  }
  const after = await read();
  if (notice) return { notice };
  if (!after) return { notice: `O ME.PRO aceitou, mas não consegui ler o card para conferir ${NAME[field]}.` };
  const now = valueOf(after, field);
  if (now === from && value !== from) return { notice: `O ME.PRO aceitou, mas ${NAME[field]} continua ${field === "title" || field === "description" ? "como antes" : now || (field === "sprint" ? "vazia" : "vazio")}.` };
  // O responsável vai pelo nome: o ME.PRO pode achar outra pessoa.
  if (field === "assignee" && now !== value) return { notice: now ? `O ME.PRO pôs ${now} como responsável.` : "O ME.PRO aceitou, mas o card ficou sem responsável." };
  return { notice: null };
}

const teamIn = (sprint: string | null) => sprint?.match(/^\[([^\]]+)\]/)?.[1] ?? null;

/** As sprints do time do card primeiro, e em cada time a mais nova antes. */
export function sortSprints(all: string[], current: string | null, team: string | null): string[] {
  const mine = teamIn(current) ?? team;
  const rank = (s: string) => (teamIn(s) && teamIn(s) === mine ? 0 : teamIn(s) ? 1 : 2);
  return [...all].sort((a, b) => rank(a) - rank(b) || (teamIn(a) ?? "").localeCompare(teamIn(b) ?? "", "pt-BR") || b.localeCompare(a, "pt-BR", { numeric: true }));
}

/** A descrição com o nome no lugar do código de cada pessoa ou card citado. */
export const plainText = (text: string, mentions: Mention[]) => mentions.reduce((out, m) => out.split(m.token).join(m.name), text);
