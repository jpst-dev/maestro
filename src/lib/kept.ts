/** O que já foi lido fica só na memória, para a tela não esperar pela mesma leitura. Nunca autoriza uma escrita. */
import { useCallback, useSyncExternalStore } from "react";
import { invoke } from "./diagnostics";

type Next<T> = T | ((was: T) => T);

/** Onde uma página guarda o que estava aberto enquanto ela não aparece. */
export function keptStore() {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    first<T>(name: string, start: () => T): T {
      if (!values.has(name)) values.set(name, start());
      return values.get(name) as T;
    },
    set<T>(name: string, next: Next<T>) {
      values.set(name, typeof next === "function" ? (next as (was: T) => T)(values.get(name) as T) : next);
      listeners.forEach((run) => run());
    },
    subscribe(run: () => void) {
      listeners.add(run);
      return () => { listeners.delete(run); };
    },
  };
}
export type KeptStore = ReturnType<typeof keptStore>;

/** `useState` que continua valendo quando a página sai da tela e volta. */
export function useKept<T>(store: KeptStore, name: string, start: () => T): [T, (next: Next<T>) => void] {
  const read = () => store.first(name, start);
  const value = useSyncExternalStore(store.subscribe, read, read);
  return [value, useCallback((next: Next<T>) => store.set(name, next), [store, name])];
}

/** Respostas que mudam pouco: valem por `ms`. Falha e `null` não ficam. */
export function keepReads<T>(ms: number, clock: () => number = Date.now) {
  const kept = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key: string, read: () => Promise<T>): Promise<T> {
      const old = kept.get(key);
      if (old && clock() - old.at < ms) return old.value;
      const entry = { at: clock(), value: read() };
      const drop = () => { if (kept.get(key) === entry) kept.delete(key); };
      kept.set(key, entry);
      entry.value.then((v) => { if (v === null) drop(); }, drop);
      return entry.value;
    },
    clear: () => kept.clear(),
  };
}

const FRESH = 60_000;
/** Quando cada card foi mudado por aqui. */
const written = new Map<string, number>();

/** Grava no ME.PRO. O que foi lido do card antes disso deixa de valer, mesmo sem resposta: a mudança pode ter chegado. */
export async function writeCard<T>(command: string, args: { key: string; other?: string } & Record<string, unknown>, current: () => boolean = () => true): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } finally {
    if (current()) for (const key of [args.key, args.other]) if (key) written.set(key, Date.now());
  }
}

/** O card foi mudado por aqui depois que esta leitura começou. */
export const writtenSince = (key: string, at: number): boolean => at < (written.get(key) ?? 0);

/** `at`: quando a leitura começou. `whole`: veio tudo. */
export function needsRead(key: string, read: { at: number; whole: boolean } | undefined, now = Date.now()): boolean {
  return !read?.whole || now - read.at >= FRESH || writtenSince(key, read.at);
}
