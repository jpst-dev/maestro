// Página de Cards na prévia: lista, status, faixas, sprint, card aberto, edição, anexos, ligações, histórico, comentário, teclado, erros e janela estreita.
//   npx vite --mode me --port 1420 e node scripts/cards-preview.mjs
//   npx vite --port 1420 e node scripts/cards-preview.mjs --personal
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { measure } from "./cards-cases.mjs";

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
  const toast = page.locator(".card-toast");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const line = (key) => page.locator(`.card-row:has([data-card="${key}"])`);
  const groupOf = (key) => card(key).evaluate((el) => el.closest("section").getAttribute("aria-label"));
  /** Troca o status pelo menu da linha. */
  const setStatus = async (key, to) => {
    await line(key).locator('button[aria-label^="Mudar o status"]').click();
    await page.locator(".menu-status").getByText(to, { exact: true }).click();
  };
  /** As partes do card aberto. */
  const part = (name) => pane.getByRole("tab", { name: new RegExp("^" + name) });
  const openPart = async (name) => { await part(name).click(); assert.equal(await part(name).getAttribute("aria-selected"), "true"); };
  const details = async () => { await openPart("Detalhes"); await pane.getByText("Relator").waitFor(); };
  const fold = (name) => page.locator(".mr-heading", { hasText: name });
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
  assert.equal(await calls("mepro_card_page"), 0);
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
  await pane.getByRole("button", { name: "Abrir tarefa", exact: true }).click();
  await page.locator(".task-header h1").waitFor();
  // De volta à página, o card continua aberto.
  await nav.click();
  await pane.getByRole("heading", { name: "Descrição" }).waitFor();
  await pane.getByRole("button", { name: /^Fechar/ }).click();
  console.log("Card pane, Escape and opening the task OK");

  if (me) {
    assert.equal(await button("Quadro").count(), 0);
    // Na linha só mudam o status e o MR: o próximo passo fica no card aberto.
    assert.equal(await page.locator(".card-row .btn").count(), 0);
    // O atraso e o que acontece agora são ditos por extenso; o número abre o MR na página dele.
    await line("PF-1234").getByText("MR em revisão").waitFor();
    await line("PF-1234").getByRole("button", { name: "Abrir !421" }).click();
    await page.locator(".mr-pane").getByText("!421", { exact: true }).first().waitFor();
    await nav.click();

    // O status muda na linha, o card troca de grupo e o aviso desfaz.
    await setStatus("PF-1234", "Code Review");
    await toast.getByText("PF-1234 foi para Code Review").waitFor();
    assert.equal(await groupOf("PF-1234"), "Em revisão");
    assert.equal(await calls("mepro_transition"), 1);
    assert.equal(await pane.count(), 0);
    await button("Desfazer").click();
    await toast.getByText("PF-1234 voltou para In Development").waitFor();
    assert.equal(await groupOf("PF-1234"), "Em desenvolvimento");
    // Card sem tarefa aqui também muda; recusado pelo ME.PRO, volta para onde estava.
    await setStatus("PF-8860", "Ready for Testing");
    await toast.getByText("PF-8860 foi para Ready for Testing").waitFor();
    assert.equal(await groupOf("PF-8860"), "Aguardando QA");
    const sent = await calls("mepro_transition");
    await page.evaluate(() => { window.__failMove = "Preencha o campo Time"; });
    await setStatus("PF-8801", "In Development");
    await page.waitForFunction((n) => window.__calls.mepro_transition === n, sent + 1);
    await page.locator('article[aria-busy="true"]').waitFor({ state: "detached" });
    assert.equal(await groupOf("PF-8801"), "A fazer");
    await page.evaluate(() => { window.__failMove = null; });
    console.log("Status menu, undo and refusal OK");

    // Comentário de outra pessoa conta em Precisam de você até o card ser aberto.
    await line("PF-94533").getByText("Paula comentou").waitFor();
    const filter = (name) => page.locator(".list-tools").getByRole("button", { name });
    await filter(/^Bugs/).click();
    assert(await items.count() < total);
    await filter(/^Todos/).click();
    assert.equal(await items.count(), total);
    // Grupo recolhido continua assim ao voltar; a busca mostra o que achou mesmo assim.
    await fold("A fazer").click();
    assert.equal(await card("PF-8801").count(), 0);
    await page.reload();
    await nav.click();
    assert.equal(await fold("A fazer").getAttribute("aria-expanded"), "false");
    await search.fill("PF-8801");
    await card("PF-8801").waitFor();
    await search.fill("");
    await fold("A fazer").click();
    await card("PF-8801").waitFor();
    console.log("Filters and saved view OK");

    // O card aberto: a lista encolhe, e o que o ME.PRO sabe dele aparece de uma vez.
    await card("PF-94533").click();
    await pane.locator(".card-back").getByText("as colunas saem deslocadas no arquivo").waitFor();
    assert.equal(await pane.locator(".btn-accent").count(), 1);
    assert.equal(await page.locator(".card-item").count(), total);
    // O quadrado do tipo nunca vem sem o nome.
    assert.match(await page.locator(".card-item", { hasText: "PF-8902" }).innerText(), /Bug PF-8902/);
    assert.match(await page.locator(".card-item", { hasText: "PF-94533" }).innerText(), /Tarefa PF-94533/);
    assert.equal(await page.locator(".card-row").count(), 0);
    await details();
    for (const name of ["Card", "Desenvolvimento", "No Maestro"]) await pane.getByRole("heading", { name, exact: true }).waitFor();
    assert.equal(await calls("mepro_card_history"), 0);
    await openPart("Histórico");
    await pane.getByText("moveu de Ready for Testing para Return QA").waitFor();
    await pane.getByText("editou a descrição 2 vezes").waitFor();
    assert.equal(await calls("mepro_card_history"), 1);
    await part("Histórico").press("ArrowLeft");
    await pane.locator("textarea").waitFor();
    // O retorno não se repete em Comentários: fica o caminho até ele.
    assert.equal(await pane.getByText("as colunas saem deslocadas").count(), 0);
    await button("Ver retorno").click();
    await button("Responder").click();
    await page.waitForFunction(() => document.activeElement?.matches(".card-pane textarea"));
    await openPart("Resumo");
    await button("Abrir o anexo cotacao-exemplo.xlsx").click();
    await page.waitForFunction(() => window.__calls.mepro_file_url === 1);
    // Ligar: aceita o endereço colado e recusa o próprio card.
    await button("Ligar card").click();
    const other = pane.getByLabel("Número ou endereço do outro card");
    await other.fill("PF-94533");
    assert(await button("Ligar").isDisabled());
    await other.fill("nada");
    await other.press("Escape");
    assert.equal(await other.count(), 0);
    assert.equal(await pane.count(), 1);
    await button("Ligar card").click();
    await other.fill("https://exemplo.test/PF-8811");
    await button("Ligar a PF-8811").click();
    await pane.locator(".card-links li", { hasText: "PF-8811" }).waitFor();
    assert.equal(await calls("mepro_link"), 1);
    // O ligado, o Bug do caminho e as setas trocam o card aberto.
    await pane.locator(".card-links li", { hasText: "PF-8811" }).getByRole("button").click();
    await pane.getByRole("heading", { name: "Aviso de prazo da cotação" }).waitFor();
    await openPart("Detalhes");
    await pane.getByText("Chegou", { exact: true }).waitFor();
    await button("Card de cima").click();
    assert.equal(await pane.getByRole("heading", { name: "Aviso de prazo da cotação" }).count(), 0);
    await card("PF-94533").click();
    await pane.locator(".card-crumbs").getByRole("button", { name: /PF-94400/ }).click();
    await pane.getByRole("heading", { name: "Flag Emissor não respeitada" }).waitFor();
    await button("Fechar o card").click();
    // Parte que não veio é dita, e o resto do card continua.
    await page.evaluate(() => { window.__failPart = "files"; });
    await button("Atualizar").click();
    await card("PF-94533").click();
    await pane.getByText("Não consegui ler os anexos.").waitFor();
    await page.evaluate(() => { window.__failPart = null; });
    await pane.getByRole("button", { name: "Tentar de novo" }).click();
    await pane.getByText("cotacao-exemplo.xlsx").waitFor();
    await button("Fechar o card").click();
    console.log("Open card, attachments, links and history OK");

    // O que já foi lido aparece na hora: fechar e abrir, trocar de página e abrir a mesma lista não leem de novo.
    await card("PF-8860").click();
    await details();
    const opened = await calls("mepro_card_page");
    await button("Fechar o card").click();
    await card("PF-8860").click();
    await details();
    await page.locator(".nav-mrs").click();
    await pane.waitFor({ state: "detached" });
    await nav.click();
    await pane.getByText("Relator").waitFor();
    assert.equal(await calls("mepro_card_page"), opened);
    for (const [list, name] of [["mepro_card_sprints", /^Trocar a sprint/], ["mepro_transitions", /^Mudar o status/]]) {
      const from = await calls(list);
      for (let i = 0; i < 2; i++) {
        await pane.getByRole("button", { name }).first().click();
        await page.locator(".popover :is([role=option], [role=menuitemradio])").first().waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".popover").waitFor({ state: "detached" });
      }
      assert.equal(await calls(list), from + 1, list);
    }
    // Atualizar lê de novo, com o card aberto. Mudar o status também relê o card.
    await button("Atualizar").click();
    await page.waitForFunction((n) => window.__calls.mepro_card_page === n, opened + 1);
    const moves = await calls("mepro_transition"), confirmed = await calls("mepro_transitions");
    await pane.getByRole("button", { name: /^Mudar o status/ }).first().click();
    await page.locator(".menu-status").getByText("Code Review", { exact: true }).click();
    await page.waitForFunction((n) => window.__calls.mepro_card_page === n, opened + 2);
    // A lista guardada não vale para gravar: os destinos são conferidos antes de mover.
    assert.equal(await calls("mepro_transitions"), confirmed + 2);
    assert.equal(await calls("mepro_transition"), moves + 1);
    // Sem acesso, o que foi lido sai da tela.
    await page.evaluate(() => { window.__failCard = "Sem acesso ao ME.PRO (403)"; });
    await button("Atualizar").click();
    await pane.getByText("Sem acesso aos cards.").waitFor();
    assert.equal(await pane.getByText("Relator").count(), 0);
    await page.evaluate(() => { window.__failCard = null; });
    await pane.getByRole("button", { name: "Tentar de novo" }).click();
    await details();
    await button("Fechar o card").click();
    console.log("Kept reads, refresh and lost access OK");

    // Editar: cada campo no lugar dele, e o Esc não fecha o card.
    await card("PF-94533").click();
    await button("Editar o título").click();
    const title = pane.getByLabel("Título do card");
    assert.equal(await title.inputValue(), "[service-sheet-api] Flag Emissor");
    assert(await focused(title));
    await title.press("Escape");
    assert.equal(await title.count(), 0);
    assert.equal(await pane.count(), 1);
    await button("Editar o título").click();
    await title.fill("[service-sheet-api] Flag Emissor por filial");
    await title.press("Enter");
    await pane.getByRole("heading", { name: "Flag Emissor por filial" }).waitFor();
    await card("PF-94533").getByText("Flag Emissor por filial").waitFor();
    assert.equal(await calls("mepro_edit_card"), 1);
    // Mudaram outro campo no meio: grava do mesmo jeito, sem apagar o que o outro fez.
    await button("Editar a descrição").click();
    const body = pane.getByLabel("Descrição do card");
    await page.evaluate(() => { window.__clash = (c) => { c.titulo = "[service-sheet-api] Flag Emissor"; }; });
    await body.fill("h2. Contexto\nConferir com [~pessoa:7].");
    await body.press("Escape");
    await body.waitFor();
    await button("Salvar").click();
    await pane.getByText("Conferir com @Paula Nunes.").waitFor();
    assert.equal(await calls("mepro_edit_card"), 3);
    // Mudaram a mesma descrição: nada é gravado por cima, e o texto da pessoa continua ali e ao trocar de card.
    await button("Editar a descrição").click();
    await page.evaluate(() => { window.__clash = (c) => { c.descricao = "Texto da Paula"; }; });
    await body.fill("Meu texto");
    await button("Salvar").click();
    await pane.getByText("Alguém mudou a descrição enquanto você editava.").waitFor();
    await pane.getByText("Texto da Paula", { exact: true }).waitFor();
    await card("PF-1234").click();
    assert.equal(await body.count(), 0);
    await card("PF-94533").click();
    assert.equal(await body.inputValue(), "Meu texto");
    await page.evaluate(() => { window.__failEdit = "ME.PRO: descrição longa demais"; });
    await button("Salvar o meu mesmo assim").click();
    await pane.getByRole("alert").getByText("ME.PRO: descrição longa demais").waitFor();
    assert.equal(await body.inputValue(), "Meu texto");
    await page.evaluate(() => { window.__failEdit = null; });
    await button("Salvar o meu mesmo assim").click();
    await pane.locator(".card-text", { hasText: "Meu texto" }).waitFor();
    assert.equal(await body.count(), 0);
    await details();
    // Responsável por busca, sprint pela lista; o teclado escolhe e o Esc só fecha a lista.
    const picks = page.locator(".card-picks");
    await pane.getByRole("button", { name: /^Trocar o responsável/ }).click();
    await picks.locator("input").press("Escape");
    await picks.waitFor({ state: "detached" });
    assert.equal(await pane.count(), 1);
    await pane.getByRole("button", { name: /^Trocar o responsável/ }).click();
    await picks.locator("input").fill("car");
    await picks.getByRole("option", { name: "Carlos Prado" }).waitFor();
    await picks.locator("input").press("ArrowDown");
    await picks.locator("input").press("Enter");
    await pane.getByRole("button", { name: "Trocar o responsável, agora Carlos Prado" }).waitFor();
    await pane.getByRole("button", { name: /^Trocar a sprint/ }).click();
    await picks.getByRole("option").first().waitFor();
    assert.match(await picks.getByRole("option").first().innerText(), /Compras.*Sprint 2/);
    await picks.getByRole("option", { name: "[Fiscal] Sprint 3 - Q4/2026" }).click();
    await pane.getByRole("button", { name: /^Trocar a sprint, agora \[Fiscal\]/ }).waitFor();
    // Outra pessoa trocou o responsável ao mesmo tempo: a escolha não passa por cima.
    await page.evaluate(() => { window.__clash = (c) => { c.responsavelNome = "Pedro Lima"; }; });
    await pane.getByRole("button", { name: /^Trocar o responsável/ }).click();
    await picks.locator("input").fill("paula");
    await picks.getByRole("option", { name: "Paula Nunes" }).click();
    await pane.getByText("alguém acabou de mudar o responsável para Pedro Lima").waitFor();
    // Anexar: desistir na janela não faz nada; a falha é dita.
    await page.evaluate(() => { window.__cancel = true; });
    await button("Anexar").click();
    await page.waitForFunction(() => window.__calls["plugin:dialog|open"] === 1);
    await page.evaluate(() => { window.__cancel = false; window.__failAttach = "O arquivo passa de 10 MB. Anexe pelo ME.PRO."; });
    await button("Anexar").click();
    await pane.getByText("O arquivo passa de 10 MB.").waitFor();
    await page.evaluate(() => { window.__failAttach = null; });
    await button("Anexar").click();
    await pane.getByText("Veja no Resumo").waitFor();
    await openPart("Resumo");
    await button("Abrir o anexo tela-corrigida.png").waitFor();
    await button("Fechar o card").click();
    // Só o que o ME.PRO deixa a pessoa mudar tem como editar.
    await page.evaluate(() => { window.__can = { title: false, description: false, assignee: true, sprint: false, files: false }; });
    await button("Atualizar").click();
    await card("PF-1234").click();
    await details();
    await pane.getByRole("button", { name: /^Trocar o responsável/ }).waitFor();
    assert.equal(await pane.getByRole("button", { name: /^(Editar|Trocar a sprint|Anexar)/ }).count(), 0);
    await page.evaluate(() => { window.__can = null; });
    await button("Fechar o card").click();
    // Os próximos passos contam com o que o recarregamento desfaz.
    await page.reload();
    await nav.click();
    console.log("Editing, clashes, attachments and permissions OK");

    // Comentário: o rascunho fica no card, a falha não apaga o texto e publicar relê a lista.
    await card("PF-94533").click();
    await pane.locator(".card-back .card-said").waitFor();
    await openPart("Comentários");
    await pane.locator(".card-said").first().waitFor();
    const before = await pane.locator(".card-said").count();
    const say = pane.locator("textarea");
    await say.fill("Validado no trunk com dados fictícios.");
    await card("PF-1234").click();
    await openPart("Comentários");
    assert.equal(await say.inputValue(), "");
    await card("PF-94533").click();
    await openPart("Comentários");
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
    await page.evaluate(() => { window.__failPart = "comments"; });
    await button("Atualizar").click();
    await card("PI-6037").click();
    await openPart("Comentários");
    await pane.getByText("Não consegui ler os comentários.").waitFor();
    assert.equal(await pane.getByText("Nenhum comentário").count(), 0);
    await page.evaluate(() => { window.__failPart = null; });
    await pane.getByRole("button", { name: "Tentar de novo" }).click();
    await pane.getByText("Nenhum comentário").waitFor();
    await button("Fechar o card").click();
    console.log("Read failure and retry OK");

    await page.getByRole("button", { name: /Agrupar por/ }).click();
    await page.getByRole("menuitemradio", { name: "PDD e Bug" }).click();
    const lane = page.getByRole("region", { name: "Obrigatoriedade FRS", exact: true });
    await lane.getByText(/de \d+ prontos/).waitFor();
    assert.equal(await lane.locator('[data-card="PI-6037"]').count(), 1);
    await lane.locator(".mr-heading").click();
    assert.equal(await card("PI-6037").count(), 0);
    await lane.locator(".mr-heading").click();
    await card("PI-6037").waitFor();
    // A chave da faixa abre o PDD, mesmo sem ser um card meu.
    await button("Abrir o PDD PI-5877").click();
    await pane.getByText("PI-5877").waitFor();
    await button("Fechar o card").click();
    console.log("PDD lanes OK");

    // Card com tarefa aberta só pela branch não oferece começar outra.
    await card("PI-6050").click();
    await openPart("Detalhes");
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

    // O histórico é do status que o card tinha: com outro, a lista antiga sai e ele é lido de novo.
    await page.goto(url.href);
    await nav.click();
    await card("PF-94533").click();
    await openPart("Histórico");
    await pane.locator(".card-changes li").first().waitFor();
    const told = await calls("mepro_card_history");
    await pane.getByRole("button", { name: /^Mudar o status/ }).first().click();
    await page.locator(".menu-status").getByText("In Development", { exact: true }).click();
    await toast.getByText("PF-94533 foi para In Development").waitFor();
    await page.waitForFunction((n) => window.__calls.mepro_card_history === n, told + 1);
    await pane.locator(".card-changes li").first().waitFor();
    console.log("History follows the status OK");

    // Analisar leva o comentário e o pedido ao rascunho. Nada é enviado nem muda no ME.PRO.
    await page.goto(url.href);
    await nav.click();
    await card("PF-94533").click();
    await button("Analisar com Claude").waitFor();
    const quiet = () => page.evaluate(() => Object.entries(window.__calls).filter(([k]) => /write|send|mepro_(transition|comment|edit|link|attach)$/.test(k)).sort().join());
    const wrote = await quiet();
    await button("Analisar com Claude").click();
    const composer = page.locator(".chat-composer textarea:visible");
    await composer.waitFor();
    assert.equal(await composer.inputValue(), "Investigue o retorno do QA no card PF-94533. Reproduza o problema antes de corrigir.");
    await page.getByText("PF-94533 · comentário de Paula Nunes").first().waitFor();
    assert.equal(await quiet(), wrote);
    console.log("QA return to the chat draft OK");

    // O Resumo da tarefa mostra o último comentário que a lista já trouxe, sem ler o card.
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
    await nav.click();
    await card("PF-94533").click();
    // O pedido que vem de fora abre o Resumo do card, mesmo que ele tenha ficado em outra aba.
    await openPart("Detalhes");
    await pane.getByRole("button", { name: "Abrir tarefa", exact: true }).click();
    const pages = await calls("mepro_card_page");
    const back = page.locator(".stage-return");
    if (!(await back.isVisible())) await page.getByRole("button", { name: /^Resumo/ }).or(page.getByRole("tab", { name: /^Resumo/ })).first().click();
    await back.getByText("as colunas saem deslocadas no arquivo").waitFor();
    assert.equal(await calls("mepro_card_page"), pages);
    await back.getByRole("button", { name: "Ver retorno no card" }).click();
    await pane.locator(".card-back").waitFor();
    await pane.and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Tab");
    assert(await pane.locator(":focus").count());
    await button("Fechar o card").click();
    console.log("QA return in the task summary OK");

    // Ao abrir o app, a última lista aparece antes da leitura, sem oferecer mudança.
    await page.goto(`${url.href}&saved`);
    await nav.click();
    await line("PF-8860").getByText("Cupom guardado").waitFor();
    assert.equal(await line("PF-8860").getByRole("button", { name: /^Mudar o status/ }).count(), 0);
    await page.evaluate(() => window.__releaseCards());
    await line("PF-8860").getByRole("button", { name: /^Mudar o status/ }).waitFor();
    assert.equal(await line("PF-8860").getByText("Cupom guardado").count(), 0);
    console.log("Saved list on start OK");

    // O feed: sem novidade, o ciclo de dois minutos só pergunta o que mudou; com novidade, relê só o card dela.
    const timed = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    timed.on("pageerror", (error) => errors.push(error.message));
    await timed.clock.install();
    await timed.goto(url.href);
    await timed.locator(".nav-cards").click();
    await timed.locator('article [data-card="PF-1234"]').waitFor();
    const reads = ["mepro_changes", "mepro_cards", "mepro_tree", "mepro_my_cards", "mepro_ancestors", "mepro_card_news"];
    const cycle = async (setup) => {
      const before = await timed.evaluate((run) => { if (run) Object.assign(window, run); return { ...window.__calls }; }, setup);
      await timed.clock.runFor(120_000);
      const after = await timed.evaluate(() => ({ ...window.__calls }));
      return reads.map((k) => (after[k] ?? 0) - (before[k] ?? 0));
    };
    await cycle();
    await cycle();
    assert.deepEqual(await cycle(), [1, 0, 0, 0, 0, 0]);
    assert.deepEqual(await cycle({ __changes: [{ key: "PF-0000" }] }), [1, 0, 0, 0, 0, 0]);
    assert.deepEqual(await cycle({ __changes: [{ key: "PF-94533", fields: false }] }), [1, 0, 0, 0, 0, 1]);
    assert.deepEqual(await cycle({ __changes: [{ key: "PF-1234" }] }), [1, 1, 0, 1, 0, 1]);
    // Adiado, vale a leitura de sempre; a lista de cards espera os dez minutos dela.
    const deferred = await cycle({ __feedFails: "MEPRO_READ_DEFERRED" });
    assert.deepEqual([deferred[0], deferred[1], deferred[2] > 0, deferred[3]], [1, 1, true, 0]);
    assert.deepEqual(await cycle({ __feedFails: null }), [1, 0, 0, 0, 0, 0]);
    // O Atualizar não pergunta ao feed: lê tudo.
    const asked = await timed.evaluate(() => ({ ...window.__calls }));
    await timed.getByRole("button", { name: /^Atualizar/ }).first().click();
    await timed.waitForFunction((n) => window.__calls.mepro_card_news > n, asked.mepro_card_news);
    const refreshed = await timed.evaluate(() => ({ ...window.__calls }));
    assert(reads.slice(1).every((k) => refreshed[k] > asked[k]) && refreshed.mepro_changes === asked.mepro_changes);
    await timed.close();
    console.log("Changes feed OK");
  } else {
    assert.equal(await page.getByRole("button", { name: /Agrupar por|Sprint atual|^Bugs/ }).count(), 0);
    assert.equal(await page.locator("button.card-status").count(), 0);
    await card(first).click();
    await pane.waitFor();
    assert.equal(await page.locator(".card-pane textarea").count(), 0);
    assert.deepEqual(await pane.getByRole("tab").allInnerTexts(), ["Resumo", "Detalhes"]);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((k) => k.startsWith("mepro_"))), []);
  }

  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(url.href);
  await nav.click();
  await card(first).waitFor();
  const overflow = () => page.evaluate(() => [...document.querySelectorAll(".list-page, .list-tools, .card-list, .card-row, .card-pane, .card-pane .mr-bar, .mr-scroll, .card-tabs, .mr-main")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
  assert.deepEqual(await overflow(), []);
  // O card cobre a lista e recebe o foco; o Esc volta para a linha.
  await card(first).press("Enter");
  await pane.waitFor();
  assert(await focused(pane));
  for (const tab of await pane.getByRole("tab").all()) {
    await tab.click();
    assert.deepEqual(await overflow(), []);
  }
  await page.keyboard.press("Escape");
  await pane.waitFor({ state: "detached" });
  if (me) {
    // Depois de fechar o card, a mesma linha está na mesma altura. Também ao ir a outra página e voltar.
    const scroll = page.locator(".cards-body .list-scroll");
    const top = (key) => card(key).evaluate((el) => Math.round(el.closest("article").getBoundingClientRect().top));
    await scroll.evaluate((el) => { el.scrollTop = 260; });
    const key = await items.evaluateAll((all) => all.find((x) => x.getBoundingClientRect().top > 250).dataset.card);
    const was = await top(key);
    await card(key).click();
    await pane.waitFor();
    await page.keyboard.press("Escape");
    await pane.waitFor({ state: "detached" });
    assert(Math.abs(await top(key) - was) <= 1);
    assert(await focused(card(key)));
    await page.locator(".nav-mrs").click();
    await page.locator(".cards-page").waitFor({ state: "detached" });
    await nav.click();
    await card(key).waitFor();
    assert(Math.abs(await top(key) - was) <= 1);
  }
  assert.deepEqual(errors, []);
  console.log("Narrow window OK");
  if (me) {
    // Recusa, troca de conexão, status e respostas fora de ordem, nas duas janelas.
    const found = await measure(browser, url.href, [[1440, 900], [900, 600]]);
    assert.deepEqual(found.filter((r) => !r.ok), []);
    console.log(`Access, history and order cases OK (${found.length})`);
  }
} finally {
  await browser.close();
}
