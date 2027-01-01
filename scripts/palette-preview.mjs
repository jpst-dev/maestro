// Ctrl+K na prévia: abrir, achar tarefa, MR e ação, colar um card, foco no terminal, Configurações e janela mínima.
//   npx vite --mode me --port 1420 e node scripts/palette-preview.mjs
//   npm run dev -- --port 1420    e node scripts/palette-preview.mjs --personal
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

const me = !process.argv.includes("--personal");
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
url.search = me ? "?demo&cards" : "?vitrine";
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const palette = page.locator("dialog.palette");
  const input = page.getByRole("combobox", { name: "Buscar ou executar" });
  const options = palette.getByRole("option");
  const chosen = palette.locator('[aria-selected="true"]');
  const title = () => page.locator(".task-header h1").innerText();
  const search = async (text) => {
    if (!(await palette.count())) await page.keyboard.press("Control+Shift+K");
    await input.fill(text);
  };

  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();

  // Pela lateral e pelo teclado. No terminal, só Ctrl+Shift+K.
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await input.waitFor();
  assert(await input.evaluate((el) => el === document.activeElement));
  assert.equal(await palette.locator('[data-kind="action"]').first().innerText(), "Nova tarefa");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "detached" });
  await page.locator('.session-area [data-tab="terminal"]').click();
  await page.locator(".terminal-host:visible").first().click();
  await page.waitForFunction(() => document.activeElement?.closest(".xterm"));
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(150);
  assert.equal(await palette.count(), 0, "Ctrl+K é do terminal");
  await page.keyboard.press("Control+Shift+K");
  await input.waitFor();
  await page.keyboard.press("Control+k");
  await palette.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.closest(".xterm"));
  await page.locator(".task-header h1").click();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+k");
  await input.waitFor();
  console.log("Open, close and terminal focus OK");

  // Setas dão a volta na lista e o Enter abre a tarefa.
  await page.keyboard.press("ArrowUp");
  assert.equal(await chosen.getAttribute("id"), await options.last().getAttribute("id"));
  assert(await chosen.evaluate((el) => { const [a, b] = [el.getBoundingClientRect(), el.closest(".palette-list").getBoundingClientRect()]; return a.bottom <= b.bottom + 1; }), "a escolhida fica à vista");
  await page.keyboard.press("ArrowDown");
  assert.equal(await chosen.getAttribute("id"), "palette-0");
  const [query, name] = me ? ["calculo frete", "Corrigir cálculo de frete"] : ["checkout", "Checkout em uma página"];
  await search(query);
  assert.equal(await options.first().getAttribute("data-kind"), "task");
  assert.match(await options.first().innerText(), new RegExp(name));
  await page.keyboard.press("Enter");
  await palette.waitFor({ state: "detached" });
  assert.equal(await title(), name);
  await search("nada com este nome");
  await palette.getByText("Nada com esse nome").waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await palette.count(), 1);
  console.log("Arrows, task and empty result OK");

  // Páginas e ações.
  for (const [text, heading] of [["precisa de", "(Precisa de você|Bom|Boa)"], ["tarefas", "Tarefas"], [me ? "mrs no" : "prs no", me ? "MRs no GitLab" : "PRs no GitHub"], ["automa", "Automações"]]) {
    await search(text);
    const action = palette.locator('[data-kind="action"]').first();
    await action.click();
    await page.getByRole("heading", { name: new RegExp(`^${heading}`), level: 1 }).waitFor();
  }
  // Automações: pausar e montar uma regra direto da busca.
  await search("pausar automacoes");
  await page.keyboard.press("Enter");
  await page.getByText("Tudo pausado").waitFor();
  // A página relê a pausa ao abrir: a leitura não pode passar por cima de uma gravação lenta.
  await page.evaluate(() => { window.__slowPause = 400; });
  await search("retomar automacoes");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "Pausar tudo", exact: true }).waitFor();
  await search("nova automacao");
  await page.keyboard.press("Enter");
  await page.locator(".rule-editor").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".rule-editor").waitFor({ state: "detached" });
  await search("relatorio impedimentos");
  if (me) {
    await page.keyboard.press("Enter");
    await page.locator('.report-kinds [aria-pressed="true"]').getByText("Impedimentos").waitFor();
  } else assert.equal(await palette.locator('[data-kind="action"]').count(), 0);
  await search("arquivadas");
  await page.keyboard.press("Enter");
  await page.locator(".tasks").waitFor();
  await page.locator('.tasks [aria-pressed="true"]', { hasText: "Arquivadas" }).waitFor();
  await search("tema noite");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "noite");
  await search("prompts");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Prompts", selected: true }).waitFor();
  // Com as Configurações abertas, a busca troca de seção e sai para a tarefa.
  await page.getByRole("tab", { name: "Prompts" }).focus();
  await page.keyboard.press("Control+k");
  await input.fill("atalhos");
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Atalhos", selected: true }).waitFor();
  await search(query);
  await page.keyboard.press("Enter");
  await page.locator(".settings-content").waitFor({ state: "detached" });
  assert.equal(await title(), name);
  console.log("Pages, theme and settings OK");

  // Card que já tem tarefa leva até ela; o que não tem abre a Nova tarefa com ele.
  if (me) {
    await search("PF-1234");
    assert.equal(await options.first().getAttribute("data-kind"), "task");
    assert.equal(await palette.locator('[data-kind="new"]').count(), 0);
    assert.deepEqual(await palette.locator('[data-kind="mr"], [data-kind="card"]').count(), 2);
  }
  const loose = me ? "PF-94999" : "LOJA-999";
  await search(loose);
  await palette.locator('[data-kind="new"]').click();
  await page.locator(".new-task-dialog").waitFor();
  assert((await page.locator(".new-task-dialog").locator("input, textarea").evaluateAll((all) => all.map((x) => x.value))).includes(loose));
  // A busca não abre por cima de outro diálogo.
  await page.keyboard.press("Control+Shift+K");
  assert.equal(await palette.count(), 0);
  await page.keyboard.press("Escape");
  console.log("Cards OK");

  await page.setViewportSize({ width: 900, height: 600 });
  await search("");
  const fits = await palette.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && el.scrollWidth <= el.clientWidth; });
  assert(fits);
  assert.deepEqual(errors, []);
  console.log("Minimum window OK");
} finally {
  await browser.close();
}
