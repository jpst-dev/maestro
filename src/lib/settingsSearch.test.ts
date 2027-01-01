import { expect, it } from "vitest";
import { editionOf } from "./edition";
import { findSettings, settingsIndex } from "./settingsSearch";

const profiles = [{ id: "review", name: "Revisar", instructions: "confidencial" }];
const projects = [{ id: "p1", name: "Loja", path: "C:/privado" }, { id: "p2", name: "Loja", path: "C:/outra" }];
const options = {
  edition: editionOf("me"), hasMeproUrl: false, jiraConnected: false, profiles, projects,
  shortcuts: [{ id: "find-terminal", title: "Buscar na saída do terminal", keys: "Ctrl+Shift+F" }],
};
const me = settingsIndex(options);

it("procura em todas as seções por palavras em qualquer ordem, sem acentos", () => {
  expect(findSettings(me, "  CAFE   geral ")).toMatchObject([{ id: "theme" }]);
  expect(findSettings(me, "jira prompt")).toMatchObject([{ section: "prompts", origin: "jira" }]);
  expect(findSettings(me, "atalhos ctrl+shift+f")).toMatchObject([{ id: "find-terminal" }]);
  expect(findSettings(me, "perfis revisar")).toMatchObject([{ id: "review" }]);
  expect(findSettings(me, "  ")).toEqual([]);
  expect(findSettings(me, "inexistente")).toEqual([]);
});

it("mantém a identidade de nomes repetidos sem incluir dados privados", () => {
  expect(findSettings(me, "loja").map(hit => hit.id)).toEqual(["p1", "p2"]);
  expect(JSON.stringify(me)).not.toMatch(/privado|confidencial|C:\//);
  const next = settingsIndex({ ...options, projects: projects.slice(1), profiles: [] });
  expect(findSettings(next, "loja")).toMatchObject([{ id: "p2" }]);
  expect(findSettings(next, "perfil revisar")).toEqual([]);
});

it("distingue o serviço e o campo, inclusive com Jira conectado", () => {
  expect(findSettings(me, "time sigla")).toMatchObject([{ service: "mepro", id: "team-tag" }]);
  expect(findSettings(me, "privacidade")).toMatchObject([{ service: "mepro" }]);
  expect(findSettings(me, "origem chave")).toMatchObject([{ service: "mepro" }]);
  const jira = settingsIndex({ ...options, jiraConnected: true });
  expect(findSettings(jira, "origem chave")).toMatchObject([{ service: "jira" }]);
  expect(findSettings(me, "codex")).toEqual([]);
});

it("respeita a edição e a configuração pessoal existente", () => {
  const personal = { ...options, edition: editionOf("personal") };
  const clean = settingsIndex(personal);
  for (const term of ["me.pro", "pdd", "sigla", "privacidade", "qa"]) expect(findSettings(clean, term)).toEqual([]);
  expect(findSettings(clean, "codex hooks")).toMatchObject([{ id: "codex-hooks" }]);
  expect(findSettings(clean, "prompts").map(hit => hit.origin)).toEqual(["jira", "issue", "link"]);
  expect(findSettings(clean, "origem chave")).toMatchObject([{ service: "jira" }]);
  const legacy = settingsIndex({ ...personal, hasMeproUrl: true });
  expect(findSettings(legacy, "pdd prompt")).toMatchObject([{ origin: "maestro" }]);
  expect(findSettings(legacy, "privacidade")).toEqual([]);
});
