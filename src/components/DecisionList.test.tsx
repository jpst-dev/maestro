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

it("mostra o último fato do histórico sem mexer na ordem da fila", () => {
  const plain = render();
  const html = renderToStaticMarkup(
    <DecisionList rows={rows} selectedId="A" projectName={() => "Loja"} onOpen={() => {}} lastFact={(id) => (id === "B" ? { text: "CI do PR #57 passou", at: 5 } : undefined)} />,
  );
  expect(plain).not.toContain("Último fato");
  expect(html.match(/Último fato/g)).toHaveLength(1);
  expect(html).toContain("CI do PR #57 passou");
  expect(html.indexOf("Frete")).toBeLessThan(html.indexOf("Cotação"));
  expect(html.indexOf("Cotação")).toBeLessThan(html.indexOf("CI do PR #57 passou"));
});
