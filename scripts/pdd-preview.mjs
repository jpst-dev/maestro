// Página do PDD na prévia: conversa do maestro, histórias, Andamento, pedidos prontos, permissões e janela mínima.
//   npx vite --mode me --port 1420 e node scripts/pdd-preview.mjs   (só a edição ME tem PDD)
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
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const tab = (name) => page.locator(`.session-area [data-tab="${name}"]`);
  const maestro = page.locator(".sidebar .session-row[data-kind=maestro]").first();
  const group = page.locator(".work-group").first();
  const box = page.getByRole("textbox", { name: "Mensagem para o maestro" });
  const side = page.locator(".pdd-side");
  const calls = (name) => page.evaluate((k) => window.__calls[k] ?? 0, name);
  const title = () => page.locator(".task-header h1").innerText();
  const open = async (query) => {
    url.search = query;
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
    const compact = page.viewportSize().width === 900;
    if (compact) await page.getByRole("button", { name: "Mostrar a barra lateral" }).click();
    if (compact) await group.locator(".story-toggle").first().waitFor();
    await maestro.click();
    if (compact) await page.locator(".sidebar[data-collapsed]").waitFor();
    await page.locator(".pdd-header").waitFor();
    await page.locator(".chat-said").first().waitFor();
    // A conversa de exemplo e o estado chegam juntos; a árvore do PDD vem do ME.PRO.
    if (!compact) await group.locator(".story-toggle").first().waitFor();
  };

  await open("?demo");
  const hosts = await page.locator(".terminal-host").count();
  assert.match(await page.locator(".pdd-header").innerText(), /PDD\s+PI-5877/);
  assert.equal(await page.locator(".pdd-header .window-controls").count(), 1);
  assert.deepEqual(await page.locator(".session-strip [role=tab]").evaluateAll(t => t.map(b => b.dataset.tab)), ["agent", "score"]);
  assert.deepEqual(await page.locator(".session-tool-tabs [role=tab]").evaluateAll(t => t.map(b => b.ariaLabel)), ["Resumo", "Arquivos"]);
  assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
  const rows = await group.locator(".session-row:not([data-kind=maestro])").count();
  assert.match(await page.locator(".podium-numbers").innerText(), new RegExp(`^${rows} tarefas`));
  assert.equal(await side.locator(".pdd-task").count(), rows);
  assert.equal(await side.locator(".pdd-story").count(), await group.locator(".story-toggle").count());
  console.log("Header, tabs and counts OK");

  // O pedido de abertura entra recolhido, as novidades viram aviso e o recado leva à tarefa.
  assert.equal(await page.locator(".chat-opening").getAttribute("open"), null);
  assert.equal(await page.locator(".chat-news li").count(), 2);
  assert(!(await page.locator(".chat-col").innerText()).includes("Novidades nas abas"));
  const sent = page.locator(".chat-sent .link-btn");
  const target = await sent.innerText();
  await sent.click();
  await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent === t, target);
  await maestro.click();
  await page.locator(".pdd-header").waitFor();
  assert.equal(await page.locator(".terminal-host").count(), hosts, "o terminal continua montado");
  console.log("Notices and messages between tasks OK");

  // Histórias: abrir uma tarefa, os detalhes da sessão embaixo e o atalho do painel.
  const first = side.locator(".pdd-task .task-open").first();
  const name = await first.innerText();
  await first.press("Enter");
  await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent === t, name);
  await maestro.click();
  const more = side.getByRole("button", { name: "Detalhes do maestro" });
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  await more.click();
  await side.getByText("Contexto", { exact: true }).waitFor();
  await more.click();
  await page.keyboard.press("Control+Shift+O");
  await side.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Histórias", exact: true }).click();
  await side.waitFor();
  console.log("Stories panel OK");

  // Andamento: uma linha por tarefa, e o pedido da história vai para a conversa sem ser enviado.
  await tab("score").click();
  assert.equal(await page.locator(".pdd-track").count(), rows);
  assert.deepEqual(await page.locator(".pdd-stages > span").allInnerTexts(), ["Código", "MR", "CI", "Revisão", "Merge", "QA"]);
  assert.equal(await page.locator(".details:visible").count(), 0);
  const typed = await calls("pty_write");
  await page.locator(".pdd-act").getByRole("button", { name: "Dividir em tarefas" }).click();
  await page.waitForFunction(() => /^Divida a história PI-6025/.test(document.querySelector(".chat-composer textarea")?.value ?? ""));
  assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
  assert(await box.evaluate((el) => el === document.activeElement));
  // De novo, agora pela lateral: o pedido não se repete no campo.
  await group.locator(".tree-more").click();
  await page.waitForTimeout(400);
  assert.equal((await box.inputValue()).match(/Divida a história/g).length, 1);
  assert.equal(await calls("pty_write"), typed, "nada foi enviado");
  await box.fill("");
  const ready = page.getByRole("button", { name: "Resumo de agora" });
  await ready.focus();
  await page.keyboard.down("Enter");
  await page.waitForFunction(n => window.__calls.pty_write === n + 2, typed);
  // Repeat after the first delivery has finished. One physical keypress is still one request.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(190);
  }
  await page.keyboard.up("Enter");
  assert.equal(await calls("pty_write"), typed + 2, "held Enter must send only one request and one Enter");
  await ready.press("Enter");
  await page.waitForFunction(n => window.__calls.pty_write === n + 4, typed);
  await ready.click();
  await page.waitForFunction(n => window.__calls.pty_write === n + 6, typed);
  console.log("Held Enter and new gestures OK");
  console.log("Progress and ready requests OK");

  // Permissões: abre com o foco dentro e Esc devolve ao botão.
  const grants = page.getByRole("button", { name: "Permissões do maestro" });
  await grants.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Permissões do maestro" });
  await dialog.getByRole("button", { name: "Conceder e aplicar" }).waitFor();
  assert(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert(await grants.evaluate((el) => el === document.activeElement));
  console.log("Permissions OK");

  // O maestro pergunta: o aviso aparece nas outras abas e leva de volta.
  await open("?demo&pdd");
  await page.getByText("Abrir as 2 tarefas de PI-6025?").first().waitFor();
  await tab("score").click();
  await tab("agent").getByLabel("O maestro espera sua resposta").waitFor();
  assert.equal(await page.locator(".pdd-todo").count(), 2);
  await page.getByRole("button", { name: "Abrir 2 tarefas" }).waitFor();
  await page.getByRole("button", { name: "Responder", exact: true }).click();
  assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
  console.log("Question from the maestro OK");

  // Janela mínima: nada passa da borda.
  await page.setViewportSize({ width: 900, height: 600 });
  await open("?demo&pdd");
  for (const name of ["chat", "score", "agent", "changes", "terminal"]) {
    await tab(name).click();
    const wide = await page.evaluate(() => [".pdd-header", ".task-tabs", ".chat-scroll", ".pdd-progress"].filter((q) => { const e = document.querySelector(q); return e && e.scrollWidth > e.clientWidth + 1; }));
    assert.deepEqual(wide, [], name);
  }
  assert.notEqual(await title(), "");
  console.log("Minimum window OK");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
