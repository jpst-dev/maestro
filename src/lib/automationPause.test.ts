import { expect, it } from "vitest";
import { canDispatch } from "./feedbackDispatch";
import { heldMode, pauseSync, pulse, type PauseView } from "./automationPause";
import type { Session } from "../types";

const session: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };
const dispatch = (origin: "auto" | "manual" | "pdd", held: boolean) =>
  canDispatch({ id: "a", key: "ci:x", origin }, session, session, "ci:x", heldMode("auto", held));

it("pausar segura o envio automático e o aviso ao PDD, nunca o clique da pessoa", () => {
  expect([dispatch("auto", false), dispatch("pdd", false), dispatch("manual", false)]).toEqual([true, true, true]);
  expect([dispatch("auto", true), dispatch("pdd", true), dispatch("manual", true)]).toEqual([false, false, true]);
});

it("pausar não liga o que está desligado", () => {
  expect(heldMode("off", true)).toBe("off");
  expect(heldMode("button", true)).toBe("button");
});

it("resume o estado em uma frase", () => {
  expect(pulse({ on: 1, paused: false, resend: true })).toEqual({ title: "1 automação ligada", note: "Funciona com o app aberto" });
  expect(pulse({ on: 4, paused: false, resend: true })).toEqual({ title: "4 automações ligadas", note: "Funcionam com o app aberto" });
  expect(pulse({ on: 0, paused: false, resend: false })).toEqual({ title: "Nenhuma automação ligada", note: "" });
  expect(pulse({ on: 4, paused: true, resend: false })).toEqual({ title: "Tudo pausado", note: "Nada roda até você retomar" });
  expect(pulse({ on: 4, paused: true, resend: true }).note).toContain("pendências");
  expect(pulse({ on: 4, paused: undefined, resend: false }).title).toBe("Conferindo a pausa…");
});

function backend() {
  const calls: { cmd: string; done: (value: NonNullable<PauseView["state"]>) => void; fail: (reason: unknown) => void }[] = [];
  const shown: PauseView[] = [];
  const pause = pauseSync((cmd) => new Promise((done, fail) => { calls.push({ cmd, done, fail }); }), (view) => shown.push(view));
  return { calls, pause, view: () => shown[shown.length - 1] };
}
const tick = () => new Promise((r) => setTimeout(r));

it("a leitura feita durante a gravação não vale mais que ela", async () => {
  const { calls, pause, view } = backend();
  void pause.read();
  calls[0].done({ paused: true, used: 0 });
  await tick();
  const saving = pause.set(false);
  void pause.read();
  expect(calls.map((c) => c.cmd)).toEqual(["automation_state", "automation_pause"]);
  calls[1].done({ paused: false, used: 0 });
  await tick();
  expect(view()).toMatchObject({ state: { paused: false }, busy: false });
  // A leitura pedida no meio sai depois, já com a escolha gravada.
  expect(calls.map((c) => c.cmd)).toEqual(["automation_state", "automation_pause", "automation_state"]);
  calls[2].done({ paused: false, used: 3 });
  await saving;
  await tick();
  expect(view().state).toEqual({ paused: false, used: 3 });
});

it("uma leitura antiga não desfaz a escolha, e a falha ao gravar continua à vista", async () => {
  const { calls, pause, view } = backend();
  void pause.read();
  void pause.set(true);
  calls[0].done({ paused: false, used: 0 });
  await tick();
  expect(view().state?.paused).toBe(true);
  void pause.read();
  calls[1].fail("Sem espaço");
  await tick();
  calls[2].done({ paused: false, used: 0 });
  await tick();
  expect(view()).toEqual({ state: { paused: false, used: 0 }, error: "Sem espaço", busy: false });
});
