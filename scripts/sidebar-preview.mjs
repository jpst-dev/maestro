// Lateral na prévia: árvore com o número do card, recolher, renomear, paradas, projetos, barra inferior e trilho.
//   npx vite --mode me --port 1420 e node scripts/sidebar-preview.mjs
//   npx vite --port 1420 e node scripts/sidebar-preview.mjs --personal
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
  const row = (text) => page.locator(".session-row").filter({ hasText: text });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const title = () => page.locator(".task-header h1").textContent();
  const bar = page.getByRole("contentinfo", { name: "Status do Maestro" });
  const fits = async () => {
    assert.equal(await bar.count(), 1);
    const { x, y, width, height } = await bar.boundingBox();
    assert.equal(x, 0);
    assert.equal(width, page.viewportSize().width);
    assert.equal(y + height, page.viewportSize().height);
    // A caixa de rolagem do trilho se estende para as dicas. Só os botões precisam caber.
    assert(await page.locator(".sidebar[data-collapsed] button").evaluateAll((buttons) => buttons.every((button) => {
      const bounds = button.getBoundingClientRect();
      const rail = button.closest(".sidebar").getBoundingClientRect();
      return bounds.left >= rail.left && bounds.right <= rail.right;
    })));
    assert.deepEqual(await page.locator(".sidebar:not([data-collapsed]), .project-list, .statusbar").evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)), []);
  };
  const open = async (search) => {
    url.search = search;
    await page.goto(url.href);
    await page.locator(".task-header h1").waitFor();
  };

  await open(me ? "?demo&paradas" : "?vitrine&paradas");
  await page.waitForFunction(() => document.querySelector(".tree-heading[aria-expanded]"));
  await fits();

  if (me) {
    // PDD, história e tarefa: cada nível com o seu número.
    const pdd = page.locator(".work-group").first();
    assert.match(await pdd.locator(".work-toggle").innerText(), /PDD\s+PI-5877/);
    assert.match(await pdd.locator(".story-toggle").first().innerText(), /PI-6023/);
    // A árvore já existe quando a prévia ainda está carregando os pedidos do agente.
    await page.locator(".chat-perm").first().waitFor();
    assert.match(await row("PF-1234").innerText(), /Pede autorização/);
    assert.match(await row("PI-6037").innerText(), /Pede resposta/);
    await page.getByText("Dividir em tarefas").waitFor();
    // Clicar no PDD só recolhe: a página do centro não muda, e a contagem aparece.
    const before = await title();
    await pdd.locator(".work-toggle").press("Enter");
    assert.equal(await pdd.locator(".session-row").count(), 0);
    assert.equal(await title(), before);
    assert.match(await pdd.locator(".tree-count").getAttribute("aria-label"), /precisam de você/);
    await page.reload();
    await page.locator(".task-header h1").waitFor();
    assert.equal(await pdd.locator(".session-row").count(), 0);
    // A busca abre a tarefa de um grupo recolhido, e o grupo mostra que ela está ali.
    await page.keyboard.press("Control+Shift+K");
    await page.getByRole("combobox", { name: "Buscar ou executar" }).fill("6037");
    await page.keyboard.press("Enter");
    await pdd.locator(".work-toggle[data-holds]").waitFor();
    await pdd.locator(".work-toggle").click();
    console.log("Tree, numbers and folding OK");
  }

  // Paradas: recolhidas no fim; a que está aberta volta para a árvore.
  const parked = page.locator("button.tree-heading").filter({ hasText: /paradas? há dias/ });
  const calm = me ? "Retomar conversas" : "Investigar lentidão";
  assert.match(await parked.innerText(), /2 paradas há dias/);
  assert.equal(await row(calm).count(), 0);
  await parked.click();
  await row(calm).click();
  await page.waitForFunction((t) => document.querySelector(".task-header h1").textContent.includes(t), calm);
  assert.match(await parked.innerText(), /1 parada/);
  assert.equal(await row(calm).getAttribute("aria-current"), "page");
  await parked.click();
  console.log("Parked tasks OK");

  // Renomear com F2, cancelar com Esc, e as opções pelo botão direito.
  await row(calm).press("F2");
  await page.getByLabel("Nome da sessão").fill("Outro nome");
  await page.getByLabel("Nome da sessão").press("Escape");
  assert.equal(await row("Outro nome").count(), 0);
  await row(calm).press("F2");
  await page.getByLabel("Nome da sessão").fill("Outro nome");
  await page.getByLabel("Nome da sessão").press("Enter");
  await row("Outro nome").click({ button: "right" });
  await page.getByRole("menuitem", { name: /Renomear/ }).waitFor();
  await page.keyboard.press("Escape");
  console.log("Rename and context menu OK");

  // Projetos: fechados no começo, com as mesmas ações de antes.
  await page.locator("button.tree-heading").filter({ hasText: "Projetos" }).click();
  await page.locator(".project-row").first().scrollIntoViewIfNeeded();
  assert(await page.locator(".project-row").count() >= 3);
  await page.locator(".project-row").first().hover();
  await page.locator(".project-row").first().getByRole("button", { name: /^Nova tarefa em / }).click();
  await page.locator("dialog[open]").waitFor();
  await page.keyboard.press("Escape");
  await fits();
  console.log("Projects OK");

  // Recolher a lateral mantém a versão e o uso do plano na mesma barra.
  await page.clock.install();
  await open(me ? "?demo&atualizar" : "?vitrine&atualizar");
  const update = bar.getByRole("button", { name: "Atualizar para 0.2.0" });
  await update.waitFor({ timeout: 9000 });
  for (const collapsed of [false, true]) {
    if (collapsed) {
      await page.keyboard.press("Control+Shift+L");
      await page.locator(".sidebar[data-collapsed]").waitFor();
      assert(await page.locator(".rail-session").count() > 3);
    }
    await fits();
    assert(await update.isVisible());

    // Do topo da lateral, a barra deve ser alcançável sem passar pelo terminal ou sair da janela.
    const top = page.locator(".sidebar button").first();
    await top.focus();
    const controls = bar.locator("button, [tabindex='0']");
    for (const control of (await controls.all()).reverse()) {
      await page.keyboard.press("Shift+Tab");
      assert(await control.evaluate((el) => el === document.activeElement));
    }
    if (me) assert.match(await bar.innerText(), /5 h\s+\d+%\s+Semana\s+\d+%/);
  }

  // Sem outra leitura, o limite vencido deve zerar também com a lateral recolhida.
  await page.evaluate((id) => window.preview.usage(id, {
    model: "Test", fiveHour: { usedPercentage: 94, resetsAt: Math.floor(Date.now() / 1000) + 15 }, sevenDay: null,
  }), me ? "r1" : "v1");
  const usage = bar.locator(".statusbar-usage");
  await bar.getByRole("img", { name: /Limite de 5 horas: 94% usado/ }).waitFor();
  assert.equal(await usage.getAttribute("data-level"), "high");
  await page.clock.fastForward(31_000);
  await bar.getByRole("img", { name: /Limite de 5 horas: 0% usado.*Reiniciou/ }).waitFor();
  assert.equal(await usage.getAttribute("data-level"), "ok");

  await page.locator('.task-tab[data-tab="terminal"]').click();
  const settings = button("Configurações");
  await settings.press("Enter");
  await page.locator(".settings-nav").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".settings-nav").waitFor({ state: "hidden" });
  await page.locator(".session-area .xterm-helper-textarea:focus").waitFor({ state: "attached" });
  console.log("Status bar and rail OK");

  await page.setViewportSize({ width: 900, height: 600 });
  await open(me ? "?demo&paradas" : "?vitrine&paradas");
  if (await page.locator(".sidebar[data-collapsed]").count()) await page.keyboard.press("Control+Shift+L");
  await fits();
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter((key) => key.startsWith("mepro_"))), []);
  assert.deepEqual(errors, []);
  console.log("Minimum window OK");
} finally {
  await browser.close();
}
