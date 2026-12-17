import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { emptyDraft, promptDraft, type PromptDraft } from "../lib/promptDraft";
import { PromptEditor } from "./PromptEditor";

const show = (draft: PromptDraft, notes: string[] = []) =>
  renderToStaticMarkup(<PromptEditor id="p" draft={draft} onAction={() => {}} onSubmit={() => {}} placeholder="Ex." notes={notes} attention={0} />);
const suggest = (d: PromptDraft, origin: string, profile: string, text: string) => promptDraft(d, { type: "suggest", origin, profile, suggestion: { origin, profile, text, request: "" } });
const filled = suggest(emptyDraft, "jira:LOJA-876", "investigar", "Leia a issue. Investigue.");

it("mostra a sugestão com contador, sem restaurar nem escolha enquanto intocada", () => {
  const html = show(filled, ["Nota da abertura."]);
  expect(html).toContain("Primeiro pedido");
  expect(html).toContain("Leia a issue. Investigue.</textarea>");
  expect(html).toContain("25 caracteres");
  expect(html).toContain("Expandir");
  expect(html).toContain("Nota da abertura. @arquivo funciona como no terminal.");
  expect(html).not.toContain("Restaurar sugestão");
  expect(html).not.toContain("Manter meu texto");
});

it("texto editado ganha Restaurar; apagado conta zero", () => {
  expect(show(promptDraft(filled, { type: "edit", text: "Leia a issue hoje." }))).toContain("Restaurar sugestão");
  const cleared = show(promptDraft(filled, { type: "edit", text: "" }));
  expect(cleared).toContain("0 caracteres");
  expect(cleared).toContain("Restaurar sugestão");
});

it("perfil ou origem trocados depois de editar: as duas escolhas, como alerta", () => {
  const edited = promptDraft(filled, { type: "edit", text: "Leia a issue hoje." });
  const html = show(suggest(edited, "jira:LOJA-876", "revisar", "Leia a issue. Revise."));
  expect(html).toContain('role="alert"');
  expect(html).toContain("Manter meu texto");
  expect(html).toContain("Usar nova sugestão");
  expect(html).toContain("Conferir a nova sugestão");
  // O texto da pessoa continua no campo; a nova sugestão só aparece ao conferir.
  expect(html).toContain("Leia a issue hoje.</textarea>");
  expect(html).not.toContain("Revise.");
});

it("mesma origem com sugestão atualizada: aviso sem bloquear", () => {
  const edited = promptDraft(filled, { type: "edit", text: "Leia a issue hoje." });
  const html = show(suggest(edited, "jira:LOJA-876", "investigar", "Leia a issue (Frete). Investigue."));
  expect(html).toContain('role="status"');
  expect(html).not.toContain("data-blocking");
});

it("avisa quando o pedido está perto do limite da linha de comando", () => {
  expect(show(promptDraft(filled, { type: "edit", text: "x".repeat(24_001) }))).toContain("Pedido muito longo");
  expect(show(filled)).not.toContain("Pedido muito longo");
});
