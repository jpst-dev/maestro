import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { CommitExample, WorktreeExample } from "./SettingsExamples";

const path = (template: string) => renderToStaticMarkup(<WorktreeExample template={template} mepro />);

it("ilustra o padrão da plataforma e substitui todas as ocorrências sem alterar outros trechos", () => {
  expect(path("  ")).toEqual(path(DEFAULT_WORKTREE_TEMPLATE));
  expect(path(" C:\\wt\\{repo}\\{tarefa}\\{repo}\\{tarefa}\\{outro} ")).toContain("C:\\wt\\meweb\\PI-6034\\meweb\\PI-6034\\{outro}");
  expect(renderToStaticMarkup(<WorktreeExample template="{repo}/{tarefa}" mepro={false} />)).toContain("loja-web/LOJA-142");
});

it("usa a sigla do commit uma vez e não inventa um prefixo quando vazia", () => {
  const commit = (tag: string) => renderToStaticMarkup(<CommitExample tag={tag} />);
  expect(commit(" [APIA] ")).toContain("[APIA] ME.PRO PI-6034 - Tempo 02h00 - Ajustar FRS por nível");
  expect(commit(" ")).toContain(">ME.PRO PI-6034 - Tempo 02h00");
  expect(commit(" ")).not.toContain("[");
});
