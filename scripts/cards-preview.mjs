// Página de Cards na prévia: situação, árvore, painel do card, comentário, teclado, erros e janela estreita.
//   npx vite --mode me --port 1420 e node scripts/cards-preview.mjs
//   npx vite --port 1420 e node scripts/cards-preview.mjs --personal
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
  const nav = page.locator(".nav-cards");
  const rows = page.locator(".card-row .mr-open");
  const pane = page.locator(".card-pane");
  const card = (key) => page.locator(`[data-card="${key}"]`);
  const filters = page.locator(".list-tools [role=group] button");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const count = async (name) => Number((await filters.filter({ hasText: name }).innerText()).match(/\d+$/)[0]);
  const first = me ? "PF-1234" : "PAG-51";

  url.search = me ? "?demo&cards" : "?vitrine";
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  const hosts = await page.locator(".terminal-host").count();
  await nav.click();
  await page.locator(".page-header h1").waitFor();
  assert.equal(await page.locator(".page-header h1").innerText(), me ? "Cards no ME.PRO" : "Issues no Jira");
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".page-header .window-controls").count(), 1);
  assert.equal(await page.locator(".terminal-host").count(), hosts);
  await card(first).waitFor();
  const total = await count(/^Tod[oa]s/);
  assert.equal(await rows.count(), total);
  // Nada do card é lido antes do clique.
  assert.equal(await calls("mepro_comments"), 0);
  console.log("Groups, counts and window header OK");

  await page.keyboard.press("/");
  const search = page.locator(".list-page .board-search input");
  assert(await focused(search));
  await search.fill(first);
  assert.equal(await rows.count(), 1);
  await search.fill("nada parecido");
  await button("Limpar o filtro").waitFor();
  await search.press("Escape");
  assert.equal(await rows.count(), total);
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  assert(await focused(rows.nth(1)));
  await page.keyboard.press("ArrowUp");
  assert(await focused(rows.first()));
  console.log("Search and arrow keys OK");

  // Enter abre o card ao lado; o Esc fecha primeiro ele e devolve o foco, depois a página.
  await card(first).press("Enter");
  await pane.waitFor();
  await pane.getByRole("heading", { name: "Descrição" }).waitFor();
  await page.keyboard.press("Escape");
  await pane.waitFor({ state: "detached" });
  await page.waitForFunction((key) => document.activeElement?.dataset.card === key, first);
  await page.keyboard.press("Escape");
  await page.locator(".list-page").waitFor({ state: "detached" });
  await nav.click();
  await card(first).click();
  await pane.getByRole("button", { name: "Abrir a tarefa", exact: true }).click();
  await page.locator(".task-header h1").waitFor();
  console.log("Card pane, Escape and opening the task OK");

  if (me) {
    await nav.click();
    // O menu de status lê as opções do card e muda só o escolhido.
    await page.locator('.card-row button[aria-label^="Mudar o status de PF-1234"]').click();
    await page.locator(".menu-status").getByText("Waiting for Build").click();
    await page.locator('.card-row button[aria-label="Mudar o status de PF-1234. Agora: Waiting for Build"]').waitFor();
    assert.equal(await calls("mepro_transition"), 1);
    console.log("Status menu OK");

    // Comentário: o rascunho fica no card, a falha não apaga o texto e publicar relê a lista.
    await card("PF-94533").click();
    await pane.locator(".card-said").first().waitFor();
    const before = await pane.locator(".card-said").count();
    const say = pane.locator("textarea");
    await say.fill("Validado no trunk com dados fictícios.");
    await card("PF-1234").click();
    assert.equal(await say.inputValue(), "");
    await card("PF-94533").click();
    assert.equal(await say.inputValue(), "Validado no trunk com dados fictícios.");
    await page.evaluate(() => { window.__failComment = "ME.PRO não respondeu"; });
    await button("Publicar").click();
    await pane.getByRole("alert").waitFor();
    assert.equal(await say.inputValue(), "Validado no trunk com dados fictícios.");
    await page.evaluate(() => { window.__failComment = null; });
    await button("Publicar").click();
    await page.waitForFunction((n) => document.querySelectorAll(".card-said").length === n, before + 1);
    assert.equal(await say.inputValue(), "");
    assert.equal(await calls("mepro_comment"), 2);
    console.log("Comment draft, failure and publication OK");

    // Falha ao ler os comentários aparece e deixa tentar de novo, sem virar lista vazia.
    await button("Fechar o card").click();
    await page.evaluate(() => { window.__failComments = "ME.PRO não respondeu"; });
    await card("PI-6037").click();
    await pane.locator(".card-failed").waitFor();
    assert.equal(await pane.getByText("Nenhum comentário").count(), 0);
    await page.evaluate(() => { window.__failComments = null; });
    await pane.getByRole("button", { name: "Tentar de novo" }).click();
    await pane.getByText("Nenhum comentário").waitFor();
    await button("Fechar o card").click();
    console.log("Read failure and retry OK");

    await button("PDD e história").click();
    await page.locator('.card-node[data-kind="pdd"]').waitFor();
    assert.equal(await card("PI-6025").count(), 1);
    await card("PI-6037").waitFor();
    await page.getByRole("button", { name: /^Recolher PDD/ }).click();
    assert.equal(await card("PI-6037").count(), 0);
    await page.getByRole("button", { name: /^Abrir PDD/ }).click();
    await card("PI-6037").waitFor();
    await button("Situação").click();
    console.log("Tree view OK");

    // Card com tarefa aberta só pela branch não oferece começar outra.
    const started = page.locator(".card-row").filter({ hasText: "PI-6050" });
    await started.locator(".card-here").getByText("Terminou").waitFor();
    assert.equal(await started.getByRole("button", { name: "Começar" }).count(), 0);
    // Começar abre a Nova tarefa já com o card.
    await page.locator(".card-row").filter({ hasText: "PF-8801" }).getByRole("button", { name: "Começar" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    assert((await dialog.locator("textarea").evaluateAll((all) => all.map((x) => x.value))).some((v) => /PF-8801/i.test(v)));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    console.log("New task from a card OK");
  } else {
    await nav.click();
    assert.equal(await page.locator(".segmented", { hasText: "PDD" }).count(), 0);
    assert.equal(await page.locator(".card-pane textarea").count(), 0);
  }

  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(url.href);
  await nav.click();
  await card(first).waitFor();
  const overflow = () => page.evaluate(() => [...document.querySelectorAll(".list-page, .list-scroll, .card-row, .card-node, .card-pane")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
  assert.deepEqual(await overflow(), []);
  if (me) {
    await button("PDD e história").click();
    assert.deepEqual(await overflow(), []);
  }
  // O card cobre a lista e recebe o foco; o Esc volta para a linha.
  await card(first).press("Enter");
  await pane.waitFor();
  assert(await focused(pane));
  assert.deepEqual(await overflow(), []);
  await page.keyboard.press("Escape");
  await pane.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Narrow window OK");
} finally {
  await browser.close();
}
