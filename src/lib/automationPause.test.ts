import { expect, it } from "vitest";
import { canDispatch } from "./feedbackDispatch";
import { heldMode, pulse } from "./automationPause";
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
