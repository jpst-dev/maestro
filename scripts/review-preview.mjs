// Prévia local com dados fictícios. Requer Playwright e Chromium, como screenshots.mjs.
// npm run dev:me   e, em outro terminal,   node scripts/review-preview.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try {
    return require("playwright").chromium;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return require("playwright-core").chromium;
  }
}

const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = name => page.getByRole("tab", { name, exact: true });
  // Em janelas estreitas os Detalhes começam recolhidos e abrem por cima do diff.
  const details = async () => { if (await button("Detalhes").getAttribute("aria-pressed") === "false") await button("Detalhes").click(); };
  const row = iid => page.locator(".incoming .mr-open").filter({ hasText: "!" + iid });
  const cancellations = () => page.evaluate(() => window.__calls.cancel_review_run ?? 0);

  async function open(mode = "") {
    url.search = "?retomar&comentarios&sibling&diff=" + mode;
    await page.goto(url.href);
    if (mode === "recovered") {
      // A pending permission must belong to a live launch, even behind the review.
      await page.locator('.sidebar [data-session="r1"]').click();
      await page.waitForFunction(() => window.__spawns?.some(s => s.id === "r1"));
      await page.locator('.sidebar [data-session="r0"]').click();
    }
    await page.locator(".nav-mrs").click();
    await button("Consultar pedidos").click();
    const dialog = page.getByRole("dialog", { name: "Projetos para revisar" });
    await dialog.getByLabel(/meweb/).check();
    await dialog.getByLabel(/service-sheet-api/).check();
    await dialog.getByText("Consultar pedidos").press("Enter");
    await row(4822).waitFor();
    await row(4821).press("Enter");
  }
  async function analyze() {
    await page.locator(".review-stack").waitFor();
    await button("Analisar").press("Enter");
    await button("Simular análise").press("Enter");
    await button("Cancelar").waitFor();
  }

  for (const mode of ["removed", "ended", "denied", "revoked"]) {
    await open(mode);
    if (mode === "ended" || mode === "revoked") await analyze();
    const denied = mode === "denied" || mode === "revoked";
    await page.locator(".incoming-list").getByText(denied ? /confirmar o acesso/ : /saiu da sua fila/).waitFor();
    assert.equal(await row(4821).count(), 0);
    assert.equal(await row(4822).count(), denied ? 0 : 1);
    assert.equal(await row(4825).count(), 1);
    await page.keyboard.press("Control+Shift+e");
    assert.equal(await page.locator('.inbox-item[title*="!4822"]').count(), denied ? 0 : 1);
    assert.equal(await page.locator('.inbox-item[title*="!4825"]').count(), 1);
    if (mode === "ended") {
      // Mesmo pedido reatribuído na mesma versão, sem nova execução automática.
      await page.locator(".nav-mrs").click();
      await button("Consultar pedidos").click();
      await row(4821).press("Enter");
      await page.locator(".review-stack").waitFor();
      await tab("Achados").click();
      await page.getByText(/Pedido saiu da fila/).waitFor();
      assert.equal(await page.locator(".review-findings article").count(), 0);
      assert.equal(await page.evaluate(() => window.__calls.analyze_review), 1);
    }
  }

  await open();
  await analyze();
  assert(await button("Cancelar").evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByText(/Análise interrompida/).waitFor();
  assert.equal(await cancellations(), 1);
  assert.equal(await page.locator(".review-findings").count(), 0);

  await page.locator(".review-main:focus").waitFor();
  await page.keyboard.press("Escape");
  await row(4821).and(page.locator(":focus")).waitFor();

  for (const [key, target] of [
    ["b", page.locator(".tasks")],
    ["1", page.locator(".session-area")],
    ["u", page.getByLabel("Revisão !4822", { exact: true })],
  ]) {
    await open();
    await analyze();
    await page.keyboard.press("Control+Shift+" + key);
    await target.waitFor();
    assert.equal(await cancellations(), 1);
  }

  await open("unsupported");
  const alert = page.locator(".review-session [role=alert]");
  await alert.getByText(/2\.1\.999.*2\.1\.353/).waitFor();
  assert.equal(await button("Analisar").isEnabled(), false);
  await open("policyfailed");
  await page.locator(".review-stack").waitFor();
  await button("Analisar").click();
  await button("Simular análise").press("Enter");
  await alert.getByText(/política da organização.*unsafe_policy_failed/).waitFor();
  assert.equal(await button("Analisar").isEnabled(),false);
  assert(await page.locator(".review-stack").isVisible());
  assert.equal(await page.evaluate(()=>window.__calls.analyze_review),1);
  await open("newer");
  await alert.getByText(/mais recente/).waitFor();
  assert.equal(await button("Analisar").isEnabled(), false);
  await open("recovered");
  await page.getByText(/recuperou os registros compatíveis/).waitFor();
  assert(await button("Analisar").isEnabled());

  // Fechar a sessão atrás da revisão troca a seleção interna, sem sair da revisão.
  await analyze();
  await page.locator('.review-top .track[aria-label="Etapas da entrega"] button').first().waitFor();
  if (await page.locator(".sidebar[data-collapsed]").count()) await button("Mostrar a barra lateral").click();
  const original = page.locator(".session-row").filter({ hasText: "Preferências do comprador" });
  await original.click({ button: "right" });
  await page.getByText("Fechar a sessão", { exact: true }).click();
  await original.waitFor({ state: "detached" });
  await page.locator(".review-findings").waitFor();
  assert.equal(await cancellations(), 0);

  // Uma decisão urgente, por outro lado, leva à sessão quando a pessoa a escolhe.
  await tab("Alterações 2").click();
  await analyze();
  await page.evaluate(() => window.preview.permission("r1", "bash"));
  await page.keyboard.press("Control+Shift+e");
  assert.match(await page.locator('.inbox-item[aria-current="true"]').innerText(), /Quer rodar um comando/);
  await page.locator('.inbox-item[aria-current="true"]').click();
  await page.locator(".inbox-focus").getByRole("button", { name: "Abrir tarefa" }).click();
  await page.locator(".session-area").waitFor();
  assert.equal(await cancellations(), 1);
  assert.equal(await page.evaluate(() => window.__calls.permission_respond ?? 0), 0);
  // Histórico e rascunho não cruzam MRs, mesmo no mesmo projeto.
  await open();
  const conversation = () => page.getByRole("tab",{name:/^Conversa( |$)/});
  const input = page.getByLabel("Pergunta sobre a revisão");
  const send = () => button("Simular pergunta").press("Enter");
  const calls = name => page.evaluate(k=>window.__calls[k] ?? 0,name);
  await conversation().click();
  await input.fill("Só no !4821");
  await page.keyboard.press("Control+Shift+u");
  await page.getByLabel("Revisão !4822",{exact:true}).waitFor();
  await conversation().click();
  assert.equal(await input.inputValue(),"");
  await input.fill("Só no !4822");
  await send();
  await page.keyboard.press("Escape");
  await page.getByText(/Pergunta interrompida/).waitFor();
  assert.equal(await input.inputValue(),"Só no !4822");
  await page.locator(".review-main:focus").waitFor();
  await page.keyboard.press("Escape");
  await row(4821).press("Enter");
  await conversation().click();
  assert.equal(await input.inputValue(),"Só no !4821");
  await input.fill("");
  await button("Que teste falta?").click();
  await send();
  await page.locator(".review-answer").waitFor();
  assert.equal(await input.inputValue(),"");
  await button("Como reproduzir?").click();
  await input.press("Control+Enter");
  await page.locator(".review-answer").nth(1).waitFor();
  assert.equal(await calls("review_requirement"),0);
  await details();
  await button("Vincular PI-6034").click();
  await button("Comparar com o card").click();
  await button("Usar no projeto").waitFor();
  assert.equal(await page.locator(".review-requirement summary:focus").count(),1);
  const description = await page.locator(".review-description").boundingBox();
  const panel = await page.locator(".review-side").boundingBox();
  assert(description.y >= panel.y && description.y + description.height <= panel.y + panel.height);
  assert.equal(await calls("analyze_review"),3);
  await button("Usar no projeto").click();
  await page.getByText("PI-6034 · Incluído",{exact:true}).first().waitFor();
  await conversation().click();
  await input.fill("A mudança atende ao requisito?");
  await send();
  await page.locator(".review-answer").nth(2).waitFor();
  assert.match(await page.locator(".review-answer").last().innerText(),/PI-6034/);
  await button("Ver contexto").click();
  await button("Revogar no projeto").click();
  await button("Comparar com o card").waitFor();
  await conversation().click();
  assert.equal(await page.locator(".review-answer").count(),2);
  await details();
  async function erase(previous) {
    const summary = page.getByText(previous ? "Limpar versões anteriores" : "Limpar histórico desta versão");
    const target = button(previous ? "Apagar versões anteriores" : "Apagar histórico local");
    const message = page.getByText(previous ? "Histórico das versões anteriores apagado." : "Histórico desta versão apagado.");
    if (!await target.isVisible()) await summary.click();
    const before = await calls("read_review_diff");
    await target.press("Enter");
    await message.waitFor();
    await page.locator(".review-side [role=status]:focus").waitFor();
    if (page.viewportSize().width===900) assert.equal(await button("Detalhes").getAttribute("aria-pressed"),"true");
    assert(await message.evaluate(el=>el===document.activeElement));
    assert.equal(await calls("read_review_diff"),before);
  }
  async function assertConfirmationInView() {
    const status = await page.locator(".review-side [role=status]:focus").boundingBox();
    const area = await page.locator(".review-side").boundingBox();
    assert(status && status.y >= area.y && status.y + status.height <= area.y + area.height);
  }
  await erase(false);
  await assertConfirmationInView();
  await conversation().click();
  assert.equal(await page.locator(".review-answer").count(),0);
  assert.equal(await calls("set_review_done"),0);
  assert.equal(await calls("analyze_review"),4);

  // A autorização do projeto sobrevive à limpeza, a da versão só à limpeza das anteriores.
  await details();
  await button("Comparar com o card").click();
  await button("Usar no projeto").click();
  await button("Revogar no projeto").waitFor();
  await erase(false);
  await button("Revogar no projeto").waitFor();
  await page.locator(".review-included").getByText(/PI-6034.*Incluído/).waitFor();
  await assertConfirmationInView();
  await conversation().click();
  await input.fill("Ainda usa o requisito?");
  await send();
  await page.locator(".review-answer").waitFor();
  assert.match(await page.locator(".review-answer").innerText(),/PI-6034/);
  await details();
  await button("Revogar no projeto").click();
  await button("Comparar com o card").click();
  await button("Só nesta versão").click();
  await button("Retirar desta revisão").waitFor();
  await erase(true);
  await button("Retirar desta revisão").waitFor();
  await erase(false);
  await button("Comparar com o card").waitFor();
  assert.equal(await page.locator(".review-included").count(),0);
  assert.equal(await calls("analyze_review"),5);
  for (const [mode,message] of [
    ["cardchanged",/O vínculo, o acesso ou o conteúdo mudou/],
    ["badkey",/chave local do contexto/],
  ]) {
    await open(mode);
    await details();
    await button("Vincular PI-6034").click();
    await button("Comparar com o card").click();
    await button("Só nesta versão").click();
    await button("Ver contexto").waitFor();
    await conversation().click();
    await input.fill("Conferir a descrição");
    await send();
    await page.getByText(message).waitFor();
    assert.equal(await page.locator(".review-included").count(),0);
    assert.equal(await page.locator(".review-answer").count(),0);
    assert.equal(await input.inputValue(),"Conferir a descrição");
    assert.equal(await calls("analyze_review"),1);
    await input.fill("Só diff");
    await send();
    await page.locator(".review-answer").waitFor();
    assert.equal(await calls("analyze_review"),2);
  }

  // A confirmação fica no fim da lateral. O aviso precisa ficar visível junto dela.
  await open("recheckfailed");
  await details();
  await button("Vincular PI-6034").click();
  await button("Comparar com o card").click();
  await button("Usar no projeto").click();
  await button("Revogar no projeto").waitFor();
  await erase(false);
  await page.getByText(/O vínculo, o acesso ou o conteúdo mudou/).waitFor();
  const status = page.locator(".review-side [role=status]:focus");
  assert.match(await status.innerText(),/Histórico desta versão apagado\. O card não foi reincluído\. A revisão usa só o diff\./);
  await assertConfirmationInView();
  assert.equal(await page.locator(".review-included").count(),0);
  assert(await button("Analisar").isEnabled());
  assert.equal(await calls("analyze_review"),0);
  await button("Comparar com o card").click();
  await button("Revogar no projeto").waitFor();
  assert.equal(await page.getByText(/O card não foi reincluído/).count(),0);
  assert.equal(await calls("analyze_review"),0);

  await open("nocard");
  await details();
  await button("Vincular PI-6034").click();
  await page.getByText(/Descrição indisponível/).waitFor();
  assert.equal(await calls("analyze_review"),0);
  assert(await button("Analisar").isEnabled());
  // Na janela larga a lateral cresce quando a autorização do projeto volta.
  await page.setViewportSize({width:1380,height:830});
  await open();
  await button("Vincular PI-6034").click();
  await button("Comparar com o card").click();
  await button("Usar no projeto").click();
  await button("Revogar no projeto").waitFor();
  await erase(false);
  await button("Revogar no projeto").waitFor();
  await assertConfirmationInView();
  assert.deepEqual(errors, []);
  await open();
  await analyze();
  await page.locator(".review-findings article").first().waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".list-page").waitFor();
  await page.locator(".nav-automations").click();
  await page.getByRole("tab",{name:/^Atividade/}).click();
  const activity = page.locator(".auto-event").filter({ hasText: "!4821" });
  await activity.filter({ hasText: "Análise privada" }).click();
  await page.locator(".review-findings article").first().waitFor();
  assert.equal(await page.getByRole("tab",{name:/^Achados/}).getAttribute("aria-selected"), "true");
  await conversation().click();
  await input.fill("Exemplo privado para o teste de atividade");
  await send();
  await page.locator(".review-answer").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".automations").waitFor();
  assert.doesNotMatch(await page.locator(".automations").innerText(), /Exemplo privado/);
  await activity.filter({ hasText: "Pergunta privada" }).click();
  await page.locator(".review-answer").waitFor();
  assert.equal(await conversation().getAttribute("aria-selected"), "true");
  await page.keyboard.press("Escape");
  await page.locator(".automations").waitFor();
  assert.equal(await calls("analyze_review"), 2);
  assert.deepEqual(errors, []);
  console.log("Revisão privada em 900 × 600 e 1380 × 830 aprovada.");
} finally {
  await browser.close();
}
