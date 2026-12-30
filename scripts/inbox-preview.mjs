// Página Precisa de você na prévia: fila, filtros, teclado e resposta ali mesmo.
//   npx vite --mode me --port 1420 e node scripts/inbox-preview.mjs
//   npx vite --port 1420 e node scripts/inbox-preview.mjs --personal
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
  const errors = [], answers = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => { if (m.text().startsWith("permission_respond ")) answers.push(JSON.parse(m.text().slice(19))); });
  const items = page.locator(".inbox-item");
  const current = page.locator('.inbox-item[aria-current="true"]');
  const title = () => page.locator(".inbox-focus h2").innerText();
  // Tecla logo depois do pedido aparecer não vale: a espera é a mesma da pessoa lendo.
  const armed = () => page.waitForTimeout(500);
  const id = me ? "r1" : "v1";

  url.search = me ? "?demo" : "?vitrine";
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  if (!me) await page.evaluate(() => window.preview.permission("v1", "bash"));
  await page.evaluate((s) => window.preview.activity(s, "input", "Quer rodar um comando", "Bash"), id);
  const hosts = await page.locator(".terminal-host").count();
  await page.keyboard.press("Control+Shift+E");
  await page.locator(".inbox .page-header h1").waitFor();
  await page.locator(".inbox-focus .chat-perm").waitFor();
  assert.equal(await page.locator(".topbar").count(), 0);
  assert.equal(await page.locator(".inbox .page-header .window-controls").count(), 1);
  // A prévia ME emite os eventos das sete tarefas depois da montagem inicial.
  if (me) await items.nth(6).waitFor();
  const total = await items.count();
  assert.equal(await page.locator(".nav-attention .nav-count").innerText(), String(total));
  assert.equal(await page.locator(".inbox .page-header h1").innerText(), "Precisa de você");
  assert.equal(await page.locator(".inbox-filters button[aria-pressed=true] span").innerText(), String(total));
  assert.equal(await page.locator(".terminal-host").count(), hosts);
  if (me) {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.locator(".sidebar[data-collapsed]").waitFor();
    for (const name of [/Autorizar comando.*1 comentário/, /2 comentários.*Build falhou/]) {
      const row = page.getByRole("button", { name }).and(items).first();
      await row.waitFor();
      assert.match(await row.getAttribute("title"), name);
      assert(await row.locator(".inbox-item-why,.decision-extra").evaluateAll(nodes =>
        nodes.length === 2 && nodes.every(el => el.scrollWidth <= el.clientWidth)));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  console.log("Queue, count and window header OK");

  // J e K andam na fila; o filtro mostra só o grupo e volta quando a fila pede.
  const first = await title();
  await page.getByRole("button", { name: /^Resultados/ }).click();
  await page.keyboard.press("Control+Shift+B");
  await page.locator(".tasks .board-search").waitFor();
  await page.keyboard.press("Control+Shift+E");
  assert.match(await page.locator(".inbox-filters [aria-pressed=true]").innerText(), /^Resultados/);
  await page.getByRole("button", { name: /^Tudo/ }).click();
  await items.first().click();
  assert.equal(await title(), first);
  await page.keyboard.press("j");
  await page.waitForFunction((t) => document.querySelector(".inbox-focus h2")?.textContent !== t, first);
  // A seleção muda antes de o próximo quadro levar o foco até a linha.
  await current.and(page.locator(":focus")).waitFor();
  assert(await current.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("k");
  await page.waitForFunction((t) => document.querySelector(".inbox-focus h2")?.textContent === t, first);
  await page.getByRole("button", { name: /^Resultados/ }).click();
  assert(await items.count() < total);
  await page.getByRole("button", { name: /^Tudo/ }).click();
  assert.equal(await items.count(), total);
  await items.first().click();
  console.log("Keyboard and filters OK");

  // Recusar pede o motivo; Esc no campo não sai da página; 1 permite e sobe a próxima.
  await armed();
  await page.keyboard.press("3");
  const note = page.locator(".inbox-focus .chat-perm-note");
  await note.waitFor();
  await note.fill("1");
  await note.press("Escape");
  assert(await page.locator(".inbox").isVisible());
  assert.equal(answers.length, 0);
  await page.getByRole("button", { name: "Voltar", exact: true }).click();
  await page.locator(".inbox-focus h2").click();
  await page.keyboard.press("1");
  await page.waitForFunction(() => !document.querySelector(".inbox-focus .chat-perm") || !document.querySelector(".inbox-focus .chat-perm")?.textContent.includes("git commit"));
  assert.deepEqual(answers.map((a) => a.decision), [{ behavior: "allow" }]);
  await page.evaluate((s) => window.preview.activity(s, "working", "Rodando o comando"), id);
  // Outro toque logo em seguida não aciona o que acabou de aparecer.
  const writes = () => page.evaluate(() => (window.__calls.pty_write ?? 0) + (window.__calls.feedback_send ?? 0));
  const wrote = await writes();
  await page.waitForTimeout(50);
  await page.keyboard.press("1");
  await page.waitForTimeout(200);
  assert(await page.locator(".inbox").isVisible());
  assert.equal(await writes(), wrote);
  // Sem mais motivo, sobe a próxima; com outro motivo (no ME, o comentário do MR), a tarefa fica e mostra ele.
  if (me) await page.locator(".inbox-focus .inbox-box", { hasText: "comentário" }).waitFor();
  else await page.waitForFunction((t) => document.querySelector(".inbox-focus h2")?.textContent !== t, first);
  console.log("Answer in place shows what comes next OK");

  // Dois pedidos na mesma tarefa: o segundo toque, dado antes de ler, não responde o segundo.
  await page.getByRole("button", { name: /^Tudo/ }).click();
  await page.evaluate((s) => window.preview.activity(s, "input", "Quer rodar um comando", "Bash"), id);
  await page.evaluate((s) => window.preview.permission(s, "bash"), id);
  await page.evaluate((s) => window.preview.permission(s, "bash"), id);
  await page.locator('.inbox-item', { hasText: "Autorizar comando" }).first().click();
  await armed();
  const before = answers.length;
  await page.keyboard.press("1");
  await page.waitForTimeout(150);
  await page.keyboard.press("1");
  await page.waitForTimeout(150);
  assert.equal(answers.length, before + 1);
  await armed();
  await page.keyboard.press("1");
  await page.waitForFunction(() => !document.querySelector(".inbox-focus .chat-perm")?.textContent.includes("git commit"));
  assert.equal(answers.length, before + 2);
  await page.evaluate((s) => window.preview.activity(s, "working", "Rodando o comando"), id);
  console.log("Second request needs its own answer OK");

  // "Ver no terminal" mostra o terminal do agente, não a conversa.
  await page.evaluate((s) => window.preview.activity(s, "input", "Quer rodar um comando", "Bash"), id);
  await page.evaluate((s) => window.preview.permission(s, "bash"), id);
  await page.locator('.inbox-item', { hasText: "Autorizar comando" }).first().click();
  await page.getByRole("button", { name: "Ver no terminal" }).click();
  await page.getByRole("button", { name: "Terminal", exact: true, pressed: true }).waitFor();
  await page.locator(".session-area .terminal-host .xterm-helper-textarea:visible").waitFor();
  await page.keyboard.press("Control+Shift+E");
  await armed();
  await page.locator(".inbox-focus .chat-perm").waitFor();
  await page.keyboard.press("1");
  await page.waitForFunction(() => !document.querySelector(".inbox-focus .chat-perm")?.textContent.includes("git commit"));
  await page.evaluate((s) => window.preview.activity(s, "working", "Rodando o comando"), id);
  console.log("Answer in the terminal OK");

  // Comentários e build quebrado no mesmo MR: cada um com o próprio pedido, e a tecla não repete o envio.
  if (me) {
    const box = page.locator(".inbox-focus");
    const comments = page.locator(".inbox-item", { hasText: "2 comentários" }).first();
    await comments.click();
    assert.match(await comments.innerText(), /Build falhou/);
    await page.getByText("Corrigindo os 2 testes do FrsService", { exact: true }).waitFor();
    const build = page.locator(".inbox-others button").filter({ hasText: /FrsServiceTests/ });
    assert.match(await build.innerText(), /TeamCity #981/);
    assert.match(await build.getAttribute("data-tip"), /FrsServiceTests/);
    await build.locator(":scope > svg:first-child").waitFor();
    await page.setViewportSize({ width: 900, height: 600 });
    await page.locator(".sidebar[data-collapsed]").waitFor();
    assert((await box.locator(".inbox-activity").boundingBox()).height <= 19);
    assert.equal(await box.locator(".board-thread-body").first().evaluate(el => getComputedStyle(el).color),
      await box.locator(".inbox-activity").evaluate(el => getComputedStyle(el).color));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".inbox-filters").getByRole("button", { name: /^Revisar/ }).click();
    const next = box.getByRole("button", { name: "Próxima decisão" });
    await next.waitFor();
    await armed();
    const prior = answers.length;
    await next.click();
    await page.keyboard.press("1");
    assert.equal(answers.length, prior);
    assert(await current.evaluate((el) => el === document.activeElement));
    assert.match(await page.locator(".inbox-filters button[aria-pressed=true]").innerText(), /^Tudo/);
    await comments.click();
    const width = () => page.locator(".sidebar").evaluate(el => el.offsetWidth);
    const wideWidth = await width();
    await page.setViewportSize({ width: 1001, height: 600 });
    await page.locator(".sidebar[data-collapsed]").waitFor();
    await page.keyboard.press("Control+Shift+L");
    await page.locator(".splitter-sidebar").press("ArrowRight");
    assert.notEqual(await width(), wideWidth);
    await armed();
    await next.click();
    await page.waitForFunction(() => document.activeElement?.classList.contains("inbox-focus"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(w => document.querySelector(".sidebar").offsetWidth === w, wideWidth);
    await comments.click();
    // The same comment remains open while the agent finishes working.
    await page.setViewportSize({ width: 900, height: 430 });
    await page.locator(".sidebar[data-collapsed]").waitFor();
    const reading = box.locator(".inbox-focus-in");
    await reading.evaluate(el => { el.scrollTop = 90; });
    await armed();
    assert.equal(await reading.evaluate(el => el.scrollTop), 90);
    await page.evaluate(() => window.preview.activity("r6", "finished", "Ok"));
    await box.locator("[data-act]", { hasText: "Pedir ajustes e push" }).waitFor();
    assert.equal(await box.locator(".inbox-footer").getByRole("button", { name: /build/ }).count(), 0);
    assert.equal(await current.getAttribute("data-row"), "task:r6");
    assert(await reading.evaluate(el => el.scrollHeight - el.clientHeight >= 90));
    assert.equal(await reading.evaluate(el => el.scrollTop), 90);
    await page.keyboard.press("Control+Shift+B");
    await page.locator(".tasks").waitFor();
    await page.keyboard.press("Control+Shift+E");
    await reading.waitFor();
    await armed();
    assert.equal(await current.getAttribute("data-row"), "task:r6");
    assert.equal(await reading.evaluate(el => el.scrollTop), 90);
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log("Each reason keeps its own request and reading position OK");
  }

  // Resultado visto sai da fila sem abrir a tarefa.
  await page.getByRole("button", { name: /^Resultados/ }).click();
  const seen = await items.count();
  await armed();
  await page.keyboard.press("e");
  await page.waitForFunction((n) => document.querySelectorAll(".inbox-item").length === n - 1 || !document.querySelector(".inbox-item"), seen);
  assert(await page.locator(".inbox").isVisible());
  console.log("Mark as seen OK");

  // A 1001 px abrir a barra ainda estreita o centro até "Fila". A 900 px a lateral se sobrepõe.
  await page.getByRole("button", { name: /^Tudo/ }).click();
  await items.first().click();
  await page.setViewportSize({ width: 900, height: 600 });
  await page.locator(".sidebar[data-collapsed]").waitFor();
  await page.keyboard.press("Control+Shift+L");
  await page.locator(".main-column[inert]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".sidebar[data-collapsed]").waitFor();
  await page.setViewportSize({ width: 1001, height: 600 });
  // O tamanho do DOM muda antes de a janela receber o evento resize.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert((await page.locator(".main-column").boundingBox()).width > 900);
  assert(await current.isVisible() && await page.locator(".inbox-focus").isVisible());
  await page.keyboard.press("Control+Shift+L");
  await page.getByRole("button", { name: "Fila" }).click();
  assert.equal(await page.locator(".inbox-focus").isVisible(), false);
  assert(await current.evaluate((el) => el === document.activeElement));
  // Com a pendência escondida, a tecla só mostra ela: nada é respondido sem ver.
  const answered = answers.length;
  await page.keyboard.press("1");
  await page.keyboard.press("1");
  assert(await page.locator(".inbox-focus").isVisible() && await page.locator(".inbox").isVisible());
  assert.equal(await page.evaluate(() => document.activeElement?.className), "inbox-focus");
  await page.waitForTimeout(200);
  assert.equal(answers.length, answered);
  await page.getByRole("button", { name: "Fila" }).click();
  await items.first().click();
  assert(await page.locator(".inbox-focus").isVisible());
  assert.equal(await page.locator(".inbox").evaluate((el) => el.scrollWidth > el.clientWidth), false);
  await page.getByRole("button", { name: "Fila" }).click();
  assert(await current.isVisible());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Escape");
  await page.locator(".task-header").waitFor();
  await page.keyboard.press("Control+Shift+E");
  const opened = await title();
  await page.locator(".inbox-focus h2").click();
  if (await page.locator("[data-enter]:not(:disabled)").count() === 0) await page.keyboard.press("Enter");
  await page.locator(".task-header h1").waitFor();
  assert((await page.locator(".task-header h1").innerText()).length > 0, opened);
  assert.deepEqual(errors, []);
  console.log("Narrow window, Enter and Escape OK");
} finally {
  await browser.close();
}
