import { useEffect, useState } from "react";
import { invoke } from "./diagnostics";
import type { FeedbackMode } from "./feedback";

/** A recusa do Rust a uma escrita automática (`automation_pause.rs`). */
export const PAUSED = "As automações estão pausadas.";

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

export type PauseView = { state?: State; error: string; busy: boolean };

/**
 * Leitura e gravação da pausa, uma de cada vez: a gravação vale mais que
 * qualquer leitura, e a que chegar no meio dela espera terminar.
 */
export function pauseSync(call: (cmd: string, args?: { value: boolean }) => Promise<State>, show: (view: PauseView) => void) {
  let view: PauseView = { error: "", busy: false };
  let ticket = 0;
  let waiting = false;
  const put = (next: Partial<PauseView>) => show(view = { ...view, ...next });
  const read = async (keepError = false): Promise<void> => {
    if (view.busy) { waiting = true; return; }
    const mine = ++ticket;
    try {
      const state = await call("automation_state");
      if (mine === ticket) put(keepError ? { state } : { state, error: "" });
    } catch {
      if (mine === ticket) put({ error: "Não foi possível conferir a pausa. As automações esperam essa conferência." });
    }
  };
  const set = async (paused: boolean) => {
    if (view.busy) return;
    ticket++;
    const before = view.state;
    // Pausar vale na hora; retomar só depois de gravado.
    put({ busy: true, error: "", ...(paused && { state: { paused: true, used: before?.used ?? null } }) });
    let failed = false;
    try {
      put({ state: await call("automation_pause", { value: paused }), busy: false });
    } catch (reason) {
      failed = true;
      put({ state: before, busy: false, error: typeof reason === "string" ? reason : "Não foi possível gravar a pausa. Tente de novo." });
    }
    if (!waiting) return;
    waiting = false;
    await read(failed);
  };
  return { read: () => read(), set };
}

/** Pausar tudo. A chave fica no Rust, que confere de novo antes de cada efeito; aqui a tela para de pedir. */
export function useAutomationPause() {
  const [{ state, error, busy }, show] = useState<PauseView>({ error: "", busy: false });
  const [{ read, set }] = useState(() => pauseSync((cmd, args) => invoke<State>(cmd, args), show));
  useEffect(() => { void read(); }, [read]);
  // Enquanto não souber, nada age sozinho.
  return { paused: state?.paused, held: state?.paused !== false, used: state?.used ?? null, error, busy, read, set };
}
export type AutomationPause = ReturnType<typeof useAutomationPause>;
