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
  const tab = name => page.getByRole("tab", { name: new RegExp("^" + name) });
  const menuItem = name => page.getByRole("menuitem", { name });
  const row = title => page.locator(".auto-line[data-kind]").filter({ hasText: title });
  const detail = page.locator(".auto-pane .auto-row[data-control]");
  const back = async () => { if (await page.locator(".auto-back").isVisible()) await page.locator(".auto-back").click(); };
  const reveal = async line => {
    if (await line.getAttribute("aria-current") !== "true") { await back(); await line.click(); }
  };
  const mode = (_, name) => detail.getByRole("button", {name,exact:true});
  const choose = async (line, name) => {
    await reveal(line);
    if (await detail.locator(".auto-switch").count()) await detail.locator(".auto-switch").press("Enter");
    else await mode(line,name === "Agendada" ? "Perguntar" : name).press("Enter");
  };
  const rules = page.locator(".auto-line[data-kind=general]");
  const pressed = async lines => lines.locator('.auto-meaning').allTextContents();
  /** A página devolve o foco no quadro seguinte: a tecla antes disso cairia em outro lugar. */
  const settled = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  /** Escolhe o modo na linha e confirma embaixo dela. */
  const confirm = async (line, name) => {
    await settled();
    await choose(line,name);
    await settled();
    await detail.locator(".auto-confirm .btn-accent").press("Enter");
    await detail.locator(".auto-confirm").waitFor({ state: "detached" });
    await line.locator(".auto-meaning").filter({hasText:name}).waitFor({state:"attached"});
  };
  const create = async item => {
    if(item.test("Montar uma regra")) return button("Nova regra").press("Enter");
    await back();
    await page.getByRole("button",{name:item}).press("Enter");
  };
  const calls = key => page.evaluate(k => window.__calls[k] ?? 0, key);
  for (const width of [900, 1380]) {
    await page.setViewportSize({width, height: width === 900 ? 600 : 830});
    url.search = me ? "?retomar&comentarios&automacoes" + (width === 900 ? "&routine=partial" : "") : "?vitrine";
    await page.goto(url.href);
    await nav.waitFor();
    if (await page.locator(".sidebar[data-collapsed]").count()) await page.locator(".sidebar-top button").first().click();
    await button("Tarefas").click();
    const picker = page.locator(".page-header .pick").last();
    if (me) {
      await picker.click();
      await page.getByRole("menuitemradio", { name: /PI-5877/ }).click();
    }
    const picked = await picker.innerText();
    const search = page.locator(".board-search input");
    await search.fill(me ? "6034" : "PAG");
    const saves = await calls("set:settings");
    await nav.press("Enter");
    await rules.first().waitFor();
    assert.equal(await page.locator("#group-fix + button, #entry-ci, #entry-conflict, #entry-qa").count(), me ? 4 : 3);
    assert.equal(await page.locator("#entry-status").count(), me ? 1 : 0);
    assert.equal(await tab("Relatórios").count(), me ? 1 : 0);
    assert.equal(await calls("automation_state") > 0, true);
    assert.equal(await calls("read_report_snapshot"), 0);
    assert.equal(await calls("mepro_report_options"), 0);
    assert.equal(await calls("analyze_review"), 0);
    assert.equal(await calls("compose_report"), 0);
    assert(await page.locator(".auto-list").evaluate(e => e.scrollWidth <= e.clientWidth));
    const comments = page.locator("#entry-comments");
    await reveal(comments);
    await mode(comments, "Automática").press("Enter");
    const warning = await detail.locator(".auto-confirm").innerText();
    assert.match(warning, /push/);
    assert.match(warning, /60 segundos/);
    if (me) assert.match(warning, /QA e do coordenador do PDD não entram nesse limite/);
    else assert.doesNotMatch(warning, /QA|PDD/);
    assert(await page.locator(".auto-pane").evaluate(e => e.scrollWidth <= e.clientWidth));
    // Esc fecha a confirmação sem sair da página nem mudar o modo.
    await page.keyboard.press("Escape");
    await detail.locator(".auto-confirm").waitFor({state:"detached"});
    assert.equal(await calls("set:settings"), saves);
    assert.deepEqual(await pressed(comments), ["Perguntar"]);
    await mode(comments, "Perguntar").and(page.locator(":focus")).waitFor();
    // Desligar também exige confirmação, só no assunto escolhido.
    await mode(comments, "Desligada").click();
    assert.equal(await calls("set:settings"), saves);
    await button("Aplicar mudança").click();
    await detail.locator('[aria-pressed="true"]').getByText("Desligada").waitFor();
    assert.equal(await calls("set:settings"), saves+1);
    assert.deepEqual(await pressed(rules), ["Desligada", ...Array(me ? 4 : 2).fill("Perguntar")]);
    await mode(comments, "Automática").click();
    await reveal(page.locator("#entry-ci"));
    assert.equal(await page.locator(".auto-confirm").count(), 0);
    assert.deepEqual(await pressed(page.locator("#entry-ci")), ["Perguntar"]);
    await reveal(comments);
    assert.deepEqual(await pressed(comments), ["Desligada"]);
    assert.equal(await calls("set:settings"), saves+1);
    if (me) {
      await reveal(page.locator("#entry-status"));
      assert.deepEqual(await pressed(page.locator("#entry-status")), ["Perguntar"]);
    }
    // Pausar tudo: grava, mostra na barra lateral e volta.
    await button("Pausar tudo").press("Enter");
    await page.getByText("Tudo pausado").waitFor();
    const paused = await page.locator(".sidebar[data-collapsed]").count() ? nav.and(button("Automações, pausadas")) : nav.locator(".nav-paused");
    await paused.waitFor();
    await page.evaluate(() => { window.__failPause = true; });
    await button("Retomar").click();
    await page.getByRole("alert").getByText(/gravar a pausa/).waitFor();
    assert.equal(await page.getByText("Tudo pausado").count(), 1);
    await page.evaluate(() => { window.__failPause = false; });
    await button("Retomar").click();
    await button("Pausar tudo").waitFor();
    assert.equal(await paused.count(), 0);
    assert(await nav.and(button("Automações")).isVisible());
    await button("Configurações").click();
    // As Configurações não repetem o modo: levam até aqui.
    await page.locator(".settings-nav").getByRole("tab", { name: "Agentes e perfis" }).click();
    await button("Ver Automações").click();
    // A página segue montada enquanto as Configurações cobrem o detalhe.
    await detail.waitFor();
    assert.equal(await page.locator(".auto-line[aria-current=true]").getAttribute("id"), me ? "entry-status" : "entry-comments");
    await back();
    await rules.first().waitFor();
    assert.deepEqual(await pressed(comments), ["Desligada"]);
    await confirm(comments,"Perguntar");
    await detail.locator('[aria-pressed="true"]').getByText("Perguntar").waitFor();
    assert.deepEqual(await pressed(comments), ["Perguntar"]);
    await back();
    if (me) {
      if (width === 900) {
        await create(/Redigir um relatório/);
      } else {
        await tab("Regras").press("ArrowRight");
        await page.keyboard.press("Enter");
      }
      await page.locator(".report-kinds").waitFor();
      assert.equal(await page.locator(".report-kinds button").count(), 3);
      await button("Gerar relatório").click();
      await button("Atualizar").waitFor();
      const readings = await calls("read_report_snapshot");
      const routine = button("Redigir com o Claude");
      if (width !== 900) await routine.press("Enter");
      const editor = page.locator(".routine-editor");
      await editor.locator("textarea:focus").waitFor();
      await button("Perguntas").click();
      await editor.locator("textarea").fill("Instrução privada de exemplo");
      await button("Testar com exemplo").click();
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
      await tab("Atividade").click();
      const report = page.locator(".auto-event").filter({hasText:"Resumo da sprint"});
      assert.equal(await report.count(), 3);
      assert.doesNotMatch(await report.first().innerText(), /privada|decisão hoje/);
      assert.match(await report.first().innerText(),/Resumo da sprint\s*Concluído/);
      assert.equal(await calls("read_report_snapshot"), 3);
      // O relatório continua como estava ao voltar para a aba.
      await tab("Relatórios").click();
      await button("Atualizar").waitFor();
      assert.equal(await calls("read_report_snapshot"), 3);
    } else {
      assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    }
    await page.keyboard.press("Escape");
    await page.locator(".tasks").waitFor();
    assert.equal(await search.inputValue(), me ? "6034" : "PAG");
    assert.equal(await picker.innerText(), picked);
    if (me) {
      await button("Relatórios do ME.PRO").click();
      await tab("Relatórios").and(page.locator('[aria-selected="true"]')).waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".tasks").waitFor();
      assert.equal(await search.inputValue(), "6034");
    }
    // Em 900 px a lateral de Tarefas já começa recolhida.
    if (width !== 900) await button("Recolher a barra lateral").click();
    await page.locator(".sidebar[data-collapsed]").waitFor();
    await nav.press("Enter");
    await rules.first().waitFor();
    if (me) {
      await tab("Atividade").click();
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
    await tab("Relatórios").click();
    await button("Gerar relatório").click();
    await button("Redigir com o Claude").click();
    await button("Gerar texto").click();
    await button("Autorizar e gerar").click();
    const alert = page.getByRole("alert");
    assert.match(await alert.innerText(), /formato/i);
    await page.keyboard.press("Escape");
    await button("Atualizar").click();
    assert.match(await alert.innerText(), /redação/i);
    assert.equal(await button("Redigir com o Claude").count(), 0);
    assert(await page.locator(".report-result").isVisible());
    assert.equal(await calls("compose_report"), 1);
  }
  url.search = "?retomar&comentarios&automacoes";
  await page.goto(url.href);
  await nav.press("Enter");
  await create(/Montar uma regra/);
  const editor = page.locator(".rule-editor");
  await button("Comentários no meu MR").click();
  await button("Continuar").click();
  await page.locator(".rule-projects button").first().click();
  await button("Adicionar condição").click();
  await page.locator(".rule-filter select").selectOption("prefix");
  await page.locator(".rule-filter input").fill("fix/");
  const initialSpawns = await calls("pty_spawn");
  const before = await calls("automation_rules");
  await button("Simular").press("Enter");
  await page.getByText("2 de 3 correspondem").waitFor();
  assert.equal(await calls("automation_rules"), before);
  assert.equal(await calls("pty_write"), 0);
  assert.equal(await calls("analyze_review"), 0);
  assert(await editor.evaluate(e=>e.scrollWidth <= e.clientWidth));
  await button("Voltar à regra").click();
  await button("Continuar").click();
  assert(await editor.locator("textarea").evaluate(e=>e.scrollHeight <= e.clientHeight));
  await editor.locator(".rule-step > button").filter({hasText:"Onde"}).click();
  await page.locator(".rule-filter input").fill("feature/");
  await button("Continuar").click();
  await button("Criar desligada").click();
  const custom = page.locator('.auto-line[data-kind="own"]');
  await custom.waitFor();
  assert.deepEqual(await pressed(custom), ["Desligada"]);
  await reveal(custom);
  await choose(custom, "Perguntar");
  await detail.getByText(/vale no lugar da regra geral/).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await pressed(custom), ["Desligada"]);
  await confirm(custom.first(), "Perguntar");
  // Ligada, a regra não se edita nem se exclui.
  await detail.locator(".menu-anchor > button").press("Enter");
  assert(await menuItem(/^Editar/).isDisabled());
  assert(await menuItem(/^Excluir/).isDisabled());
  await menuItem(/^Duplicar/).press("Enter");
  await button("Continuar").click();
  await button("Continuar").click();
  await button("Criar desligada").click();
  await custom.nth(1).waitFor();
  assert.deepEqual(await pressed(custom), ["Perguntar", "Desligada"]);
  await reveal(custom.nth(1));
  await choose(custom.nth(1), "Perguntar");
  await detail.getByRole("alert").getByText(/se sobrepõe/).waitFor();
  assert.deepEqual(await pressed(custom), ["Perguntar", "Desligada"]);
  await button("Tarefas").click();
  await page.getByText(/Retome a sessão para conferir/).first().waitFor();
  assert.equal(await calls("pty_spawn"), initialSpawns);
  const resume = async (view, id) => {
    await view.locator(`.task-card[data-task="${id}"] .task-open`).first().click();
    await view.waitForFunction(id => window.__resumed?.includes(id), id);
    await view.getByRole("button",{ name:"Tarefas", exact:true }).click();
    await view.evaluate(id => window.preview.activity(id, "finished", "Ok"), id);
  };
  await resume(page, "r6");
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
  await confirm(custom.first(), "Desligada");
  assert.deepEqual(await pressed(custom), ["Desligada", "Desligada"]);
  await reveal(custom.nth(1));
  await detail.locator(".menu-anchor > button").press("Enter");
  await menuItem(/^Excluir/).press("Enter");
  await menuItem(/Excluir esta regra/).press("Enter");
  await custom.nth(1).waitFor({ state: "detached" });
  await page.locator("#group-fix:focus").waitFor();
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  assert.deepEqual(errors, []);
  console.log("Editor, pause, overlap, preview and single confirmed delivery OK");
  await page.clock.install();
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await button("Consultar pedidos").click();
  const projects = page.getByRole("dialog", { name:"Projetos para revisar" });
  await projects.getByLabel(/meweb/).check();
  await projects.getByLabel(/service-sheet-api/).check();
  await projects.getByText("Consultar pedidos").press("Enter");
  const rows = page.locator(".incoming .mr-open");
  await rows.filter({hasText:"!4825"}).waitFor();
  await nav.click();
  await create(/Montar uma regra/);
  await button("Revisão de código").click();
  await button("Continuar").click();
  await page.locator(".rule-projects button").first().click();
  await button("Continuar").click();
  await button("Criar desligada").click();
  await confirm(custom, "Perguntar");
  const reads = await calls("list_incoming_reviews");
  await page.clock.fastForward(300_001);
  await page.waitForFunction(n => window.__calls.list_incoming_reviews > n, reads);
  await back();
  await page.keyboard.press("Escape");
  await rows.filter({hasText:"!4825"}).waitFor();
  await rows.filter({hasText:"!4821"}).waitFor();
  assert.equal(await calls("analyze_review"), 0);
  await nav.click();
  // Pausado, não consulta; ao retomar, volta ao ritmo.
  await button("Pausar tudo").click();
  await button("Retomar").waitFor();
  await page.clock.fastForward(600_001);
  assert.equal(await calls("list_incoming_reviews"), reads + 1);
  await button("Retomar").click();
  await button("Pausar tudo").waitFor();
  await back();
  await confirm(custom, "Desligada");
  const stopped = await calls("list_incoming_reviews");
  await page.clock.fastForward(300_001);
  assert.equal(await calls("list_incoming_reviews"), stopped);
  console.log("Polling, manual projects and pause OK");
  url.search = "?retomar&comentarios&automacoes&review-auto";
  await page.goto(url.href);
  await nav.click();
  await back();
  await reveal(custom);
  await mode(custom, "Automática").press("Enter");
  const consent=detail.locator(".auto-confirm");
  assert.match(await consent.innerText(), /Até 3 usos automáticos de modelo/);
  assert.equal((await consent.innerText()).includes("sem a descrição do ME.PRO"), me);
  assert.match(await consent.locator("summary").innerText(),/Alto/);
  assert.equal(await calls("poll_review_rules"),0);
  await consent.locator("summary").press("Enter");
  await consent.getByText(/Priorize riscos/).waitFor();
  await page.keyboard.press("Escape");
  await confirm(custom, "Automática");
  await page.locator(".auto-quota").getByText(/0 de 3/).waitFor();
  assert.equal(await calls("poll_review_rules"),1);
  assert.equal(await calls("analyze_review"),0);
  await page.clock.fastForward(300_001);
  await page.waitForFunction(()=>window.__calls.poll_review_rules===2);
  await button("Pausar tudo").click();
  await page.getByText(/Pausado. Pedidos que chegarem agora/).waitFor();
  await page.clock.fastForward(300_001);
  assert.equal(await calls("poll_review_rules"),2);
  await back();
  await confirm(custom, "Desligada");
  await button("Retomar").click();
  await page.clock.fastForward(300_001);
  assert.equal(await calls("poll_review_rules"),2);
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  console.log("Automatic review consent, baseline and pause OK");
  if (me) {
    url.search = "?retomar&automacoes&qa-auto&same-origin";
    await page.goto(url.href);
    await nav.click();
    await create(/Montar uma regra/);
    await button("Retorno do QA").click();
    await button("Continuar").click();
    await page.locator(".rule-projects button").nth(1).click();
    await button("Continuar").click();
    await button("Criar desligada").click();
    await confirm(custom, "Perguntar");
    await page.keyboard.press("Escape");
    await button("Tarefas").click();
    await resume(page, "r1");
    await button("Conferir pedido").first().waitFor();
    assert.equal(await calls("pty_write"), 0);
    await button("Conferir pedido").first().click();
    await button("Enviar à sessão").click();
    await page.getByText("Regra atendida").first().waitFor();
    assert.equal(await calls("pty_write"), 2);
    await nav.click();
    await reveal(custom);
    await choose(custom, "Desligada");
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
    await button("Tarefas").click();
    const controls = page.locator(".tasks .feedback-controls");
    const safe = scenario === "account-error";
    if (safe) {
      // O botão do cartão abre Precisa de você naquela tarefa, com o pedido dela.
      for (const key of ["PF-1234", "PI-6034"]) {
        await page.locator(".task-card").filter({ hasText: key }).getByRole("button", { name: /^Resolver/ }).click();
        await page.locator('.inbox-item[aria-current="true"]').filter({ hasText: key }).waitFor();
        await page.locator(".inbox-focus").getByText("Retomar e pedir ajustes").waitFor();
        await button("Tarefas").click();
      }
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
    await offline.getByRole("button",{name:"Tarefas",exact:true}).click();
    await offline.waitForFunction(() => window.__calls.automation_rules_inactive > 0);
    if (me) {
      const controls = offline.locator(".tasks .feedback-controls");
      if (rules) await controls.getByText(/Confira o projeto e a conta/).first().waitFor();
      else {
        await offline.locator(".task-card").filter({ hasText: "Voltou do QA" }).getByRole("button", { name: /^Resolver/ }).click();
        await offline.locator(".inbox-focus").getByText(/Retomar e analisar retorno do QA/).waitFor();
        await offline.getByRole("button",{name:"Tarefas",exact:true}).click();
      }
      await resume(offline, "r1");
      if (!rules) await controls.getByText(/Pedido enviado ao terminal/).first().waitFor();
      else await offline.locator('.tasks .task-card[data-task="r1"]:visible').getByText(/Voltou do QA/).waitFor();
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
  if(me){
    for(const width of [900,1380]){
      await page.setViewportSize({width,height:width===900?600:830});
      url.search="?retomar&comentarios&automacoes";
      await page.goto(url.href);
      await nav.press("Enter");
      await tab("Relatórios").press("Enter");
      await button("Gerar relatório").click();
      await button("Agendar…").press("Enter");
      const dialog=page.locator(".agenda-editor");
      assert.match(await dialog.innerText(),/três dailies/);
      await page.keyboard.press("Escape");
      assert(await button("Agendar…").evaluate(el=>el===document.activeElement));
      await button("Higiene dos meus cards").click();
      const find=button("Buscar projetos");
      if(await find.count()) await find.click();
      await button("Gerar relatório").click();
      await button("Agendar…").press("Enter");
      await dialog.waitFor();
      assert.equal(await dialog.getByRole("checkbox").isChecked(),false);
      await dialog.getByRole("checkbox").press("Space");
      await button("Autorizar redação e ativar").waitFor();
      await dialog.getByRole("checkbox").press("Space");
      assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().bottom<=innerHeight));
      await button("Ativar agenda").press("Enter");
      await button("Concluir").press("Enter");
      await tab("Regras").click();
      await back();
      await page.locator(".auto-line[data-kind=report]").first().click();
      const job=page.locator(".auto-pane .auto-row");
      await job.waitFor();
      assert.match(await job.innerText(),/Só contagens, sem modelo/);
      assert.equal(await job.locator(".auto-modes").count(),0);
      await job.locator(".menu-anchor > button").press("Enter");
      await menuItem(/^Excluir agendamento/).press("Enter");
      await menuItem(/Excluir este agendamento/).press("Enter");
      await job.waitFor({state:"detached"});
      await page.locator("#group-agenda").and(page.locator(":focus")).waitFor();
      assert.equal(await calls("compose_report"),0);
    }
    url.search="?retomar&comentarios&automacoes&agenda&agenda-errors&agenda-blocked";
    await page.goto(url.href);
    await nav.waitFor();
    if (await page.locator(".sidebar[data-collapsed]").count()) await page.locator(".sidebar-top button").first().click();
    const attention=page.locator(".sidebar button").filter({hasText:"Precisa de você"}).first();
    if(await attention.getAttribute("aria-pressed")!=="true")await attention.click();
    await page.clock.fastForward(15_001);
    const proposal=page.locator(".agenda-proposal");
    await page.locator(".inbox-item").filter({hasText:"Meus cards"}).click();
    await proposal.waitFor();
    // A pendência que acabou de aparecer espera um instante antes de aceitar resposta.
    await page.waitForTimeout(500);
    await page.evaluate(()=>{window.__slow=400;});
    await proposal.getByRole("button",{name:"Executar"}).press("Enter");
    await proposal.getByText("Executando…").waitFor();
    assert.equal(await proposal.locator("button:disabled").count(),2);
    await page.evaluate(()=>{window.__slow=0;});
    await proposal.getByText(/Limite de leituras/).waitFor();
    const retry=proposal.getByRole("button",{name:"Tentar de novo"});
    await retry.and(page.locator(":focus")).waitFor();
    await page.waitForTimeout(500);
    await retry.press("Enter");
    await proposal.waitFor({state:"detached"});
    const resultLink=button("Ver resultado");
    await resultLink.and(page.locator(":focus")).waitFor();
    await resultLink.press("Enter");
    await page.locator(".agenda-counts").waitFor();
    assert.equal(await page.getByText(/agenda está em uso/).count(),0);
    assert.match(await page.locator(".agenda-counts").innerText(),/Itens de trabalho/);
    await back();
    await button("Remover agenda bloqueada").press("Enter");
    await page.locator(".auto-confirm:focus").waitFor();
    await button("Cancelar").press("Enter");
    await button("Remover agenda bloqueada").and(page.locator(":focus")).waitFor();
    await button("Remover agenda bloqueada").press("Enter");
    await button("Confirmar remoção").press("Enter");
    await page.getByText(/Agenda bloqueada 1/).waitFor({state:"detached"});
    await page.locator("#group-agenda").and(page.locator(":focus")).waitFor();
    await create(/Agendar um relatório/);
    await button("Gerar relatório").click();
    await button("Ativar agenda").waitFor();
    await page.keyboard.press("Escape");
    console.log("Team preview, private scheduling, proposals, explicit consent and stop OK");
  } else assert.equal(await calls("routine_agenda"),0);
  const beforeSlot=await page.evaluate(()=>new Date(2026,11,21,8,59,30).getTime());
  await page.clock.setSystemTime(beforeSlot);
  url.search="?retomar&comentarios&automacoes&agenda&agenda-retry";
  await page.goto(url.href);
  await nav.press("Enter");
  await create(/Criar um lembrete/);
  assert.equal(await page.getByRole("combobox",{name:"Evento",exact:true}).inputValue(),"weekday");
  await page.getByLabel("Nome da regra",{exact:true}).fill("Check daily");
  await page.getByLabel("Hora local",{exact:true}).fill("09:00");
  await button("Continuar").click();
  await page.locator(".rule-projects button").first().click();
  await button("Continuar").click();
  await button("Criar desligada").click();
  await confirm(row("Check daily"),"Agendada");
  assert.equal(await calls("pty_write"),0);
  const inbox=page.locator(".sidebar button").filter({hasText:"Precisa de você"}).first();
  if(await page.locator(".sidebar[data-collapsed]").count()) await page.locator(".sidebar-top button").first().click();
  await inbox.click();
  await page.clock.fastForward(35_000);
  assert.equal(await calls("claim_reminder"),0);
  await page.clock.fastForward(15_100);
  const notifications=page.locator(".inbox-item").filter({hasText:/Check daily|Meus cards/});
  await notifications.filter({hasText:"Check daily"}).waitFor();
  if(me)await notifications.filter({hasText:"Meus cards"}).waitFor();
  await page.clock.fastForward(15_100);
  assert.equal(await calls("claim_reminder"),1);
  assert.equal(await notifications.count(),me?2:1);
  if(!me)assert.equal(await calls("routine_agenda"),0);
  console.log("Weekday reminder and scheduled start recover once after a transient failure");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
