import { useCallback, useEffect, useRef, useState } from "react";
import { categoryOf, type CardNews } from "./cardBoard";
import { touchesMine, type CardFeed } from "./cardFeed";
import { invoke } from "./diagnostics";
import { deferredMeproRead, meproReadError, type MeproCard } from "./mepro";

type State = {
  cards: MeproCard[];
  /** Conexão da leitura: a mudança de status só vale na mesma. */
  connection: number;
  /** PDDs, histórias e Bugs acima dos meus cards. */
  parents: Record<string, MeproCard>;
  /** O último comentário de cada card. */
  news: Record<string, CardNews>;
  /** Hora da leitura que veio do disco; ela só vale enquanto `at` é zero. */
  savedAt: number;
  at: number; loading: boolean; error: string | null;
};
export const EMPTY: State = { cards: [], connection: 0, parents: {}, news: {}, savedAt: 0, at: 0, loading: false, error: null };
type Saved = { at: number; cards: Pick<MeproCard, "key" | "titulo" | "status" | "sprint" | "paiKey">[] };
type Moves = Map<string, { status: string; category: string; at: number }>;

/** A leitura que já estava a caminho quando o status mudou traz o antigo: vale o que a pessoa acabou de fazer. */
export function withMoves(cards: MeproCard[], moves: Moves, started: number): MeproCard[] {
  return cards.map((c) => {
    const m = moves.get(c.key);
    return m && m.at >= started ? { ...c, status: m.status, statusCategoria: m.category } : c;
  });
}
/** A lista guardada em disco aparece enquanto a primeira leitura não chega. */
export function withSaved(state: State, saved: Saved | null): State {
  if (!saved || state.at) return state;
  const cards = saved.cards.map((c): MeproCard => ({ ...c, statusCategoria: categoryOf(c.status ?? ""), tipo: null, responsavelNome: null, macro: null, profundidade: null, raizKey: null }));
  return { ...state, cards, savedAt: saved.at };
}
/** Troca só o que foi lido de novo. O card que não voltou não tem comentário nem anexo; o que fechou sai. */
export function withNews(news: Record<string, CardNews>, open: string[], read: string[], list: CardNews[]): Record<string, CardNews> {
  const found = byKey(list);
  return Object.fromEntries(open.flatMap((k) => { const n = read.includes(k) ? found[k] : news[k]; return n ? [[k, n]] : []; }));
}
const byKey = <T extends { key: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.key, x]));

/** Sem o feed, a lista é relida a cada dez minutos (contando a folga do relógio). */
const WITHOUT_FEED = 570_000;

/**
 * Meus cards no ME.PRO, para a página de Cards e a contagem da barra lateral.
 * Lê ao conectar e, a cada dois minutos, só o que o feed diz que mudou, cedendo
 * a vez aos cliques; a página e o botão Atualizar leem na hora. Os pais e os
 * comentários novos completam a lista: se falharem, ela aparece sem eles. Ao
 * abrir o app, vale a última lista guardada em disco, só para mostrar.
 */
export function useMyCards(connected: boolean, account: number, feed: CardFeed) {
  const [state, setState] = useState(EMPTY);
  const latest = useRef(state);
  latest.current = state;
  /** Quando começou a última leitura da lista, dos pais (e de quais) e dos comentários de cada card. */
  const reads = useRef({ list: 0, parents: 0, above: "", news: {} as Record<string, number> });
  const turn = useRef(0);
  const denied = useRef(false);
  const moves = useRef<Moves>(new Map());
  /** Os pais e os comentários dos cards. `all`: relê também o que o feed diz que não mudou. */
  const complete = useCallback((cards: MeproCard[], all: boolean) => {
    const mine = turn.current;
    const started = Date.now();
    const current = () => mine === turn.current;
    const done = reads.current;
    const above = [...new Set(cards.flatMap((c) => c.paiKey ?? []))].sort();
    const known = latest.current.parents;
    if (above.length && (all || above.join() !== done.above || !feed.settled(done.parents, (c) => c.key in known))) {
      void invoke<MeproCard[]>("mepro_ancestors", { keys: above, polling: true }).then((list) => {
        if (!current()) return;
        done.parents = started;
        done.above = above.join();
        setState((s) => ({ ...s, parents: byKey(list) }));
      }, () => {});
    }
    // Só os abertos: com os comentários, o ME.PRO devolve vinte cards por leitura.
    const open = cards.filter((c) => c.statusCategoria !== "done").map((c) => c.key);
    const stale = open.filter((k) => all || !feed.fresh(k, done.news[k], true));
    if (stale.length) {
      void invoke<CardNews[]>("mepro_card_news", { keys: stale, polling: true }).then((list) => {
        if (!current()) return;
        for (const k of stale) done.news[k] = started;
        setState((s) => ({ ...s, news: withNews(s.news, open, stale, list) }));
      }, () => {});
    }
  }, [feed]);
  /** Lê a lista. `all`: a pessoa pediu para atualizar, e tudo é lido de novo. */
  const read = useCallback(async (polling: boolean, all = false) => {
    const mine = ++turn.current;
    const started = Date.now();
    const current = () => mine === turn.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const { connection, cards } = await invoke<{ connection: number; cards: MeproCard[] }>("mepro_my_cards", { polling });
      if (!current()) return;
      setState((s) => ({ ...s, cards: withMoves(cards, moves.current, started), connection, at: Date.now(), loading: false, error: null }));
      reads.current.list = started;
      complete(cards, all);
    } catch (error) {
      if (!current()) return;
      const { denied: refused, text } = meproReadError(error);
      denied.current = refused;
      // Leitura de fundo adiada não é erro: a próxima resolve.
      setState((s) => ({ ...(refused ? EMPTY : s), at: s.at, loading: false, error: deferredMeproRead(error) ? s.error : text }));
    }
  }, [complete]);
  /** De tempos em tempos: pergunta ao feed e só relê se algum card meu mudou. */
  const cycle = useCallback(async () => {
    const mine = turn.current;
    await feed.check();
    const { cards, loading, at } = latest.current;
    if (mine !== turn.current || loading) return;
    const touches = touchesMine(cards);
    if (touches && feed.settled(reads.current.list, touches)) {
      setState((s) => ({ ...s, at: Math.max(s.at, feed.checkedAt()), error: null }));
      complete(cards, false);
    } else if ((touches && feed.live()) || Date.now() - at > WITHOUT_FEED) void read(true);
  }, [feed, complete, read]);
  /** O ME.PRO confirmou a mudança de status. */
  const moved = useCallback((key: string, status: string, category: string) => {
    const at = Date.now();
    moves.current.set(key, { status, category, at });
    setState((s) => ({ ...s, cards: withMoves(s.cards, new Map([[key, { status, category, at }]]), 0) }));
  }, []);
  useEffect(() => {
    turn.current++;
    moves.current.clear();
    setState(EMPTY);
    reads.current = { list: 0, parents: 0, above: "", news: {} };
    denied.current = false;
    if (!connected) return;
    let active = true;
    void invoke<Saved | null>("mepro_kept_cards").then((saved) => { if (active && !denied.current) setState((s) => withSaved(s, saved)); }, () => {});
    void read(true);
    const timer = window.setInterval(() => void cycle(), 120_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [connected, account, read, cycle]);
  return { ...state, read, moved };
}
