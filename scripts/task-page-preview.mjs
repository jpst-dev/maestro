// Página da tarefa na prévia: cabeçalho, abas, entrega e texto não salvo.
//   npx vite --mode me --port 1420 e node scripts/task-page-preview.mjs
//   npx vite --port 1420 e node scripts/task-page-preview.mjs --personal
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
  const checkFrame = async () => {
    const frame = page.locator(".session-area > .workspace-frame");
    assert.equal(await frame.count(), 1);
    const head = await page.locator(".session-area > .task-header").boundingBox();
    const bounds = await frame.boundingBox();
    const tools = await frame.locator(".task-tabs").boundingBox();
    const bar = await page.locator(".statusbar").boundingBox();
    assert(head.y + head.height <= bounds.y);
    assert(tools.y >= bounds.y && tools.y + tools.height <= bounds.y + bounds.height);
    assert(bounds.y + bounds.height <= bar.y);
  };
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const tab = (name) => page.locator(`.task-tab[data-tab="${name}"]`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const visitTasks = async () => {
    await page.keyboard.press("Control+Shift+B");
    await page.locator(".tasks .list-tools").waitFor();
    await page.keyboard.press("Control+Shift+B");
    await page.locator(".session-area .task-tabs").waitFor();
  };
  const shipped = (cmd) => page.evaluate((c) => (window.__ship ?? []).filter((x) => x.cmd === c), cmd);
  const open = async (search) => {
    url.search = search;
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
  };

  // Cabeçalho e abas: a barra de cima da janela some, e as setas trocam de aba.
  await open(me ? "?demo" : "?vitrine");
  await checkFrame();
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".task-header .window-controls").count(), 1);
  assert.deepEqual(await page.locator(".track li").evaluateAll((li) => li.map((x) => x.textContent.replace(/ [!#]\d+/, ""))),
    me ? ["Código", "MR", "CI", "Revisão", "Merge", "QA"] : ["Código", "PR", "CI", "Revisão", "Merge"]);
  assert.deepEqual(await page.locator(".task-tab").evaluateAll((t) => t.map((x) => x.dataset.tab)), ["chat", "changes", "terminal", "browser"]);
  const hosts = await page.locator(".terminal-host").count();
  await tab("chat").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.equal(await tab("changes").getAttribute("aria-selected"), "true");
  console.log("Header, steps, tabs and arrow keys OK");

  // Sem a conferência do conteúdo, nada pode ser commitado (A2-PRE-01).
  await open(me ? "?demo" : "?vitrine");
  await page.evaluate(() => { window.__shipHold = true; });
  await tab("changes").click();
  const cards = page.locator(".diff-card");
  const total = me ? 4 : 2;
  await page.waitForFunction((n) => document.querySelectorAll(".diff-card").length === n, total);
  await page.locator(".ship-footer").getByText("Conferindo").waitFor();
  assert(await button("Só commit").isDisabled());
  await button("Só commit").click({ force: true });
  assert.deepEqual(await shipped("git_commit_all"), []);
  await page.evaluate(() => { window.__shipHold = false; window.__shipRelease(); });
  await page.waitForFunction(() => [...document.querySelectorAll(".ship-footer .btn")].some((b) => b.textContent === "Só commit" && !b.disabled));
  // Arquivo desmarcado fica fora do commit e continua na lista.
  await page.locator(".change-row input").first().uncheck();
  await page.waitForFunction(() => [...document.querySelectorAll(".ship-footer .btn")].some((b) => b.textContent === "Só commit" && !b.disabled));
  await button("Só commit").click();
  await page.waitForFunction(() => document.querySelectorAll(".diff-card").length === 1);
  const [commit] = await shipped("git_commit_all");
  assert.equal(commit.tree, "arvore-conferida");
  assert.equal(commit.paths.length, total - 1);
  assert.equal(await cards.count(), 1);
  console.log("Pending check blocks the commit, picked files only OK");

  // Texto não salvo: o aviso aparece na aba e o texto continua lá na volta.
  await page.locator(".diff-card .icon-btn").first().click();
  await page.locator(".code-editor .cm-content").click();
  await page.keyboard.type("texto novo ");
  await tab("changes").locator(".tab-dirty").waitFor();
  await visitTasks();
  await tab("terminal").click();
  assert(await tab("changes").locator(".tab-dirty").isVisible());
  await tab("changes").click();
  assert.match(await page.locator(".code-editor .cm-content").innerText(), /texto novo/);
  await page.keyboard.press("Control+Shift+W");
  await page.locator(".code-banner").waitFor();
  console.log("Unsaved text survives tabs and close asks first OK");

  // Com as diferenças na tela, o atalho fecha a tarefa, não o arquivo que ficou aberto atrás.
  await page.locator(".code-banner").getByText("Cancelar").click();
  await page.locator(".code-modes button").first().click();
  await cards.first().waitFor();
  await page.keyboard.press("Control+Shift+W");
  await page.locator(".code-banner").waitFor({ state: "detached" });
  await page.locator("dialog[open]").waitFor();
  console.log("Close shortcut with the diffs on screen OK");

  // A consulta do código e dos detalhes nunca decide o pedido aberto.
  await open(me ? "?demo" : "?vitrine&central");
  await tab("chat").click();
  const request = page.locator(".chat-perm[data-task-approval]");
  const batch = page.locator(".chat-batch-toggle");
  await request.waitFor();
  await batch.waitFor();
  assert.match(await batch.innerText(), /128 testes passaram/);
  await page.keyboard.press("Control+f");
  const find = page.locator(".chat-find input");
  await find.fill("dotnet test");
  await page.locator(".chat-tools").getByText("dotnet test", { exact: true }).first().waitFor();
  await find.press("Escape");
  assert.equal(await batch.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".chat-col").getByText(/git commit -am/).count(), 0);
  assert.equal(await page.locator(".chat-dock .chat-todos").count(), 0);
  assert.equal(await page.locator('.summary-fold[data-fold="data"] button').first().getAttribute("aria-expanded"), "false");
  await page.locator('.summary-fold[data-fold="data"] button').first().click();
  await page.locator(".details-rows .details-link[aria-label^='Copiar a branch']").waitFor();
  await page.locator('.summary-fold[data-fold="data"] button').first().click();
  const terminal = await page.evaluate(() => window.__calls.pty_write ?? 0);
  await request.getByText("Mais opções").click();
  await request.getByText("Permitir sempre nesta tarefa").waitFor();
  await request.getByText("Recusar…").click();
  const note = request.locator("textarea");
  await note.fill("Reveja o desconto");
  await request.getByText("Ver alterações").click();
  await page.locator(".diff-card").first().waitFor();
  await tab("chat").click();
  await note.waitFor();
  assert.equal(await note.inputValue(), "Reveja o desconto");
  await request.getByText("Voltar").click();
  await request.getByText("Permitir uma vez").waitFor();
  if (me) {
    await page.locator(".thread-code").first().click();
    await page.locator(".code-editor .cm-content").getByText(/FreteCalculator.cs/).first().waitFor();
    await tab("chat").click();
    await request.waitFor();
  }
  assert.equal(await page.evaluate(() => window.__calls.pty_write ?? 0), terminal);
  assert.equal(await page.evaluate(() => window.__calls.permission_respond ?? 0), 0);
  // A recusa vale só para este pedido. Nem o texto nem a autorização voltam no próximo.
  if (await request.getByText("Recusar…").count()) await request.getByText("Recusar…").click();
  await note.waitFor();
  assert.equal(await note.inputValue(), "Reveja o desconto");
  await page.waitForTimeout(450);
  await note.press("Enter");
  await request.waitFor({ state: "detached" });
  await page.evaluate(id => window.preview.permission(id, "bash"), me ? "r1" : "v1");
  await request.getByText("Permitir uma vez").waitFor();
  assert.equal(await note.count(), 0);
  assert.equal(await page.evaluate(() => window.__calls.permission_respond), 1);
  console.log("Task permission, note and review links OK");

  if (me) {
    // "ver diferença" na Conversa leva à aba Alterações, e o pedido não se repete na volta à tarefa.
    await open("?demo");
    await tab("chat").click();
    await batch.click();
    await page.locator(".chat-link", { hasText: "ver diferença" }).last().click();
    await page.waitForFunction(() => document.querySelector('.task-tab[data-tab="changes"]').getAttribute("aria-selected") === "true");
    await page.locator('.diff-card[data-path="src/Pedidos/PedidoController.cs"]').waitFor();
    await tab("chat").click();
    const title = await page.locator(".task-header h1").textContent();
    await page.locator(".session-row").filter({ hasText: "Paginação" }).first().click();
    await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent !== t, title);
    await page.locator(".session-row").filter({ hasText: title }).first().click();
    await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent === t, title);
    await page.waitForTimeout(500);
    assert.equal(await tab("chat").getAttribute("aria-selected"), "true");
    console.log("Diff link in the conversation OK");
  }

  // Terminais: um a mais dentro da aba, e os que já existiam seguem montados.
  await open(me ? "?demo" : "?vitrine");
  await page.evaluate(() => document.querySelectorAll(".terminal-host").forEach((h, i) => (h.dataset.kept = i)));
  await tab("terminal").click();
  await page.locator(".terminal-bar > .icon-btn").click();
  await page.locator(".terminal-item[data-selected]").waitFor();
  for (const name of ["browser", "changes", "chat", "terminal"]) await tab(name).click();
  await visitTasks();
  assert.equal(await page.locator(".terminal-host[data-kept]").count(), hosts);
  await page.locator(".terminal-item[data-selected]").waitFor();
  await page.locator(".terminal-item .icon-btn").click();
  assert.equal(await page.locator(".terminal-item").count(), 0);
  assert.equal(await tab("terminal").getAttribute("aria-selected"), "true");
  console.log("Terminals stay mounted OK");

  // Na janela mínima a conversa e os Detalhes cabem juntos.
  await page.setViewportSize({ width: 900, height: 600 });
  await open(me ? "?demo" : "?vitrine");
  await tab("chat").click();
  await checkFrame();
  await page.locator(".sidebar[data-collapsed]").waitFor();
  await page.locator(".details .task-summary").waitFor();
  const chat = await page.locator(".chat").boundingBox();
  assert(chat.x + chat.width <= (await page.locator(".details").boundingBox()).x + 1);
  await button("Fechar detalhes").click();
  assert.equal(await page.locator(".details").count(), 0);
  assert(await page.locator(".task-details-btn").evaluate(e => e === document.activeElement));
  for (const name of ["chat", "changes", "terminal", "browser"]) {
    await tab(name).click();
    const wide = await page.evaluate(() => [".task-header", ".task-tabs", ".code-panel"].filter((q) => { const e = document.querySelector(q); return e && e.scrollWidth > e.clientWidth + 1; }));
    assert.deepEqual(wide, [], name);
  }
  await page.keyboard.press("Control+Shift+O");
  const details = await page.locator(".details").boundingBox();
  assert(details && details.x + details.width <= 900);
  console.log("Minimum window OK");

  await page.setViewportSize({ width: 1440, height: 900 });
  // Commit recusado: passar por outra aba ou por outra tarefa não confirma a lista pela pessoa.
  await open(me ? "?demo" : "?vitrine");
  const footer = page.locator(".ship-footer");
  const rows = page.locator(".session-row-wrap > button");
  const here = await rows.evaluateAll((list) => list.findIndex((x) => x.matches('[aria-current="page"]')));
  assert(here >= 0);
  const away = async () => {
    await rows.nth(here === 0 ? 1 : 0).click();
    await page.waitForFunction((i) => !document.querySelectorAll(".session-row-wrap > button")[i].matches('[aria-current="page"]'), here);
    await rows.nth(here).click();
    await tab("changes").click();
  };
  await tab("changes").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".ship-footer .btn")].some((b) => b.textContent === "Só commit" && !b.disabled));
  await page.evaluate(() => { window.__shipStale = true; });
  await button("Só commit").click();
  await button("Conferi a nova lista").waitFor();
  await page.evaluate(() => { window.__shipStale = false; });
  await tab("chat").click();
  await tab("changes").click();
  await button("Conferi a nova lista").waitFor();
  assert.equal(await button("Só commit").count(), 0);
  await away();
  await button("Conferi a nova lista").waitFor();
  assert.equal(await button("Só commit").count(), 0);
  await button("Conferi a nova lista").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".ship-footer .btn")].some((b) => b.textContent === "Só commit" && !b.disabled));

  // O commit que não foi enviado continua oferecendo o envio na volta.
  await page.evaluate(() => { window.__pushFails = true; });
  if (await button("Commit e push").count()) await button("Commit e push").click();
  else {
    await footer.getByRole("button", { name: "Mais opções de entrega" }).click();
    await page.getByRole("menuitem", { name: /^Commit e push/ }).click();
  }
  await footer.getByText(/o envio falhou: sem conexão/).waitFor();
  await away();
  await footer.getByText(/o envio falhou: sem conexão/).waitFor();
  await page.evaluate(() => { window.__pushFails = false; });
  const commits = (await shipped("git_commit_all")).length;
  await button("Tentar enviar de novo").click();
  await button("Tentar enviar de novo").waitFor({ state: "detached" });
  assert.equal((await shipped("git_commit_all")).length, commits);
  assert.equal((await shipped("git_push")).at(-1).commit, "abc1234");
  console.log("Refused commit and failed push survive tabs and tasks OK");

  // O que não chegou ao terminal volta para o campo, sem apagar o que veio depois.
  await open(me ? "?demo" : "?vitrine");
  const field = page.getByRole("textbox", { name: "Mensagem para o Claude" });
  if (me) await page.locator(".session-row", { hasText: "PI-6034" }).click();
  await tab("chat").click();
  await field.waitFor();
  await field.fill("Ajuste o teste do frete");
  await visitTasks();
  assert.equal(await field.inputValue(), "Ajuste o teste do frete");
  await page.evaluate(() => { window.__writeFails = true; });
  await field.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((t) => t.value === "Ajuste o teste do frete"));
  await page.evaluate(() => { window.__writeFails = false; });
  await field.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll("textarea")].every((t) => t.value !== "Ajuste o teste do frete"));
  await page.waitForTimeout(300);
  assert.equal(await field.inputValue(), "");
  console.log("Text that never reached the terminal comes back OK");

  if (!me) {
    // O Codex só tem terminal.
    await page.setViewportSize({ width: 1440, height: 900 });
    await open("?vitrine&codex");
    await page.locator(".session-row").filter({ hasText: /Codex/ }).first().click();
    await page.waitForFunction(() => !document.querySelector('.task-tab[data-tab="chat"]'));
    assert.deepEqual(await page.locator(".task-tab").evaluateAll((t) => t.map((x) => x.dataset.tab)), ["changes", "terminal", "browser"]);
    console.log("Codex without conversation OK");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
