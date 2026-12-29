// Página Tarefas na prévia: Agora, etapas, blocos ao lado, filtros, agrupar, novidades, arquivadas e teclado.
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
  const cards = page.locator(".task-card");
  const merged = page.getByRole("region", { name: "Depois do merge" }).locator(".rail-item");
  const filters = page.locator(".list-tools [role=group] button");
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
  const total = await count("Todas");
  const heads = await page.locator(".task-head").allInnerTexts();
  assert.deepEqual(heads.map((t) => t.replace(/\s*\d+$/, "").replace(/\s+/g, " ")), ["Desenvolvendo", "Em revisão", "Prontas para merge"]);
  // As colunas e o que já entrou somam todas as tarefas.
  assert.equal(heads.reduce((sum, t) => sum + Number(t.match(/\d+$/)[0]), 0), await cards.count());
  assert.equal(await cards.count() + await merged.count(), total);
  // Uma fila só: Agora, o filtro e a lateral dizem o mesmo número.
  const waiting = await number(page.locator(".nav-attention"));
  assert.equal(await count("Precisam de você"), waiting);
  assert.match(await page.locator(".now-queue h3").innerText(), new RegExp(`^${waiting} espera`));
  assert.equal(await page.locator(".tasks .btn-accent").count(), 1, "um botão de destaque por página");
  console.log("Stages, counts and window header OK");

  await filters.filter({ hasText: "Precisam de você" }).click();
  assert.equal(await cards.count() + await merged.count(), await count("Precisam de você"));
  assert.equal(await page.locator(".tasks-now").count(), 0, "filtrada, a página é só o que foi pedido");
  await filters.filter({ hasText: "Todas" }).click();
  await page.keyboard.press("/");
  assert(await focused(search));
  await search.fill(me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  // Abrir a tarefa e voltar não desfaz a busca.
  await page.locator(".task-card .task-open").first().click();
  await page.locator(".task-header h1").waitFor();
  await page.locator(".sidebar").getByRole("button", { name: /^Tarefas/ }).click();
  assert.equal(await search.inputValue(), me ? "PF-94532" : "PAG-51");
  assert.equal(await cards.count(), 1);
  await search.fill("nada parecido");
  await button("Limpar filtros").waitFor();
  await search.press("Escape");
  assert.equal(await cards.count() + await merged.count(), total);
  await search.press("ArrowDown");
  const lead = page.locator(".task-card .task-open").first();
  assert(await focused(lead));
  await page.keyboard.press("ArrowRight");
  assert(await page.evaluate(() => document.activeElement?.classList.contains("task-open")) && !await focused(lead));
  console.log("Situation filters, search and arrow keys OK");

  await choose(group, "Projeto");
  assert(await page.locator(".task-group[data-kind=project]").count() > 1);
  assert.equal(await cards.count() + await merged.count(), total);
  if (me) {
    await choose(group, "PDD e história");
    assert.equal(await page.locator(".task-group[data-kind=story]").count(), 3);
    await page.locator(".task-group[data-kind=story]").filter({ hasText: "PI-6025" }).getByRole("button", { name: "Dividir em tarefas" }).waitFor();
    await page.locator(".task-group[data-kind=pdd]").getByRole("button", { name: /^Recolher/ }).press("Enter");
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
  await page.reload();
  await page.locator(".task-header h1").waitFor();
  await nav.click();
  await page.locator(".task-group[data-kind=project]").first().waitFor();
  await choose(group, "Etapa");
  console.log("Grouping, picker, timeline and remembered choice OK");

  if (me) {
    // Tarefas mostra, Precisa de você resolve: o botão abre a fila naquela tarefa.
    const answered = await calls("permission_respond");
    await cards.filter({ hasText: "PI-6037" }).getByRole("button", { name: /^Resolver/ }).press("Enter");
    await page.locator(".inbox-focus").getByText("Onde aplicar o desconto do cliente?").waitFor();
    assert.match(await page.locator('.inbox-list [aria-current="true"]').innerText(), /PI-6037/);
    await nav.click();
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
    await merged.getByRole("button", { name: /^Arquivar/ }).click();
    await page.getByRole("dialog").getByText(/já entrou/).waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((k) => k.startsWith("mepro_"))), []);
    console.log("Merge and archive actions OK");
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
  assert.equal(await page.locator(".archived-row").count(), await count("Arquivadas"));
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
  assert((await box(".task-rail")).y >= (await box(".task-board")).bottom - 1, "na janela menor, os blocos descem");
  await page.setViewportSize({ width: 700, height: 700 });
  assert(await fits() && await sideways());
  assert.equal(new Set(await page.locator(".task-column").evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().x)))).size, 1, "na mais estreita, uma etapa embaixo da outra");
  assert(await tidy());
  await page.setViewportSize({ width: 1440, height: 700 });
  assert((await box(".task-rail")).x >= (await box(".task-board")).right - 1, "na maior, ficam ao lado");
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
