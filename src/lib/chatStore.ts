import { useMemo, useSyncExternalStore } from "react";
import { applyQueue, buildChat, waitingMessages, type ChatItem, type QueuedMessage, type QueueEntry, type TranscriptEntry } from "./chat";

/**
 * Histórico de cada sessão, guardado fora do React (como os terminais) e
 * alimentado por `pty://transcript` desde o começo da sessão, mesmo com a
 * aba no terminal. Assim a troca para o chat já mostra tudo.
 */
type Entry = { entries: TranscriptEntry[]; queue: QueuedMessage[]; version: number };

const store = new Map<string, Entry>();
const listeners = new Set<() => void>();

function entryOf(id: string): Entry {
  let e = store.get(id);
  if (!e) {
    e = { entries: [], queue: [], version: 0 };
    store.set(id, e);
  }
  return e;
}

/** `replay`: histórico de antes de retomar. O que ficou na fila dele se perdeu com o processo antigo. */
export function appendTranscript(id: string, entries: (TranscriptEntry | QueueEntry)[], reset: boolean, replay = false) {
  const e = entryOf(id);
  if (reset) {
    e.entries = [];
    e.queue = [];
  }
  const said: TranscriptEntry[] = [];
  for (const x of entries) {
    if (x.type !== "queue") said.push(x);
    else if (!replay) e.queue = applyQueue(e.queue, x);
  }
  e.entries = e.entries.concat(said);
  e.version++;
  listeners.forEach((l) => l());
}

export function disposeTranscript(id: string) {
  store.delete(id);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const useVersion = (id: string) => {
  const read = () => store.get(id)?.version ?? 0;
  return useSyncExternalStore(subscribe, read, read);
};

/** Itens de conversa da sessão, recalculados só quando chega algo novo. */
export function useChatItems(id: string): ChatItem[] {
  const version = useVersion(id);
  return useMemo(() => buildChat(store.get(id)?.entries ?? []), [id, version]);
}

/** Mensagens mandadas com o Claude trabalhando, que ele ainda não leu. */
export const queuedMessages = (id: string): QueuedMessage[] => waitingMessages(store.get(id)?.queue ?? []);

export function useQueued(id: string): QueuedMessage[] {
  const version = useVersion(id);
  return useMemo(() => queuedMessages(id), [id, version]);
}

/** Histórico cru da sessão (com data de cada linha), para os Detalhes. */
export function useTranscript(id: string): TranscriptEntry[] {
  const version = useVersion(id);
  return useMemo(() => store.get(id)?.entries ?? [], [id, version]);
}

/** Itens de conversa da sessão agora (para o MCP do app ler outra aba). */
export function transcriptItems(id: string): ChatItem[] {
  return buildChat(store.get(id)?.entries ?? []);
}
