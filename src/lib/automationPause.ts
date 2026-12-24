import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "./diagnostics";
import type { FeedbackMode } from "./feedback";

type State = { paused: boolean; /** Usos automáticos do Claude hoje; `null` = não deu para ler. */ used: number | null };

/** Na pausa o app deixa de enviar sozinho, mas o botão continua valendo. */
export function heldMode(mode: FeedbackMode, held: boolean): FeedbackMode {
  return held && mode === "auto" ? "button" : mode;
}

/** O estado das automações em uma frase. `resend`: pendências podem ir ao Claude assim que retomar. */
export function pulse({ on, paused, resend }: { on: number; paused: boolean | undefined; resend: boolean }): { title: string; note: string } {
  if (paused === undefined) return { title: "Conferindo a pausa…", note: "" };
  if (paused) return {
    title: "Tudo pausado",
    note: resend ? "Nada roda até você retomar. Ao retomar, as pendências atuais podem ir ao Claude." : "Nada roda até você retomar",
  };
  if (!on) return { title: "Nenhuma automação ligada", note: "" };
  return on === 1 ? { title: "1 automação ligada", note: "Funciona com o app aberto" }
    : { title: `${on} automações ligadas`, note: "Funcionam com o app aberto" };
}

/** Pausar tudo. A chave fica no Rust, que confere de novo antes de cada efeito; aqui a tela para de pedir. */
export function useAutomationPause() {
  const [state, setState] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ticket = useRef(0);
  const read = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const next = await invoke<State>("automation_state");
      if (mine !== ticket.current) return;
      setState(next);
      setError("");
    } catch {
      if (mine === ticket.current) setError("Não foi possível conferir a pausa. As automações esperam essa conferência.");
    }
  }, []);
  useEffect(() => { void read(); }, [read]);
  const set = async (paused: boolean) => {
    if (busy) return;
    const mine = ++ticket.current;
    const before = state;
    setBusy(true);
    setError("");
    // Pausar vale na hora; retomar só depois de gravado.
    if (paused) setState((s) => ({ paused: true, used: s?.used ?? null }));
    try {
      const next = await invoke<State>("automation_pause", { value: paused });
      if (mine === ticket.current) setState(next);
    } catch (reason) {
      if (mine === ticket.current) {
        setState(before);
        setError(typeof reason === "string" ? reason : "Não foi possível gravar a pausa. Tente de novo.");
      }
    } finally {
      setBusy(false);
    }
  };
  // Enquanto não souber, nada age sozinho.
  return { paused: state?.paused, held: state?.paused !== false, used: state?.used ?? null, error, busy, read, set };
}
export type AutomationPause = ReturnType<typeof useAutomationPause>;
