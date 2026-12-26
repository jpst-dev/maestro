// Nova tarefa na prévia: campo único, sugestões, card, PDD, Bug, primeiro pedido, anexos, teclado e janela mínima.
//   npx vite --mode me --port 1420 e node scripts/new-task-preview.mjs
//   npm run dev -- --port 1420    e node scripts/new-task-preview.mjs --personal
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
  const dialog = page.locator("dialog.new-task-dialog");
  const entry = page.getByRole("combobox", { name: "O que você precisa" });
  const go = dialog.locator(".new-task-foot .btn-accent");
  const found = dialog.locator(".found");
  const chip = (name) => dialog.locator(".new-task-chips").getByRole("button", { name });
  const popover = dialog.locator(".popover");
  const prompt = dialog.locator("#task-request");
  const spawns = () => page.evaluate(() => (window.__spawns ?? []).map((s) => ({ prompt: s.prompt ?? null, cwd: s.cwd, codex: s.codex ?? null, extraArgs: s.extraArgs })));
  const start = async (text) => {
    if (!(await dialog.count())) await page.keyboard.press("Control+Shift+T");
    await entry.waitFor();
    if (text !== undefined) await entry.fill(text);
  };
  const leave = async () => {
    await page.keyboard.press("Escape");
    const discard = dialog.getByRole("button", { name: "Descartar e fechar" });
    if (await discard.count()) await discard.click();
    await dialog.waitFor({ state: "detached" });
  };
  /** Abre com Ctrl+Enter e devolve o que o agente recebeu. */
  const submit = async () => {
    const before = (await spawns()).length;
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction((n) => (window.__spawns ?? []).length > n, before);
    return (await spawns()).pop();
  };

  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();

  // O texto livre é o pedido, e o nome da branch sai da primeira linha.
  await start();
  assert(await entry.evaluate((el) => el === document.activeElement));
  await entry.fill("Corrigir o login SSO.\nO erro aparece no segundo acesso.");
  assert.match(await chip(/Onde trabalhar/).innerText(), /corrigir-o-login-sso/);
  assert.equal(await dialog.getByRole("button", { name: /Primeiro pedido/ }).count(), 0, "o texto já é o pedido");
  await chip(/^Modo:/).click();
  await popover.getByRole("menuitemradio", { name: "Pedir aprovação" }).click();
  await entry.focus();
  const free = await submit();
  assert.match(free.extraArgs, /(?:^|\s)--permission-mode default(?:\s|$)/);
  assert.equal(free.prompt, "Corrigir o login SSO.\nO erro aparece no segundo acesso.");
  await page.locator(".task-header h1", { hasText: "Corrigir o login SSO" }).waitFor();
  console.log("Free text OK");

  // Esc com um menu aberto fecha só o menu; com o pedido escrito, pergunta antes de descartar.
  await start("Exportar as faturas da tela em CSV");
  await chip(/Modelo e esforço/).click();
  await popover.waitFor();
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "detached" });
  assert(await dialog.isVisible());
  assert.equal(await dialog.getByRole("alertdialog").count(), 0);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Continuar editando" }).click();
  assert.equal(await entry.inputValue(), "Exportar as faturas da tela em CSV");

  // Nome, lugar, modelo e modo escolhidos valem na abertura; os anexos entram no fim do pedido.
  await chip(/Onde trabalhar/).click();
  await page.locator("#task-title").fill("Faturas em CSV");
  await popover.getByRole("radio", { name: "Pasta principal do projeto" }).check();
  await page.locator("#task-title").press("Enter");
  await popover.waitFor({ state: "detached" });
  assert.match(await chip(/Onde trabalhar/).innerText(), /Pasta principal/);
  await chip(/Modelo e esforço/).click();
  await popover.getByRole("radio", { name: /^Sonnet/ }).click();
  await popover.getByRole("radio", { name: "Alto", exact: true }).click();
  await page.keyboard.press("Escape");
  assert.match(await chip(/Modelo e esforço/).innerText(), /Sonnet\s*Alto/);
  await chip(/^Modo:/).click();
  await popover.getByRole("menuitemradio", { name: "Planejar" }).click();
  await dialog.getByRole("button", { name: "Anexar" }).click();
  await dialog.locator(".chat-attachment").nth(1).waitFor();
  await dialog.getByRole("button", { name: "Tirar PedidoController.cs" }).click();
  await entry.focus();
  const full = await submit();
  assert.equal(full.prompt, 'Exportar as faturas da tela em CSV\n\n@"C:/Users/joao/Desktop/print do erro.png"');
  assert(!full.cwd.startsWith("C:/wt/"));
  for (const part of ["--model sonnet", "--effort high", "--permission-mode plan"]) assert(full.extraArgs.includes(part), part);
  await page.locator(".task-header h1", { hasText: "Faturas em CSV" }).waitFor();
  console.log("Choices, attachments and keyboard OK");

  // Origem e pedido no mesmo campo. Editar o texto final e mudar o pedido depois pede uma escolha.
  await start("https://github.com/exemplo/loja-web/issues/151 Adiciona o botão Exportar");
  await found.getByText("Exportar faturas em CSV").waitFor();
  await dialog.getByRole("button", { name: /Primeiro pedido/ }).click();
  assert.match(await prompt.inputValue(), /issue #151[\s\S]*Adiciona o botão Exportar$/);
  await prompt.fill("Só confira a issue #151.");
  assert.match(await dialog.getByRole("button", { name: /Primeiro pedido/ }).innerText(), /editado/);
  await entry.fill("https://github.com/exemplo/loja-web/issues/151 Adiciona o botão Exportar e um teste");
  await dialog.getByText(/mudou depois da sua edição/).waitFor();
  await page.keyboard.press("Control+Enter");
  assert(await dialog.getByRole("button", { name: "Manter meu texto" }).evaluate((el) => el === document.activeElement));
  await dialog.getByRole("button", { name: "Usar nova sugestão" }).click();
  assert.match(await prompt.inputValue(), /e um teste$/);
  await leave();
  console.log("Source, request and first prompt OK");

  if (me) {
    // Vazio, os cards prontos; as setas escolhem sem sair do campo.
    await start("");
    const options = dialog.getByRole("option");
    await dialog.getByText("Seus cards prontos para começar").waitFor();
    assert.equal(await dialog.locator('[aria-selected="true"]').count(), 0);
    await page.keyboard.press("ArrowDown");
    const first = await options.first().locator(".found-code").innerText();
    await page.keyboard.press("Enter");
    assert.equal(await entry.inputValue(), `${first} `);
    await found.getByText(first).waitFor();
    await entry.fill("fornecedor");
    await options.filter({ hasText: "PF-8902" }).click();

    // Bug: cria a tarefa do projeto ou investiga antes.
    await found.getByText(/Cria a tarefa \[/).waitFor();
    assert.match(await go.innerText(), /Criar tarefa e abrir/);
    await dialog.getByRole("checkbox", { name: /Ainda não sei o projeto/ }).check();
    assert.match(await go.innerText(), /Investigar/);
    assert.equal(await chip(/Onde trabalhar/).count(), 0);
    await found.getByText(/Nada é criado no ME.PRO agora/).waitFor();

    // Tarefa que já existe: só leva até ela.
    await entry.fill("PF-1234");
    await dialog.getByText(/Já existe uma tarefa aberta para/).waitFor();
    assert.match(await go.innerText(), /Ir para a tarefa/);
    assert.equal(await dialog.locator(".new-task-chips").count(), 0);
    await entry.fill("PI-5877");
    await found.getByText("Este PDD já está aberto", { exact: false }).waitFor();
    await go.click();
    await dialog.waitFor({ state: "detached" });
    await page.locator(".pdd-page, .pdd-stories, .story-toggle").first().waitFor();

    // Card que não foi lido: tentar de novo ou usar como texto.
    await start("SHA-256 errado no envio");
    await found.getByRole("button", { name: "Tentar novamente" }).waitFor();
    await found.getByRole("button", { name: /usar só como texto/ }).click();
    assert.equal(await found.count(), 0);
    assert.match(await chip(/Onde trabalhar/).innerText(), /sha-256-errado-no-envio/);
    await leave();

    // PDD: o maestro lê, a pessoa diz por quais histórias começar.
    await page.goto(new URL("?pdd", url).href);
    await page.locator(".task-header h1, .pdd-page, .empty").first().waitFor();
    const spare = await page.evaluate(() => (window.__calls = {}) && "PI-5900");
    await start(spare);
    await found.getByRole("checkbox").first().waitFor();
    assert.equal(await page.evaluate(() => window.__calls.mepro_children), 1, "as histórias são lidas uma vez");
    assert.match(await go.innerText(), /Abrir com o maestro/);
    assert.equal(await chip(/^Projeto/).count(), 0);
    await entry.fill(`${spare} o front é só o portal`);
    await dialog.getByRole("button", { name: /Primeiro pedido/ }).click();
    assert.match(await prompt.inputValue(), /o front é só o portal/);
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "detached" });
    console.log("Cards, bug, PDD and read error OK");
  } else {
    // Codex: modelo e esforço próprios, sem o modo do Claude.
    await start("Atualizar as dependências");
    await chip(/^Agente/).click();
    await popover.getByRole("menuitemradio", { name: "Codex" }).click();
    assert.equal(await chip(/^Modo:/).count(), 0);
    await chip(/Modelo e esforço/).click();
    await page.getByRole("textbox", { name: "Modelo do Codex" }).fill("gpt-5-codex");
    await page.keyboard.press("Escape");
    await entry.focus();
    const codex = await submit();
    assert.equal(codex.codex?.model, "gpt-5-codex");
    assert.doesNotMatch(codex.extraArgs, /--permission-mode/);
    console.log("Codex OK");
  }

  // Janela mínima: com tudo aberto, o rodapé continua à vista e nada vaza de lado.
  await page.setViewportSize({ width: 900, height: 600 });
  await start(me ? "PF-8902 confere também a importação em lote" : "https://github.com/exemplo/loja-web/issues/151 com um teste para cada filtro");
  await dialog.getByRole("button", { name: /Primeiro pedido/ }).click();
  await prompt.waitFor();
  const box = await go.boundingBox();
  assert(box && box.y + box.height <= 600);
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll(".new-task-body")].every((x) => x.scrollWidth <= x.clientWidth)));
  await chip(/Onde trabalhar/).click();
  assert(await popover.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
  assert.deepEqual(errors, []);
  console.log("Minimum window OK");
} finally {
  await browser.close();
}
