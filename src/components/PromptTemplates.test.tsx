import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { defaultTemplate } from "../lib/source";
import { ABSENT, openTemplate, refreshTemplate, type TemplateEdit, type TemplateStates } from "../lib/promptTemplates";
import { PromptTemplates } from "./PromptTemplates";

const absent = { text: null, version: ABSENT, error: null };
const states: TemplateStates = { card: absent, jira: { text: "Meu jira {chave}", version: "v1", error: null }, issue: absent, link: absent };
const show = (edit: TemplateEdit, s = states, mepro = true) => renderToStaticMarkup(<PromptTemplates guard={{ current: null }} mepro={mepro} initial={{ states: s, edit }} />);

it("lista as origens com o indicador de personalização e mostra o modelo salvo", () => {
  const html = show(openTemplate("jira", states.jira!));
  // Padrão é o caso comum e não leva etiqueta.
  expect(html).toContain("Card do ME.PRO</button>");
  expect(html).not.toContain(">Padrão</span>");
  expect(html).toContain("Issue do Jira<span class=\"tag\">Personalizado</span>");
  expect(html).toContain("Meu jira {chave}</textarea>");
  expect(html).toContain("Prévia com dados fictícios");
  expect(html).toContain("Meu jira LOJA-876");
  // Variáveis da origem para inserir no cursor; as de outras origens não aparecem.
  expect(html).toContain("{chave}</button>");
  expect(html).toContain("{titulo}</button>");
  expect(html).not.toContain("{url}</button>");
  // Sem alteração: Salvar desabilitado, Restaurar disponível, sem aviso de não salvo.
  expect(html).toMatch(/<button type="button" class="btn btn-accent" disabled="">Salvar<\/button>/);
  expect(html).not.toContain("Não salvo");
  expect(html).not.toContain("Descartar alterações");
});

it("origem sem arquivo abre com o padrão do app e sem o que restaurar", () => {
  const html = show(openTemplate("link", absent));
  expect(html).toContain(`${defaultTemplate("link").trim()}\n</textarea>`);
  expect(html).toMatch(/disabled="">Restaurar padrão<\/button>/);
  expect(html).toContain("{url}</button>");
});

it("rascunho alterado libera Salvar e avisa variável desconhecida", () => {
  const html = show({ ...openTemplate("jira", states.jira!), draft: "Leia {chave} em {url}" });
  expect(html).toContain("Não salvo");
  expect(html).toMatch(/<button type="button" class="btn btn-accent">Salvar<\/button>/);
  expect(html).toContain("Variável desconhecida nesta origem: {url}.");
  // A prévia mantém a variável desconhecida como texto.
  expect(html).toContain("Leia LOJA-876 em {url}");
});

it("modelo vazio não pode ser salvo e aponta a restauração", () => {
  const html = show({ ...openTemplate("jira", states.jira!), draft: "  " });
  expect(html).toContain("Um modelo vazio não pode ser salvo");
  expect(html).toMatch(/<button type="button" class="btn btn-accent" disabled="">Salvar<\/button>/);
});

it("conflito externo: rascunho na tela, recarregar e salvar por cima; Salvar comum bloqueado", () => {
  const edit = refreshTemplate({ ...openTemplate("jira", states.jira!), draft: "Meu rascunho" }, { text: "De fora", version: "v2", error: null });
  const html = show(edit);
  expect(html).toContain("Meu rascunho</textarea>");
  expect(html).toContain("alterado fora do Maestro");
  expect(html).toContain("Recarregar arquivo");
  expect(html).toContain("Salvar o meu por cima");
  expect(html).toMatch(/<button type="button" class="btn btn-accent" disabled="">Salvar<\/button>/);
});

it("erro de leitura aparece na lista e na origem, diferente de padrão", () => {
  const broken = { text: null, version: "v9", error: "link.md não está em UTF-8." };
  const html = show(openTemplate("link", broken), { ...states, link: broken });
  expect(html).toContain("Erro de leitura");
  expect(html).toContain("link.md não está em UTF-8.");
});

it("coordenador de PDD: grupo à parte, variáveis próprias, PDD.md na prévia e o aviso sobre permissões", () => {
  const html = show(openTemplate("maestro", absent));
  expect(html).toContain("Coordenador de PDD");
  expect(html).toContain("Maestro de PDD</button>");
  expect(html).toContain("{pdd}</button>");
  expect(html).toContain("{foco}</button>");
  expect(html).not.toContain("{chave}</button>");
  expect(html).toContain("maestro do PDD LOJA-900");
  expect(html).toContain("PDD.md");
  expect(html).toContain("não altera concessões, ferramentas, modo de permissão nem automações");
  // Modelo que deixa de citar o PDD: avisos, sem bloquear o Salvar.
  const own = show({ ...openTemplate("maestro", absent), draft: "Coordene tudo." });
  expect(own).toContain("O modelo não usa {pdd}");
  expect(own).toContain("O modelo não cita o PDD.md");
  expect(own).toMatch(/<button type="button" class="btn btn-accent">Salvar<\/button>/);
});

it("edição pessoal sem ME.PRO: só Jira, issue e link", () => {
  const html = show(openTemplate("jira", states.jira!), states, false);
  expect(html).toContain("Issue do Jira");
  expect(html).toContain("Link");
  expect(html).not.toContain("Card do ME.PRO");
  expect(html).not.toContain("Coordenador de PDD");
  expect(html).not.toContain("Maestro de PDD");
});
