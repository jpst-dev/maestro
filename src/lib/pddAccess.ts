import { nextCardRead } from "./cardScope";
import { meproReadError, type MeproCard } from "./mepro";

const lostConnection = (error: unknown) =>
  /Token do ME.PRO inválido|Conecte o ME.PRO|conexão com o ME.PRO mudou|respondeu 401|\(401\)/i.test(String(error));

/** Uma conexão. Guarda só as recusas e a ordem das leituras, nunca as descrições.
 * null bloqueia a conexão inteira até uma conexão nova. */
export function pddReads(onDenied?: (key: string | null) => void) {
  let refused: ReadonlySet<string> | null = new Set();
  const roots = new Map<string, string>();
  const pending = new Map<string, symbol>();
  const listeners = new Set<() => void>();
  const publish = (next: typeof refused) => {
    refused = next;
    listeners.forEach(tell => tell());
  };
  return {
    snapshot: () => refused,
    subscribe(tell: () => void) {
      listeners.add(tell);
      return () => { listeners.delete(tell); };
    },
    refusedStories(root: string) {
      return [...roots].flatMap(([key, parent]) => parent === root && key !== root && refused?.has(key) ? [key] : []);
    },
    treeError(error: unknown) {
      if (lostConnection(error)) {
        onDenied?.(null);
        publish(null);
      }
    },
    async read<T>(key: string, get: () => Promise<T>, root = key) {
      const id = Symbol();
      pending.set(key, id);
      try {
        const value = await get();
        if (pending.get(key) === id && refused?.has(key)) {
          const next = new Set(refused);
          next.delete(key);
          roots.delete(key);
          publish(next);
        }
        return value;
      } catch (error) {
        if (pending.get(key) === id && refused && meproReadError(error).denied) {
          const lost = lostConnection(error);
          if (!lost) roots.set(key, root);
          onDenied?.(lost ? null : key);
          publish(lost ? null : new Set(refused).add(key));
        }
        throw error;
      } finally {
        if (pending.get(key) === id) pending.delete(key);
      }
    },
  };
}

export type PddReads = ReturnType<typeof pddReads>;

/** As recusas valem também para os descendentes, inclusive fora da ordem da árvore. */
export function visiblePddCards(cards: MeproCard[], refused: ReadonlySet<string>): MeproCard[] {
  if (!refused.size) return cards;
  const hidden = new Set(refused);
  let size;
  do {
    size = hidden.size;
    for (const c of cards) if (c.paiKey && hidden.has(c.paiKey)) hidden.add(c.key);
  } while (size !== hidden.size);
  return cards.filter(c => !hidden.has(c.key));
}

// A ordem da API não faz parte do documento nem da ação oferecida.
function contents(tree: MeproCard[]) {
  return JSON.stringify(tree.map(c => [c.key, c.paiKey, c.titulo, c.status, c.statusCategoria]).sort());
}

/** Só a árvore vigente pode devolver uma história à tela. Um campo omitido pelo
 * detalhe não é sinal de que o card mudou. */
export function confirmsStory(root: string, current: MeproCard | undefined, card: MeproCard) {
  if (!current || current.key !== card.key || current.paiKey !== root) return false;
  const fields = ["paiKey", "raizKey", "titulo", "status", "statusCategoria"] as const;
  return fields.every(field => card[field] == null || current[field] == null || card[field] === current[field]);
}

/** O texto do pedido não inclui, por exemplo, o status que vai para PDD.md. */
export function samePddStory(key: string, shown: MeproCard[], read: MeproCard[]) {
  const part = (c: MeproCard) => c.key === key || c.paiKey === key;
  return contents(shown.filter(part)) === contents(read.filter(part));
}

/** Última árvore confirmada por PDD, disponível também entre a resposta e a renderização.
 * Uma mudança de conteúdo ou uma recusa troca a versão. Falha passageira mantém a anterior. */
export function pddTreeReads() {
  let value: { trees: Record<string, MeproCard[]>; denied: string[] } = { trees: {}, denied: [] };
  const latest = new Map<string, number>();
  const listeners = new Set<() => void>();
  const publish = (trees: typeof value.trees, denied: string[]) => {
    value = { trees, denied };
    listeners.forEach(tell => tell());
  };
  // Só projeta campos de cards presentes. Não confirma a árvore nem cancela uma recusa em trânsito.
  function sync(lookup: (key: string, order: number) => Pick<MeproCard, "status" | "statusCategoria"> | undefined) {
    const trees = { ...value.trees };
    let changed = false;
    for (const [root, tree] of Object.entries(trees)) {
      const order = latest.get(root) ?? 0;
      tree.forEach((card, index) => {
        const seen = lookup(card.key, order);
        if (!seen?.status || (card.status === seen.status && card.statusCategoria === seen.statusCategoria)) return;
        if (trees[root] === tree) trees[root] = [...tree];
        trees[root][index] = { ...card, status: seen.status, statusCategoria: seen.statusCategoria };
        changed = true;
      });
    }
    if (changed) publish(trees, value.denied);
  }
  return {
    sync,
    snapshot: () => value,
    subscribe(tell: () => void) {
      listeners.add(tell);
      return () => { listeners.delete(tell); };
    },
    keep(keys: string[]) {
      for (const key of latest.keys()) if (!keys.includes(key)) latest.delete(key);
      publish(Object.fromEntries(Object.entries(value.trees).filter(([key]) => keys.includes(key))),
        value.denied.filter(key => keys.includes(key)));
    },
    newer(key: string, order: number) {
      return Object.entries(value.trees).some(([root, tree]) =>
        (latest.get(root) ?? 0) > order && tree.some(c => c.key === key));
    },
    confirmed(key: string, tree: MeproCard[]) {
      const current = value.trees[key];
      return current && contents(current) === contents(tree) ? current : null;
    },
    observe(card: MeproCard, order: number) {
      sync((key, at) => key === card.key && at <= order ? card : undefined);
    },
    begin(key: string, id = nextCardRead()) {
      // null é recusa. undefined é falha sem prova de perda de acesso.
      return (tree: MeproCard[] | null | undefined) => {
        if ((latest.get(key) ?? 0) > id || tree === undefined) return false;
        latest.set(key, id);
        const previous = value.trees[key];
        if (tree && previous && contents(previous) === contents(tree)) return true;
        const trees = { ...value.trees };
        const denied = value.denied.filter(k => k !== key);
        if (tree) trees[key] = [...tree];
        else { delete trees[key]; denied.push(key); }
        publish(trees, denied);
        return true;
      };
    },
  };
}
