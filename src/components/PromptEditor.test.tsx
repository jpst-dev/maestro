import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { emptyDraft, promptDraft, type PromptDraft } from "../lib/promptDraft";
import { PromptEditor } from "./PromptEditor";

const show = (draft: PromptDraft, notes: string[] = []) =>
  renderToStaticMarkup(<PromptEditor id="p" draft={draft} onAction={() => {}} onSubmit={() => {}} placeholder="Ex." notes={notes} attention={0} />);
const suggest = (d: PromptDraft, origin: string, profile: string, text: string) => promptDraft(d, { type: "suggest", origin, profile, suggestion: { origin, profile, text, request: "" } });
const filled = suggest(emptyDraft, "jira:LOJA-876", "investigar", "Leia a issue. Investigue.");

it("mostra a sugestão, sem restaurar nem escolha enquanto intocada", () => {
  const html = show(filled, ["Nota da abertura."]);
  expect(html).toContain("Primeiro pedido");
  expect(html).toContain("Leia a issue. Investigue.</textarea>");
  expect(html).toContain("Expandir");
  expect(html).not.toContain("Restaurar sugestão");
  expect(html).not.toContain("Manter meu texto");
});

it("embaixo do campo só fica o que muda a abertura: os atalhos vão para a dica e o contador some até perto do limite", () => {
  const html = show(filled, ["Nota da abertura."]);
  expect(html).toContain('<p class="muted small hint">Nota da abertura.</p>');
  expect(html).toMatch(/<textarea[^>]*title="@arquivo funciona como no terminal\. Ctrl\+Enter abre a sessão\."/);
  expect(html.replace(/title="[^"]*"/g, "")).not.toContain("@arquivo");
  expect(html).not.toContain("caracteres");
  // Sem nota, não sobra parágrafo vazio.
  expect(show(filled)).not.toContain('class="muted small hint"');
  expect(show(promptDraft(filled, { type: "edit", text: "x".repeat(12_001) }))).toContain("12001 caracteres");
});

it("texto editado ganha Restaurar, mesmo apagado", () => {
  expect(show(promptDraft(filled, { type: "edit", text: "Leia a issue hoje." }))).toContain("Restaurar sugestão");
  expect(show(promptDraft(filled, { type: "edit", text: "" }))).toContain("Restaurar sugestão");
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
