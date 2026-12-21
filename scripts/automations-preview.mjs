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
    url.search = me ? "?retomar&comentarios&automacoes" + (width === 900 ? "&routine=partial" : "") : "?vitrine";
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
    assert.equal(await calls("compose_report"), 0);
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
      if (width === 900) {
        await button("Nova automação").press("Enter");
        await button("Descrever uma rotina").press("Enter");
      } else await page.locator(".auto-reports").press("Enter");
      assert.equal(await page.locator(".report-tabs button").count(), 3);
      await button("Gerar relatório").click();
      await button("Atualizar").waitFor();
      const readings = await calls("read_report_snapshot");
      const routine = button("Descrever uma rotina");
      if (width !== 900) await routine.press("Enter");
      const editor = page.locator(".routine-editor");
      await editor.locator("textarea:focus").waitFor();
      await button("Perguntas").click();
      await editor.locator("textarea").fill("Instrução privada de exemplo");
      await button("Testar rotina").click();
      assert.match(await editor.innerText(), /dados fictícios/);
      assert(await editor.evaluate(e => e.scrollHeight <= e.clientHeight && e.scrollWidth <= e.clientWidth));
      await button("Gerar texto").click();
      await button("Autorizar e gerar").waitFor();
      assert.match(await editor.locator("aside").innerText(), /6 leituras/);
      assert.doesNotMatch(await editor.locator("aside").innerText(), /DEMO-|Time Exemplo|Sprint 12/);
      assert.equal(await calls("compose_report"), 0);
      assert.equal(await calls("read_report_snapshot"), readings);
      await page.keyboard.press("Escape");
      await button("Gerar texto").click();
      await page.evaluate(() => { window.__slow = 500; });
      await button("Autorizar e gerar").click();
      await button("Cancelar geração").click();
      await page.evaluate(() => { window.__slow = 0; });
      await editor.getByRole("alert").waitFor();
      assert.match(await editor.innerText(), /Texto não gerado/);
      await button("Gerar texto").click();
      await button("Autorizar e gerar").click();
      await editor.locator("summary").waitFor();
      const omitted = editor.getByText(/sugestão omitida/i);
      assert.equal(await omitted.count(), width === 900 ? 1 : 0);
      assert.match(await editor.innerText(), /Qual entrega precisa de uma decisão hoje/);
      await editor.locator("summary").click();
      assert.match(await editor.locator("details").innerText(), /DEMO-/);
      await button("Voltar ao relatório").click();
      await button("Ver texto privado").click();
      assert.equal(await omitted.count(), width === 900 ? 1 : 0);
      await button("Remover texto").click();
      assert.equal(await omitted.count(), 0);
      await page.keyboard.press("Escape");
      await routine.waitFor();
      assert(await routine.evaluate(e => document.activeElement === e));
      assert.equal(await calls("compose_report"), 2);
      assert.equal(await calls("cancel_review_run"), 1);
      await button("Filtros").click();
      await button("Gerar relatório").click();
      await button("Atualizar").waitFor();
      await button("Agrupar por responsável").click();
      await button("Por etapa").click();
      await button("Atualizar").waitFor();
      assert.equal(await calls("read_report_snapshot"), 3);
      await page.keyboard.press("Escape");
      await page.locator(width === 900 ? ".rule-new:focus" : ".auto-reports:focus").waitFor();
      const report = page.locator(".auto-event").filter({hasText:"Resumo da sprint"});
      assert.equal(await report.count(), 3);
      assert.doesNotMatch(await report.first().innerText(), /privada|decisão hoje/);
      assert.match(await report.first().innerText(),/Resumo da sprint\s*Concluído/);
      assert.equal(await calls("read_report_snapshot"), 3);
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
      assert.equal(await calls("read_report_snapshot"), 3);
    }
    assert.deepEqual(errors, []);
    console.log(me ? "ME.Maestro" : "Maestro", width, "OK");
  }
  await page.setViewportSize({width:900,height:600});
  if (me) {
    url.search = "?retomar&comentarios&automacoes&routine=format&refresh-fails";
    await page.goto(url.href);
    await nav.click();
    await page.locator(".auto-reports").click();
    await button("Gerar relatório").click();
    await button("Descrever uma rotina").click();
    await button("Gerar texto").click();
    await button("Autorizar e gerar").click();
    const alert = page.getByRole("alert");
    assert.match(await alert.innerText(), /formato/i);
    await page.keyboard.press("Escape");
    await button("Atualizar").click();
    assert.match(await alert.innerText(), /redação/i);
    assert.equal(await button("Descrever uma rotina").count(), 0);
    assert(await page.locator(".report-result").isVisible());
    assert.equal(await calls("compose_report"), 1);
  }
  url.search = "?retomar&comentarios&automacoes";
  await page.goto(url.href);
  await nav.press("Enter");
  await button("Nova automação").press("Enter");
  if (me) await button("Montar uma regra").press("Enter");
  const editor = page.locator(".rule-editor");
  await page.getByLabel("Modelo", {exact:true}).selectOption("comment");
  await page.locator(".rule-projects button").first().click();
  await button("Adicionar condição").click();
  await page.locator(".rule-filter select").selectOption("prefix");
  await page.locator(".rule-filter input").fill("fix/");
  const initialSpawns = await calls("pty_spawn");
  const before = await calls("automation_rules");
  await button("Testar regra").press("Enter");
  await page.getByText("2 de 3 correspondem").waitFor();
  assert.equal(await calls("automation_rules"), before);
  assert.equal(await calls("pty_write"), 0);
  assert.equal(await calls("analyze_review"), 0);
  assert(await editor.evaluate(e=>e.scrollWidth <= e.clientWidth));
  assert(await editor.locator("textarea").evaluate(e=>e.scrollHeight <= e.clientHeight));
  await page.locator(".rule-filter input").fill("feature/");
  await button("Salvar desligada").click();
  const custom = page.locator(".custom-rule");
  await custom.getByText("Desligado").waitFor();
  await button("Ativar").press("Enter");
  await page.keyboard.press("Escape");
  await custom.getByText("Desligado").waitFor();
  const confirm = async (action) => {
    await custom.first().getByRole("button", { name:action, exact:true }).click();
    await page.getByRole("dialog").getByRole("button", {name:action}).click();
    await page.locator(".auto-dialog").waitFor({ state:"detached" });
  };
  await confirm("Ativar");
  await button("Duplicar Comentários no meu MR").click();
  await button("Salvar desligada").click();
  await custom.nth(1).getByText("Desligado").waitFor();
  await custom.nth(1).getByText("Ativar").click();
  await page.getByText(/se sobrepõe/).waitFor();
  await page.keyboard.press("Escape");
  await button("Quadro").click();
  await page.getByText(/Retome a sessão para conferir/).first().waitFor();
  assert.equal(await calls("pty_spawn"), initialSpawns);
  await page.evaluate(()=>window.preview.activity("r6","finished","Ok"));
  await button("Conferir pedido").first().press("Enter");
  const input = page.getByLabel("Pedido à sessão");
  await input.fill("/clear");
  assert(await button("Enviar à sessão").isDisabled());
  await page.keyboard.press("Escape");
  await page.locator(".auto-dialog").waitFor({state:"detached"});
  assert.deepEqual(await page.locator("button:focus").allTextContents(), ["Conferir pedido"]);
  assert.equal(await calls("pty_write"), 0);
  await button("Conferir pedido").first().click();
  await input.fill("Revise apenas");
  await button("Enviar à sessão").click();
  await page.getByText("Regra atendida").first().waitFor();
  const writes = await page.evaluate(()=>window.__ruleWrites);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].id, "r6");
  assert.match(writes[0].data, /Revise apenas/);
  assert.doesNotMatch(writes[0].data, /push/);
  assert.deepEqual(writes[1], {id:"r6", data:"\r"});
  await nav.click();
  await confirm("Desligar");
  assert.deepEqual(await custom.locator(".auto-mode").allTextContents(), ["Desligado","Desligado"]);
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  assert.deepEqual(errors, []);
  console.log("Editor, pause, overlap, preview and single confirmed delivery OK");
  await page.clock.install();
  await page.goto(url.href);
  await button("Quadro").click();
  await button("Consultar pedidos").click();
  const projects = page.getByRole("dialog", { name:"Projetos para revisar" });
  await projects.getByLabel(/meweb/).check();
  await projects.getByLabel(/service-sheet-api/).check();
  await projects.getByText("Consultar pedidos").press("Enter");
  const rows = page.locator(".incoming-row");
  await rows.filter({hasText:"!4825"}).waitFor();
  await nav.click();
  await button("Nova automação").click();
  if (me) await button("Montar uma regra").press("Enter");
  await page.getByLabel("Modelo",{exact:true}).selectOption("reviewRequested");
  await page.locator(".rule-projects button").first().click();
  await button("Salvar desligada").click();
  await confirm("Ativar");
  const reads = await calls("list_incoming_reviews");
  await page.clock.fastForward(300_001);
  await page.waitForFunction(n => window.__calls.list_incoming_reviews > n, reads);
  await page.keyboard.press("Escape");
  await rows.filter({hasText:"!4825"}).waitFor();
  await rows.filter({hasText:"!4821"}).waitFor();
  assert.equal(await calls("analyze_review"), 0);
  await nav.click();
  await confirm("Desligar");
  await page.clock.fastForward(300_001);
  assert.equal(await calls("list_incoming_reviews"), reads + 1);
  console.log("Polling, manual projects and pause OK");
  url.search = "?retomar&comentarios&automacoes&review-auto";
  await page.goto(url.href);
  await nav.click();
  await button("Ativar").press("Enter");
  const consent=page.locator(".review-consent");
  assert.match(await consent.innerText(), /Até 3 análises automáticas/);
  assert.equal((await consent.innerText()).includes("sem a descrição do ME.PRO"), me);
  assert.match(await consent.locator("summary").innerText(),/Alto/);
  assert.equal(await calls("poll_review_rules"),0);
  await consent.locator("summary").press("Enter");
  await consent.getByText(/Priorize riscos/).waitFor();
  await page.keyboard.press("Escape");
  await confirm("Ativar");
  await page.getByText(/0 de 3 análises automáticas/).waitFor();
  assert.equal(await calls("poll_review_rules"),1);
  assert.equal(await calls("analyze_review"),0);
  await page.clock.fastForward(300_001);
  await page.waitForFunction(()=>window.__calls.poll_review_rules===2);
  await confirm("Desligar");
  await page.clock.fastForward(300_001);
  assert.equal(await calls("poll_review_rules"),2);
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  console.log("Automatic review consent, baseline and pause OK");
  if (me) {
    url.search = "?retomar&automacoes&qa-auto&same-origin";
    await page.goto(url.href);
    await nav.click();
    await button("Nova automação").click();
    await button("Montar uma regra").press("Enter");
    await page.getByLabel("Modelo",{exact:true}).selectOption("qa");
    await page.locator(".rule-projects button").nth(1).click();
    await button("Salvar desligada").click();
    await confirm("Ativar");
    await page.keyboard.press("Escape");
    await button("Quadro").click();
    await page.evaluate(()=>window.preview.activity("r1","finished","Ok"));
    await button("Conferir pedido").first().waitFor();
    assert.equal(await calls("pty_write"), 0);
    await button("Conferir pedido").first().click();
    await button("Enviar à sessão").click();
    await page.getByText("Regra atendida").first().waitFor();
    assert.equal(await calls("pty_write"), 2);
    await nav.click();
    await button("Desligar").click();
    await page.getByText(/coordenador do PDD não recebe/).waitFor();
    await page.keyboard.press("Escape");
    console.log("Same origin QA without MR, confirmed target and pause notice OK");
  }
  for (const scenario of ["account-error", "account-error&rules-active", "account-error&rules-unreadable", "rules-unreadable"]) {
    // Each case starts with the default session, independent of the selected tab and clock above.
    const page = await browser.newPage({ viewport:{width:900,height:600} });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    const button = name => page.getByRole("button", { name, exact:true });
    const calls = key => page.evaluate(k => window.__calls[k] ?? 0, key);
    const nav = page.locator(".nav-automations");
    url.search = "?retomar&comentarios&automacoes&" + scenario;
    await page.goto(url.href);
    await button("Quadro").click();
    const controls = page.locator(".board .feedback-controls");
    const safe = scenario === "account-error";
    await controls.first().waitFor();
    if (safe) {
      await controls.getByText("Retomar e pedir ajustes").nth(1).waitFor();
      assert.equal(await controls.getByText("Retomar e pedir ajustes").count(), 2);
    } else {
      await controls.getByText(/Confira o projeto e a conta/).nth(1).waitFor();
      assert.equal(await controls.getByText("Retomar e pedir ajustes").count(), 0);
      assert.equal(await calls("mepro_transition"), 0);
    }
    await nav.click();
    await page.getByText(safe ? /Preferências globais mantidas/ : /suspens/).first().waitFor();
    if (scenario.includes("account-error")) {
      await button("Recarregar").click();
      await page.waitForFunction(() => window.__calls.gitlab_status >= 2);
      assert.equal(await calls("automation_rules"), 0);
    }
    assert.equal(await calls("pty_write"), 0);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    await page.close();
  }
  for (const rules of ["", "&rules-active", "&rules-unreadable"]) {
    const offline = await browser.newPage({viewport:{width:900,height:600}});
    offline.setDefaultTimeout(5000);
    offline.on("pageerror", error => errors.push(error.message));
    url.search = "?retomar&automacoes&disconnected" + (me ? "&qa-auto" : "") + rules;
    await offline.goto(url.href);
    await offline.getByRole("button",{name:"Quadro",exact:true}).click();
    await offline.waitForFunction(() => window.__calls.automation_rules_inactive > 0);
    if (me) {
      const controls = offline.locator(".board .feedback-controls");
      await controls.getByText(rules ? /Confira o projeto e a conta/ : /Retomar e analisar retorno do QA/).first().waitFor();
      await offline.evaluate(()=>window.preview.activity("r1","finished","Ok"));
      if (!rules) await controls.getByText(/Pedido enviado ao terminal/).first().waitFor();
      else await offline.getByText(/Voltou do QA/).first().waitFor();
    }
    await offline.locator(".nav-automations").click();
    if (rules) await offline.getByText(/GitLab desconectado/).waitFor();
    else assert.equal(await offline.getByText(/GitLab desconectado|conta do GitLab não foi confirmada/).count(), 0);
    const observed = await offline.evaluate(()=>window.__calls);
    assert.equal(observed.automation_rules ?? 0, 0);
    assert.equal(observed.pty_write ?? 0, me && !rules ? 2 : 0);
    if (rules) {
      assert.equal(observed.mepro_return_details ?? 0, 0);
      assert.equal(observed.mepro_transition ?? 0, 0);
    }
    if (!me) assert.deepEqual(Object.keys(observed).filter(k=>k.startsWith("mepro_")), []);
    await offline.close();
  }
  console.log("Offline fallback, disconnected account, protected rules and unreadable files OK");
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
