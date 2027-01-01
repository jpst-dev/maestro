import { crKind, crRef, type ChangeRequest, type ReviewThread } from "./board";
import { NEWS_LENGTH, type CardNews } from "./cardBoard";
import type { CardComment } from "./cardPage";
import type { MeproCard } from "./mepro";
import type { MeproBack } from "../types";

/**
 * Rascunho do Chat de cada sessão, só em memória. Fica fora do React: o campo
 * sai da tela com um pedido do Claude, no terminal e em outras abas.
 */

/** Conteúdo de um serviço, citado acima do campo. A pessoa pode remover, mas não editar. */
export type DraftRef = {
  id: string;
  service: "gitlab" | "mepro";
  /** Conta que mostrou o conteúdo. */
  account: string;
  title: string;
  /** Arquivo e linha do comentário. */
  place?: string;
  text: string;
  /** O serviço entregou só o começo do comentário. */
  partial?: boolean;
};
/** Arquivo anexado; imagem colada traz a miniatura (URL de objeto). */
export type Attachment = { path: string; image: boolean; preview?: string };
export type ChatDraft = {
  text: string;
  refs: DraftRef[];
  files: Attachment[];
  /** Por que uma referência saiu sozinha. Some quando a pessoa escreve ou envia. */
  notice?: string;
  /** Cópia de uma escrita sem confirmação, fora da próxima mensagem. */
  recovery?: Pick<ChatDraft, "text" | "refs" | "files">;
};

const EMPTY: ChatDraft = { text: "", refs: [], files: [] };
const drafts = new Map<string, ChatDraft>();
const watchers = new Map<string, Set<() => void>>();
/** Conta atual de cada serviço. `null`: sem acesso. Ausente: ainda não se sabe, e nada sai. */
const accounts = new Map<DraftRef["service"], string | null>();

export const readDraft = (sessionId: string): ChatDraft => drafts.get(sessionId) ?? EMPTY;

/** Respostas que provam a recusa do GitLab (`gitlab.rs`). 404 e falha de rede não provam. */
export const gitlabDenied = (error: string) => /^(Token do GitLab inválido|O token não tem permissão)/.test(error);
/** Recusa nova entre as consultas de MR. `known` guarda quem já foi recusado, até a próxima resposta boa. */
export function newRefusal(known: Set<string>, states: Record<string, object | undefined>): boolean {
  let found = false;
  for (const [id, state] of Object.entries(states)) {
    if (!state) continue;
    if (!("error" in state)) known.delete(id);
    else if (gitlabDenied(String(state.error)) && !known.has(id)) {
      known.add(id);
      found = true;
    }
  }
  return found;
}
const allowed = (ref: DraftRef) => !accounts.has(ref.service) || accounts.get(ref.service) === ref.account;
const SERVICE = { gitlab: "GitLab", mepro: "ME.PRO" };

export function changeDraft(sessionId: string, change: (d: ChatDraft) => ChatDraft): void {
  const before = readDraft(sessionId);
  let next = change(before);
  for (const ref of [...next.refs, ...(next.recovery?.refs ?? [])]) if (!allowed(ref)) next = withoutService(next, ref.service, true);
  if (next === before) return;
  drafts.set(sessionId, next);
  watchers.get(sessionId)?.forEach(tell => tell());
}

/** Tira as referências de um serviço e diz o motivo. O texto da pessoa fica. */
export function withoutService(d: ChatDraft, service: DraftRef["service"], onlyExpired = false): ChatDraft {
  const refs = d.refs.filter(r => r.service !== service || (onlyExpired && allowed(r)));
  const recovery = d.recovery && withoutService(d.recovery, service, onlyExpired);
  if (refs.length === d.refs.length && recovery === d.recovery) return d;
  return { ...d, refs, recovery, notice: `O conteúdo citado do ${SERVICE[service]} saiu do rascunho porque a conta ou o acesso mudou.` };
}

export function watchDraft(sessionId: string, onChange: () => void): () => void {
  const set = watchers.get(sessionId) ?? new Set();
  watchers.set(sessionId, set.add(onChange));
  return () => {
    set.delete(onChange);
    if (!set.size && watchers.get(sessionId) === set) watchers.delete(sessionId);
  };
}

export function dropDraft(sessionId: string): void {
  const draft = readDraft(sessionId);
  [...draft.files, ...(draft.recovery?.files ?? [])].forEach(f => f.preview && URL.revokeObjectURL(f.preview));
  drafts.delete(sessionId);
  watchers.get(sessionId)?.forEach(tell => tell());
}

/** Tira de todos os rascunhos o que outra conta mostrou ou o que perdeu o acesso. O texto da pessoa fica. */
export function setDraftAccount(service: DraftRef["service"], account: string | null | undefined): void {
  if (account === undefined) accounts.delete(service);
  else accounts.set(service, account);
  for (const id of [...drafts.keys()]) changeDraft(id, d => d);
}

/** Texto no fim do que já estava escrito. O mesmo trecho não entra duas vezes. */
export function withText(d: ChatDraft, text: string): ChatDraft {
  const kept = d.text.trimEnd();
  if (!text.trim() || `\n\n${kept}\n\n`.includes(`\n\n${text}\n\n`)) return d;
  return { ...d, text: kept ? `${kept}\n\n${text}` : text };
}

export function withRef(d: ChatDraft, ref: DraftRef): ChatDraft {
  const at = d.refs.findIndex(r => r.service === ref.service && r.id === ref.id);
  return { ...d, refs: at < 0 ? [...d.refs, ref] : d.refs.map((r, i) => (i === at ? ref : r)) };
}

/** No começo da mensagem, o CLI lê comando (/), shell (!), memória (#) ou arquivo (@). */
export const opensCommand = (text: string) => /^\s*[/!#@]/.test(text);
const quoted = (text: string) => text.split("\n").map(line => `> ${line}`.trimEnd()).join("\n");
export const PARTIAL = "Trecho inicial do comentário";

/** O que vai ao Claude: as referências primeiro, depois o que a pessoa escreveu. */
export function draftMessage({ text, refs }: Pick<ChatDraft, "text" | "refs">): string {
  const cited = refs.map(r => {
    const title = r.title.replace(/^[\s/!#@]+/, "");
    const header = `${title}${r.place ? ` · ${r.place}` : ""}${r.partial ? ` · ${PARTIAL.toLowerCase()}` : ""}`;
    // Uma menção a arquivo no título, autor ou caminho é parte da citação.
    return `${header.includes("@") ? quoted(header) : header}\n${quoted(r.text)}`;
  });
  return [...cited, text.trim()].filter(Boolean).join("\n\n");
}

/** O que não chegou ao terminal volta antes do que a pessoa já escreveu depois. */
export function giveBack(now: ChatDraft, sent: ChatDraft): ChatDraft {
  return {
    ...now,
    text: now.text.trim() && sent.text ? `${sent.text}\n\n${now.text}` : now.text.trim() ? now.text : sent.text,
    refs: [...sent.refs, ...now.refs.filter(r => !sent.refs.some(s => allowed(s) && s.service === r.service && s.id === r.id))],
    files: [...sent.files, ...now.files.filter(f => !sent.files.some(s => s.path === f.path))],
  };
}

/**
 * Texto de fora sem o que a pessoa não vê ao conferir: caracteres de controle (um
 * `ESC[201~` encerraria a colagem no CLI), de largura zero, de direção e "tags".
 * Dentro de um emoji, a junção e a variação ficam.
 */
export const cleanExternal = (text: string) => text
  .replace(/\r\n?|[\u2028\u2029]/g, "\n")
  .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\ufff9-\ufffb]/g, "")
  .replace(/(?![\u200d\ufe0f])\p{Default_Ignorable_Code_Point}/gu, "")
  .replace(/[\u200d\ufe0f]+/g, (run, at: number, all: string) =>
    /^(\ufe0f?\u200d|\ufe0f)$/.test(run) && /\p{Emoji}$/u.test(all.slice(Math.max(0, at - 2), at))
      && (!run.endsWith("\u200d") || /^\p{Extended_Pictographic}/u.test(all.slice(at + run.length))) ? run : "");
const oneLine = (text: string) => cleanExternal(text).replace(/\s+/g, " ").trim();

/** `refusals`: quantas recusas esta conta já teve. Depois de uma, o que foi citado antes não vale mais em nenhum rascunho. */
export type GitlabWho = { userId: number; url: string; refusals?: number };
export const gitlabAccount = (who: GitlabWho) => `${who.userId}@${who.url}${who.refusals ? `#${who.refusals}` : ""}`;

// A instância do Rust é a URL configurada, normalizada e sem a barra final.
function instance(url: string) {
  try { return new URL(url).href.replace(/\/+$/, ""); }
  catch { return url.replace(/\/+$/, ""); }
}

/** Zero é identidade ainda desconhecida. Não prova troca e também não autoriza uma citação. */
export function otherGitlab(cr: ChangeRequest | null, who: Pick<GitlabWho, "userId" | "url">) {
  const id = cr?.gitlab;
  return !!id && ((id.accountId > 0 && id.accountId !== who.userId) ||
    (!!id.instance && instance(id.instance) !== instance(who.url)));
}

/** Comentário do MR, conferido com o que o app sabe agora. `null`: mudou desde que apareceu na tela. */
export function threadRef(shown: ChangeRequest, thread: ReviewThread, now: ChangeRequest | null, who: GitlabWho | null): DraftRef | null {
  const same = now?.state === "open" && now.webUrl === shown.webUrl ? now.threads?.find(t => t.id === thread.id) : null;
  if (!who || !now || !same || same.body !== thread.body) return null;
  for (const cr of [shown, now]) {
    if (cr.gitlab && (!cr.gitlab.accountId || otherGitlab(cr, who))) return null;
  }
  return {
    id: `${shown.webUrl}#${same.id}`, service: "gitlab", account: gitlabAccount(who),
    title: oneLine([same.author, `${crKind(shown.provider)} ${crRef(shown)}`].filter(Boolean).join(" · ")),
    ...(same.path ? { place: oneLine(`${same.path}${same.line ? `:${same.line}` : ""}`) } : {}),
    text: cleanExternal(same.body),
    // O Rust corta em 600 caracteres e termina com reticências.
    ...(same.body.endsWith("…") && [...same.body].length > 560 ? { partial: true } : {}),
  };
}

/** Descrição do card, só com a leitura confirmada e igual à que está na tela. */
export function cardRef(shown: MeproCard, now: MeproCard | undefined, account: string): DraftRef | null {
  if (!now?.descricao?.trim() || now.key !== shown.key || now.descricao !== shown.descricao) return null;
  return { id: now.key, service: "mepro", account, title: oneLine([now.key, now.titulo].filter(Boolean).join(" · ")), text: cleanExternal(now.descricao).trim() };
}

const SAME_MOMENT = 1000;
/** Como a lista traz o comentário: uma linha só, cortada. */
const excerpt = (body: string) => [...body.split(/\s+/).filter(Boolean).join(" ")].slice(0, NEWS_LENGTH).join("");
/** A lista já sabe de um comentário que esta leitura do card não tem, ou tem com outro texto. */
function outdated(shown: CardComment, now: CardComment[], news: CardNews | null | undefined, me: string | null): boolean {
  // undefined: sem leitura posterior. null: o lote posterior não confirmou a chave.
  if (news === undefined) return false;
  if (!news || !news.comments.n || !news.author) return true;
  const at = Date.parse(news.at);
  const same = (c: CardComment) => c.author === news.author && Math.abs(Date.parse(c.at) - at) <= SAME_MOMENT;
  if (same(shown)) return excerpt(shown.body) !== excerpt(news.body);
  return news.author !== me && at - Date.parse(shown.at) >= -SAME_MOMENT && !now.some(same);
}

/** O comentário mostrado como retorno, conferido com a última leitura do card e com a da lista. `null`: mudou desde que apareceu na tela, ou `now` ainda está a caminho. */
export function returnRef(key: string, shown: CardComment, now: CardComment[] | undefined, account: string, news?: CardNews | null, me: string | null = null): DraftRef | null {
  if (!now?.some(c => c.author === shown.author && c.at === shown.at && c.body === shown.body) || outdated(shown, now, news, me)) return null;
  return { id: `${key}#${shown.at}`, service: "mepro", account, title: oneLine(`${key} · comentário de ${shown.author || "alguém"}`), text: cleanExternal(shown.body).trim() };
}
/** O Resumo só cita o trecho visível. Uma página mais recente pode contradizê-lo. */
export function summaryReturnRef(key: string, shown: CardComment, news: CardNews | null | undefined, account: string, me: string | null, page?: CardComment[]): DraftRef | null {
  if (!me || shown.author === me || !shown.body.trim() || !Number.isFinite(Date.parse(shown.at)) ||
      !news?.comments.n || news.key !== key || news.author !== shown.author || news.at !== shown.at || news.body !== shown.body) return null;
  if (page) {
    const last = page.find(c => c.author !== me);
    if (!last || last.author !== shown.author || last.at !== shown.at || excerpt(last.body) !== excerpt(shown.body)) return null;
  }
  const ref = returnRef(key, shown, [shown], account);
  return ref && [...shown.body].length >= NEWS_LENGTH ? { ...ref, partial: true } : ref;
}
/** Só o que passou pelo QA é tratado como retorno dele. */
export const returnRequest = (key: string, back: MeproBack) => back === "qa"
  ? `Investigue o retorno do QA no card ${key}. Reproduza o problema antes de corrigir.`
  : `O card ${key} foi reaberto. Veja o comentário citado e diga o que falta fazer antes de mudar o código.`;

export const QUOTE_LINES = 500;

/** Linhas do terminal sem as vazias das pontas. Os espaços do começo alinham colunas e ficam. */
export function terminalLines(text: string): string[] {
  const lines = cleanExternal(text).split("\n").map(line => line.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

export function terminalQuote(name: string, text: string): string {
  const lines = terminalLines(text);
  return lines.length ? `Trecho de ${oneLine(name)}\n${quoted(lines.join("\n"))}` : "";
}

/** Por que não dá para levar algo ao Chat agora (null = dá). Com o Claude trabalhando, dá: nada é enviado. */
export function bringBlock(status: string): string | null {
  switch (status) {
    case "input":
      return "O Claude está esperando uma resposta sua. Responda antes de levar ao Chat.";
    case "paused":
      return "Retome a sessão antes de levar ao Chat.";
    case "exited":
      return "O Claude desta aba foi encerrado.";
    default:
      return null;
  }
}
