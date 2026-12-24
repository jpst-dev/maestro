import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { MeproCard } from "../lib/mepro";
import type { Suggestion } from "../lib/newTask";
import { FoundBox, ModelChoice, StoryChoice, SuggestionList } from "./NewTaskParts";

const none = () => {};
const card = (key: string, titulo: string, statusCategoria = "todo"): MeproCard => ({ key, titulo, tipo: "História", status: "To Do", statusCategoria, responsavelNome: null, paiKey: "PI-1", macro: "PI", profundidade: "tarefa", raizKey: null });
const checks = (html: string) => [...html.matchAll(/<input type="checkbox"([^>]*)>/g)].map((m) => m[1].includes("checked"));

it("o que foi encontrado: número, título, tipo e status, e o começo do texto", () => {
  const html = renderToStaticMarkup(<FoundBox code="PF-1" title="Frete em dobro" note="Bug · To Do" text={"Passos\npara repetir"} />);
  for (const part of ["PF-1", "Frete em dobro", "Bug · To Do", "Passos"]) expect(html).toContain(part);
  // Título cortado continua legível na dica.
  expect(html).toContain('title="Frete em dobro"');
  expect(renderToStaticMarkup(<FoundBox title="Link" text="  " />)).not.toContain("found-text");
});

it("histórias do PDD: todas marcadas, menos as que a pessoa tirou; as concluídas só entram na conta", () => {
  const html = renderToStaticMarkup(<StoryChoice stories={[card("PI-2", "Exportar"), card("PI-3", "Filtros"), card("PI-4", "Tela", "done")]} off={new Set(["PI-3"])} onToggle={none} />);
  expect(checks(html)).toEqual([true, false]);
  expect(html).toContain("1 história já concluída");
  expect(html).not.toContain("PI-4");
});

it("a última história marcada não sai: o maestro precisa de uma para começar", () => {
  const show = (off: string[]) => renderToStaticMarkup(<StoryChoice stories={[card("PI-2", "Exportar"), card("PI-3", "Filtros")]} off={new Set(off)} onToggle={none} />);
  expect(show([])).not.toContain("disabled");
  expect(show(["PI-3"]).match(/disabled=""/g)).toHaveLength(1);
});

const list: Suggestion[] = [
  { kind: "card", value: "PF-1", title: "Frete em dobro", note: "To Do" },
  { kind: "branch", value: "feature/frete", title: "feature/frete", note: "" },
];
it("sugestões: a escolhida pelas setas é a anunciada, e nenhuma vem escolhida", () => {
  const html = renderToStaticMarkup(<SuggestionList items={list} at={1} heading="Cards e branches" icon={() => null} onHover={none} onPick={none} />);
  expect(html).toContain('role="listbox"');
  expect([...html.matchAll(/aria-selected="(\w+)"/g)].map((m) => m[1])).toEqual(["false", "true"]);
  // A branch não repete o nome.
  expect(html.match(/>feature\/frete</g)).toHaveLength(1);
  expect(renderToStaticMarkup(<SuggestionList items={list} at={-1} heading="x" icon={() => null} onHover={none} onPick={none} />)).not.toContain('aria-selected="true"');
});

it("modelo e esforço: o padrão diz qual é, e a escolha aparece marcada", () => {
  const html = renderToStaticMarkup(<ModelChoice model="" effort="high" modelDefault="Padrão (Opus)" effortDefault="Padrão" onModel={none} onEffort={none} />);
  expect(html).toMatch(/aria-checked="true"[^>]*>(?:(?!<\/button>).)*Padrão \(Opus\)/);
  expect(html).toMatch(/aria-checked="true"[^>]*>Alto</);
});
