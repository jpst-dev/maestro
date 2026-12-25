import { useCallback, useEffect, useRef, useState } from "react";
import type { CardNews } from "./cardBoard";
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
  at: number; loading: boolean; error: string | null;
};
const EMPTY: State = { cards: [], connection: 0, parents: {}, news: {}, at: 0, loading: false, error: null };
type Moves = Map<string, { status: string; category: string; at: number }>;

/** A leitura que já estava a caminho quando o status mudou traz o antigo: vale o que a pessoa acabou de fazer. */
export function withMoves(cards: MeproCard[], moves: Moves, started: number): MeproCard[] {
  return cards.map((c) => {
    const m = moves.get(c.key);
    return m && m.at >= started ? { ...c, status: m.status, statusCategoria: m.category } : c;
  });
}
const byKey = <T extends { key: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.key, x]));

/**
 * Meus cards no ME.PRO, para a página de Cards e a contagem da barra lateral.
 * Lê ao conectar e a cada dez minutos, cedendo a vez aos cliques; a página e o
 * botão Atualizar leem na hora. Os pais e os comentários novos completam a
 * lista: se falharem, ela aparece sem eles.
 */
export function useMyCards(connected: boolean, account: number) {
  const [state, setState] = useState(EMPTY);
  const turn = useRef(0);
  const moves = useRef<Moves>(new Map());
  const read = useCallback(async (polling: boolean) => {
    const mine = ++turn.current;
    const started = Date.now();
    const current = () => mine === turn.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const { connection, cards } = await invoke<{ connection: number; cards: MeproCard[] }>("mepro_my_cards", { polling });
      if (!current()) return;
      setState((s) => ({ ...s, cards: withMoves(cards, moves.current, started), connection, at: Date.now(), loading: false, error: null }));
      const above = [...new Set(cards.flatMap((c) => c.paiKey ?? []))].sort();
      if (above.length) void invoke<MeproCard[]>("mepro_ancestors", { keys: above, polling: true }).then((list) => { if (current()) setState((s) => ({ ...s, parents: byKey(list) })); }, () => {});
      // Só os abertos: com os comentários, o ME.PRO devolve vinte cards por leitura.
      const open = cards.filter((c) => c.statusCategoria !== "done").map((c) => c.key);
      if (open.length) void invoke<CardNews[]>("mepro_card_news", { keys: open, polling: true }).then((list) => { if (current()) setState((s) => ({ ...s, news: byKey(list) })); }, () => {});
    } catch (error) {
      if (!current()) return;
      const { denied, text } = meproReadError(error);
      // Leitura de fundo adiada não é erro: a próxima resolve.
      setState((s) => ({ ...(denied ? EMPTY : s), at: s.at, loading: false, error: deferredMeproRead(error) ? s.error : text }));
    }
  }, []);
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
    if (!connected) return;
    void read(true);
    const timer = window.setInterval(() => void read(true), 600_000);
    return () => window.clearInterval(timer);
  }, [connected, account, read]);
  return { ...state, read, moved };
}
