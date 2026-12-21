// Prévia local com dados fictícios. Requer Playwright e Chromium, como screenshots.mjs.
// npm run dev:me   e, em outro terminal,   node scripts/automations-preview.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try {
    return require("playwright").chromium;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return require("playwright-core").chromium;
  }
}

const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const me = !process.argv.includes("--personal");
  const button = name => page.getByRole("button", { name, exact: true });
  const nav = page.locator(".nav-automations");
  const modes = page.locator(".auto-mode");
  const rules = page.locator(".auto-list .auto-rule");
  const calls = key => page.evaluate(k => window.__calls[k] ?? 0, key);
  for (const width of [900, 1380]) {
    await page.setViewportSize({width, height: width === 900 ? 600 : 830});
    url.search = me ? "?retomar&comentarios&automacoes" : "?vitrine";
    await page.goto(url.href);
    await nav.waitFor();
    if (await page.locator(".sidebar[data-collapsed]").count()) await page.locator(".sidebar-top button").first().click();
    await button("Quadro").click();
    const filter = page.locator(".board-filter button").filter({ hasText: me ? /PI-5877/ : /Todos/ }).first();
    if (me) await filter.click();
    const search = page.locator(".board-search input");
    await search.fill(me ? "6034" : "PAG");
    const saves = await calls("set:settings");
    await nav.press("Enter");
    await rules.first().waitFor();
    assert.equal(await rules.count(), me ? 3 : 1);
    assert.equal(await page.locator(".auto-reports").count(), me ? 1 : 0);
    assert.equal(await calls("read_report_snapshot"), 0);
    assert.equal(await calls("mepro_report_options"), 0);
    assert.equal(await calls("analyze_review"), 0);
    assert(await page.locator(".auto-scroll").evaluate(e => e.scrollWidth <= e.clientWidth));
    await rules.first().press("Enter");
    await button("Automático").click();
    const warning = await page.getByRole("dialog").innerText();
    assert.match(warning, /push/);
    assert.match(warning, /60 segundos/);
    if (me) assert.match(warning, /QA e do coordenador do PDD não entram nesse limite/);
    else assert.doesNotMatch(warning, /QA|PDD/);
    await page.keyboard.press("Escape");
    await page.locator(".auto-dialog").waitFor({state:"detached"});
    assert.equal(await calls("set:settings"), saves);
    assert.equal(await modes.first().innerText(), "Perguntar");
    await rules.first().click();
    await button("Desligado").click();
    await button("Salvar").click();
    await page.locator(".auto-dialog").waitFor({state:"detached"});
    assert.equal(await calls("set:settings"), saves+1);
    assert.deepEqual(await modes.allInnerTexts(), me ? ["Desligado","Desligado","Perguntar"] : ["Desligado"]);
    await button("Configurações").click();
    await button("Tarefas").click();
    assert.equal(await page.locator("#feedback-mode").inputValue(), "off");
    await page.locator("#feedback-mode").selectOption("button");
    await nav.click();
    await rules.first().waitFor();
    assert.equal(await modes.first().innerText(), "Perguntar");
    if (me) {
      await page.locator(".auto-reports").press("Enter");
      assert.equal(await page.locator(".report-tabs button").count(), 3);
      await button("Gerar relatório").click();
      await button("Atualizar").waitFor();
      await button("Filtros").click();
      await button("Gerar relatório").click();
      await button("Atualizar").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".auto-reports:focus").waitFor();
      const report = page.locator(".auto-event").filter({hasText:"Resumo da sprint"});
      assert.equal(await report.count(), 1);
      assert.match(await report.innerText(),/Resumo da sprint\s*Concluído/);
      assert.equal(await calls("read_report_snapshot"), 1);
    } else {
      assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    }
    await page.keyboard.press("Escape");
    await page.locator(".board").waitFor();
    assert.equal(await search.inputValue(), me ? "6034" : "PAG");
    assert.equal(await filter.getAttribute("aria-pressed"), "true");
    if (me) {
      await button("Relatórios do ME.PRO").click();
      await page.locator(".report-top").getByRole("button", { name: "Quadro" }).click();
      await page.locator(".board-reports:focus").waitFor();
      assert.equal(await search.inputValue(), "6034");
    }
    await button("Recolher a barra lateral").click();
    await page.locator(".sidebar[data-collapsed]").waitFor();
    await nav.press("Enter");
    await rules.first().waitFor();
    if (me) {
      await page.locator("button.auto-event").first().press("Enter");
      await page.locator(".session-area").waitFor();
      assert.equal(await calls("read_report_snapshot"), 1);
    }
    assert.deepEqual(errors, []);
    console.log(me ? "ME.Maestro" : "Maestro", width, "OK");
  }
} finally {
  await browser.close();
}
