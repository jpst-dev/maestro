import type { Text } from "@codemirror/state";

/**
 * Regras do editor para operações que esperam o disco (gravar e reler).
 * O texto pode mudar enquanto a resposta não chega: nada digitado nesse
 * meio-tempo pode sumir nem ficar marcado como salvo.
 */

/** Depois de gravar `sent`: o que foi digitado durante a gravação continua pendente. */
export function afterWrite(sent: Text, current: Text): { saved: Text; dirty: boolean } {
  return { saved: sent, dirty: !current.eq(sent) };
}

/** A releitura do disco só troca o texto se nada foi editado enquanto ela esperava. */
export function canReplace(before: Text, current: Text, dirty: boolean): boolean {
  return !dirty && current.eq(before);
}

/** Enfileira operações por chave: duas gravações do mesmo arquivo nunca se cruzam. */
export function serialized() {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return next;
  };
}

/** O que a gravação precisa de um arquivo aberto no editor. */
export type WritableTab = {
  path: string;
  kind: string;
  eol: string;
  encoding: string;
  mtime: number;
  saved: Text | null;
  dirty: boolean;
  external?: boolean;
};

type Invoke = <T>(cmd: string, args: Record<string, unknown>) => Promise<T>;

/**
 * Grava um arquivo aberto. As gravações do mesmo arquivo vão em fila, e o que
 * foi digitado enquanto o disco respondia continua como alteração pendente.
 * Rejeita com "conflito" se o arquivo mudou no disco (sem `force`).
 */
export function fileWriter(invoke: Invoke) {
  const queue = serialized();
  return <T extends WritableTab>(root: string, tab: T, live: (tab: T) => { doc: Text } | null, force: boolean) =>
    queue(`${root}\u0000${tab.path}`, async () => {
      const state = live(tab);
      if (!state || tab.kind !== "text") return;
      const sent = state.doc;
      try {
        tab.mtime = await invoke<number>("fs_write_file", {
          root,
          path: tab.path,
          text: sent.toJSON().join(tab.eol),
          encoding: tab.encoding,
          expectedMtime: force ? null : tab.mtime,
        });
      } catch (e) {
        if (String(e) === "conflito") tab.external = true;
        throw e;
      }
      Object.assign(tab, afterWrite(sent, live(tab)?.doc ?? sent), { external: false });
    });
}

/** Arquivos com alteração não salva, por sessão, para avisar antes de fechar. */
export function unsavedBySession<T extends { path: string; dirty: boolean }>(
  tabs: Record<string, T[] | undefined>,
  ids: string[],
): { id: string; paths: string[] }[] {
  return ids
    .map((id) => ({ id, paths: (tabs[id] ?? []).filter((t) => t.dirty).map((t) => t.path) }))
    .filter((entry) => entry.paths.length > 0);
}

/** Texto do aviso: até três nomes de arquivo, o resto vira contagem. */
export function unsavedMessage(paths: string[], action: string): string {
  const names = paths.map((p) => p.split(/[\\/]/).pop() ?? p);
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` e mais ${names.length - 3}` : "";
  const what = names.length === 1 ? `${shown} tem alterações não salvas` : `${shown}${more} têm alterações não salvas`;
  return `${what}. ${action} descarta o que só está no editor.`;
}
