/** Uma conta por store. Uma lista não confirma a outra, e só o próprio card confirma o acesso ao detalhe. */
import type { KeptStore } from "./kept";

type Refusal = { list: "mine" | "tasks" | "pdd" } | { key: string };
type Scope = { epoch: number; wary: boolean; lists: string[]; refused: string[]; stories: string[] };
const first = (): Scope => ({ epoch: 0, wary: false, lists: [], refused: [], stories: [] });
export const scopeOf = (store: KeptStore) => store.first("scope", first);

/** A página e a notícia podem começar no mesmo milissegundo. */
let order = 0;
export const nextCardRead = () => ++order;

/** Um gesto anterior à recusa continua inválido mesmo depois de o acesso voltar. */
export function canWrite(store: KeptStore, key: string, epoch?: number) {
  const scope = scopeOf(store);
  return (epoch === undefined || epoch === scope.epoch) && !scope.wary && !scope.lists.length && !scope.refused.includes(key) && !scope.stories.includes(key);
}

/** A recusa suspende os comandos antes de qualquer nova leitura. Sem fonte, a conta saiu. */
export function forgetCards(store: KeptStore, source?: Refusal | { story: string }) {
  const { epoch, lists, refused, stories } = scopeOf(store);
  const key = source && "key" in source ? source.key : source && "story" in source ? source.story : null;
  store.set<Scope>("scope", {
    epoch: epoch + 1, wary: true,
    lists: source && "list" in source ? [...new Set([...lists, source.list])] : lists,
    refused: source && "key" in source ? [...new Set([...refused, source.key])] : refused,
    // O PDD confirma suas próprias descrições. Para devolver a página, só uma nova leitura dela.
    stories: source && "story" in source ? [...new Set([...stories, source.story])] : stories,
  });
  for (const name of ["read", "drafts", "edits", "history", "writes"]) store.set(name, {});
  store.set<Map<string, unknown>>("moves", previous => {
    if (!key || !previous) return new Map();
    const next = new Map(previous);
    next.delete(key);
    return next;
  });
  store.set<Record<string, unknown>>("news", (news) => {
    if (!key || !news) return {};
    const { [key]: _, ...rest } = news;
    return rest;
  });
}

export function trustCards(store: KeptStore, source: Refusal, began = scopeOf(store).epoch) {
  const scope = scopeOf(store);
  const field = "list" in source ? "lists" : "refused";
  const id = "list" in source ? source.list : source.key;
  const wary = scope.wary && began !== scope.epoch;
  const story = "key" in source && scope.stories.includes(source.key) && began === scope.epoch;
  if (wary !== scope.wary || scope[field].includes(id) || story) {
    store.set("scope", { ...scope, wary, [field]: scope[field].filter((x) => x !== id),
      stories: story ? scope.stories.filter(k => k !== id) : scope.stories });
  }
}
