import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Session } from "../types";
import { sameModes, type FeedbackMode, type FeedbackModes } from "../lib/feedback";
import { FeedbackControls } from "./FeedbackControls";

const session: Session = { id: "1", title: "A", projectId: "p", cwd: "x", branch: "main", status: "finished" };
function show(over: Partial<Session>, modes: FeedbackModes | FeedbackMode = "auto") {
  return renderToStaticMarkup(<FeedbackControls session={{ ...session, ...over }} modes={typeof modes === "string" ? sameModes(modes) : modes}
    feedback={{ key: "ci:1:a", kind: "ci", label: "CI falhou", action: "Pedir correção do CI e push", message: "corrija" }} onSend={() => {}} onAction={() => {}} />);
}

it("mantém o clique disponível no limite e na pausa", () => {
  const limit = show({ automation: { count: 2, keys: [] } });
  expect(limit).toContain("Reiniciar limite");
  expect(limit).toContain("Pedir correção do CI e push");
  expect(show({ automation: { count: 1, keys: [], paused: true } })).toContain("Retomar");
});
it("diz o que é automático e quanto do limite já foi usado", () => {
  expect(show({})).toContain("Correção automática do PR · 0 de 2 usadas");
  expect(show({ automation: { count: 1, keys: [], paused: true } })).toContain("Correção automática pausada · 1 de 2 usadas");
  expect(show({ automation: { count: 2, keys: [] } })).toContain("Correções automáticas esgotadas · 2 de 2");
  expect(show({ automation: { count: 2, keys: [], paused: true } })).toContain("pausada · 2 de 2 usadas");
});
it("exige conferência no terminal sem oferecer reenvio", () => {
  const html = show({ deliveryIssue: "uncertain" }, "button");
  expect(html).toContain("Abrir terminal");
  expect(html).not.toContain("Pedir correção do CI e push");
});
it("não oferece envio no modo desligado ou com reserva pendente", () => {
  expect(show({}, "off")).toBe("");
  expect(show({ pendingFeedback: "ci:1:a" })).not.toContain("Pedir correção do CI e push");
});

it("não aparece enquanto não há o que clicar nem o que relatar", () => {
  for (const status of ["working", "input", "idle", "paused", "exited"] as const) expect(show({ status }, "button")).toBe("");
  // No automático fica só o controle da correção automática, sem frase de espera.
  const auto = show({ status: "working" });
  expect(auto).toContain("Correção automática do PR");
  expect(auto).not.toContain("Dá para avisar");
  const cooldown = show({ automation: { count: 1, keys: [], lastAt: Date.now() } });
  expect(cooldown).toContain("Pedir correção do CI e push");
  expect(cooldown).not.toContain("próximo aviso");
});
it("diz que é um aviso ao Claude depois de enviar e enquanto envia", () => {
  const sent = show({ automation: { count: 0, keys: ["ci:1:a"] }, feedback: { key: "ci:1:a", at: new Date(2026, 11, 17, 14, 2).getTime() } }, "button");
  expect(sent).toContain("Pedido enviado ao terminal às 14:02");
  expect(sent).toContain("Repetir pedido");
  expect(show({ pendingFeedback: "ci:1:a" }, "button")).toContain("Enviando o aviso ao terminal…");
});
it("com o Claude parado, oferece só o botão: o motivo já está logo acima", () => {
  const html = show({}, "button");
  expect(html).toContain("Pedir correção do CI e push");
  expect(html).not.toContain("CI falhou");
});
it("na pausa geral mantém o clique e diz onde retomar", () => {
  const html = renderToStaticMarkup(<FeedbackControls held session={session} modes={sameModes("auto")}
    feedback={{ key: "ci:1:a", kind: "ci", label: "CI falhou", action: "Pedir correção do CI e push", message: "corrija" }} onSend={() => {}} onAction={() => {}} />);
  expect(html).toContain("Pedir correção do CI e push");
  expect(html).toContain("Correção automática pausada em Automações");
  expect(html).not.toContain(">Pausar<");
});

it("segue o modo do assunto do pedido, sem prometer o automático dos outros", () => {
  const html = show({}, { ...sameModes("auto"), ci: "button" });
  expect(html).toContain("Pedir correção do CI e push");
  expect(html).not.toContain("Correção automática");
  expect(show({}, { ...sameModes("auto"), ci: "off" })).toBe("");
});
it("a pausa e o limite da sessão ficam à vista enquanto outro assunto corrige sozinho", () => {
  const modes = { ...sameModes("button"), comments: "auto" } as const;
  expect(show({ automation: { count: 1, keys: [], paused: true } }, modes)).toContain("Retomar");
  expect(show({ automation: { count: 2, keys: [] } }, modes)).toContain("Reiniciar limite");
  expect(show({ automation: { count: 2, keys: [], paused: true } }, "button")).not.toContain("Retomar");
});
