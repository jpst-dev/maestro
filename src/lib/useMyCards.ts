import { useCallback, useEffect, useRef, useState } from "react";
import { categoryOf, type CardNews } from "./cardBoard";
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
const byKey = <T extends { key: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.key, x]));

/**
 * Meus cards no ME.PRO, para a página de Cards e a contagem da barra lateral.
 * Lê ao conectar e a cada dez minutos, cedendo a vez aos cliques; a página e o
 * botão Atualizar leem na hora. Os pais e os comentários novos completam a
 * lista: se falharem, ela aparece sem eles. Ao abrir o app, vale a última lista
 * guardada em disco, só para mostrar.
 */
export function useMyCards(connected: boolean, account: number) {
  const [state, setState] = useState(EMPTY);
  const turn = useRef(0);
  const denied = useRef(false);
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
      const { denied: refused, text } = meproReadError(error);
      denied.current = refused;
      // Leitura de fundo adiada não é erro: a próxima resolve.
      setState((s) => ({ ...(refused ? EMPTY : s), at: s.at, loading: false, error: deferredMeproRead(error) ? s.error : text }));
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
    denied.current = false;
    if (!connected) return;
    let active = true;
    void invoke<Saved | null>("mepro_kept_cards").then((saved) => { if (active && !denied.current) setState((s) => withSaved(s, saved)); }, () => {});
    void read(true);
    const timer = window.setInterval(() => void read(true), 600_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [connected, account, read]);
  return { ...state, read, moved };
}
