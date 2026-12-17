import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Session } from "../types";
import { FeedbackControls } from "./FeedbackControls";

const session: Session = { id: "1", title: "A", projectId: "p", cwd: "x", branch: "main", status: "finished" };
function show(over: Partial<Session>, mode: "auto" | "button" | "off" = "auto") {
  return renderToStaticMarkup(<FeedbackControls session={{ ...session, ...over }} mode={mode}
    feedback={{ key: "ci:1:a", kind: "ci", label: "CI falhou", message: "corrija" }} onSend={() => {}} onAction={() => {}} />);
}

it("mantém o clique disponível no limite e na pausa", () => {
  const limit = show({ automation: { count: 2, keys: [] } });
  expect(limit).toContain("Reiniciar limite");
  expect(limit).toContain("Mandar ao Claude");
  expect(show({ automation: { count: 1, keys: [], paused: true } })).toContain("Retomar");
});
it("exige conferência no terminal sem oferecer reenvio", () => {
  const html = show({ deliveryIssue: "uncertain" }, "button");
  expect(html).toContain("Abrir terminal");
  expect(html).not.toContain("Mandar ao Claude");
});
it("não oferece envio no modo desligado ou com reserva pendente", () => {
  expect(show({}, "off")).toBe("");
  expect(show({ pendingFeedback: "ci:1:a" })).not.toContain("Mandar ao Claude");
});
