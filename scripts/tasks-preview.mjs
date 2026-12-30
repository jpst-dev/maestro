// Página Tarefas na prévia: visões, faixa, entrega, agrupamento, retorno e teclado.
//   npx vite --mode me --port 1420 e node scripts/tasks-preview.mjs
//   npx vite --port 1420 e node scripts/tasks-preview.mjs --personal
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
// Clique nas coordenadas reais. Um controle coberto pela etapa ainda tem um retângulo válido.
async function checkWrappedTools(width, sidebar) {
  const page = await browser.newPage({ viewport: { width, height: 600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7000);
  try {
    await page.addInitScript(value => localStorage.setItem("sidebarWidth", String(value)), sidebar);
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
    await page.keyboard.press("Control+Shift+B");
    const tools = page.locator(".tasks .list-tools");
    const search = tools.locator("input[type=search]");
    const list = tools.locator("[data-view=list]");
    const stage = page.locator("[data-stage=after] .task-head button");
    await tools.waitFor();
    if (await page.locator(".sidebar[data-collapsed]").count()) await page.keyboard.press("Control+Shift+L");
    await page.waitForFunction(w => document.querySelector(".sidebar").getBoundingClientRect().width === w, sidebar);
    for (const state of ["all", "filtered", "archived"]) {
      await search.fill(state === "filtered" ? (me ? "PI-6050" : "DS-31") : "");
      if (state === "archived") await tools.getByRole("button", { name: /^Arquivadas/ }).press("Enter");
      if (state === "filtered") assert.equal(await stage.getAttribute("aria-expanded"), "true");
      const blocked = await tools.locator("button, input").evaluateAll(controls => controls.filter(el => {
        const box = el.getBoundingClientRect();
        return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }).map(el => el.getAttribute("aria-label") || el.textContent));
      const box = await list.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      assert.deepEqual(blocked, [], `${width}/${sidebar} · ${state} · controls covered: ${blocked.join(", ")}`);
      assert.equal(await list.getAttribute("aria-pressed"), "true");
      if (state === "filtered") assert.equal(await stage.getAttribute("aria-expanded"), "true");
      await tools.locator("[data-view=board]").click();
    }
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  } finally {
    await page.close();
  }
}

// O merge acontece enquanto Tarefas está desmontada. A sessão continua no recorte.
async function checkMergeReturn(width, mode, query = "", folded = false) {
  const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => errors.push(error.message));
  try {
    const id = me ? "r6" : "v5";
    const filtered = !!query;
    await page.clock.install();
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
    await page.keyboard.press("Control+Shift+B");
    const view = page.locator(`.task-views button[data-view="${mode}"]`);
    await view.click();
    const search = page.locator(".tasks input[type=search]");
    const task = page.locator(`.tasks [data-task="${id}"]`);
    const title = task.locator(".task-open");
    await task.locator(".cr-track").waitFor();
    const stage = page.locator("[data-stage=after] .task-head button");
    const stageCount = async () => Number((await stage.innerText()).match(/\d+$/)[0]);
    let previousTotal;
    if (folded) {
      await search.fill(query);
      previousTotal = await stageCount();
      await stage.press("Enter");
      assert.equal(await stage.getAttribute("aria-expanded"), "false");
      await title.focus();
    } else if (filtered) {
      await search.fill(query);
      await search.press("ArrowDown");
    } else await title.focus();
    assert(await title.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    await page.locator(".task-header h1").waitFor();
    await page.evaluate(({ id, branch }) => {
      const review = window.__review;
      window.__review = b => b === branch ? { ...review(b), state: "merged" } : review(b);
      window.preview.activity(id, "idle", "");
    }, { id, branch: me ? "feature/PI-6034" : "feature/APP-64-modo-escuro" });
    await page.clock.fastForward(61_000);
    await page.waitForTimeout(550);
    await page.keyboard.press("Control+Shift+B");
    if (folded) {
      await stage.waitFor();
      assert.equal(await stageCount(), previousTotal + 1);
      assert.equal(await stage.getAttribute("aria-expanded"), "false");
      assert(await stage.evaluate(el => {
        const rect = el.getBoundingClientRect(), pane = el.closest(".list-scroll").getBoundingClientRect();
        return el === document.activeElement && rect.top >= pane.top && rect.bottom <= pane.bottom;
      }), `${mode} · restore the collapsed stage in view`);
      assert.equal(await task.count(), 0);
      await page.keyboard.press("Enter");
      await title.waitFor();
      assert.equal(await task.count(), 1);
    }
    await page.locator(`.tasks :is(.task-card[data-after], #tasks-after .rail-item)[data-task="${id}"]`).waitFor({ state: "attached" });
    assert.equal(await search.inputValue(), query);
    assert.equal(await view.getAttribute("aria-pressed"), "true");
    assert.equal(await task.isVisible(), filtered);
    const target = folded ? stage : filtered ? title : page.locator(".overview-after");
    assert(await target.evaluate(el => el === document.activeElement), `${mode} · restore ${folded ? "the stage" : filtered ? id : "the collapsed disclosure"}`);
    if (filtered) {
      assert(await task.evaluate(el => el.matches("article.task-card[data-after]")), "filtered merges use the selected task view");
      const gap = await page.locator("[data-stage=after] .task-head button").evaluate(el => getComputedStyle(el).columnGap);
      assert.equal(gap, "8px");
    } else {
      assert.equal(await target.getAttribute("aria-expanded"), "false");
      await page.keyboard.press("Enter");
      await title.waitFor();
    }
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const checkFrame = async () => {
    const frame = page.locator(".tasks > .workspace-frame");
    assert.equal(await frame.count(), 1);
    const head = await page.locator(".tasks > .page-header").boundingBox();
    const bounds = await frame.boundingBox();
    const tools = await frame.locator(".list-tools").boundingBox();
    const bar = await page.locator(".statusbar").boundingBox();
    assert(head.y + head.height <= bounds.y);
    assert(tools.y >= bounds.y && tools.y + tools.height <= bounds.y + bounds.height);
    assert(bounds.y + bounds.height <= bar.y);
  };
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const nav = page.locator(".nav-row").filter({ hasText: "Tarefas" });
  const cards = page.locator(".task-card:not([data-after])");
  const merged = page.locator("#tasks-after .rail-item, .task-card[data-after]");
  const filters = page.locator(".list-tools [aria-label=Situação] button");
  const group = page.locator(".page-header .pick").first();
  const project = page.locator(".page-header .pick").last();
  const search = page.locator(".tasks .board-search input");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const number = async (locator) => Number((await locator.innerText()).match(/\d+$/)[0]);
  const count = (name) => number(filters.filter({ hasText: name }));
  const choose = async (picker, name) => {
    await picker.click();
    await page.getByRole("menuitemradio", { name }).click();
  };

  url.search = me ? "?demo&cards" : "?vitrine";
  await checkWrappedTools(1001, 280);
  await checkWrappedTools(1024, 480);
  console.log("Wrapped toolbar controls and view clicks OK");
  // A busca ampla inclui uma tarefa já integrada para podermos recolher a etapa antes do merge.
  const broad = me ? "PI-60" : "-", exact = me ? "PI-6034" : "APP-64";
  for (const [width, mode] of [[900, "list"], [1440, "board"]]) {
    await checkMergeReturn(width, mode, broad, true);
    await checkMergeReturn(width, mode, exact);
  }
  await checkMergeReturn(900, "board");
  await checkMergeReturn(1440, "list");
  console.log("Focus after merge with and without a filter OK");
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  const hosts = await page.locator(".terminal-host").count();
  await nav.click();
  await page.locator(".page-header h1").waitFor();
  assert.equal(await page.locator(".page-header h1").innerText(), "Tarefas");
  await checkFrame();
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".page-header .window-controls").count(), 1);
  assert.equal(await page.locator(".terminal-host").count(), hosts, "o terminal continua montado");
  const views = page.getByRole("group", { name: "Visualização de tarefas" });
  const view = name => views.getByRole("button", { name });
  assert.equal(await view("Cartões").getAttribute("aria-pressed"), "true");
  // A demonstração emite a atividade e os pedidos após montar a página. Compare as visões só depois desse lote.
  if (me) {
    await page.locator(".overview-now").getByText("4 trabalhando", { exact: true }).waitFor();
    await page.locator(".overview-pending").getByText("7 na fila", { exact: true }).waitFor();
  }
  const total = await count("Todas");
  const heads = await page.locator(".task-head").allInnerTexts();
  assert.deepEqual(heads.map((t) => t.replace(/\s*\d+$/, "").replace(/\s+/g, " ")), ["Desenvolvendo", "Em revisão", "Prontas para merge"]);
  // As colunas e o que já entrou somam todas as tarefas.
  assert.equal(heads.reduce((sum, t) => sum + Number(t.match(/\d+$/)[0]), 0), await cards.count());
  assert.equal(await cards.count() + await merged.count(), total);
  const snapshot = () => page.locator(".task-columns [data-task], #tasks-after [data-task]").evaluateAll(items =>
    items.map(el => [el.dataset.task, el.closest(".task-column")?.getAttribute("aria-label"), el.querySelector(".task-open").textContent, [...el.querySelectorAll("button")].map(b => b.getAttribute("aria-label"))]));
  const same = async () => {
    const before = await snapshot();
    assert.equal(new Set(before.map(row => row[0])).size, before.length);
    for (const label of ["Lista", "Cartões"]) {
      await view(label).click();
      assert.equal(await view(label).getAttribute("aria-pressed"), "true");
      assert.deepEqual(await snapshot(), before);
    }
  };
  await same();
  const firstMenu = cards.first().locator(".menu-anchor");
  await firstMenu.locator("button").focus();
  assert.equal(await firstMenu.evaluate(el => getComputedStyle(el).opacity), "1", "menu is visible on keyboard focus");
  await view("Cartões").press("ArrowRight");
  assert(await focused(view("Lista")));
  await view("Lista").press("Home");
  assert(await focused(view("Cartões")));
  await view("Cartões").press("End");
  await view("Lista").press("ArrowLeft");
  assert(await focused(view("Cartões")));
  const expand = id => page.locator('[aria-controls="tasks-' + id + '"]');
  for (const id of ["now", "pending", "after"]) {
    if (id === "now" && !me) {
      assert(await expand(id).isDisabled());
      assert.equal(await page.locator("#tasks-now:visible").count(), 0);
      continue;
    }
    await expand(id).press("Enter");
    assert.equal(await page.locator(".tasks-now section:visible").count(), 1);
    assert(await focused(expand(id)));
    assert(await page.locator("#tasks-" + id).isVisible());
  }
  for (const label of ["Lista", "Cartões"]) {
    await view(label).click();
    for (const key of ["ArrowDown", "Enter"]) {
      await page.keyboard.press("/");
      assert(await focused(search));
      await page.keyboard.press(key);
      const first = cards.first().locator(".task-open");
      assert(await focused(first), "prefer the first card over the expanded overview");
      await page.keyboard.press("ArrowDown");
      assert(await page.locator(".task-card .task-open:focus").count() && !await focused(first));
      await page.keyboard.press("ArrowUp");
      assert(await focused(first));
    }
  }
  await expand("after").press("Space");
  assert.equal(await page.locator(".tasks-now section:visible").count(), 0);
  // A fila também recebe revisões e lembretes sem tarefa.
  const waiting = await number(page.locator(".nav-attention"));
  assert((await count("Precisam de você")) <= waiting);
  assert.equal(await expand("pending").locator("span").innerText(), waiting + " na fila");
  await expand("pending").click();
  assert.equal(await page.locator(".now-pending").count(), waiting);
  assert.equal(await page.locator(".tasks .btn-accent:visible").count(), 1);
  await expand("pending").click();
  console.log("Stages, counts and window header OK");

  await filters.filter({ hasText: "Precisam de você" }).click();
  assert.equal(await cards.count() + await merged.count(), await count("Precisam de você"));
  assert.equal(await page.locator(".tasks-now").count(), 0, "filtrada, a página é só o que foi pedido");
  await filters.filter({ hasText: "Todas" }).click();
  await page.keyboard.press("/");
  assert(await focused(search));
  await search.fill(me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  await same();
  await view("Lista").click();
  const selected = await cards.first().getAttribute("data-task");
  // Abrir a tarefa e voltar não desfaz a busca.
  await page.locator(".task-card .task-open").first().click();
  await page.locator(".task-header h1").waitFor();
  await page.locator(".sidebar").getByRole("button", { name: /^Tarefas/ }).click();
  assert.equal(await search.inputValue(), me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  assert(await focused(cards.first().locator(".task-open")), "restore the task title");
  assert.equal(await cards.first().getAttribute("data-task"), selected);
  assert.equal(await view("Lista").getAttribute("aria-pressed"), "true");
  console.log("Restored list, query, task and keyboard focus", selected);
  await view("Cartões").click();
  await search.fill("nada parecido");
  await button("Limpar filtros").waitFor();
  await search.press("Escape");
  assert.equal(await cards.count() + await merged.count(), total);
  await search.press("ArrowDown");
  const lead = page.locator(".task-card .task-open").first();
  assert(await focused(lead));
  await page.keyboard.press("ArrowRight");
  assert(await page.evaluate(() => document.activeElement?.classList.contains("task-open")) && !await focused(lead));
  for (const label of ["Lista", "Cartões"]) {
    await view(label).click();
    for (const [text, ids] of me
      ? [["Parada", ["r0", "r3"]], ["Aguarda resposta", ["r7"]], ["Pede autorização", ["r1"]]]
      : [["Mergeada", ["v6"]]]) {
      await search.fill(text);
      assert.deepEqual(await page.locator(".task-card").evaluateAll(els => els.map(el => el.dataset.task).sort()), ids);
      assert.equal(await page.locator(".task-status").filter({ hasText: text }).count(), ids.length);
    }
    if (me) {
      for (const [detail, id] of [["Fez uma pergunta", "r7"], ["Quer rodar um comando", "r1"]]) {
        await search.fill(detail);
        assert.deepEqual(await cards.evaluateAll(els => els.map(el => el.dataset.task)), [id]);
      }
    }
    await search.fill("");
  }
  console.log("Situation filters, search and arrow keys OK");

  if (me) {
    const key = page.locator('.task-card[data-task="r2"] .task-key');
    for (const width of [900, 960, 1200, 1440]) {
      await page.setViewportSize({ width, height: width < 1000 ? 600 : 900 });
      await page.locator(width < 1000 ? ".sidebar[data-collapsed]" : ".sidebar:not([data-collapsed])").waitFor();
      assert.equal(await key.innerText(), "Sem card");
      assert(await key.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length === 1 && el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1;
      }), "single-line label and no overflow at " + width);
    }
  }
  const stageToggle = page.locator('[data-stage="code"] .task-head button');
  await search.fill(me ? "PI-" : "a");
  await stageToggle.click();
  await cards.first().locator(".task-open").click();
  await page.locator(".task-header h1").waitFor();
  await nav.click();
  assert.equal(await stageToggle.getAttribute("aria-expanded"), "false", "keep folded search results on return");
  await search.fill("");
  assert.equal(await stageToggle.getAttribute("aria-expanded"), "true");
  await stageToggle.click();
  await search.fill(me ? "PI-6024" : "LOJA-142");
  assert(await cards.first().isVisible());
  await stageToggle.click();
  await same();
  assert.equal(await stageToggle.getAttribute("aria-expanded"), "false");
  await search.fill("");
  assert.equal(await stageToggle.getAttribute("aria-expanded"), "false");
  await stageToggle.click();
  await choose(group, "Projeto");
  assert(await page.locator(".task-group[data-kind=project]").count() > 1);
  const shippedProject = page.locator(".task-group").filter({ hasText: me ? "service-sheet-api" : "design-system" });
  assert.equal(await shippedProject.count(), me ? 1 : 0);
  if (me) assert.equal(await shippedProject.locator(".task-count").innerText(), "2");
  await view("Lista").click();
  assert.match(await shippedProject.innerText(), /1 depois do merge/);
  await view("Cartões").click();
  assert.equal(await cards.count() + await merged.count(), total);
  for (const width of [900, 1440]) {
    await page.setViewportSize({ width, height: width === 900 ? 600 : 900 });
    await page.locator(width === 900 ? ".sidebar[data-collapsed]" : ".sidebar:not([data-collapsed])").waitFor();
    const tops = await page.locator(".task-columns > .task-column .task-card:first-child").evaluateAll(els =>
      els.slice(0, 3).map(el => el.getBoundingClientRect().top));
    assert(tops.length > 1 && Math.max(...tops) - Math.min(...tops) <= 1, "align project cards in the first row");
  }
  if (me) {
    await choose(group, "PDD e história");
    assert.equal(await page.locator(".task-group[data-kind=story]").count(), 3);
    await page.locator(".task-group[data-kind=story]").filter({ hasText: "PI-6025" }).getByRole("button", { name: "Dividir em tarefas" }).waitFor();
    await page.locator(".task-group[data-kind=pdd]").getByRole("button", { name: /^Recolher/ }).press("Enter");
    await same();
    assert.equal(await page.locator(".task-group[data-kind=story]").count(), 0);
    await page.locator(".task-group[data-kind=pdd]").getByRole("button", { name: /^Mostrar/ }).press("Enter");
    await choose(project, /PI-5877/);
    assert(await cards.count() < total);
    await choose(project, /^Todos/);
  }
  // O cartão e o botão dele cabem na coluna.
  assert(await cards.evaluateAll((all) => all.every((el) => el.scrollWidth <= el.clientWidth + 1)), "nada vaza do cartão");
  // A linha do tempo do MR: sempre os quatro pontos, com o nome à vista e sem um nome em cima do outro.
  const tidy = () => page.locator(".cr-track").evaluateAll((all) => all.every((track) => {
    const names = [...track.querySelectorAll(".cr-point > * > span")];
    const boxes = names.map((x) => x.getBoundingClientRect());
    return names.map((x) => x.textContent).join() === "CI,Comentários,Aprovação,Merge" && boxes.every((b, i) => !i || b.left >= boxes[i - 1].right + 4);
  }));
  assert(await page.locator(".task-card .cr-track").count() > 0 && await tidy(), "linha do tempo no cartão");
  // O jeito de agrupar fica para a próxima abertura.
  await choose(group, "Projeto");
  await view("Lista").click();
  await page.reload();
  await page.locator(".task-header h1").waitFor();
  await nav.click();
  await page.locator(".task-group[data-kind=project]").first().waitFor();
  assert.equal(await view("Lista").getAttribute("aria-pressed"), "true");
  await view("Cartões").click();
  await choose(group, "Etapa");
  console.log("Grouping, picker, timeline and remembered choice OK");

  if (me) {
    // Tarefas mostra, Precisa de você resolve: o botão abre a fila naquela tarefa.
    const answered = await calls("permission_respond");
    for (const mode of ["Lista", "Cartões"]) {
      await view(mode).click();
      for (const [id, action, title] of [
        ["r1", "Resolver", "PF-1234"], // autorização e comentário em aberto
        ["r7", "Responder", "PI-6037"],
        ["r2", "Ver erro", "Paginação da API"],
        ["r6", "Resolver", "PI-6034"], // comentários e CI
      ]) {
        const button = page.locator('.task-card[data-task="' + id + '"]').getByRole("button", { name: new RegExp("^" + action + ":") });
        if (mode === "Lista") await button.press("Enter");
        else await button.click();
        await page.locator(".inbox-focus").waitFor();
        if (id === "r7") await page.locator(".inbox-focus").getByText("Onde aplicar o desconto do cliente?").waitFor();
        assert((await page.locator('.inbox-list [aria-current="true"]').innerText()).includes(title), id);
        await nav.click();
        assert(await focused(button), "return to " + id);
      }
    }
    await expand("pending").click();
    await button("Resolver a fila").click();
    await page.locator(".inbox-focus").waitFor();
    await nav.click();
    assert.equal(await calls("permission_respond"), answered);
    // O número do card abre o card em Cards, uma vez: ao voltar para a página, ela não reabre sozinha.
    await button("Abrir o card PF-94532").click();
    await page.locator(".card-pane").getByText("PF-94532").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".card-pane").waitFor({ state: "detached" });
    await nav.click();
    // Card da sprint sem tarefa: começar abre a Nova tarefa com ele.
    const start = page.getByRole("region", { name: "Para começar" });
    await start.getByRole("button", { name: /^Começar: Fornecedor duplicado/ }).click();
    await page.locator(".new-task-dialog").getByText("PF-8902").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".new-task-dialog").waitFor({ state: "detached" });
    console.log("Queue, card and start links OK");
  } else {
    assert.equal(await page.getByRole("button", { name: /^Fazer merge/ }).count(), 1);
    await expand("after").click();
    await merged.getByRole("button", { name: /^Arquivar/ }).click();
    await page.getByRole("dialog").getByText(/já entrou/).waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((k) => k.startsWith("mepro_"))), []);
    console.log("Merge and archive actions OK");
  }

  // Cada ponto tem um único destino. Interceptar o provedor antes do clique.
  await page.evaluate(() => {
    const mock = window.__TAURI_INTERNALS__, invoke = mock.invoke;
    window.taskLinks = [];
    mock.invoke = (cmd, ...args) => {
      if (cmd !== "plugin:opener|open_url") return invoke(cmd, ...args);
      window.taskLinks.push(args[0].url);
      return Promise.resolve();
    };
  });
  const writes = async () => page.evaluate(() => Object.entries(window.__calls).filter(([key]) =>
    /^(pty_write|permission_respond|mepro_transition|git_commit|git_push|consultation_approve)/.test(key)));
  const initialWrites = await writes();
  const menuLink = async (row, name, expected) => {
    const menu = row.getByRole("button", { name: /^Mais ações/ });
    const before = await page.evaluate(() => window.taskLinks.length);
    await menu.press("Enter");
    await page.getByRole("menuitem", { name, exact: true }).press("Enter");
    assert.deepEqual(await page.evaluate(n => window.taskLinks.slice(n), before), [expected]);
    assert(await focused(menu), "keyboard focus returns to the menu trigger");
  };
  const id = me ? "r6" : "v5";
  const ref = me ? "!418" : "#64";
  const task = page.locator('.task-card[data-task="' + id + '"]');
  for (const label of ["Lista", "Cartões"]) {
    await view(label).click();
    await search.fill(ref);
    assert.equal(await cards.count(), 1);
    const points = task.locator(".cr-point button");
    assert.equal(await points.count(), 4);
    await menuLink(task, me ? "Abrir o MR !418 no GitLab" : "Abrir o PR #64 no GitHub",
      me ? "https://gitlab.com/g/r/-/merge_requests/418" : "https://github.com/exemplo/repo/pull/64");
    await menuLink(task, me ? "Abrir o card PI-6034 no ME.PRO" : "Abrir a issue APP-64 no Jira",
      me ? "https://me.pro.mercadoe.rocks/pi-6034" : "https://exemplo.atlassian.net/browse/APP-64");
    if (me) await menuLink(task, "Abrir o build", "https://teamcity.exemplo.dev/build/9981");
    const provider = me ? "Abrir o MR !418 no GitLab" : "Abrir o PR #64 no GitHub";
    for (const name of ["CI", "Comentários", "Aprovação", "Merge"]) {
      const point = task.getByRole("button", { name: new RegExp("^" + name + ":") });
      const part = name === "CI" ? "ci" : name === "Comentários" ? "comments" : null;
      const destination = part === "ci" ? "Ver CI no Resumo" : part === "comments" ? "Ver comentários no Resumo"
        : name === "Merge" ? provider : me ? "Abrir o MR" : "Abrir o PR";
      assert.equal(await point.getAttribute("aria-description"), destination);
      const links = await page.evaluate(() => window.taskLinks.length);
      if (label === "Lista") await point.press("Enter");
      else await point.click();
      if (name === "Merge") {
        assert.deepEqual(await page.evaluate(n => window.taskLinks.slice(n), links),
          [me ? "https://gitlab.com/g/r/-/merge_requests/418" : "https://github.com/exemplo/repo/pull/64"]);
        assert(await task.isVisible());
      } else {
        if (part) await page.locator('[data-session-id="' + id + '"] [data-fold="pr"][data-open="true"] [data-part="' + part + '"]:focus').waitFor();
        else await page.locator(".mr-pane .mr-bar .mono").filter({ hasText: ref }).waitFor();
        assert.equal(await page.evaluate(() => window.taskLinks.length), links);
        await page.keyboard.press("Control+Shift+B");
        await search.waitFor();
        assert.equal(await search.inputValue(), ref);
        assert(await focused(point), "return to the same MR control");
      }
    }
    await search.fill("");
  }
  assert.deepEqual(await writes(), initialWrites);
  console.log("MR details, current build, focus and no writes in both views OK");

  // O resultado de uma busca após o merge usa o cartão ou a linha, não a faixa compacta.
  const shippedKey = me ? "PI-6050" : "DS-31";
  const shippedRef = me ? "!433" : "#31";
  const shipped = page.locator(".task-card[data-after]").filter({ hasText: shippedKey });
  const projectName = me ? "service-sheet-api" : "design-system";
  await search.fill(shippedKey);
  for (const label of ["Cartões", "Lista"]) {
    await view(label).click();
    assert.equal(await page.locator(".tasks [data-task]").count(), 1);
    assert.equal(await shipped.locator(".task-project").innerText(), projectName);
    assert(await shipped.locator(".task-when").isVisible());
    assert.equal(await shipped.locator(".cr-track").count(), 0);
    const request = shipped.locator(".cr-chip").filter({ hasText: shippedRef });
    await request.press("Enter");
    await page.locator(".mr-pane .mr-bar .mono").filter({ hasText: shippedRef }).waitFor();
    await nav.click();
    assert.equal(await search.inputValue(), shippedKey);
    assert(await focused(request));
    await menuLink(shipped, me ? "Abrir o MR !433 no GitLab" : "Abrir o PR #31 no GitHub",
      me ? "https://gitlab.com/g/r/-/merge_requests/433" : "https://github.com/exemplo/repo/pull/31");
    if (me) {
      await shipped.getByRole("button", { name: /^Ver resultado/ }).press("Enter");
      await page.locator('.inbox-list [aria-current="true"]').filter({ hasText: shippedKey }).waitFor();
      await nav.click();
    } else {
      await shipped.getByRole("button", { name: /^Arquivar/ }).press("Enter");
      await page.getByRole("dialog").getByText(/já entrou/).waitFor();
      await page.keyboard.press("Escape");
    }
    await choose(group, "Projeto");
    assert.equal(await page.locator(".task-group h2").innerText(), projectName);
    if (label === "Cartões") assert.equal(await page.locator(".task-group .task-count").innerText(), "1");
    assert.equal(await shipped.locator(".task-project").count(), 0);
    assert(await request.isVisible());
    await choose(group, "Etapa");
  }
  // Opening the session can mark a visible result as seen. Test its action in both views first.
  for (const label of ["Cartões", "Lista"]) {
    await view(label).click();
    for (const [name, part] of [["Ver CI no Resumo", "ci"], ["Ver comentários no Resumo", "comments"]]) {
      const menu = shipped.getByRole("button", { name: /^Mais ações/ });
      await menu.press("Enter");
      await page.getByRole("menuitem", { name, exact: true }).press("Enter");
      const id = me ? "r4" : "v6";
      await page.locator('[data-session-id="' + id + '"] [data-part="' + part + '"]:focus').waitFor();
      await page.keyboard.press("Control+Shift+B");
      await search.waitFor();
      assert.equal(await search.inputValue(), shippedKey);
      assert(await focused(menu));
    }
  }
  await search.fill("");
  assert.equal(await shipped.count(), 0);
  const compact = merged.filter({ hasText: shippedKey });
  assert.equal(await compact.count(), 1);
  if (!await compact.isVisible()) await expand("after").click();
  await menuLink(compact, me ? "Abrir o MR !433 no GitLab" : "Abrir o PR #31 no GitHub",
    me ? "https://gitlab.com/g/r/-/merge_requests/433" : "https://github.com/exemplo/repo/pull/31");
  await expand("after").click();
  assert.deepEqual(await writes(), initialWrites);
  console.log("Filtered merge details, menu, action and project in both views OK");

  if (me) {
    // Só a resposta local da prévia muda. Um retorno depois do merge também existe sem a faixa.
    await page.evaluate(() => {
      const mock = window.__TAURI_INTERNALS__, invoke = mock.invoke;
      mock.invoke = async (cmd, ...args) => {
        const result = await invoke(cmd, ...args);
        if (cmd !== "mepro_cards") return result;
        return { ...result, cards: result.cards.map(c => c.key === "PI-6034" ? { ...c, status: "Return QA" } : c) };
      };
      const review = window.__review;
      window.__review = branch => branch === "feature/PI-6034" ? { ...review(branch), state: "merged" } : review(branch);
      window.preview.activity("r6", "idle", "");
    });
    await button("Atualizar").click();
    await expand("after").getByText("1 retorno do QA").waitFor();
    for (const label of ["Cartões", "Lista"]) {
      await view(label).click();
      assert.equal(await task.count(), 0);
      const qa = merged.filter({ hasText: "PI-6034" });
      assert.equal(await qa.count(), 1);
      if (!await qa.isVisible()) await expand("after").click();
      await menuLink(qa, "Abrir o card PI-6034 no ME.PRO", "https://me.pro.mercadoe.rocks/pi-6034");
      await qa.getByRole("button", { name: /^Resolver/ }).press("Enter");
      await page.locator('.inbox-list [aria-current="true"]').filter({ hasText: "PI-6034" }).waitFor();
      await nav.click();
      await search.fill("frs nivel !418");
      assert.equal(await page.locator(".tasks-now").count(), 0);
      assert.equal(await page.locator('.tasks [data-task="r6"]:visible').count(), 1);
      await filters.filter({ hasText: "Precisam de você" }).click();
      await choose(group, "Projeto");
      assert.equal(await qa.count(), 1);
      assert(await qa.getByRole("button", { name: /^Resolver/ }).isVisible());
      await choose(group, "Etapa");
      await filters.filter({ hasText: "Todas" }).click();
      await search.fill("");
    }
    assert.deepEqual(await writes(), initialWrites);
    console.log("Confirmed QA return, search, project, filter and selected queue entry OK");
  }

  // Novidades: a primeira visita só guarda; no dia seguinte aparecem, e o × dispensa.
  assert.equal(await page.locator(".since").count(), 0);
  await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("tasksSince"));
    for (const seen of Object.values(snap.last)) if (seen.merged) seen.merged = false;
    localStorage.setItem("tasksSince", JSON.stringify({ ...snap, day: "2020-01-01" }));
  });
  await page.reload();
  await page.locator(".task-header h1").waitFor();
  await nav.click();
  await page.locator(".since").getByText(me ? /1 MR entrou/ : /1 PR entrou/).waitFor();
  await button("Dispensar as novidades").click();
  assert.equal(await page.locator(".since").count(), 0);
  console.log("Since last visit OK");

  await filters.filter({ hasText: "Arquivadas" }).click();
  for (const label of ["Lista", "Cartões"]) {
    await view(label).click();
    assert.equal(await page.locator(".archived-row").count(), await count("Arquivadas"));
    assert(await page.locator(".archived-row .archived-forget").first().isVisible());
    if (label === "Lista") {
      const aligned = await page.locator(".task-group:has(+ .archived-row)").evaluateAll(headers =>
        headers.length > 0 && headers.every(header => {
          const row = header.nextElementSibling;
          const bounds = header.getBoundingClientRect();
          const left = header.firstElementChild.getBoundingClientRect().left;
          const right = header.lastElementChild.getBoundingClientRect().right;
          return left - bounds.left === 20 && bounds.right - right === 20
            && row.firstElementChild.getBoundingClientRect().left === left
            && row.lastElementChild.getBoundingClientRect().right === right;
        }));
      assert(aligned, "align archived headers with their rows");
    }
  }
  await filters.filter({ hasText: "Todas" }).click();
  console.log("Archived OK");

  await page.locator(".task-card .task-open").first().click();
  await page.locator(".task-header h1").waitFor();
  await page.keyboard.press("Control+Shift+B");
  await cards.first().waitFor();

  await page.setViewportSize({ width: 900, height: 600 });
  await checkFrame();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".tasks").scrollWidth <= document.querySelector(".tasks").clientWidth);
  assert(await fits());
  const scroll = page.locator(".tasks .list-scroll");
  // Do lado, embaixo ou uma coluna só: em nenhuma largura a página rola de lado.
  const sideways = () => scroll.evaluate((el) => el.scrollWidth <= el.clientWidth);
  const box = (selector) => page.locator(selector).first().evaluate((el) => { const { x, y, right, bottom } = el.getBoundingClientRect(); return { x, y, right, bottom }; });
  assert(await sideways());
  for (const label of ["Lista", "Cartões"]) {
    await view(label).click();
    assert(await fits() && await sideways() && await tidy());
    assert.equal(await views.locator("span:visible").count(), 0);
  }
  await page.setViewportSize({ width: 700, height: 700 });
  assert(await fits() && await sideways());
  assert.equal(new Set(await page.locator(".task-column").evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().x)))).size, 1, "na mais estreita, uma etapa embaixo da outra");
  assert(await tidy());
  await page.setViewportSize({ width: 1440, height: 700 });
  if (await page.locator(".task-rail").isVisible()) assert((await box(".task-rail")).y >= (await box(".task-board")).bottom - 1);
  assert.equal(await views.locator("span:visible").count(), 2);
  // O título das etapas fica à vista ao rolar.
  await page.setViewportSize({ width: 1440, height: 420 });
  await scroll.evaluate((el) => { el.scrollTop += el.querySelector(".task-board").getBoundingClientRect().top - el.getBoundingClientRect().top + 60; });
  const top = (selector) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top - document.querySelector(".tasks .list-scroll").getBoundingClientRect().top, selector);
  assert(await top(".task-column[data-stage=review] .task-head") < 2);
  for (const theme of ["grafite", "noite", "cafe"]) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    assert.notEqual(await page.locator(".task-head").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
  }
  assert.deepEqual(errors, []);
  console.log("Open, shortcut, narrow window and themes OK");
} finally {
  await browser.close();
}
