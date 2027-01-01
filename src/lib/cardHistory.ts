/** O histórico de cada card, guardado com o status que ele tinha. Mudou o status, mesmo que tenha voltado, a lista antiga não serve mais. */
import type { Change, Part } from "./cardPage";
import type { KeptStore } from "./kept";
import { meproReadError } from "./mepro";

type Status = string | null | undefined;
/** `got`: a lista, ou por que não deu para ler. `at` e `whole` são os de `needsRead`. */
export type HistoryRead = { of: Status; rev: number; at: number; whole: boolean; reading: boolean; got: Part<Change> | string | null; turn: number };
type Seen = Record<string, { status: string; rev: number }>;

let turns = 0;
const nothing = () => ({});
const entries = (store: KeptStore) => store.first<Record<string, HistoryRead>>("history", nothing);
const seen = (store: KeptStore) => store.first<Seen>("statuses", nothing);

/** Anota o status de cada card. Precisa ver todas as leituras, com a página aberta ou não. */
export function noteStatuses(store: KeptStore, cards: { key: string; status: Status }[]) {
  const was = seen(store);
  const changed = cards.flatMap(({ key, status }) => (status && was[key]?.status !== status ? [[key, { status, rev: was[key] ? was[key].rev + 1 : 0 }] as const] : []));
  if (changed.length) store.set<Seen>("statuses", { ...was, ...Object.fromEntries(changed) });
}

/** O histórico lido com este status; `null` se ainda não foi lido ou se o card mudou desde então. */
export function historyOf(store: KeptStore, key: string, status: Status): HistoryRead | null {
  const entry = entries(store)[key];
  return entry && entry.of === status && entry.rev === (seen(store)[key]?.rev ?? 0) ? entry : null;
}

/** A pessoa pediu para atualizar: o que está à mostra continua, mas é lido de novo. */
export function staleHistory(store: KeptStore) {
  store.set<Record<string, HistoryRead>>("history", (all) => Object.fromEntries(Object.entries(all ?? {}).map(([key, e]) => [key, { ...e, whole: false }])));
}

/** Uma leitura por vez para cada status. A resposta de outro status, ou de antes de uma recusa, é ignorada. */
export async function readHistory(store: KeptStore, key: string, status: Status, read: () => Promise<Part<Change>>, onDenied: (text: string) => void) {
  const last = historyOf(store, key, status);
  if (last?.reading) return;
  const turn = ++turns;
  const put = (next: Partial<HistoryRead>) => store.set<Record<string, HistoryRead>>("history", (all) => ({ ...all, [key]: { ...all[key], reading: false, ...next } }));
  const current = () => entries(store)[key]?.turn === turn;
  store.set("history", { ...entries(store), [key]: { of: status, rev: seen(store)[key]?.rev ?? 0, at: Date.now(), whole: false, reading: true, got: last && typeof last.got !== "string" ? last.got : null, turn } });
  try {
    const got = await read();
    if (current()) put({ got, whole: true });
  } catch (error) {
    if (!current()) return;
    const { denied, text } = meproReadError(error);
    if (denied) onDenied(text);
    else put({ got: error instanceof Error ? error.message : String(error) });
  }
}
