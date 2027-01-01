import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { categoryOf, type CardNews } from "./cardBoard";
import { touchesMine, type CardFeed } from "./cardFeed";
import { invoke } from "./diagnostics";
import { canWrite, forgetCards, nextCardRead, scopeOf, trustCards } from "./cardScope";
import { useKept, type KeptStore } from "./kept";
import { deferredMeproRead, meproReadError, type MeproCard } from "./mepro";

type State = {
  cards: MeproCard[];
  /** Conexão da leitura: a mudança de status só vale na mesma. */
  connection: number;
  /** PDDs, histórias e Bugs acima dos meus cards. */
  parents: Record<string, MeproCard>;
  /** Hora da leitura que veio do disco; ela só vale enquanto `at` é zero. */
  savedAt: number;
  at: number; loading: boolean; error: string | null;
};
export const EMPTY: State = { cards: [], connection: 0, parents: {}, savedAt: 0, at: 0, loading: false, error: null };
type Saved = { at: number; cards: Pick<MeproCard, "key" | "titulo" | "status" | "sprint" | "paiKey">[] };
type Move = { status: string; category: string; at: number };
type Moves = Map<string, Move>;
const emptyMoves = (): Moves => new Map();

/** Só compartilha status e categoria. A presença do card e os outros campos pertencem à fonte. */
export function latestStatuses(cards: Record<string, MeproCard>, moves: Moves) {
  let next = cards;
  for (const card of Object.values(cards)) {
    const m = moves.get(card.key);
    if (!m || (card.status === m.status && card.statusCategoria === m.category)) continue;
    if (next === cards) next = { ...cards };
    next[card.key] = { ...card, status: m.status, statusCategoria: m.category };
  }
  return next;
}

/** A leitura que já estava a caminho quando o status mudou traz o antigo: vale o que a pessoa acabou de fazer. */
export function withMoves(cards: MeproCard[], moves: Moves, started: number): MeproCard[] {
  return cards.map((c) => {
    const m = moves.get(c.key);
    return m && m.at >= started && (c.status !== m.status || c.statusCategoria !== m.category) ? { ...c, status: m.status, statusCategoria: m.category } : c;
  });
}
/**
 * O card aberto foi lido sozinho e diz em que status está. `read`: quando começou a última leitura da lista.
 * `null`: a lista é mais nova, ou o status já foi visto depois.
 */
export function seenStatus(moves: Moves, card: MeproCard, at: number, read: number): Move | null {
  if (!card.status || at < read || at < (moves.get(card.key)?.at ?? 0)) return null;
  return { status: card.status, category: card.statusCategoria ?? categoryOf(card.status), at };
}
/** A lista guardada em disco aparece enquanto a primeira leitura não chega. */
export function withSaved(state: State, saved: Saved | null): State {
  if (!saved || state.at) return state;
  const cards = saved.cards.map((c): MeproCard => ({ ...c, statusCategoria: categoryOf(c.status ?? ""), tipo: null, responsavelNome: null, macro: null, profundidade: null, raizKey: null }));
  return { ...state, cards, savedAt: saved.at };
}
/** Troca só o que foi lido de novo. Uma chave omitida não confirma o comentário anterior. */
export function withNews(news: Record<string, CardNews>, open: string[], read: string[], list: CardNews[]): Record<string, CardNews> {
  const found = byKey(list);
  return Object.fromEntries(open.flatMap((k) => { const n = read.includes(k) ? found[k] : news[k]; return n ? [[k, n]] : []; }));
}
const byKey = <T extends { key: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.key, x]));

/** Sem o feed, a lista é relida a cada dez minutos (contando a folga do relógio). */
const WITHOUT_FEED = 570_000;
const noNews = () => ({});
const newReads = () => ({ list: 0, parents: 0, above: "", news: {} as Record<string, number>, checked: {} as Record<string, number> });

/**
 * Meus cards no ME.PRO, para a página de Cards e a contagem da barra lateral.
 * Lê ao conectar e, a cada dois minutos, só o que o feed diz que mudou, cedendo
 * a vez aos cliques; a página e o botão Atualizar leem na hora. Os pais e os
 * comentários novos completam a lista: se falharem, ela aparece sem eles. Ao
 * abrir o app, vale a última lista guardada em disco, só para mostrar.
 * `sameConnection`: confere de quem é cada resposta antes de usá-la.
 */
export function useMyCards(connected: boolean, store: KeptStore, feed: CardFeed, sameConnection: (connection?: number) => boolean) {
  const [state, setState] = useState(EMPTY);
  const [news, setNews] = useKept<Record<string, CardNews>>(store, "news", noNews);
  const latest = useRef(state);
  /** Quando começou a última leitura da lista, dos pais (e de quais) e dos comentários de cada card. */
  const reads = useRef(newReads());
  const turn = useRef(0);
  const denied = useRef(false);
  const [moves, setMoves] = useKept(store, "moves", emptyMoves);
  /** Cada resposta confirmada marca a ordem mesmo quando o status é igual (inclusive A → B → A). */
  const observe = useCallback((cards: MeproCard[], order: number, epoch: number) => {
    const before = store.first("moves", emptyMoves);
    let next = before;
    for (const card of cards) {
      if (!canWrite(store, card.key, epoch)) continue;
      const move = seenStatus(before, card, order, 0);
      if (!move) continue;
      if (next === before) next = new Map(before);
      next.set(card.key, move);
    }
    if (next !== before) setMoves(next);
    return next !== before;
  }, [store, setMoves]);
  const settle = useCallback((cards: MeproCard[], started: number) =>
    withMoves(cards, store.first("moves", emptyMoves), started), [store]);
  /** Os pais e os comentários dos cards. `all`: relê também o que o feed diz que não mudou. */
  const complete = useCallback((cards: MeproCard[], all: boolean) => {
    const mine = turn.current;
    const started = Date.now(), turnOrder = nextCardRead();
    const epoch = scopeOf(store).epoch;
    const current = () => mine === turn.current && sameConnection() && scopeOf(store).epoch === epoch;
    const done = reads.current;
    const above = [...new Set(cards.flatMap((c) => c.paiKey ?? []))].sort();
    const known = latest.current.parents;
    if (above.length && (all || above.join() !== done.above || !feed.settled(done.parents, (c) => c.key in known))) {
      void invoke<MeproCard[]>("mepro_ancestors", { keys: above, polling: true }).then((list) => {
        if (!current()) return;
        done.parents = started;
        done.above = above.join();
        // Os ancestrais só situam o card. Não confirmam o status de uma história nas listas.
        const parents = byKey(settle(list, turnOrder));
        setState((s) => ({ ...s, parents }));
      }, (error) => {
        if (!current() || !meproReadError(error).denied) return;
        done.above = "";
        setState((s) => ({ ...s, parents: {} }));
      });
    }
    // Só os abertos: com os comentários, o ME.PRO devolve vinte cards por leitura.
    const open = cards.filter((c) => c.statusCategoria !== "done").map((c) => c.key);
    const stale = open.filter((k) => all || !feed.fresh(k, done.news[k], true));
    if (stale.length) {
      const order = nextCardRead();
      const accept = (list: CardNews[], refused = false) => {
        if (!current()) return;
        const keys = stale.filter((k) => canWrite(store, k) && order > (done.checked[k] ?? 0));
        for (const k of keys) {
          done.checked[k] = order;
          if (!refused) done.news[k] = started;
        }
        if (keys.length) setNews((previous) => withNews(previous, open, keys, list));
      };
      void invoke<CardNews[]>("mepro_card_news", { keys: stale, polling: true }).then((list) => accept(list), (error) => {
        if (meproReadError(error).denied) accept([], true);
      });
    }
  }, [feed, store, setNews, sameConnection, settle]);
  /** Lê a lista. `all`: a pessoa pediu para atualizar, e tudo é lido de novo. */
  const read = useCallback(async (polling: boolean, all = false) => {
    if (!connected || !sameConnection()) return;
    const mine = ++turn.current, began = scopeOf(store).epoch;
    const started = Date.now(), turnOrder = nextCardRead();
    const current = () => mine === turn.current && sameConnection();
    setState((s) => ({ ...s, loading: true }));
    try {
      const { connection, cards } = await invoke<{ connection: number; cards: MeproCard[] }>("mepro_my_cards", { polling });
      if (!current()) return;
      if (!sameConnection(connection)) {
        if (current()) setState((s) => ({ ...s, loading: false }));
        return;
      }
      denied.current = false;
      trustCards(store, { list: "mine" }, began);
      observe(cards, turnOrder, began);
      const currentCards = settle(cards, turnOrder);
      setState((s) => ({ ...s, cards: currentCards, connection, at: Date.now(), loading: false, error: null }));
      reads.current.list = started;
      complete(currentCards, all);
    } catch (error) {
      if (!current()) return;
      const { denied: refused, text } = meproReadError(error);
      if (refused) {
        denied.current = true;
        forgetCards(store, { list: "mine" });
        reads.current = newReads();
      }
      // Leitura de fundo adiada não é erro: a próxima resolve.
      setState((s) => ({ ...(refused ? EMPTY : s), at: s.at, loading: false, error: deferredMeproRead(error) ? s.error : text }));
    }
  }, [complete, connected, store, sameConnection, observe, settle]);
  /** De tempos em tempos: pergunta ao feed e só relê se algum card meu mudou. */
  const cycle = useCallback(async () => {
    const mine = turn.current;
    await feed.check();
    const { cards, loading, at } = latest.current;
    if (mine !== turn.current || loading || !sameConnection()) return;
    const touches = touchesMine(cards);
    if (touches && feed.settled(reads.current.list, touches)) {
      setState((s) => ({ ...s, at: Math.max(s.at, feed.checkedAt()), error: null }));
      complete(cards, false);
    } else if ((touches && feed.live()) || Date.now() - at > WITHOUT_FEED) void read(true);
  }, [feed, complete, read, sameConnection]);
  /** O ME.PRO confirmou a mudança de status. */
  const moved = useCallback((key: string, status: string, category: string) => {
    const at = nextCardRead();
    setMoves(prev => new Map(prev).set(key, { status, category, at }));
  }, [setMoves]);
  useEffect(() => {
    turn.current++;
    setState(EMPTY);
    reads.current = newReads();
    denied.current = false;
    if (!connected) return;
    let active = true;
    void invoke<Saved | null>("mepro_kept_cards").then((saved) => { if (active && sameConnection() && !denied.current) setState((s) => withSaved(s, saved)); }, () => {});
    void read(true);
    const timer = window.setInterval(() => void cycle(), 120_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [connected, store, read, cycle, sameConnection]);
  // A ausência no lote só importa se ele for posterior à página que trouxe a fala.
  const newsAfter = (key: string, page: number) => (reads.current.checked[key] ?? 0) > page
    ? store.first<Record<string, CardNews>>("news", noNews)[key] ?? null : undefined;
  const cards = useMemo(() => withMoves(state.cards, moves, 0), [state.cards, moves]);
  const parents = useMemo(() => latestStatuses(state.parents, moves), [state.parents, moves]);
  latest.current = { ...state, cards, parents };
  return { ...state, cards, parents, news, newsAfter, read, moved, moves, observe, settle };
}
