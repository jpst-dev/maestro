// Lateral na prévia: árvore com o número do card, recolher, renomear, paradas, projetos, barra inferior e trilho.
//   npx vite --mode me --port 1420 e node scripts/sidebar-preview.mjs
//   npx vite --port 1420 e node scripts/sidebar-preview.mjs --personal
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (text) => page.locator(".session-row").filter({ hasText: text });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const title = () => page.locator(".task-header h1").textContent();
  const bar = page.getByRole("contentinfo", { name: "Status do Maestro" });
  const fits = async () => {
    assert.equal(await bar.count(), 1);
    const { x, y, width, height } = await bar.boundingBox();
    assert.equal(x, 0);
    assert.equal(width, page.viewportSize().width);
    assert.equal(y + height, page.viewportSize().height);
    // A prévia aparece na camada de dicas, sem ampliar a área clicável do trilho.
    assert(await page.locator(".sidebar[data-collapsed] button").evaluateAll((buttons) => buttons.every((button) => {
      const bounds = button.getBoundingClientRect();
      const rail = button.closest(".sidebar").getBoundingClientRect();
      return bounds.left >= rail.left && bounds.right <= rail.right;
    })));
    assert.deepEqual(await page.locator(".sidebar:not([data-collapsed]), .project-list, .statusbar").evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)), []);
  };
  const open = async (search) => {
    url.search = search;
    if (!me && page.url() !== "about:blank") {
      assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(key => key.startsWith("mepro_"))), []);
    }
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
  };

  await open(me ? "?demo&paradas" : "?vitrine&paradas");
  await page.waitForFunction(() => document.querySelector(".tree-heading[aria-expanded]"));
  await fits();

  if (me) {
    // PDD, história e tarefa: cada nível com o seu número.
    const pdd = page.locator(".work-group").first();
    assert.match(await pdd.locator(".work-toggle").innerText(), /PDD\s+PI-5877/);
    assert.match(await pdd.locator(".story-toggle").first().innerText(), /PI-6023/);
    // A árvore já existe quando a prévia ainda está carregando os pedidos do agente.
    await page.locator(".chat-perm").first().waitFor();
    assert.match(await row("PF-1234").innerText(), /Pede autorização/);
    assert.match(await row("PI-6037").innerText(), /Pede resposta/);
    await page.getByText("Dividir em tarefas").waitFor();
    // Clicar no PDD só recolhe: a página do centro não muda, e a contagem aparece.
    const before = await title();
    await pdd.locator(".work-toggle").press("Enter");
    assert.equal(await pdd.locator(".session-row").count(), 0);
    assert.equal(await title(), before);
    assert.match(await pdd.locator(".work-toggle").getAttribute("aria-label"), /precisam de você.*erro/);
    assert.equal(await pdd.locator(".tree-count").count(), 1);
    await page.reload();
    await page.locator(".task-header h1").waitFor();
    assert.equal(await pdd.locator(".session-row").count(), 0);
    // A busca abre a tarefa de um grupo recolhido, e o grupo mostra que ela está ali.
    await page.keyboard.press("Control+Shift+K");
    await page.getByRole("combobox", { name: "Buscar ou executar" }).fill("6037");
    await page.keyboard.press("Enter");
    await pdd.locator(".work-toggle[data-holds]").waitFor();
    const locate = button("Localizar sessão atual");
    await locate.click();
    await page.locator('button.session-row[aria-current]:focus').filter({ hasText: "PI-6037" }).waitFor();
    const ids = () => page.locator(".session-row").evaluateAll(rows => rows.map(el => el.dataset.session).sort());
    const initial = await ids();
    const group = page.getByRole("button", { name: /^Agrupar sessões/ });
    await group.press("Enter");
    await page.getByRole("menuitemradio", { name: "Projeto", exact: true }).click();
    assert(await group.evaluate(el => el === document.activeElement));
    assert.deepEqual(await ids(), initial);
    assert.equal(await row("PI-6037").getAttribute("aria-current"), "page");
    await button("Recolher grupos").click();
    assert.equal(await page.locator(".tree-node[data-holds]").count(), 1);
    await locate.press("Enter");
    await page.locator('button.session-row[aria-current]:focus').filter({ hasText: "PI-6037" }).waitFor();
    assert.equal(await page.locator(".tree-node[aria-expanded=true]").count(), 1);
    await group.click();
    await page.getByRole("menuitemradio", { name: "PDD e bug", exact: true }).click();
    assert.deepEqual(await ids(), initial);
    console.log("Tree, numbers and folding OK");
  }

  // Paradas: recolhidas no fim; a que está aberta volta para a árvore.
  const parked = page.locator("button.tree-heading").filter({ hasText: /paradas? há dias/ });
  const calm = me ? "Retomar conversas" : "Investigar lentidão";
  assert.match(await parked.innerText(), /2 paradas há dias/);
  assert.equal(await row(calm).count(), 0);
  await parked.click();
  await row(calm).click();
  await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent.includes(t), calm);
  assert.match(await parked.innerText(), /1 parada/);
  assert.equal(await row(calm).getAttribute("aria-current"), "page");
  await parked.click();
  console.log("Parked tasks OK");

  // Renomear com F2, cancelar com Esc, e as opções pelo botão direito.
  await row(calm).press("F2");
  await page.getByLabel("Nome da sessão").fill("Outro nome");
  await page.getByLabel("Nome da sessão").press("Escape");
  assert.equal(await row("Outro nome").count(), 0);
  await row(calm).press("F2");
  await page.getByLabel("Nome da sessão").fill("Outro nome");
  await page.getByLabel("Nome da sessão").press("Enter");
  assert(await row("Outro nome").evaluate(el => el === document.activeElement));
  await row("Outro nome").click({ button: "right" });
  await page.getByRole("menuitem", { name: /Renomear/ }).waitFor();
  await page.keyboard.press("Escape");
  console.log("Rename and context menu OK");

  // Projetos: fechados no começo, com as mesmas ações de antes.
  await page.locator("button.tree-heading").filter({ hasText: "Projetos" }).click();
  await page.locator(".project-row").first().scrollIntoViewIfNeeded();
  assert(await page.locator(".project-row").count() >= 3);
  await page.locator(".project-row").first().hover();
  await page.locator(".project-row").first().getByRole("button", { name: /^Nova tarefa em / }).click();
  await page.locator("dialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await fits();
  console.log("Projects OK");

  // A sessão aberta e o texto pertencem à conversa, mesmo quando a árvore muda.
  await open(me ? "?demo" : "?vitrine");
  if (me) await row("PI-6034").click();
  await page.locator('.session-area [data-tab="chat"]').click();
  const draft = page.getByRole("textbox", { name: "Mensagem para o Claude" });
  await draft.fill("Rascunho da sessão atual");
  const active = page.locator('.session-row[aria-current]');
  const id = await active.getAttribute("data-session");
  await button("Recolher grupos").click();
  await button("Localizar sessão atual").click();
  await page.locator(".session-row:focus").waitFor();
  assert.equal(await active.getAttribute("data-session"), id);
  await active.press("Home");
  const first = page.locator(".tree-node").first();
  assert(await first.evaluate(el => el === document.activeElement));
  await first.press("ArrowLeft");
  assert.equal(await first.getAttribute("aria-expanded"), "false");
  await first.press("ArrowRight");
  assert.equal(await first.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Control+Shift+L");
  const mini = page.locator('.rail-session[aria-current]');
  await mini.hover();
  const tip = page.getByRole("tooltip");
  await tip.waitFor();
  if (me) assert.match(await tip.innerText(), /MR !418[\s\S]*feature\/PI-6034/);
  await page.keyboard.press("Escape");
  await tip.waitFor({state: "hidden"});
  await mini.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await tip.waitFor();
  assert(await mini.evaluate(el => el === document.activeElement));
  // F2 no trilho só expande durante a edição, inclusive para uma sessão não selecionada.
  const input = page.getByLabel("Nome da sessão");
  const savedRail = () => page.evaluate(() => localStorage.getItem("sidebarCollapsed"));
  const other = page.locator('.rail-session:not([aria-current])').filter({ hasNotText: "Coordenação" }).last();
  const otherId = await other.getAttribute("data-session");
  for (const [target, key] of [[mini, "Escape"], [other, "Enter"]]) {
    await target.press("F2");
    await input.fill("Edição pelo trilho");
    assert.equal(await savedRail(), "1");
    await input.press(key);
    await target.and(page.locator(":focus")).waitFor();
    assert.equal(await savedRail(), "1");
    assert.equal(await mini.getAttribute("data-session"), id);
  }
  assert.match(await other.getAttribute("aria-label"), /Edição pelo trilho/);
  assert.equal(await other.getAttribute("data-session"), otherId);
  await mini.press("F2");
  await input.fill("Parcial");
  await input.press("Control+Shift+L");
  await mini.waitFor();
  await draft.fill("");
  await page.keyboard.type("ola ");
  await page.keyboard.press("Control+Shift+L");
  await active.waitFor();
  await page.keyboard.type("mundo");
  assert.equal(await draft.inputValue(), "ola mundo");
  assert.equal(await savedRail(), "0");
  await active.press("F2");
  assert.equal(await input.inputValue(), "Parcial");
  await draft.focus();
  await active.waitFor();
  assert.doesNotMatch(await active.innerText(), /Parcial|mundo/);
  assert.equal(await savedRail(), "0");
  await draft.fill("Rascunho da sessão atual");
  console.log("Temporary rename and interrupted Chat typing OK");
  await page.locator(".session-row:not([aria-current])").first().click();
  await page.locator(`[data-session="${id}"]`).click();
  assert.equal(await draft.inputValue(), "Rascunho da sessão atual");

  const splitter = page.locator(".splitter-sidebar");
  const width = async (n) => {
    assert.equal(await splitter.getAttribute("aria-valuenow"), String(n));
    assert.equal((await page.locator(".sidebar").boundingBox()).width, n);
    assert(await page.locator(".sidebar-search span").evaluate(el => el.scrollWidth <= el.clientWidth));
    await fits();
  };
  await splitter.press("Shift+ArrowLeft");
  await width(220);
  await splitter.press("ArrowRight");
  await width(236);
  const split = await splitter.boundingBox();
  await page.mouse.move(split.x, 250);
  await page.mouse.down();
  await page.mouse.move(550, 250);
  await page.mouse.up();
  await width(480);
  await splitter.dblclick();
  await width(280);
  console.log("Locate, arrows, rail, draft and resize OK");

  // A edição pertence à sessão mesmo quando o trilho substitui a árvore.
  await page.setViewportSize({ width: 1001, height: 600 });
  await open(me ? "?demo" : "?vitrine");
  if (await button("Mostrar a barra lateral").count()) await button("Mostrar a barra lateral").click();
  await button("Localizar sessão atual").click();
  await page.locator("button.session-row[aria-current]:focus").waitFor();
  const source = page.locator("button.session-row:not([data-kind])").first();
  const sourceId = await source.getAttribute("data-session");
  const original = await source.locator(".session-title").innerText();
  await source.press("F2");
  await input.fill("Rascunho atravessando o limite");
  await page.setViewportSize({ width: 1000, height: 600 });
  await button("Mostrar a barra lateral").click();
  await page.locator(".sidebar input:focus").waitFor();
  assert.equal(await input.inputValue(), "Rascunho atravessando o limite");
  await input.press("Escape");
  assert.equal(await source.locator(".session-title").innerText(), original);
  await page.setViewportSize({ width: 900, height: 600 });
  await source.press("F2");
  await input.fill("Título confirmado");
  await input.press("Control+Shift+L");
  await page.locator(".sidebar[data-collapsed]").waitFor();
  await page.keyboard.press("Control+Shift+L");
  await page.locator(".sidebar input:focus").waitFor();
  assert.equal(await input.inputValue(), "Título confirmado");
  await input.press("Enter");
  await page.locator(`button.session-row[data-session="${sourceId}"]:focus`).filter({ hasText: "Título confirmado" }).waitFor();
  assert.equal(await row("Título confirmado").count(), 1);
  console.log("Rename survives overlay and rail OK");

  // Cada página tem um botão equivalente no trilho. A fila escolhe seu próprio foco.
  const showSidebar = async () => {
    await button("Mostrar a barra lateral").click();
    await page.locator(".sidebar:not([data-collapsed]) .sidebar-top button:focus").waitFor();
  };
  // Um quadro agendado antes da escolha de uma linha não pode tomar o foco de volta.
  const session = me ? "r6" : "v1"; // PI-6034 ou LOJA-142
  const railSession = page.locator(`.rail-session[data-session="${session}"]`);
  const currentRow = page.locator(`button.session-row[data-session="${session}"]`);
  const query = me ? "?demo&cards" : "?vitrine";
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await open(query);
  await railSession.click();
  for (const delay of [true, false]) {
    await page.evaluate(({ id, delay }) => {
      const raf = window.requestAnimationFrame;
      const queued = [];
      if (delay) window.requestAnimationFrame = cb => queued.push(cb);
      document.querySelector(".sidebar-top button").click();
      queueMicrotask(() => {
        document.querySelector(`button.session-row[data-session="${id}"]`).focus();
        window.requestAnimationFrame = raf;
        queued.forEach(cb => raf(cb));
      });
    }, { id: session, delay });
    await frames();
    assert(await currentRow.evaluate(el => el === document.activeElement));
    await page.keyboard.press("F2");
    await input.press("Escape");
    await page.keyboard.press("Control+Shift+L");
    await railSession.waitFor();
  }

  const palette = page.getByRole("combobox", { name: "Buscar ou executar" });
  const pick = async key => {
    await button("Buscar").press("Enter");
    await palette.fill(key);
    await palette.press("Enter");
    await palette.waitFor({ state: "hidden" });
  };
  // F2 no trilho: o alvo precisa sobreviver até o mouse soltar, mesmo com um quadro entre os eventos.
  const otherSession = me ? "r7" : "v2";
  const nav = page.locator(".nav-attention");
  const tabs = page.locator('.session-area [data-tab="terminal"]');
  const board = button("Tarefas");
  const searchButton = button("Buscar");
  const renamed = async (name) => {
    await railSession.press("F2");
    await input.fill(name);
  };
  const fromRail = async () => {
    await open(query);
    if (await currentRow.count()) await page.keyboard.press("Control+Shift+L");
    await railSession.click();
    await page.locator('.session-area [data-tab="chat"]').click();
    await draft.fill("Texto sem envio");
  };
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 600 });
    const targets = [
      ["Tarefas", board], ["Buscar", searchButton],
      ["Sessão", page.locator(`button.session-row[data-session="${otherSession}"]`)],
    ];
    if (width === 1440) targets.push(["Fila", nav], ["MRs", page.locator(".nav-mrs")], ["Aba", tabs], ["Chat", draft]);
    for (const [name, target] of targets) {
      await fromRail();
      const title = `Teste ${name} ${width}`;
      const saved = await savedRail();
      await renamed(title);
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await frames();
      await page.mouse.up();
      await railSession.waitFor();
      assert.equal(await savedRail(), saved);
      assert((await railSession.getAttribute("aria-label")).includes(title), title);
      if (name === "Buscar") {
        await palette.and(page.locator(":focus")).waitFor();
        await page.keyboard.press("Escape");
        await searchButton.and(page.locator(":focus")).waitFor();
      } else if (name === "Fila") {
        await page.locator(".inbox-item:focus").waitFor();
      } else if (name === "Sessão" || name === "Aba") {
        await page.locator(".session-area .xterm-helper-textarea:focus").waitFor({ state: "attached" });
        assert.equal(await mini.getAttribute("data-session"), name === "Sessão" ? otherSession : session);
      } else if (name === "Chat") {
        assert(await draft.evaluate(el => el === document.activeElement));
        assert.equal(await draft.inputValue(), "Texto sem envio");
      } else {
        await target.and(page.locator("[aria-pressed=true]:focus")).waitFor();
      }
    }
    await fromRail();
    for (const key of ["Tab", "Shift+Tab"]) {
      await renamed(key);
      await input.press(key);
      await railSession.and(page.locator(":focus")).waitFor();
      assert.equal(await railSession.getAttribute("aria-current"), "page");
      assert((await railSession.getAttribute("aria-label")).includes(key));
    }
  }
  console.log("First click, Tab and Shift+Tab after temporary rename OK");

  const cancelDialog = async (name, width) => {
    if (await railSession.count()) await showSidebar();
    await button(name).press("Enter");
    await page.locator("dialog[open]:focus-within").waitFor();
    if (width !== page.viewportSize().width) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 600 });
      await frames();
      assert(await page.locator("dialog[open]:focus-within").count());
    }
    await page.keyboard.press("Escape");
    await page.locator(width <= 1000 ? ".sidebar[data-collapsed]" : ".sidebar:not([data-collapsed])").waitFor();
    await button(name).and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Tab");
    const next = name === "Nova tarefa" ? button("Buscar") : page.locator(".nav-attention");
    assert(await next.evaluate(el => el === document.activeElement), `${width}, ${name}`);
  };
  for (const width of [1440, 1141, 1140, 1001, 1000, 900]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 600 });
    await open(query);
    if (await railSession.count()) {
      const saved = await savedRail();
      await railSession.press("F2");
      await input.press("Escape");
      await railSession.and(page.locator(":focus")).waitFor();
      assert.equal(await savedRail(), saved);
    }
    for (const name of ["Nova tarefa", "Buscar"]) await cancelDialog(name, width);
  }
  for (const name of ["Nova tarefa", "Buscar"]) {
    await cancelDialog(name, 1440);
    await cancelDialog(name, 900);
    await page.setViewportSize({ width: 1001, height: 600 });
    await frames();
    await cancelDialog(name, 1000);
    await page.setViewportSize({ width: 900, height: 600 });
  }
  // Nova tarefa de um projeto e resultados sem mudança de página.
  await showSidebar();
  const projects = page.locator("button.tree-heading").filter({ hasText: "Projetos" });
  if (await projects.getAttribute("aria-expanded") !== "true") await projects.press("Enter");
  await page.locator('.project-row [aria-label^="Nova tarefa em"]').first().press("Enter");
  await page.locator("dialog.new-task-dialog[open]:focus-within").waitFor();
  await page.keyboard.press("Escape");
  await page.locator('.sidebar[data-collapsed] button[aria-label="Nova tarefa"]:focus').waitFor();
  await page.keyboard.press("Tab");
  assert(await searchButton.evaluate(el => el === document.activeElement));
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__, invoke = tauri.invoke;
    window.sidebarLinks = [];
    tauri.invoke = (command, ...args) => {
      if (command !== "plugin:opener|open_url") return invoke(command, ...args);
      window.sidebarLinks.push(args[0].url);
      return Promise.resolve();
    };
  });
  for (const external of [false, true]) {
    await showSidebar();
    await searchButton.press("Enter");
    await palette.fill(external ? (me ? "PI-6034" : "LOJA-138") : "Tema Café");
    const option = page.locator(external ? '.palette [data-kind="mr"]' : '.palette [data-kind="action"]').first();
    await option.waitFor();
    const index = Number((await option.getAttribute("id")).split("-")[1]);
    for (let i = 0; i < index; ++i) await palette.press("ArrowDown");
    assert.equal(await option.getAttribute("aria-selected"), "true");
    await palette.press("Enter");
    await page.locator('.sidebar[data-collapsed] button[aria-label="Buscar"]:focus').waitFor();
    await page.keyboard.press("Tab");
    assert(await nav.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator("html").getAttribute("data-theme"), "cafe");
  }
  const openedLinks = await page.evaluate(() => window.sidebarLinks);
  assert.equal(openedLinks.length, 1);
  assert.match(openedLinks[0], me ? /418/ : /87/);
  console.log("Project dialog, theme and intercepted external link OK");

  await railSession.click();
  await page.locator('.session-area [data-tab="chat"]').click();
  await draft.fill("Busca sem envio");
  // Abrir a sobreposição a partir do Chat não significa abandonar a edição ao recolher.
  await draft.press("Control+Shift+L");
  await currentRow.press("F2");
  await input.fill("Retomada direta");
  await input.press("Control+Shift+L");
  await page.locator(".sidebar[data-collapsed] .sidebar-top button:focus").waitFor();
  await page.keyboard.press("Control+Shift+L");
  await input.and(page.locator(":focus")).waitFor();
  assert.equal(await input.inputValue(), "Retomada direta");
  await button("Buscar").focus();
  assert.doesNotMatch(await currentRow.innerText(), /Retomada direta/);
  await page.keyboard.press("Control+Shift+L");
  await railSession.waitFor();
  await draft.press("Control+Shift+K");
  await palette.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  await showSidebar();
  await pick("Nova tarefa");
  await page.locator("dialog.new-task-dialog[open]:focus-within").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  await button("Buscar").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  assert(await page.locator(".nav-attention").evaluate(el => el === document.activeElement));
  await showSidebar();
  const key = me ? "PI-6034" : "LOJA-142";
  await pick(key);
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "Busca sem envio");
  assert.equal(await railSession.getAttribute("aria-current"), "page");
  await page.keyboard.press("Tab");
  assert(await button("Anexar arquivos").evaluate(el => el === document.activeElement));
  await showSidebar();
  await pick(me ? "PI-6037" : "LOJA-138");
  await page.locator(".session-area .xterm-helper-textarea:focus").waitFor({ state: "attached" });
  assert.equal(await mini.getAttribute("data-session"), me ? "r7" : "v2");
  await showSidebar();
  await pick(me ? "PI-6037" : "LOJA-138");
  await page.locator(".session-area .xterm-helper-textarea:focus").waitFor({ state: "attached" });
  await showSidebar();
  await pick("Precisa de você");
  await page.locator(".inbox-item:focus").waitFor();
  console.log("Dialog origins, search results, rapid focus and width boundaries OK");
  await open(query);
  await railSession.click();
  const chat = page.locator('.session-area [data-tab="chat"]');
  await chat.click();
  const message = "Rascunho sem envio ao voltar à sessão";
  await draft.fill(message);
  // O xterm consome Tab. Interceptar os dados antes do PTY fictício e rejeitar qualquer outro envio.
  await page.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__, invoke = tauri.invoke;
    window.sidebarWrites = [];
    tauri.invoke = (command, ...args) => {
      if (command !== "pty_write") return invoke(command, ...args);
      window.sidebarWrites.push([args[0].id, args[0].data]);
      return Promise.resolve();
    };
  });
  const terminalInput = page.locator(".session-area .xterm-helper-textarea:focus");
  const links = [
    ['[aria-label="Tarefas"]', "B"], [".nav-mrs", "W"], [".nav-cards", "W"],
    [".nav-attention", "E"], [".nav-automations", "W"],
  ];
  for (const mode of ["chat", "terminal"]) {
    await page.locator(`.session-area [data-tab="${mode}"]`).click();
    for (const [link, shortcut] of links) {
      const target = link.startsWith("[") ? button("Tarefas") : page.locator(link);
      for (const key of ["Enter", `Control+Shift+${shortcut}`]) {
        const scenario = `${mode}, ${link}, ${key}`;
        await showSidebar();
        await target.press("Enter");
        if (link === ".nav-attention") {
          await page.locator(".inbox-item:focus").waitFor();
        } else if (link === ".nav-automations") {
          await page.locator(".sidebar:not([data-collapsed]) .nav-automations[aria-pressed=true]:focus").waitFor();
          await page.keyboard.press("Tab");
          assert(await page.locator(".sidebar :focus:not(.nav-automations)").count(), scenario);
        } else {
          await page.locator(`.sidebar[data-collapsed] > button${link}[aria-pressed=true]:focus`).waitFor();
          await page.keyboard.press("Tab");
          assert(await page.locator(`.sidebar[data-collapsed] > button${link} + :is(button:focus, .rail-scroll:focus-within)`).count(), scenario);
        }
        if (link !== ".nav-automations") await showSidebar();
        if (key === "Enter") await target.press(key);
        else await page.keyboard.press(key);
        await page.locator(".session-area").waitFor();
        const field = mode === "chat" ? draft.and(page.locator(":focus")) : terminalInput;
        await field.waitFor({ state: "attached" });
        assert.equal(await railSession.getAttribute("aria-current"), "page", scenario);
        assert.deepEqual(await page.evaluate(() => window.sidebarWrites), [], scenario);
        await page.keyboard.press("Tab");
        if (mode === "chat") {
          assert(await button("Anexar arquivos").evaluate(el => el === document.activeElement), scenario);
          assert.equal(await draft.inputValue(), message, scenario);
        } else {
          assert.equal(await terminalInput.count(), 1, scenario);
        }
        assert.deepEqual(await page.evaluate(() => window.sidebarWrites.splice(0)), mode === "chat" ? [] : [[session, "\t"]], scenario);
        assert.equal(await railSession.getAttribute("aria-current"), "page", scenario);
      }
    }
  }
  await chat.click();
  assert.equal(await draft.inputValue(), message);
  console.log("Page navigation, session focus, next Tab and draft OK");

  // Automações também pode ter sido aberta sobre outra página, com foco próprio.
  const automations = page.locator(".nav-automations");
  const search = page.locator(".board-search input");
  for (const fromQueue of [false, true]) {
    await showSidebar();
    await (fromQueue ? page.locator(".nav-attention") : button("Tarefas")).press("Enter");
    if (fromQueue) await page.locator(".inbox-item:focus").waitFor();
    else await search.fill(me ? "6034" : "LOJA");
    if (fromQueue) await showSidebar();
    await automations.press("Enter");
    await page.locator(".nav-automations[aria-pressed=true]:focus").waitFor();
    await automations.press("Enter");
    if (fromQueue) await page.locator(".inbox-item:focus").waitFor();
    else {
      await page.locator(".nav-automations[aria-pressed=false]:focus").waitFor();
      assert.equal(await search.inputValue(), me ? "6034" : "LOJA");
    }
  }
  assert.deepEqual(await page.evaluate(() => window.sidebarWrites), []);

  // O centro coberto não deve responder a atalhos de página ou aprovar uma ação.
  await page.setViewportSize({ width: 900, height: 600 });
  for (const [link, item, detail] of [[".nav-cards", "article [data-card]", ".card-pane"], [".nav-mrs", ".mr-open", ".mr-pane"]]) {
    await open(me ? "?demo&cards" : "?vitrine");
    await page.locator(link).click();
    await page.locator(item).first().click();
    await page.locator(detail).waitFor();
    await showSidebar();
    await page.keyboard.press("Escape");
    await button("Mostrar a barra lateral").waitFor();
    assert(await page.locator(detail).isVisible());
  }
  await open(me ? "?demo" : "?vitrine");
  if (!me) await page.evaluate(() => window.preview.permission("v1", "bash"));
  await page.evaluate(s => window.preview.activity(s, "input", "Quer rodar um comando", "Bash"), me ? "r1" : "v1");
  await showSidebar();
  await page.locator(".nav-attention").click();
  await page.locator(".inbox-item:focus").waitFor();
  await page.locator(".inbox-item").first().click();
  await page.locator(".inbox-focus .chat-perm").waitFor();
  await page.waitForTimeout(500);
  await showSidebar();
  await page.evaluate(() => {
    window.coveredClicks = 0;
    document.querySelector(".inbox-focus").addEventListener("click", e => {
      e.preventDefault();
      e.stopImmediatePropagation();
      window.coveredClicks++;
    }, true);
  });
  const selected = page.locator('.inbox-item[aria-current="true"]');
  const previous = await selected.innerText();
  for (const key of ["1", "e", "Enter", "j"]) await splitter.press(key);
  assert.equal(await page.evaluate(() => window.coveredClicks), 0);
  assert.equal(await selected.innerText(), previous);
  await page.keyboard.press("Escape");
  await button("Mostrar a barra lateral").waitFor();
  await page.locator(".sidebar-top button:focus").waitFor();
  await page.mouse.move(780, 123);
  // A rolagem automática ao focar um extremo não deve cancelar a dica pendente.
  const railRows = page.locator(".rail-session");
  await railRows.nth(1).focus();
  for (const key of ["End", "Home"]) {
    await page.keyboard.press(key);
    await tip.waitFor();
    const target = key === "End" ? railRows.last() : railRows.first();
    assert(await target.evaluate(el => el === document.activeElement));
    assert.equal(await tip.textContent(), await target.locator("[data-tip-content]").textContent());
    assert(await tip.locator("strong").isVisible());
    const rect = await tip.boundingBox();
    assert(rect.y >= 0 && rect.y + rect.height <= 600);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Covered queue and details ignore page shortcuts OK");

  // Recolher a lateral mantém a versão e o uso do plano na mesma barra.
  await page.clock.install();
  await open(me ? "?demo&atualizar" : "?vitrine&atualizar");
  const update = bar.getByRole("button", { name: "Atualizar para 0.2.0" });
  await update.waitFor({ timeout: 9000 });
  for (const collapsed of [false, true]) {
    if (collapsed) {
      await page.keyboard.press("Control+Shift+L");
      await page.locator(".sidebar[data-collapsed]").waitFor();
      assert(await page.locator(".rail-session").count() > 3);
    }
    await fits();
    assert(await update.isVisible());

    // Do topo da lateral, a barra deve ser alcançável sem passar pelo terminal ou sair da janela.
    const top = page.locator(".sidebar button").first();
    await top.focus();
    const controls = bar.locator("button, [tabindex='0']");
    for (const control of (await controls.all()).reverse()) {
      await page.keyboard.press("Shift+Tab");
      assert(await control.evaluate((el) => el === document.activeElement));
    }
    if (me) assert.match(await bar.innerText(), /5 h\s+\d+%\s+Semana\s+\d+%/);
  }

  // Sem outra leitura, o limite vencido deve zerar também com a lateral recolhida.
  await page.evaluate((id) => window.preview.usage(id, {
    model: "Test", fiveHour: { usedPercentage: 94, resetsAt: Math.floor(Date.now() / 1000) + 15 }, sevenDay: null,
  }), me ? "r1" : "v1");
  const usage = bar.locator(".statusbar-usage");
  await bar.getByRole("img", { name: /Limite de 5 horas: 94% usado/ }).waitFor();
  assert.equal(await usage.getAttribute("data-level"), "high");
  await page.clock.fastForward(31_000);
  await bar.getByRole("img", { name: /Limite de 5 horas: 0% usado.*Reiniciou/ }).waitFor();
  assert.equal(await usage.getAttribute("data-level"), "ok");

  await page.locator('.session-area [data-tab="terminal"]').click();
  const settings = button("Configurações");
  await settings.press("Enter");
  await page.locator(".settings-nav").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".settings-nav").waitFor({ state: "hidden" });
  // O botão ainda está na barra. O terminal não deve roubar seu foco.
  await settings.and(page.locator(":focus")).waitFor();
  await settings.press("Enter");
  await page.locator(".settings-nav button").first().focus();
  await page.keyboard.press("Escape");
  await page.locator(".settings-nav").waitFor({ state: "hidden" });
  // Mesmo saindo das abas, o foco volta ao botão que abriu as Configurações.
  await settings.and(page.locator(":focus")).waitFor();
  console.log("Status bar and rail OK");

  await page.setViewportSize({ width: 900, height: 600 });
  await open(me ? "?demo&paradas" : "?vitrine&paradas");
  const center = page.locator(".main-column");
  const bounds = await center.boundingBox();
  await page.keyboard.press("Control+Shift+L");
  await button("Recolher a barra lateral").waitFor();
  assert.deepEqual(await center.boundingBox(), bounds);
  await page.locator(".session-row").first().press("Enter");
  await button("Mostrar a barra lateral").waitFor();
  await page.keyboard.press("Control+Shift+L");
  await page.keyboard.press("Escape");
  await button("Mostrar a barra lateral").waitFor();
  await fits();

  // O aviso de saída fica no centro da tela, que precisa voltar a receber foco.
  await settings.click();
  await page.locator(".settings-nav").getByRole("tab", { name: "Prompts", exact: true }).click();
  const template = page.locator("#template-text");
  await template.fill("Texto ainda não salvo");
  await showSidebar();
  await page.keyboard.press("Control+Shift+L");
  await page.locator(".sidebar[data-collapsed] .sidebar-top button:focus").waitFor();
  assert.equal(await template.inputValue(), "Texto ainda não salvo");
  for (const action of ["Continuar editando", "Descartar"]) {
    await button("Mostrar a barra lateral").click();
    await page.locator(".session-row").nth(1).click();
    const warning = page.getByRole("alertdialog", { name: "Alterações não salvas" });
    await warning.waitFor();
    await page.keyboard.press("Control+Shift+L");
    assert(await warning.isVisible());
    assert(await button("Mostrar a barra lateral").isVisible());
    assert.equal(await center.getAttribute("inert"), null);
    await warning.getByRole("button", { name: action, exact: true }).click();
    if (action === "Continuar editando") assert.equal(await template.inputValue(), "Texto ainda não salvo");
  }
  await page.locator(".settings-page").waitFor({ state: "detached" });
  await button("Mostrar a barra lateral").waitFor();
  // O pedido substitui o campo. Durante a digitação recente, o cartão não pode tomar o foco.
  // Fixar só o relógio da prévia mantém o caso dentro dos 1500 ms mesmo em máquinas lentas.
  await page.clock.setFixedTime(new Date());
  for (const recent of [true, false]) {
    await open(me ? "?demo&cards" : "?vitrine");
    await railSession.click();
    await chat.click();
    await draft.waitFor();
    if (recent) await draft.press("x");
    await page.evaluate(async id => {
      await window.preview.permission(id, "bash");
      await window.preview.activity(id, "input", "Quer rodar um comando", "Bash");
    }, session);
    const card = page.locator(".session-area .chat-perm");
    await card.waitFor();
    if (recent) assert(!await card.evaluate(el => el.contains(document.activeElement)));
    else await card.and(page.locator(":focus")).waitFor();
    const actions = () => page.evaluate(() => [window.__calls.permission_respond ?? 0, window.__calls.pty_write ?? 0]);
    const before = await actions();
    await showSidebar();
    await pick(key);
    await railSession.and(page.locator(":focus")).waitFor();
    assert.deepEqual(await actions(), before);
    for (const target of [automations, button("Tarefas")]) {
      await showSidebar();
      await target.press("Enter");
      if (target === automations) {
        // A última escolha salva em 1440 px foi o trilho.
        await page.locator(".sidebar[data-collapsed] .nav-automations[aria-pressed=true]:focus").waitFor();
      } else {
        await page.locator(".sidebar[data-collapsed] > button[aria-pressed=true]:focus").waitFor();
        await showSidebar();
      }
      await target.press("Enter");
      await card.waitFor();
      // O pedido já estava na tela. A volta mantém o foco no trilho, mesmo sem digitação recente.
      await railSession.and(page.locator(":focus")).waitFor();
      assert.equal(await railSession.getAttribute("aria-current"), "page");
      assert.deepEqual(await actions(), before);
    }
  }
  console.log("Permission focus with and without recent typing OK");
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((key) => key.startsWith("mepro_"))), []);
  assert.deepEqual(errors, []);
  console.log("Minimum window OK");
} finally {
  await browser.close();
}
