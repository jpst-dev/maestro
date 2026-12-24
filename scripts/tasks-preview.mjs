// Página Tarefas na prévia: etapas, filtros, agrupar, lista, responder pelo cartão, arquivadas e teclado.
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
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const nav = page.locator(".nav-row").filter({ hasText: "Tarefas" });
  const cards = page.locator(".task-card");
  const rows = page.locator(".task-row:not(.task-head)");
  const filters = page.locator(".list-tools [role=group] button");
  const group = page.locator(".page-header .pick");
  const search = page.locator(".tasks .board-search input");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const number = async (locator) => Number((await locator.innerText()).match(/\d+$/)[0]);
  const count = (name) => number(filters.filter({ hasText: name }));
  const choose = async (picker, name) => {
    await picker.click();
    await page.getByRole("menuitemradio", { name }).click();
  };

  url.search = me ? "?demo" : "?vitrine";
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  const hosts = await page.locator(".terminal-host").count();
  await nav.click();
  await page.locator(".page-header h1").waitFor();
  assert.equal(await page.locator(".page-header h1").innerText(), "Tarefas");
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".page-header .window-controls").count(), 1);
  assert.equal(await page.locator(".terminal-host").count(), hosts, "o terminal continua montado");
  const total = await count("Todas");
  assert.equal(await cards.count(), total);
  const heads = await page.locator(".task-heads > span").allInnerTexts();
  assert.deepEqual(heads.map((t) => t.replace(/\s*\d+$/, "").replace(/\s+/g, " ")), ["Desenvolvendo", "Em revisão", "Pronta para merge", ...(me ? ["Com o QA"] : []), "Concluída"]);
  assert.equal(heads.reduce((sum, t) => sum + Number(t.match(/\d+$/)[0]), 0), total);
  // Uma fila só: o número da lateral é o mesmo do filtro.
  assert.equal(await count("Precisam de você"), await number(page.locator(".nav-attention")));
  console.log("Stages, counts and window header OK");

  await filters.filter({ hasText: "Precisam de você" }).click();
  assert.equal(await cards.count(), await count("Precisam de você"));
  await filters.filter({ hasText: "Todas" }).click();
  await page.keyboard.press("/");
  assert(await focused(search));
  await search.fill(me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  // Abrir a tarefa e voltar não desfaz a busca.
  await page.locator(".task-open").first().click();
  await page.locator(".task-header h1").waitFor();
  await page.locator(".sidebar").getByRole("button", { name: /^Tarefas/ }).click();
  assert.equal(await search.inputValue(), me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  await search.fill("nada parecido");
  await button("Limpar filtros").waitFor();
  await search.press("Escape");
  assert.equal(await cards.count(), total);
  await search.press("ArrowDown");
  assert(await focused(page.locator(".task-open").first()));
  await page.keyboard.press("ArrowRight");
  assert(await page.evaluate(() => document.activeElement?.classList.contains("task-open") && document.activeElement !== document.querySelector(".task-open")));
  console.log("Situation filters, search and arrow keys OK");

  await choose(group, "Projeto");
  assert(await page.locator(".task-group[data-kind=project]").count() > 1);
  assert.equal(await cards.count(), total);
  if (me) {
    await choose(group, "PDD e história");
    assert.equal(await page.locator(".task-group[data-kind=story]").count(), 3);
    await page.locator(".task-group[data-kind=story]").filter({ hasText: "PI-6025" }).getByRole("button", { name: "Dividir em tarefas" }).waitFor();
    await page.locator(".task-group[data-kind=pdd]").getByRole("button", { name: /^Recolher/ }).press("Enter");
    assert.equal(await page.locator(".task-group[data-kind=story]").count(), 0);
    await page.locator(".task-group[data-kind=pdd]").getByRole("button", { name: /^Mostrar/ }).press("Enter");
    await choose(page.locator(".list-tools .pick"), /PI-5877/);
    assert(await cards.count() < total);
    await choose(page.locator(".list-tools .pick"), /^Todos/);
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
  await button("Lista").click();
  assert.equal(await rows.count(), total);
  assert(await tidy(), "linha do tempo na lista");
  // A escolha fica para a próxima abertura.
  await page.reload();
  await page.locator(".task-header h1").waitFor();
  await nav.click();
  await rows.first().waitFor();
  await button("Quadro").click();
  await choose(group, "Etapa");
  console.log("Grouping, picker, list and remembered choice OK");

  if (me) {
    // Autorizar no próprio cartão: abre com o foco na caixa, Esc não decide e Enter repetido também não.
    const permission = page.locator(".task-card").filter({ hasText: "Corrigir cálculo de frete" });
    const authorize = permission.getByRole("button", { name: "Autorizar", exact: true });
    const answered = await calls("permission_respond");
    await authorize.press("Enter");
    const box = page.locator(".task-ask");
    await box.waitFor();
    assert.match(await box.innerText(), /git commit/);
    await page.keyboard.press("Enter");
    assert.equal(await calls("permission_respond"), answered);
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "detached" });
    assert(await focused(authorize));
    assert.equal(await calls("permission_respond"), answered);
    await authorize.press("Enter");
    // Um Enter logo que a caixa abre não vale: ninguém leu ainda.
    const allow = box.getByRole("button", { name: /^Permitir(?! sempre)/ });
    await allow.press("Enter");
    assert.equal(await calls("permission_respond"), answered);
    await page.waitForTimeout(450);
    // Recusar pede o motivo; Esc no campo volta sem fechar a caixa.
    await box.getByRole("button", { name: /^Recusar/ }).click();
    await box.locator(".chat-perm-note").press("Escape");
    assert(await box.isVisible());
    if (await button("Voltar").count()) await button("Voltar").click();
    await allow.press("Enter");
    await box.waitFor({ state: "detached" });
    assert.equal(await calls("permission_respond"), answered + 1);
    assert(await page.evaluate(() => document.activeElement?.closest("[data-task]")?.textContent.includes("Corrigir cálculo de frete")), "o foco fica na tarefa");

    // Pergunta: a mesma caixa da página Precisa de você.
    await cards.filter({ hasText: "PI-6037" }).getByRole("button", { name: "Responder", exact: true }).click();
    await box.getByText("Onde aplicar o desconto do cliente?").waitFor();
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "detached" });
    console.log("Answering from the card OK");
  } else {
    assert.equal(await button("Fazer merge").count(), 1);
    await button("Arquivar").click();
    await page.getByRole("dialog").getByText(/já entrou/).waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((k) => k.startsWith("mepro_"))), []);
    console.log("Merge and archive actions OK");
  }

  await filters.filter({ hasText: "Arquivadas" }).click();
  assert.equal(await page.locator(".archived-row").count(), await count("Arquivadas"));
  await filters.filter({ hasText: "Todas" }).click();
  console.log("Archived OK");

  await page.locator(".task-open").first().click();
  await page.locator(".task-header h1").waitFor();
  await page.keyboard.press("Control+Shift+B");
  await cards.first().waitFor();

  await page.setViewportSize({ width: 900, height: 600 });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".tasks").scrollWidth <= document.querySelector(".tasks").clientWidth);
  assert(await fits());
  await button("Lista").click();
  assert(await fits());
  assert(await page.locator(".tasks .list-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth), "a lista cabe sem rolar de lado");
  assert.equal(await page.locator(".task-head .task-cr").innerText(), me ? "MR" : "PR");
  if (me) {
    const backend = page.locator('.task-row[data-task="r6"]');
    assert(await backend.locator(".task-why").isVisible());
    assert.match(await backend.innerText(), /Corrigindo os 2 testes/);
  }
  const at = (locator) => locator.evaluate((el) => el.getBoundingClientRect().x);
  const crs = rows.locator(".task-cr");
  const x = await at(page.locator(".task-head .task-cr"));
  for (const cell of await crs.all()) assert(Math.abs((await at(cell)) - x) < 1, "o MR fica sob a própria coluna");
  // O cabeçalho das colunas e o do grupo ficam à vista ao rolar.
  await page.locator(".tasks .list-scroll").evaluate((el) => el.scrollTo(0, 120));
  const top = (selector) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top - document.querySelector(".tasks .list-scroll").getBoundingClientRect().top, selector);
  assert(await top(".task-head") < 2);
  for (const theme of ["grafite", "noite", "cafe"]) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    assert.notEqual(await page.locator(".task-head").evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
  }
  assert.deepEqual(errors, []);
  console.log("Open, shortcut, narrow window and themes OK");
} finally {
  await browser.close();
}
