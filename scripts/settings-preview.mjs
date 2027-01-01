// Configurações na prévia: seções, perfis, projetos, texto não salvo, conexões, suporte, teclado e janela mínima.
//   npx vite --mode me --port 1420 e node scripts/settings-preview.mjs
//   npx vite --port 1420 e node scripts/settings-preview.mjs --personal
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try {
    return require("playwright").chromium;
  } catch {
    return require("playwright-core").chromium;
  }
}

const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const me = !process.argv.includes("--personal");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url.origin });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(30000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const content = page.locator(".settings-content");
  const heading = (name) => page.getByRole("tab", { name, exact: true, selected: true });
  const section = async (name) => {
    await page.locator(".settings-nav").getByRole("tab", { name, exact: true }).click();
    await heading(name).waitFor();
  };
  const open = async () => {
    url.search = me ? "?demo" : "?vitrine";
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
    await button("Configurações").click();
    await heading("Geral").waitFor();
  };
  const SECTIONS = ["Geral", "Agentes e perfis", "Prompts", "Projetos", "Conexões", "Atalhos", "Suporte"];

  await open();
  // Um cabeçalho só, com os botões da janela, e o terminal vivo por baixo.
  assert.equal(await page.locator(".page-header:visible").count(), 1);
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".window-controls:visible").count(), 1);
  assert.deepEqual((await page.locator(".settings-nav button").allInnerTexts()).map((t) => t.trim()), SECTIONS);
  await page.locator(".settings-nav button").first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await heading("Agentes e perfis").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".settings-page").waitFor({ state: "detached" });
  await page.locator(".task-header h1").waitFor();
  console.log("Header, sections and Escape OK");

  // O Enter mantido não pode atravessar a saída nem decidir uma permissão.
  const gear = button("Configurações");
  const actions = () => page.evaluate(() => [window.__calls.permission_respond ?? 0, window.__calls.pty_write ?? 0]);
  await page.evaluate(id => window.preview.permission(id, "bash"), me ? "r6" : "v1");
  const before = await actions();
  for (const target of [button("Voltar"), gear]) {
    await gear.press("Enter");
    await heading("Geral").waitFor();
    await target.focus();
    await page.keyboard.down("Enter");
    await gear.and(page.locator(":focus")).waitFor();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.equal(await page.locator(".settings-page").count(), 0, "Held Enter reopened settings");
    assert.deepEqual(await actions(), before);
  }
  await gear.press("Space");
  await heading("Geral").waitFor();
  await gear.click();
  console.log("Held Enter, new Enter and Space OK");

  // Geral: o tema e as escolhas valem na hora e continuam ao voltar.
  await button("Configurações").click();
  await page.getByRole("radio", { name: /Café/ }).check();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "cafe");
  await page.locator("#notify").uncheck();
  await button("Voltar").click();
  await button("Configurações").click();
  assert.equal(await page.locator("#notify").isChecked(), false);
  assert(await page.getByRole("radio", { name: /Café/ }).isChecked());
  console.log("General choices OK");

  const find = page.getByRole("searchbox", { name: "Buscar ajuste" });
  const pick = async text => { await find.fill(text); await find.press("Enter"); };
  const focused = id => page.waitForFunction(expected => document.activeElement?.id === expected, id);
  await heading("Geral").focus();
  await page.keyboard.press("/");
  assert(await find.evaluate(el => document.activeElement === el));
  await find.fill("qqq-inexistente");
  await content.getByText("Nenhum ajuste encontrado.").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await find.inputValue(), "");
  await find.fill("cafe");
  await find.press("ArrowDown");
  assert(await content.locator(".pref-results button:focus").count());
  await page.keyboard.press("Enter");
  await page.locator('input[name="theme"]:focus').waitFor({ state: "attached" });
  await pick("extras claude");
  await focused("claude-args");
  await page.getByRole("dialog", { name: "Argumentos extras" }).waitFor();
  await page.locator("#claude-args").fill("--verbose");
  await page.keyboard.press("Escape");
  await find.and(page.locator(":focus")).waitFor();
  await find.fill("extras claude");
  await content.locator(".pref-results button").first().click();
  await focused("claude-args");
  assert.equal(await page.locator("#claude-args").inputValue(), "--verbose");
  await page.keyboard.press("Escape");
  await find.and(page.locator(":focus")).waitFor();
  await find.fill("time sigla");
  if (me) {
    await find.press("Enter");
    await focused("team-tag");
    await page.keyboard.press("Escape");
    await pick("privacidade");
    await focused("privacy");
    assert(await page.locator("#privacy details[open]").count());
    await page.keyboard.press("Escape");
  } else {
    assert.equal(await content.locator(".pref-results button").count(), 0);
    await find.fill("privacidade");
    assert.equal(await content.locator(".pref-results button").count(), 0);
    await find.press("Escape");
    assert.equal(await content.locator("#maestro-model").count(), 0);
  }
  await pick("prompt jira");
  await focused("template-text");
  const draft = page.locator("#template-text");
  await draft.fill("Rascunho entre seções");
  const origin = page.getByRole("combobox", { name: "Origem do modelo" });
  await origin.selectOption("link");
  await button("Continuar editando").click();
  assert.equal(await origin.inputValue(), "jira");
  assert.equal(await draft.inputValue(), "Rascunho entre seções");
  await find.fill("Rascunho entre seções");
  assert.equal(await content.locator(".pref-results button").count(), 0);
  await find.press("Escape");
  await pick("prompt link");
  await button("Continuar editando").click();
  await focused("template-text");
  assert.equal(await draft.inputValue(), "Rascunho entre seções");
  await button("Configurações").click();
  await button("Continuar editando").click();
  await pick("notificacoes");
  await button("Descartar").click();
  await focused("notify");
  console.log("Search, targeted focus, protected exit and edition boundaries OK");

  // Perfis: um painel por vez; excluir pede confirmação e devolve o foco.
  await section("Agentes e perfis");
  assert.equal(await page.locator("#feedback-mode, #mepro-flow").count(), 0);
  await button("Editar o perfil Revisar").click();
  await page.locator("#profile-name").fill("Revisar com calma");
  await page.getByRole("dialog", { name: "Revisar com calma" }).waitFor();
  await button("Duplicar").click();
  await page.waitForFunction(() => document.activeElement?.id === "profile-name" && document.activeElement.value.endsWith("(cópia)"));
  assert.equal(await page.locator("#profile-name").count(), 1);
  await button("Excluir").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).press("Escape");
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  await heading("Agentes e perfis").waitFor();
  await button("Excluir").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Excluir" }).click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Perfis");
  assert.equal(await button("Editar o perfil Revisar com calma").count(), 1);
  assert.equal(await page.getByText("(cópia)").count(), 0);
  console.log("Profiles OK");

  // Prompts: sair com texto não salvo pergunta antes, por qualquer caminho.
  await section("Prompts");
  const text = page.locator("#template-text");
  await text.fill("Texto novo");
  await page.locator(".settings-nav").getByRole("tab", { name: "Atalhos" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Continuar editando" }).click();
  await page.locator(".sidebar").getByRole("button", { name: /^Tarefas/ }).first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Continuar editando" }).click();
  assert.equal(await text.inputValue(), "Texto novo");
  await button("Descartar alterações").click();
  // Sem nada a perder, a lateral sai das Configurações direto para o destino.
  await page.locator(".sidebar").getByRole("button", { name: /^Tarefas/ }).first().click();
  await page.locator(".tasks").waitFor();
  await button("Configurações").click();
  await page.locator(".session-row").nth(1).click();
  await page.locator(".settings-page").waitFor({ state: "detached" });
  await page.locator(".task-header h1").waitFor();
  await button("Configurações").click();
  console.log("Unsaved prompt OK");

  // Projetos: Editar abre a janela do projeto por cima; o Esc fecha só ela.
  await section("Projetos");
  const projects = content.getByRole("button", { name: /^Editar o projeto/ });
  assert(await projects.count() > 1);
  await projects.first().click();
  await page.locator("dialog[open]").waitFor();
  await page.locator("dialog[open]").getByRole("button").first().focus();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await heading("Projetos").waitFor();
  console.log("Projects OK");

  // Conexões: um token começado não se perde ao olhar outra seção.
  await section("Conexões");
  const jenkins = content.locator(".integration", { has: page.locator("#int-jenkins") });
  if (await jenkins.getByRole("button", { name: "Gerenciar" }).count()) {
    await jenkins.getByRole("button", { name: "Gerenciar" }).click();
    await jenkins.getByRole("button", { name: "Desconectar" }).click();
  } else await jenkins.getByRole("button", { name: "Conectar" }).click();
  await page.locator("#jenkins-url").fill("https://jenkins.exemplo.dev");
  await page.locator("#jenkins-user").fill("ana");
  await page.keyboard.press("Escape");
  await section("Atalhos");
  assert(await content.locator("kbd").count() > 10);
  await section("Conexões");
  await jenkins.locator(".integration-head button").click();
  assert.equal(await page.locator("#jenkins-user").inputValue(), "ana");
  await page.keyboard.press("Escape");
  if (me) {
    await content.locator(".integration", { has: page.locator("#int-mepro") }).getByRole("button").first().click();
    await content.locator(".integration-body").getByRole("button", { name: "Automações" }).click();
    await page.locator(".auto-line[data-kind]").first().waitFor();
    await button("Configurações").click();
  }
  console.log("Connections OK");

  // Suporte: o relato abre no painel, com a prévia para conferir antes de copiar.
  await section("Suporte");
  await content.getByText("2.1.326").waitFor();
  await button("Relatar…").click();
  await page.waitForFunction(() => document.activeElement?.id === "support-description");
  await page.locator("#support-description").fill("Mande para ana@exemplo.dev");
  await page.getByRole("alert").waitFor();
  assert(await button("Preparar prévia").isDisabled());
  await page.locator("#support-description").fill("O painel piscou ao abrir.");
  await page.keyboard.press("Escape");
  await section("Atalhos");
  await section("Suporte");
  await button("Voltar").click();
  await button("Continuar editando").click();
  await button("Relatar…").click();
  assert.equal(await page.locator("#support-description").inputValue(), "O painel piscou ao abrir.");
  await page.getByLabel("Incluir diagnóstico local").check();
  await button("Preparar prévia").click();
  assert.match(await page.locator("#support-preview").inputValue(), /O painel piscou[\s\S]*Conexões \(configuração local\)/);
  await button("Copiar relatório").click();
  await page.getByRole("status").getByText(/Relatório copiado/).waitFor();
  await button("Fechar: Relatar um problema").click();
  assert.equal(await page.locator("#support-preview").count(), 0);
  await button("Abrir de novo").click();
  await page.locator(".onboarding").waitFor();
  const [steps, main] = await Promise.all([page.locator(".onb-steps").boundingBox(), page.locator(".onb-main").boundingBox()]);
  assert(main.x >= steps.x + steps.width - 1 && main.y === steps.y, "etapas ao lado do conteúdo");
  // Na janela mínima, o botão principal de cada etapa continua à vista.
  await page.setViewportSize({ width: 900, height: 600 });
  for (const step of await page.locator(".onb-step").all()) {
    await step.click();
    const [box, area] = await Promise.all([page.locator(".onb-actions .btn-accent").boundingBox(), page.locator(".onb-main").boundingBox()]);
    assert(box.x >= area.x && box.x + box.width <= area.x + area.width && box.y + box.height <= 600, "botão principal à vista");
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Support OK");

  // Janela mínima: nada corta nem rola de lado, com tudo que abre aberto.
  await page.setViewportSize({ width: 900, height: 600 });
  await open();
  for (const name of SECTIONS) {
    await section(name);
    if (name === "Agentes e perfis") await button("Editar o perfil Investigar").click();
    if (name === "Suporte") await button("Sugerir…").click();
    if (await page.locator(".settings-sheet[open]").count()) await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => [".settings-page", ".settings-nav", ".settings-content"].filter((q) => { const e = document.querySelector(q); return e.scrollWidth > e.clientWidth + 1; })), [], name);
  }
  assert.deepEqual(errors, []);
  console.log("Minimum window OK");
} finally {
  await browser.close();
}
