import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import type { BuildState, ChangeState } from "./board";
import { meproKey, type MeproCard } from "./mepro";
import { clearHistory, collect, emptyHistory, markRead, prune, type History } from "./sessionHistory";
import { loadHistory, saveHistory } from "./storage";

type Input = {
  /** Abas da última vez já carregadas: antes disso a lista vazia pareceria "tudo fechado". */
  ready: boolean;
  sessions: Session[];
  mrs: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  /** Cards lidos no ME.PRO nesta execução. */
  cards: Record<string, MeproCard>;
  /** HEAD local de cada sessão, quando a comparação entre sessões leu. */
  heads?: ReadonlyMap<string, string>;
  /** Sessão com o Claude na tela. Só conta como visita com a janela em foco. */
  visible: string | null;
};

/**
 * Coleta o histórico a partir do que o app já leu (nenhuma consulta nova) e
 * grava num arquivo próprio. Só lê o estado das sessões: uma falha aqui não
 * desfaz nem confirma nada do envio ao terminal.
 */
export function useSessionHistory(input: Input) {
  const [history, setHistory] = useState(emptyHistory);
  const [disk, setDisk] = useState<"loading" | "ok" | "failed">("loading");
  const current = useRef(history);
  const latest = useRef(input);
  latest.current = input;
  // Com o arquivo ilegível, nada é gravado por cima nesta execução.
  const writable = useRef(false);
  const known = useRef<Set<string> | null>(null);
  const timer = useRef<number | undefined>(undefined);

  // Gravação que falhou é tentada de novo na próxima passada, mesmo sem fato novo.
  const dirty = useRef(false);
  const save = useCallback(() => {
    if (!writable.current) return;
    dirty.current = false;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => saveHistory(current.current).then(() => setDisk("ok"), () => {
      dirty.current = true;
      setDisk("failed");
    }), 1000);
  }, []);
  const publish = useCallback((next: History) => {
    current.current = next;
    setHistory(next);
    save();
  }, [save]);

  const pass = useCallback(() => {
    const { sessions, mrs, builds, cards, heads, visible } = latest.current;
    const watching = visible && document.hasFocus() ? visible : undefined;
    const open = sessions.filter((s) => !s.opening);
    known.current ??= new Set(open.map((s) => s.id));
    const now = Date.now();
    const inputs = open.map((session) => ({
      session, change: mrs[session.id], build: builds[session.id], cardRead: !!cards[meproKey(session) ?? ""], head: heads?.get(session.id),
    }));
    // A retenção só é conferida quando algo mudou: a passada comum não percorre os fatos.
    const next = collect(current.current, inputs, now, known.current, watching);
    if (next !== current.current) publish(prune(next, now));
    else if (dirty.current) save();
  }, [publish, save]);

  useEffect(() => {
    loadHistory().then((saved) => {
      writable.current = true;
      current.current = prune(saved, Date.now());
      setHistory(current.current);
      setDisk("ok");
    }, () => setDisk("failed"));
  }, []);

  const { ready, sessions, mrs, builds, cards, heads, visible } = input;
  const collecting = ready && disk !== "loading";
  useEffect(() => {
    if (collecting) pass();
  }, [collecting, sessions, mrs, builds, cards, heads, visible, pass]);
  // Voltar para a janela com a aba na tela também é visita.
  useEffect(() => {
    if (!collecting) return;
    window.addEventListener("focus", pass);
    return () => window.removeEventListener("focus", pass);
  }, [collecting, pass]);

  const clear = useCallback(() => {
    // As abas abertas voltam a ter só a base, sem "Sessão aberta" de novo.
    known.current = new Set(latest.current.sessions.filter((s) => !s.opening).map((s) => s.id));
    publish(clearHistory(current.current));
    pass();
  }, [publish, pass]);

  /** "Marcar como visto": só a marca de leitura muda. */
  const mark = useCallback((id: string, through: number) => {
    const next = markRead(current.current, id, through);
    if (next !== current.current) publish(next);
  }, [publish]);

  return { history, unsaved: disk === "failed", clear, mark };
}
