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
  if (me) assert.deepEqual(await page.locator(".mr-group h2").evaluateAll((all) => all.map((x) => x.querySelector("b").textContent)), ["Ajustes pendentes", "Para revisar", "Prontos para merge", "Aguardando"]);
  const heading = page.getByRole("button", { name: /^Aguardando/ });
  await heading.click();
  assert.equal(await heading.getAttribute("aria-expanded"), "false");
  assert(await rows.count() < total);
  await heading.click();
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

  // O merge fica nos Detalhes e é no GitLab ou no GitHub: o botão só abre a página de lá.
  assert.equal(await page.getByRole("button", { name: /^Fazer merge/ }).count(), 0);
  await page.locator(".mr-list section", { hasText: "Prontos para merge" }).locator(".mr-open").first().click();
  await page.getByRole("button", { name: /^Fazer merge no/ }).click();
  assert.equal(await page.locator(".list-page").isVisible(), true);
  assert.equal(await calls("pty_write"), 0);
  await page.keyboard.press("Escape");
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
    assert.equal(await pane.getByRole("tab", { selected: true }).innerText(), "Conversas 2");
    await pane.getByText("O nível pode vir nulo").waitFor();
    assert.equal(await pane.locator(".mr-bar .mono").innerText(), "!418");
    // A linha comentada leva ao código; as outras falas ficam recolhidas.
    await pane.getByRole("button", { name: /^FrsService\.cs:142/ }).click();
    await page.waitForFunction(() => document.activeElement?.matches(".review-line") && document.activeElement.textContent.includes("FirstOrDefault"));
    await pane.getByRole("tab", { name: /^Conversas/ }).click();
    assert.equal(await pane.getByText("Troquei por").count(), 0);
    await pane.getByRole("button", { name: "1 resposta", exact: true }).click();
    await pane.getByText("Troquei por").waitFor();
    // Só dá para responder onde a última fala é de outra pessoa; a resposta sai com o número dela.
    assert.equal(await pane.getByRole("button", { name: "Responder", exact: true }).count(), 2);
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    const field = pane.locator("textarea");
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
    assert.equal(await button("Enviar resposta").isDisabled(), true);
    await field.fill("Trato o nulo antes de salvar.");
    await field.press("Escape");
    assert.equal(await pane.count(), 1);
    await page.waitForFunction(() => document.activeElement?.textContent === "Editar rascunho");
    // O rascunho é desta conversa: continua depois de ver outro MR.
    await pane.getByRole("button", { name: /de baixo$/ }).click();
    assert.notEqual(await pane.locator(".mr-bar .mono").innerText(), "!418");
    assert.equal(await pane.getByRole("button", { name: "Editar rascunho" }).count(), 0);
    await pane.getByRole("button", { name: /de cima$/ }).click();
    await pane.getByRole("button", { name: "Editar rascunho" }).click();
    assert.equal(await field.inputValue(), "Trato o nulo antes de salvar.");
    await pane.getByLabel("Resolver conversa").check();
    await button("Enviar resposta").click();
    await field.waitFor({ state: "detached" });
    assert.equal(await calls("gitlab_reply"), 1);
    const reads = await calls("my_mr_page");
    await pane.getByRole("tab", { name: /^Conversas/ }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await pane.locator(".review-file").count(), 2);
    await page.keyboard.press("ArrowRight");
    await pane.getByText("TeamCity · MeWeb Build #981").waitFor();
    await page.keyboard.press("ArrowRight");
    await pane.getByText("Aplica a configuração de FRS por nível").waitFor();
    assert.match(await pane.locator(".mr-box footer").innerText(), /Libera quando o CI passar, as conversas forem resolvidas e alguém aprovar/);
    assert.equal(await calls("my_mr_page"), reads);
    // O aviso do CI leva aos pipelines, e reler os dados não troca a parte aberta.
    await pane.locator(".mr-context button").first().click();
    assert.equal(await pane.getByRole("tab", { selected: true }).innerText(), "Pipelines");
    await button("Atualizar").click();
    await page.waitForTimeout(400);
    assert.equal(await pane.getByRole("tab", { selected: true }).innerText(), "Pipelines");
    await page.keyboard.press("Escape");
    // Sem tarefa aqui, o MR abre do mesmo jeito e a resposta fica no GitLab.
    await filters.filter({ hasText: "Sem tarefa" }).click();
    await rows.first().click();
    await pane.getByText("Sem tarefa aqui").waitFor();
    assert.equal(await pane.getByRole("button", { name: "Abrir tarefa" }).count(), 0);
    await page.keyboard.press("Escape");
    await filters.filter({ hasText: "Abertos" }).click();
    // Comentários e CI, na linha, abrem direto a parte deles.
    for (const [name, tab] of [["Abrir conversas de !418", "Conversas"], ["Abrir pipelines de !418", "Pipelines"]]) {
      await page.locator(".mr-part", { hasText: name }).click();
      assert.match(await pane.getByRole("tab", { selected: true }).innerText(), new RegExp("^" + tab));
      await page.keyboard.press("Escape");
      await pane.waitFor({ state: "detached" });
    }
    console.log("Whole MR: line, reply, draft, tabs and MR without a task OK");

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

    // Uma resposta por vez, mesmo trocando de MR no meio; a falha devolve o texto e o motivo.
    const held = new URL(url);
    held.search = "?demo&sibling&hold-reply";
    await page.goto(held.href);
    await nav.click();
    await page.locator(".mr-open", { hasText: "!418" }).click();
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    await pane.locator("textarea").fill("Texto que não pode sumir");
    await pane.locator("form").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
    await button("Enviando…").waitFor();
    await pane.getByRole("button", { name: /de baixo$/ }).click();
    await pane.getByRole("button", { name: /de cima$/ }).click();
    await button("Enviando…").waitFor();
    assert.equal(await calls("gitlab_reply"), 1);
    await page.evaluate(() => window.__rejectReply("GitLab respondeu 500"));
    await pane.getByRole("alert").getByText("GitLab respondeu 500").waitFor();
    assert.equal(await pane.locator("textarea").inputValue(), "Texto que não pode sumir");
    await button("Enviar resposta").click();
    await button("Enviando…").waitFor();
    await page.evaluate(() => window.__resolveReply("ok"));
    await pane.locator("textarea").waitFor({ state: "detached" });
    assert.equal(await calls("gitlab_reply"), 2);
    assert.equal(await pane.getByRole("button", { name: "Editar rascunho" }).count(), 0);
    console.log("Reply: single send, failure and retry OK");

    // Fala nova durante a escrita: fica à vista, segura o envio e só sai com o número dela depois de lida.
    await page.goto(url.href);
    await nav.waitFor();
    await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const real = tauri.invoke;
      window.__sent = [];
      window.__edit = null;
      tauri.invoke = async (cmd, args, options) => {
        if (cmd === "gitlab_reply") {
          window.__sent.push(structuredClone(args));
          if (window.__refuseEdit) {
            window.__edit = window.__refuseEdit;
            window.__refuseEdit = null;
            throw "O fio mudou.";
          }
        }
        if (cmd === "my_mr_page" && window.__hang) return new Promise(() => {});
        const result = await real.call(tauri, cmd, args, options);
        if (cmd === "my_mr_page" && args.iid === 418) window.__edit?.(result.talks.find((t) => t.id === "d1"));
        return result;
      };
    });
    await nav.click();
    await page.locator(".mr-open", { hasText: "!418" }).click();
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    await pane.locator("textarea").fill("Pronto");
    await pane.getByLabel("Resolver conversa").check();
    // Editar sem trocar o ID invalida a leitura, inclusive depois de reabrir o rascunho.
    await page.evaluate(() => {
      window.__edit = (talk) => {
        talk.notes.at(-1).body = "Conferi de novo, não resolva ainda.";
        talk.lastNoteVersion = "v2";
      };
    });
    await button("Atualizar").click();
    await pane.getByText("Conferi de novo, não resolva ainda.").waitFor();
    assert(await button("Enviar resposta").isDisabled());
    await pane.locator("textarea").press("Escape");
    await button("Editar rascunho").click();
    assert.equal(await pane.locator("textarea").inputValue(), "Pronto");
    assert(await pane.getByLabel("Resolver conversa").isChecked());
    await pane.locator("form").evaluate((form) => form.requestSubmit());
    assert.equal(await page.evaluate(() => window.__sent.length), 0);
    await button("Já li").click();
    assert(await focused(pane.locator("textarea")));
    await button("Enviar resposta").click();
    await pane.locator("textarea").waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.__sent.flatMap((x) => x.replies)),
      [{ thread: "d1", lastNote: 7, lastNoteVersion: "v2", body: "Pronto", resolve: true }]);
    console.log("Reply: edited note with the same ID, retained draft and acknowledged version OK");
    await pane.getByRole("button", { name: "Responder", exact: true }).first().click();
    await pane.locator("textarea").fill("Pronto");
    // A edição só apareceu ao Rust, entre a leitura e o envio. A releitura é automática.
    await page.evaluate(() => {
      window.__refuseEdit = (talk) => {
        talk.notes.at(-1).body = "Ainda não passou na homologação.";
        talk.lastNoteVersion = "v3";
      };
    });
    await button("Enviar resposta").click();
    await pane.getByText("Ainda não passou na homologação.").waitFor();
    assert.equal(await pane.locator("textarea").inputValue(), "Pronto");
    assert(await button("Enviar resposta").isDisabled());
    assert.equal(await page.evaluate(() => window.__sent.length), 2);
    await button("Já li").click();
    await page.evaluate(() => {
      window.__sent = [];
      window.__edit = (talk) => {
        talk.lastNoteVersion = "preview-100";
        talk.notes.push({ id: 98, author: "Ana", mine: true, body: "Feito.", at: "" }, { id: 99, author: "Marina Lopes", mine: false, body: "Ainda falta um caso", at: "" }, { id: 100, author: "Marina Lopes", mine: false, body: "O requisito mudou", at: "" });
      };
    });
    await button("Atualizar").click();
    await pane.getByText("Marina Lopes escreveu depois que você começou.").waitFor();
    for (const said of ["Ainda falta um caso", "O requisito mudou"]) assert.equal(await pane.getByText(said).isVisible(), true);
    assert.equal(await pane.getByText("Feito.").count(), 0);
    await pane.getByRole("button", { name: "1 resposta anterior", exact: true }).waitFor();
    assert.equal(await button("Enviar resposta").isDisabled(), true);
    await pane.locator("form").evaluate((form) => form.requestSubmit());
    assert.equal(await page.evaluate(() => window.__sent.length), 0);
    await button("Já li").click();
    assert(await focused(pane.locator("textarea")));
    // Resolvida por outra pessoa no meio: o texto continua na tela.
    await page.evaluate(() => { window.__first = window.__edit; window.__edit = (talk) => { window.__first(talk); talk.resolved = true; }; });
    await button("Atualizar").click();
    await pane.getByText("Esta conversa foi resolvida").waitFor();
    assert.equal(await pane.getByLabel("Rascunho guardado").inputValue(), "Pronto");
    await page.evaluate(() => { window.__edit = window.__first; });
    await button("Atualizar").click();
    await button("Enviar resposta").click();
    await pane.locator("textarea").waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.__sent.map((x) => x.replies[0].lastNote)), [100]);
    // A tarefa passa a outro MR: as conversas do anterior saem da tela na hora.
    await page.evaluate(() => {
      const old = window.__review;
      window.__hang = true;
      window.__review = (x) => { const r = old(x); return r?.number === 418 ? { ...r, number: 500, updatedAt: new Date().toISOString() } : r; };
    });
    await button("Atualizar").click();
    await pane.locator(".mr-bar .mono", { hasText: "!500" }).waitFor();
    assert.equal(await pane.getByText("O nível pode vir nulo").count(), 0);
    await pane.getByText("Lendo as conversas…").waitFor();
    console.log("Reply: new note, resolved talk and another MR OK");
  }

  // Na ME há um cabeçalho desabilitado de revisão antes da ação do estado vazio.
  for (const [width, height] of [[1440, 900], [900, 600]]) {
    await page.setViewportSize({ width, height });
    await page.goto(url.href);
    await nav.click();
    await rows.first().press("Enter");
    await search.fill("xxxxxxxxxxxxzzzzzz");
    const clear = button("Limpar o filtro");
    await page.locator(".mr-pane button[aria-label^='Fechar o ']").press("Enter");
    await clear.waitFor();
    assert.equal(await rows.count(), 0);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((k) => k.startsWith("mepro_"))), []);
    assert(await focused(clear), "Ao fechar sem resultados, o foco volta a Limpar o filtro em " + width);
  }
  console.log("Empty results focus OK");

  // Ao fechar o MR, a lista volta à mesma altura e o foco à linha dele; ao trocar o filtro, ao topo.
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto(url.href);
  await nav.click();
  await rows.last().waitFor();
  const list = page.locator(".mrs-page .list-scroll");
  await list.evaluate((el) => { el.scrollTop = 130; });
  await page.waitForTimeout(100);
  const line = me ? page.locator(".mr-open", { hasText: "!430" }) : rows.nth(1);
  const id = await line.getAttribute("data-mr");
  const place = () => page.evaluate((key) => {
    const row = [...document.querySelectorAll("[data-mr]")].find((x) => x.dataset.mr === key);
    return Math.round(row.closest(".mr-row").getBoundingClientRect().top);
  }, id);
  // O clique da prévia rola até o alvo caber; a medida vale a partir daí.
  await line.hover();
  await page.waitForTimeout(100);
  const before = await place();
  const near = async () => assert(Math.abs(await place() - before) <= 1, `${await place()} != ${before}`);
  await line.click();
  await page.locator(".mr-pane").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction((key) => document.activeElement?.dataset?.mr === key, id);
  await near();
  await page.locator(".nav-row", { hasText: "Tarefas" }).click();
  await nav.click();
  await rows.last().waitFor();
  await near();
  await filters.filter({ hasText: "Precisam de você" }).click();
  assert.equal(await list.evaluate((el) => el.scrollTop), 0);
  console.log("List place, focus and filter OK");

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
