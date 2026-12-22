// Prévia local com dados fictícios. Requer Playwright e Chromium, como screenshots.mjs.
// npm run dev:me   e, em outro terminal,   node scripts/publication-preview.mjs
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
  const row = iid => page.locator(".incoming-row").filter({ hasText: "!" + iid });
  const calls = k => page.evaluate(name => window.__calls[name] ?? 0,k);

  async function open(write=true,changed=false,extra="") {
    url.search = "?retomar&sibling&publish" + (write?"&comentarios":"")+(changed?"&publish-changed":"")+extra;
    await page.goto(url.href);
    await button("Quadro").click();
    await button("Consultar pedidos").click();
    const dialog = page.getByRole("dialog", { name: "Projetos para revisar" });
    await dialog.getByLabel(/meweb/).check();
    await dialog.getByLabel(/service-sheet-api/).check();
    await dialog.getByText("Consultar pedidos").press("Enter");
    await row(4822).waitFor();
    await row(4821).press("Enter");
  }
  async function analyze() {
    await page.getByLabel("Arquivo do diff").waitFor();
    await button("Analisar").press("Enter");
    await button("Simular análise").press("Enter");
    await button("Cancelar").waitFor();
  }


  const dialog=page.locator(".publish-dialog");
  const start=button("Preparar discussões");
  for (const width of [900,1380]) {
    await page.setViewportSize({width,height:width===900?600:830});
    await open();
    await analyze();
    await start.press("Enter");
    await dialog.waitFor();
    const first=dialog.getByLabel("Selecionar achado 1");
    const second=dialog.getByLabel("Selecionar achado 2");
    await first.waitFor();
    assert(!await first.isChecked() && !await second.isChecked());
    assert(await button("Revisar seleção (0)").isDisabled());
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().bottom<=innerHeight));
    await first.check();
    const edit=dialog.getByLabel("Comentário 1");
    await edit.fill("Texto\n   /approve");
    assert(await button("Revisar seleção (1)").isDisabled());
    await edit.fill("Texto salvo");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    await start.press("Enter");
    await edit.waitFor();
    assert.equal(await edit.inputValue(),"Texto salvo");
    assert(!await first.isChecked());
    await first.check();
    await edit.fill("Texto final\n\n");
    await second.check();
    await button("Revisar seleção (2)").press("Enter");
    await dialog.getByText("Texto final",{exact:true}).waitFor();
    assert.equal(await dialog.locator(".publish-body").first().textContent(),"Texto final");
    await button("Editar seleção").press("Enter");
    assert.equal(await calls("publish_discussions"),0);
    assert.equal(await calls("discard_discussions"),1);
    await edit.fill("Texto corrigido");
    await dialog.getByLabel("Comentário 2").fill("Conferir este texto");
    await button("Revisar seleção (2)").press("Enter");
    await dialog.getByText("Texto corrigido",{exact:true}).waitFor();
    const send=button("Simular envio de 2 discussões");
    await send.evaluate(b=>{b.click();b.click();});
    await dialog.getByText("Publicada",{exact:true}).waitFor();
    await dialog.getByText("Conferir no GitLab",{exact:true}).waitFor();
    assert.equal(await dialog.locator("input").count(),0);
    const uncertain=dialog.getByLabel("Comentário 2");
    assert.equal(await uncertain.inputValue(),"Conferir este texto");
    assert(await uncertain.evaluate(e=>e.readOnly));
    assert.equal(await button("Copiar").count(),1);
    await button("Conferir envios").press("Enter");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    assert(await start.evaluate(el=>document.activeElement===el));
    await start.press("Enter");
    await dialog.getByText("Conferir no GitLab",{exact:true}).waitFor();
    assert.equal(await dialog.locator("input").count(),0);
    assert.equal(await calls("publish_discussions"),1);
    assert.equal(await calls("gitlab_reply"),0);
    assert.equal(await calls("pty_write"),0);
    if(process.argv.includes("--personal"))assert.equal(await calls("review_requirement"),0);
    console.log("Publication and partial delivery OK",width);
  }
  await open(true,false,"&publish-expired&publish-prior");
  await analyze();
  await start.press("Enter");
  const selection=dialog.getByLabel("Selecionar achado 1");
  await selection.check();
  await button("Revisar seleção (1)").click();
  await dialog.getByText(/Já existe uma discussão.*501/).waitFor();
  await button("Simular envio de 1 discussão").click();
  await dialog.getByText(/A confirmação expirou/).waitFor();
  assert(await selection.isChecked());
  assert(await button("Revisar seleção (1)").isEnabled());
  await page.setViewportSize({width:900,height:600});
  await open(true,false,"&publish-pending");
  await analyze();
  await start.press("Enter");
  await selection.check();
  const other=dialog.getByLabel("Selecionar achado 2");
  await other.check();
  await button("Revisar seleção (2)").click();
  const pending=dialog.locator("section").nth(1);
  await pending.getByText("Envio incerto nesta linha",{exact:true}).waitFor();
  assert.equal(await other.count(),0);
  assert(await selection.isChecked());
  assert.equal(await calls("publish_discussions"),0);
  await button("Conferir envios").click();
  await dialog.getByText(/Não foi possível ler todas as discussões/).waitFor();
  assert.equal(await other.count(),0);
  assert(await button("Revisar seleção (1)").isDisabled());
  await button("Conferir envios").click();
  await button("Revisar seleção (1)").click();
  await button("Simular envio de 1 discussão").waitFor();
  assert.equal(await dialog.locator(".publish-body").count(),1);
  assert.match(await dialog.locator(".publish-body").innerText(),/Pedidos no limite/);
  assert.equal(await calls("publish_discussions"),0);
  await open(true,true);
  await analyze();
  await start.press("Enter");
  await dialog.getByLabel("Selecionar achado 1").check();
  await dialog.getByLabel("Selecionar achado 2").check();
  await button("Revisar seleção (2)").press("Enter");
  await button("Simular envio de 2 discussões").click();
  const receipt=page.getByRole("dialog",{name:"Publicação interrompida"});
  await receipt.waitFor();
  assert.match(await receipt.innerText(),/Achado 1 · Publicada/);
  assert.match(await receipt.innerText(),/Achado 2 · Não publicada/);
  assert.doesNotMatch(await receipt.innerText(),/ApprovalService|Pedidos no limite/);
  await open(false);
  await analyze();
  await start.press("Enter");
  await dialog.getByText(/Sem permissão de escrita/).waitFor();
  assert.equal(await button("Copiar").count(),2);
  assert.equal(await calls("publish_discussions"),0);
  await page.clock.install();
  url.search="?retomar&comentarios&automacoes&review-auto&publish&publish-stale";
  await page.goto(url.href);
  await button("Quadro").click();
  await row(4821).press("Enter");
  await analyze();
  await start.press("Enter");
  const draft=dialog.getByLabel("Comentário 1");
  await draft.fill("Rascunho após falha da consulta");
  await selection.check();
  await page.clock.fastForward(300_001);
  await dialog.waitFor({state:"detached"});
  await page.getByText(/Pedido desatualizado/).first().waitFor();
  await page.clock.fastForward(300_001);
  await button("Achados 2").click();
  await start.press("Enter");
  await draft.waitFor();
  assert.equal(await draft.inputValue(),"Rascunho após falha da consulta");
  assert(!await selection.isChecked());
  assert.equal(await calls("publish_discussions"),0);
  console.log("Draft restored after a failed poll OK");
  assert.deepEqual(errors,[]);
  console.log("Read-only fallback OK");
} finally {
  await browser.close();
}
