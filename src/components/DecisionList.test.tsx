import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { decisionQueue } from "../lib/decisionQueue";
import { DecisionList } from "./DecisionList";

const rows = decisionQueue({
  sessions: [
    { id: "A", projectId: "p", title: "Frete", status: "input", cwd: "x", branch: null, attentionAt: 10, deliveryIssue: "uncertain" },
    { id: "B", projectId: "p", title: "Cotação", status: "finished", unseen: true, cwd: "y", branch: null },
  ],
});
function render(items = rows) {
  return renderToStaticMarkup(<DecisionList rows={items} selectedId="A" projectName={() => "Loja"} onOpen={() => {}} />);
}

it("destaca a sessão e mantém o motivo secundário sem duplicar a linha", () => {
  const html = render();
  expect(html.match(/class="decision-row"/g)).toHaveLength(2);
  expect(html).toContain('aria-current="page"');
  for (const text of ["Decidir agora", "Resultados novos", "Loja", "Frete", "Ver no terminal", "Envio incerto", "Ver resultado"])
    expect(html).toContain(text);
  expect(html).not.toContain("Permitir");
  expect(html).not.toContain("Revisar");
});

it("respeita a seleção filtrada e não deixa ações de abas removidas", () => {
  expect(render(rows.slice(1))).not.toContain("Frete");
  expect(render([])).not.toContain("<button");
});

it("deixa o último fato do histórico na dica da linha, sem texto a mais na fila", () => {
  const plain = render();
  const html = renderToStaticMarkup(
    <DecisionList rows={rows} selectedId="A" projectName={() => "Loja"} onOpen={() => {}} lastFact={(id) => (id === "B" ? { text: "CI do PR #57 passou", at: 5 } : undefined)} />,
  );
  expect(plain).not.toContain("Último fato");
  expect(html).toMatch(/title="[^"]*Último fato: CI do PR #57 passou[^"]*"/);
  expect(html.match(/Último fato/g)).toHaveLength(1);
  expect(html).not.toContain("decision-fact");
  expect(html.replace(/title="[^"]*"/g, "")).not.toContain("CI do PR #57 passou");
});

it("places incoming reviews below urgent decisions without a task", () => {
  const html = renderToStaticMarkup(<DecisionList rows={rows} selectedId={null} projectName={() => "Loja"}
    onOpen={() => {}} onReview={() => {}} reviews={[{ id: "r", iid: 42, title: "Cobrança", author: "ana", projectName: "Loja" } as import("../lib/reviewInbox").ReviewItem]} />);
  expect(html).toContain("!42");
  expect(html.indexOf("Decidir agora")).toBeLessThan(html.indexOf("!42"));
  expect(html.indexOf("!42")).toBeLessThan(html.indexOf("Resultados novos"));
});
