// Página de MRs e revisão de colega na prévia: grupos, filtro, teclado, próximo passo e janela estreita.
//   npx vite --mode me --port 1420 e node scripts/mrs-preview.mjs
//   npx vite --port 1420 e node scripts/mrs-preview.mjs --personal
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
  const rows = page.locator(".mr-open");
  const nav = page.locator(".nav-mrs");
  const filters = page.locator(".list-tools [role=group] button");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);

  url.search = me ? "?demo&sibling" : "?vitrine";
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  const hosts = await page.locator(".terminal-host").count();
  await nav.click();
  await page.locator(".page-header h1").waitFor();
  assert.equal(await page.locator(".page-header h1").innerText(), me ? "MRs no GitLab" : "PRs no GitHub");
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".page-header .window-controls").count(), 1);
  assert.equal(await page.locator(".terminal-host").count(), hosts);
  const count = async (name) => Number((await filters.filter({ hasText: name }).innerText()).match(/\d+$/)[0]);
  if (me) await page.getByText("Ajuste no log de integração").waitFor();
  const total = await count("Abertos");
  assert.equal(await rows.count(), total);
  assert.equal(Number(await nav.locator(".nav-count").innerText()), total);
  if (me) assert.deepEqual(await page.locator(".mr-group h2").evaluateAll((all) => all.map((x) => x.firstChild.textContent.trim())), ["Devolvidos para você", "Para você revisar", "Prontos para merge", "Esperando revisão"]);
  console.log("Groups, counts and window header OK");

  await filters.filter({ hasText: "Precisam de você" }).click();
  assert.equal(await rows.count(), await count("Precisam de você"));
  await filters.filter({ hasText: "Mergeados" }).click();
  assert.equal(await rows.count(), await count("Mergeados"));
  await filters.filter({ hasText: "Abertos" }).click();
  await page.keyboard.press("/");
  const search = page.locator(".list-page .board-search input");
  assert(await focused(search));
  await search.fill(me ? "PF-94532" : "PAG-51");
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
  console.log("Filters, search and arrow keys OK");

  // O merge é no GitLab ou no GitHub: o botão só abre a página de lá.
  const merge = page.getByRole("button", { name: /^Fazer merge:/ }).first();
  await merge.click();
  assert.equal(await page.locator(".list-page").isVisible(), true);
  assert.equal(await calls("pty_write"), 0);
  // O MR abre ao lado e a lista encolhe; Esc fecha primeiro ele, só depois a página.
  const pane = page.locator(".mr-pane");
  await rows.first().press("Enter");
  await pane.waitFor();
  assert.equal(await page.locator(".mr-item").count() > 0 && await page.locator(".mr-row").count(), 0);
  const first = await pane.locator("h2").first().innerText();
  await pane.getByRole("button", { name: /de baixo$/ }).click();
  assert.notEqual(await pane.locator(".mr-bar .mono").innerText(), "");
  await pane.getByRole("button", { name: /de cima$/ }).click();
  assert.equal(await pane.locator("h2").first().innerText(), first);
  assert.equal(await page.locator(".mrs-page .btn-accent:visible").count() <= 1, true);
  await page.keyboard.press("Escape");
  await pane.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.matches(".mr-open"));
  await rows.first().press("Enter");
  await pane.getByRole("button", { name: "Abrir tarefa" }).click();
  await page.locator(".task-header h1").waitFor();
  // De volta à página, o MR continua aberto.
  await nav.click();
  assert.equal(await pane.locator("h2").first().innerText(), first);
  await page.keyboard.press("Escape");
  await pane.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.locator(".list-page").waitFor({ state: "detached" });
  console.log("Merge stays outside, the MR opens beside the list and Escape closes it first OK");

  if (me) {
    // O número no cartão de Tarefas abre o MR na página de MRs.
    await page.locator(".nav-row", { hasText: "Tarefas" }).click();
    await page.getByRole("button", { name: /^Abrir !418\./ }).click();
    await pane.getByText("Aplica a configuração de FRS por nível").waitFor();
    assert.equal(await pane.locator(".mr-bar .mono").innerText(), "!418");
    assert.match(await pane.locator(".mr-box footer").innerText(), /Libera quando o CI passar, as conversas forem resolvidas e alguém aprovar/);
    assert.equal(await pane.locator(".mr-thread .review-line[data-sign='+']").count() > 0, true);
    // Só dá para responder onde a última fala é de outra pessoa; a resposta sai com o número dela.
    assert.equal(await pane.getByRole("button", { name: "Responder", exact: true }).count(), 2);
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    const field = pane.locator("textarea");
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
    assert.equal(await button("Enviar resposta").isDisabled(), true);
    await field.fill("Trato o nulo antes de salvar.");
    await field.press("Escape");
    assert.equal(await pane.count(), 1);
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    assert.equal(await field.inputValue(), "Trato o nulo antes de salvar.");
    await pane.getByLabel("Resolver conversa").check();
    await button("Enviar resposta").click();
    await field.waitFor({ state: "detached" });
    assert.equal(await calls("gitlab_reply"), 1);
    const reads = await calls("my_mr_page");
    await pane.getByRole("tab", { name: /^Visão geral/ }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await pane.locator(".review-file").count(), 2);
    await page.keyboard.press("ArrowRight");
    await pane.getByText("TeamCity · MeWeb Build #981").waitFor();
    assert.equal(await calls("my_mr_page"), reads);
    await page.keyboard.press("Escape");
    // Sem tarefa aqui, o MR abre do mesmo jeito e a resposta fica no GitLab.
    await filters.filter({ hasText: "Sem tarefa" }).click();
    await rows.first().click();
    await pane.getByText("Sem tarefa aqui").waitFor();
    assert.equal(await pane.getByRole("button", { name: "Abrir tarefa" }).count(), 0);
    await page.keyboard.press("Escape");
    await filters.filter({ hasText: "Abertos" }).click();
    console.log("Whole MR: merge box, reply, tabs and MR without a task OK");

    await button("Consultar pedidos").click();
    const picker = page.getByRole("dialog", { name: "Projetos para revisar" });
    for (const box of await picker.locator("input").all()) await box.check();
    await picker.getByText("Consultar pedidos").press("Enter");
    const request = page.locator(".incoming .mr-open").first();
    await request.click();
    await page.locator(".review-stack").waitFor();
    assert.equal(await page.locator(".topbar").count(), 0);
    assert.equal(await page.locator(".review-file").count(), 2);
    await page.locator(".review-files button").nth(1).click();
    assert(await focused(page.locator(".review-file").nth(1)));
    // Setas andam entre as abas sem trocar o conteúdo; Enter abre.
    await page.getByRole("tab", { name: /^Alterações/ }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(".review-stack").count(), 1);
    await page.keyboard.press("Enter");
    await page.getByText(/Nenhuma análise nesta revisão/).waitFor();
    await button("Detalhes").click();
    assert.equal(await page.locator(".review-side").count(), 0);
    await button("Detalhes").click();
    assert.equal(await page.locator(".list-page").isVisible(), false);
    await button("Concluir revisão").click();
    await page.locator(".list-page").waitFor();
    assert.equal(await calls("set_review_done"), 1);
    assert.equal(await calls("publish_discussions"), 0);
    await button("Concluídos (1)").waitFor();
    console.log("Colleague review: files, tabs, details and local conclusion OK");
  }

  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(url.href);
  await nav.click();
  await rows.first().waitFor();
  const overflow = () => page.evaluate(() => [...document.querySelectorAll(".list-page, .list-scroll, .mr-row, .mr-pane, .mr-scroll, .mr-main, .review-session, .task-tabs, .task-header")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
  assert.deepEqual(await overflow(), []);
  await rows.first().press("Enter");
  await page.locator(".mr-pane").waitFor();
  assert.deepEqual(await overflow(), []);
  await page.keyboard.press("Escape");
  if (me) {
    await button("Consultar pedidos").click();
    const picker = page.getByRole("dialog", { name: "Projetos para revisar" });
    for (const box of await picker.locator("input").all()) await box.check();
    await picker.getByText("Consultar pedidos").press("Enter");
    await page.locator(".incoming .mr-open").first().press("Enter");
    await page.locator(".review-stack").waitFor();
    assert.deepEqual(await overflow(), []);
    // Com o trilho a 900 px, a lista cabe. Acima do limite da sobreposição,
    // a lateral aberta deixa menos de 760 px e a revisão usa o seletor.
    await page.locator(".review-files button").nth(1).click();
    assert(await focused(page.locator(".review-file").nth(1)));
    await page.setViewportSize({ width: 1001, height: 600 });
    await page.locator(".sidebar:not([data-collapsed])").waitFor();
    await page.getByLabel("Ir para o arquivo").selectOption("1");
    assert(await focused(page.locator(".review-file").nth(1)));
    // Os Detalhes abrem por cima: o Esc fecha primeiro eles.
    await button("Detalhes").click();
    await page.locator(".review-side").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".review-side").count(), 0);
    assert(await focused(button("Detalhes")));
    await page.keyboard.press("Escape");
    await page.locator(".review-session").waitFor({ state: "detached" });
  }
  assert.deepEqual(errors, []);
  console.log("Narrow window OK");
} finally {
  await browser.close();
}
