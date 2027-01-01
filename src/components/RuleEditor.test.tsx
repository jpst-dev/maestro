import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import { RuleEditor } from "./RuleEditor";
import { blankRule } from "../lib/rulePolicy";
import { EDITION } from "../lib/edition";

it("starts from a draft without executing or selecting every project", () => {
  const html = renderToStaticMarkup(<RuleEditor initial={blankRule()} projects={[]} profiles={[]} onClose={() => {}}
    caps={{me:EDITION.mepro, gitlab:true, mepro:true, reviewProjects:[]}} onSave={async () => {}} />);
  for (const label of ["Quando", "Onde", "Ação", "Continuar", "Começa desligada"]) expect(html).toContain(label);
  expect(html).toMatch(/<label[^>]*>Nome da regra<input/);
  expect(html).toMatch(/<label[^>]*>Evento<select/);
  expect(html).not.toContain("rule-projects");
  expect(html.includes("Retorno do QA")).toBe(EDITION.mepro);
  expect(html).not.toContain("Redigir com o Claude");
});
