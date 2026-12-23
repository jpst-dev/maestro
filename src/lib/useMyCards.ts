import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "./diagnostics";
import { deferredMeproRead, meproReadError, type MeproCard } from "./mepro";

type State = { cards: MeproCard[]; at: number; loading: boolean; error: string | null };
const EMPTY: State = { cards: [], at: 0, loading: false, error: null };

/**
 * Meus cards em aberto no ME.PRO, para a página de Cards e a contagem da barra
 * lateral. Lê ao conectar e a cada dez minutos, cedendo a vez aos cliques; a
 * página e o botão Atualizar leem na hora.
 */
export function useMyCards(connected: boolean, account: number) {
  const [state, setState] = useState(EMPTY);
  const turn = useRef(0);
  const read = useCallback(async (polling: boolean) => {
    const mine = ++turn.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const cards = await invoke<MeproCard[]>("mepro_my_cards", { polling });
      if (mine === turn.current) setState({ cards, at: Date.now(), loading: false, error: null });
    } catch (error) {
      if (mine !== turn.current) return;
      const { denied, text } = meproReadError(error);
      // Leitura de fundo adiada não é erro: a próxima resolve.
      setState((s) => ({ ...s, cards: denied ? [] : s.cards, loading: false, error: deferredMeproRead(error) ? s.error : text }));
    }
  }, []);
  useEffect(() => {
    turn.current++;
    setState(EMPTY);
    if (!connected) return;
    void read(true);
    const timer = window.setInterval(() => void read(true), 600_000);
    return () => window.clearInterval(timer);
  }, [connected, account, read]);
  return { ...state, read };
}
