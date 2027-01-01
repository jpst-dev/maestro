/**
 * O feed de mudanças do ME.PRO: uma chamada por ciclo diz quais cards mudaram, e cada tela
 * relê só os dela. Fica na memória e só desta conexão. Sem o feed (ainda sem cursor, adiado ou
 * recusado) nada é dado como atual, e vale a leitura de sempre. Nunca autoriza uma escrita.
 */
import { invoke } from "./diagnostics";
import { deferredMeproRead, type MeproCard } from "./mepro";

/** `fields`: o próprio card mudou, e não só os comentários, os anexos ou os vínculos. */
export type CardChange = { key: string; fields: boolean; parent: string | null; owner: string | null };
/** `mepro_changes`. `done`: chegou ao fim; senão, continua do cursor. */
export type Changes = { connection: number; cursor: string | null; done: boolean; items: CardChange[] };

/** As telas conferem quase juntas: dentro do mesmo ciclo vale a mesma resposta. */
const SAME_CYCLE = 100_000;
const LIVE = 5 * 60_000;
/** Mesmo sem aviso, tudo é relido depois disto. */
const WHOLE = 30 * 60_000;

export function cardFeed(
  read: (cursor: string | null, skip: boolean) => Promise<Changes | null> = (cursor, skip) => invoke<Changes>("mepro_changes", { cursor, skip, polling: true }),
  clock: () => number = Date.now,
) {
  let cursor: string | null = null;
  let connection = 0;
  const listeners = new Set<() => void>();
  /** O cursor já está no fim do feed. */
  let ready = false;
  let ok = false;
  /** Só o que foi lido depois disto tem as mudanças acompanhadas. */
  let covered = 0;
  /** Quando começou a última conferência que chegou ao fim. */
  let at = 0;
  let tried = 0;
  let offUntil = 0;
  let starting = false;
  let running: Promise<void> | null = null;
  let log: (CardChange & { at: number })[] = [];

  const next = async (skip: boolean) => {
    const started = (tried = clock());
    try {
      const found = await read(cursor, skip);
      const now = clock();
      // A geração do Rust só cresce. Até uma página incompleta pode provar a troca.
      if (!found || found.connection < connection) { ok = false; return; }
      if (found.connection > connection) {
        connection = found.connection;
        covered = now;
        log = [];
        ok = false;
        listeners.forEach(tell => tell());
      }
      cursor = found.cursor;
      if (skip) {
        if (!found.done) return;
        ready = true;
        covered = now;
        log = [];
      } else {
        log = [...log.filter((c) => now - c.at < WHOLE), ...found.items.map((c) => ({ ...c, at: now }))];
      }
      ok = found.done;
      if (found.done) at = started;
    } catch (error) {
      ok = false;
      if (deferredMeproRead(error)) return;
      // O cursor pode não valer mais: começa de novo depois, sem insistir.
      cursor = null;
      ready = false;
      offUntil = clock() + WHOLE;
    }
  };
  const live = () => ok && clock() - at < LIVE;
  const settled = (readAt: number, match: (change: CardChange) => boolean, any = false) =>
    live() && readAt >= covered && clock() - readAt < WHOLE && !log.some((c) => c.at > readAt && (any || c.fields) && match(c));

  return {
    /** Pergunta o que mudou. Achar o começo leva algumas páginas: ninguém espera por isso. */
    async check(): Promise<void> {
      const now = clock();
      if (running) return running;
      if (starting || now < offUntil || now - tried < SAME_CYCLE) return;
      if (!ready || now - at >= WHOLE) {
        ok = false;
        starting = true;
        void next(true).finally(() => { starting = false; });
        return;
      }
      running = next(false).finally(() => { running = null; });
      return running;
    },
    /** A última conferência deu certo e é recente. */
    live,
    /** Conexão que respondeu à última conferência. 0: ainda não se sabe. */
    connection: () => connection,
    subscribe(tell: () => void) {
      listeners.add(tell);
      return () => { listeners.delete(tell); };
    },
    /** Quando a última conferência que deu certo começou. */
    checkedAt: () => at,
    /** Nenhum card que interessa mudou desde a leitura iniciada em `readAt`. `any`: conta também comentário, anexo e vínculo. */
    settled,
    fresh: (key: string, readAt: number | undefined, any = false) => readAt !== undefined && settled(readAt, (c) => c.key === key, any),
  };
}
export type CardFeed = ReturnType<typeof cardFeed>;

/** Os cards pedidos: os `read` com o que acabou de chegar, os outros como estavam. O que o ME.PRO não devolveu sai. */
export function keptAnd(prev: Record<string, MeproCard>, wanted: string[], read: string[], found: Record<string, MeproCard>): Record<string, MeproCard> {
  const next = Object.fromEntries(wanted.flatMap((k) => { const c = read.includes(k) ? found[k] : prev[k]; return c ? [[k, c]] : []; }));
  const same = !read.length && Object.keys(prev).length === Object.keys(next).length;
  return same ? prev : next;
}

/** O PDD, um card da árvore dele ou um que acabou de entrar nela. */
export function touchesTree(root: string, tree: { key: string }[]) {
  const inside = new Set([root, ...tree.map((c) => c.key)]);
  return (c: CardChange) => inside.has(c.key) || (!!c.parent && inside.has(c.parent));
}

/** Um card da minha lista, ou um que passou a ser meu. */
export function touchesMine(cards: MeproCard[]) {
  const mine = new Set(cards.map((c) => c.key));
  const me = cards.find((c) => c.responsavelNome)?.responsavelNome;
  // Sem saber o meu nome, um card novo passaria sem ser visto.
  return me ? (c: CardChange) => mine.has(c.key) || c.owner === me : null;
}
