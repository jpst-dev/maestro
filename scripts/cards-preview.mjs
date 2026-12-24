// Página de Cards na prévia: lista, quadro, arrastar, faixas, sprint, painel do card, comentário, teclado, erros e janela estreita.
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
  const items = page.locator("article [data-card]");
  const pane = page.locator(".card-pane");
  const card = (key) => page.locator(`article [data-card="${key}"]`);
  const column = (stage) => page.locator(`.card-column[data-stage="${stage}"]`);
  const toast = page.locator(".card-toast");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const stageOf = (key) => card(key).evaluate((el) => el.closest("[data-stage]").dataset.stage);
  /** Segura o cartão, anda em passos e solta (ou só para, com `hold`) no meio da coluna. */
  const drag = async (key, stage, hold = false) => {
    await card(key).scrollIntoViewIfNeeded();
    const from = await card(key).boundingBox();
    const to = await column(stage).boundingBox();
    await page.mouse.move(from.x + 12, from.y + 8);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, Math.max(to.y + 40, 220), { steps: 6 });
    await page.locator("body[data-card-drag]").waitFor();
    if (!hold) await page.mouse.up();
  };
  const first = me ? "PF-1234" : "PAG-51";

  url.search = me ? "?demo&cards" : "?vitrine";
  // Quem já usou a página antes: o comentário de agora é novidade.
  await page.addInitScript(() => localStorage.getItem("cardsSeen") ?? localStorage.setItem("cardsSeen", JSON.stringify({ from: "2020-01-01T00:00:00Z", cards: {} })));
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
  if (me) {
    // Abre na sprint atual; a outra escolha traz o que está fora dela.
    const short = await items.count();
    assert.equal(await card("PF-8801").count(), 0);
    await page.getByRole("button", { name: "Sprint atual" }).click();
    await page.getByRole("menuitemradio", { name: "Todos os meus" }).click();
    await card("PF-8801").waitFor();
    assert(await items.count() > short);
  }
  const total = await items.count();
  // Nada do card é lido antes do clique.
  assert.equal(await calls("mepro_comments"), 0);
  // Ao rolar, os nomes das colunas e o cabeçalho do grupo ficam à vista, um embaixo do outro.
  const gap = await page.locator(".cards-body .list-scroll").evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const at = (sel) => el.querySelector(sel).getBoundingClientRect();
    el.scrollTop = 40;
    const said = [el.scrollTop, at(".mr-head").top - top, at(".mr-group").top - at(".mr-head").bottom];
    el.scrollTop = 0;
    return said;
  });
  if (gap[0]) assert(Math.abs(gap[1]) <= 1 && Math.abs(gap[2]) <= 1, `cabeçalhos fora do lugar: ${gap}`);
  if (me) assert(gap[0] > 0);
  console.log("Stages, sprint and window header OK");

  await page.keyboard.press("/");
  const search = page.locator(".list-page .board-search input");
  assert(await focused(search));
  await search.fill(first);
  assert.equal(await items.count(), 1);
  await search.fill("nada parecido");
  await button("Limpar os filtros").waitFor();
  await search.press("Escape");
  assert.equal(await items.count(), total);
  await items.first().focus();
  await page.keyboard.press("ArrowDown");
  assert(!(await focused(items.first())));
  await page.keyboard.press("ArrowUp");
  assert(await focused(items.first()));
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
    // A página abre em lista; o quadro é a outra visão, com o mesmo próximo passo.
    assert.equal(await page.locator(".card-list").count(), 1);
    await page.locator(".card-row", { hasText: "PF-8801" }).getByRole("button", { name: "Começar" }).waitFor();
    // O atraso e o MR dizem por extenso como estão.
    const row = page.locator(".card-row", { hasText: "PF-1234" });
    await row.getByText("Atrasado: MR em revisão").waitFor();
    await row.getByText("1 comentário", { exact: true }).waitFor();
    await button("Quadro").click();
    await page.locator(".card-tile", { hasText: "PF-8801" }).getByRole("button", { name: "Começar" }).waitFor();
    // Arrastar pede a mudança ao ME.PRO, e o aviso desfaz.
    assert.equal(await card("PF-1234").locator("xpath=ancestor::article").getByText("O MR !421 já está em revisão").count(), 1);
    await drag("PF-1234", "review");
    await toast.getByText("PF-1234 foi para Code Review").waitFor();
    assert.equal(await stageOf("PF-1234"), "review");
    assert.equal(await calls("mepro_transition"), 1);
    // Soltar não conta como clique.
    assert.equal(await pane.count(), 0);
    await button("Desfazer").click();
    await toast.getByText("PF-1234 voltou para In Development").waitFor();
    assert.equal(await stageOf("PF-1234"), "dev");

    // Card sem tarefa aqui também muda.
    await drag("PF-8860", "qa");
    await toast.getByText("PF-8860 foi para Ready for Testing").waitFor();
    assert.equal(await stageOf("PF-8860"), "qa");

    // Esc no meio do caminho cancela, sem fechar a página.
    const sent = await calls("mepro_transition");
    await drag("PF-8811", "done", true);
    assert.equal(await column("done").getAttribute("data-over"), "");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await page.locator(".card-ghost, [data-over], [data-dragging]").count(), 0);
    assert.equal(await stageOf("PF-8811"), "qa");
    assert(await page.locator(".cards-page").isVisible());

    // Etapa que o card não aceita e recusa do ME.PRO: ele volta para onde estava.
    await drag("PF-8902", "done");
    await toast.getByText("O ME.PRO não deixa levar o PF-8902").waitFor();
    assert.equal(await stageOf("PF-8902"), "todo");
    assert.equal(await calls("mepro_transition"), sent);
    await page.evaluate(() => { window.__failMove = "Preencha o campo Time"; });
    await drag("PF-8801", "dev");
    await page.waitForFunction((n) => window.__calls.mepro_transition === n, sent + 1);
    await page.locator('article[aria-busy="true"]').waitFor({ state: "detached" });
    assert.equal(await stageOf("PF-8801"), "todo");
    await page.evaluate(() => { window.__failMove = null; });
    console.log("Drag, undo, cancel and refusal OK");

    // Comentário de outra pessoa é novidade até o card ser aberto.
    const dot = page.getByRole("img", { name: "Comentário novo de Paula Nunes" });
    assert.equal(await dot.count(), 1);
    await card("PF-94533").click();
    await pane.waitFor();
    assert.equal(await dot.count(), 0);
    await button("Fechar o card").click();

    // Na lista, o status muda na própria linha.
    await button("Lista").click();
    assert.equal(await items.count(), total);
    await page.locator('.card-row button[aria-label^="Mudar o status de PF-1234"]').click();
    await page.locator(".menu-status").getByText("Waiting for Build").click();
    await page.locator('.card-row button[aria-label="Mudar o status de PF-1234. Agora: Waiting for Build"]').waitFor();
    const filter = (name) => page.locator(".list-tools").getByRole("button", { name });
    await filter(/^Bugs/).click();
    assert(await items.count() < total);
    await filter(/^Todos/).click();
    assert.equal(await items.count(), total);
    // Grupo recolhido continua assim ao voltar; o filtro mostra o que achou mesmo assim.
    await button("Recolher A fazer").click();
    assert.equal(await card("PF-8801").count(), 0);
    await page.reload();
    await nav.click();
    await page.locator(".card-list").waitFor();
    await button("Mostrar A fazer").waitFor();
    await filter(/^A fazer/).click();
    await card("PF-8801").waitFor();
    await filter(/^Todos/).click();
    await button("Mostrar A fazer").click();
    await card("PF-8801").waitFor();
    // O estado da tarefa, na linha, leva até ela.
    await page.locator(".card-row", { hasText: "PI-6024" }).getByRole("button", { name: /^Abrir a tarefa/ }).click();
    await page.locator(".task-header h1").waitFor();
    await nav.click();
    console.log("List, status menu and saved view OK");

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

    await page.getByRole("button", { name: /Agrupar por/ }).click();
    await page.getByRole("menuitemradio", { name: "PDD e Bug" }).click();
    await button("Quadro").click();
    const lane = page.getByRole("region", { name: "Obrigatoriedade FRS", exact: true });
    await lane.getByText(/de \d+ prontos/).waitFor();
    assert.equal(await lane.locator('[data-card="PI-6037"]').count(), 1);
    await button("Recolher Obrigatoriedade FRS").click();
    assert.equal(await card("PI-6037").count(), 0);
    await button("Mostrar Obrigatoriedade FRS").click();
    await card("PI-6037").waitFor();
    // O nome da faixa abre o PDD, mesmo sem ser um card meu.
    await lane.getByRole("button", { name: "Obrigatoriedade FRS", exact: true }).click();
    await pane.getByText("PI-5877").waitFor();
    await button("Fechar o card").click();
    console.log("PDD lanes OK");

    // Card com tarefa aberta só pela branch não oferece começar outra.
    await card("PI-6050").click();
    await pane.getByText("Terminou").waitFor();
    assert.equal(await pane.getByRole("button", { name: "Começar a tarefa" }).count(), 0);
    // Começar abre a Nova tarefa já com o card.
    await card("PF-8801").click();
    await pane.getByRole("button", { name: "Começar a tarefa" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    assert((await dialog.locator("textarea").evaluateAll((all) => all.map((x) => x.value))).some((v) => /PF-8801/i.test(v)));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    console.log("New task from a card OK");
  } else {
    await nav.click();
    assert.equal(await page.getByRole("button", { name: /Agrupar por|Sprint atual|^Bugs/ }).count(), 0);
    await button("Quadro").click();
    assert.equal(await page.locator(".card-tile").count(), total);
    assert.equal(await page.locator("[data-movable]").count(), 0);
    assert.equal(await page.locator(".card-pane textarea").count(), 0);
  }

  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(url.href);
  await nav.click();
  await card(first).waitFor();
  await button("Quadro").click();
  // O quadro rola de lado; a página, os cartões e a lista cabem.
  const overflow = () => page.evaluate(() => [...document.querySelectorAll(".list-page, .list-tools, .card-tile, .card-column, .card-list, .card-row, .card-pane")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
  assert.deepEqual(await overflow(), []);
  await button("Lista").click();
  assert.deepEqual(await overflow(), []);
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
