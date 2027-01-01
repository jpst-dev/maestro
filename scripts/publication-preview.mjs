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
  const tab = name => page.getByRole("tab", { name, exact: true });
  // Em janelas estreitas os Detalhes começam recolhidos e abrem por cima do diff.
  const details = async () => { if (await button("Detalhes").getAttribute("aria-pressed") === "false") await button("Detalhes").click(); };
  const row = iid => page.locator(".incoming .mr-open").filter({ hasText: "!" + iid });
  const calls = k => page.evaluate(name => window.__calls[name] ?? 0,k);

  async function open(write=true,changed=false,extra="") {
    url.search = "?retomar&sibling&publish" + (write?"&comentarios":"")+(changed?"&publish-changed":"")+extra;
    await page.goto(url.href);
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
  await page.locator(".nav-mrs").click();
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
  await tab("Achados 2").click();
  await start.press("Enter");
  await draft.waitFor();
  assert.equal(await draft.inputValue(),"Rascunho após falha da consulta");
  assert(!await selection.isChecked());
  assert.equal(await calls("publish_discussions"),0);
  console.log("Draft restored after a failed poll OK");

  // Exercise queue replacement independently of the ordinary stale-diff path.
  const failWith = value => page.evaluate(v => { window.__draftFailure = v; },value);
  const projectRow = name => row(4821).filter({hasText:name});
  const main = projectRow("meweb");
  const sibling = projectRow("service-sheet-api");
  const back = () => page.locator(".review-top button").first().click();
  const escape = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
  };
  const openTarget = async target => {
    const label=await target.textContent();
    await target.press("Enter");
    const project=await page.locator(".review-top .task-header-project").innerText();
    const iid=(await page.locator(".review-session").getAttribute("aria-label")).replace("Revisão ","");
    assert(label.includes(", "+project+" "+iid+". "),label+" opened "+project+" "+iid);
  };
  const editDraft = async (target,text,card=false) => {
    await openTarget(target);
    await page.locator(".review-stack").waitFor();
    if(card){
      await details();
      await button("Vincular PI-6034").click();
      await button("Comparar com o card").waitFor();
      if(card==="link")await page.locator(".review-tabs button").first().click();
      else{
        await button("Comparar com o card").click();
        await button("Usar no projeto").click();
        await button("Revogar no projeto").waitFor();
        await page.locator(".review-tabs button").first().click();
      }
    }
    await analyze();
    await button("Cancelar").waitFor({state:"detached"});
    await start.click();
    await draft.fill(text);
    await selection.check();
  };
  const reopen = async target => {
    await openTarget(target);
    await tab("Achados 2").click();
    await start.click();
    await dialog.waitFor();
  };
  const checkDraft = async text => {
    await draft.waitFor();
    assert.equal(await draft.inputValue(),text);
    assert(!await selection.isChecked());
    assert.equal(await dialog.locator(".publish-body").count(),0);
  };
  const query = async () => {
    const button=page.locator(".incoming header button.btn:enabled");
    await button.click();
    await button.waitFor();
  };
  const tick = () => page.clock.fastForward(300_001);
  const hidden = async () => {
    await dialog.getByText(/rascunho está oculto/i).waitFor();
    assert.equal(await dialog.locator("textarea,input,.publish-body").count(),0);
    assert.equal(await button("Copiar").count(),0);
    assert.doesNotMatch(await dialog.innerHTML(),/private edit/);
  };
  const personal=process.argv.includes("--personal");
  // Account changes outside the rule must also close manual reviews.
  for(const via of ["auto","ask"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+via+"&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(via==="auto")await main.waitFor();
    await query();
    await editDraft(sibling,"private edit");
    await button("Revisar seleção (1)").click();
    await button("Simular envio de 1 discussão").waitFor();
    await failWith("account");
    await tick();
    await dialog.waitFor({state:"detached"});
    await page.locator(".incoming header button.btn").waitFor();
    assert.equal(await sibling.count()+await main.count(),0);
    assert.equal(await calls("discard_discussions"),1);
    await failWith(null);
    await query();
    await reopen(sibling);
    await draft.waitFor();
    assert.notEqual(await draft.inputValue(),"private edit");
    assert.equal(await calls("publish_discussions"),0);
    console.log("Cross-project account change OK",via);
  }

  // Manual identity loss applies to all drafts, including a different project.
  for(const [command,reason] of [
    ["read_review_diff","credential_unconfirmed"],["prepare_discussions","credential_unconfirmed"],
    ["analyze_review","credential_unconfirmed"],["clear_review_history","credential_unconfirmed"],
    ["prepare_investigation","credential_unconfirmed"],["prepare_discussions","account_changed"],
    ...personal?[]:[["review_requirement","credential_unconfirmed"]],
  ]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    const edits=[[sibling,"edit B"],[row(4822),"edit A2"],[main,"edit A1"]];
    for(const [target,text] of edits){
      await editDraft(target,text,target===main && command==="review_requirement" && "link");
      await escape();
      if(target!==main || command==="read_review_diff"){
        await back();
        await target.and(page.locator(":focus")).waitFor();
      }
    }
    await failWith(command+":"+reason);
    if(command==="read_review_diff")await main.press("Enter");
    if(command==="prepare_discussions")await start.click();
    if(command==="prepare_investigation"){await details();await button("Investigar no projeto").click();}
    if(command==="analyze_review"){
      await button("Analisar").click();
      await button("Simular análise").click();
    }
    if(command==="clear_review_history" || command==="review_requirement"){
      await details();
      if(command==="clear_review_history"){
        await page.getByText("Limpar histórico desta versão").click();
        await button("Apagar histórico local").click();
      }else{
        await button("Comparar com o card").click();
      }
    }
    await page.locator(".incoming header button.btn").waitFor();
    assert.equal(await main.count()+await sibling.count()+await dialog.count(),0);
    await failWith("renewed");
    await query();
    for(const [target,text] of edits){
      await reopen(target);
      await draft.waitFor();
      if(reason==="account_changed")assert.notEqual(await draft.inputValue(),text);
      else await checkDraft(text);
      await dialog.getByText(/@renewed/).waitFor();
      await escape();
      await back();
      await target.and(page.locator(":focus")).waitFor();
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Manual identity OK",command,reason);
  }

  // Automation mutations must not display raw backend errors.
  for(const op of ["pause","save"])for(const reason of ["credential_unconfirmed","account_changed","no-projects"]){
    const configured=reason!=="no-projects";
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule"+(configured?"":"&no-review-projects");
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(configured)await query();
    await page.locator(".nav-automations").click();
    await failWith(op+":"+(configured?reason:"credential_unconfirmed"));
    await page.locator("#entry-own-drafts").click();
    const rule=page.locator("#auto-drafts");
    const modal=op==="pause"?rule.getByRole("alert"):page.getByRole("dialog");
    if(op==="pause"){
      await rule.getByRole("button",{name:"Desligada",exact:true}).press("Enter");
      await rule.locator(".auto-confirm .btn-accent").click();
    }
    else{
      await rule.locator(".menu-anchor > button").press("Enter");
      await page.getByRole("menuitem",{name:/^Duplicar/}).press("Enter");
      await button("Continuar").click();
      await button("Continuar").click();
      await button("Criar desligada").press("Enter");
    }
    await modal.getByText(/Alteração não confirmada/).waitFor();
    assert(!(await modal.innerText()).includes(reason));
    const recovery=reason==="account_changed"?"A conta mudou ou o GitLab recusou o acesso. Reabra Automações."
      :configured?"Confira a conexão com o GitLab. Na página de MRs, em Para revisar, escolha Tentar novamente."
      :"Confira a conexão com o GitLab e tente novamente.";
    assert((await modal.innerText()).includes("Alteração não confirmada. "+recovery));
    // O erro ao desligar fica na própria linha; o do editor sai com ele.
    if(op==="save"){
      await page.keyboard.press("Escape");
      await modal.waitFor({state:"detached"});
    }
    await page.locator(".nav-mrs").click();
    if(!configured)continue;
    await page.locator(".incoming header button.btn").waitFor();
    assert.equal(await main.count()+await sibling.count(),0);
    if(reason==="credential_unconfirmed"){
      const before=await calls("list_incoming_reviews");
      await failWith(null);
      await page.locator(".incoming").getByRole("button",{name:"Tentar novamente"}).press("Enter");
      await main.waitFor();
      assert.equal(await calls("list_incoming_reviews"),before+1);
    }
  }

  // A connection loss reported between two simulated posts must preserve the receipt.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await editDraft(main,"private edit");
  await dialog.getByLabel("Selecionar achado 2").check();
  await button("Revisar seleção (2)").press("Enter");
  await failWith("after-first");
  await button("Simular envio de 2 discussões").click();
  const partial=page.getByRole("dialog",{name:"Publicação interrompida"});
  await partial.waitFor();
  assert.match(await partial.innerText(),/Achado 1 · Publicada/);
  assert.match(await partial.innerText(),/Achado 2 · Não publicada/);
  assert.doesNotMatch(await partial.innerText(),/private edit|credential_unconfirmed/);
  await partial.getByRole("button",{name:"Fechar"}).click();
  assert.equal(await main.count()+await sibling.count(),0);
  assert.equal(await calls("publish_discussions"),1);

  // A mismatched configured account must stop the timer before the rule check.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule&wrong-book";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await main.waitFor();
  await tick();
  await main.waitFor({state:"detached"});
  assert.equal(await calls("reviewChecks"),0);

  // A refusal while recovering is stronger than a transient credential error.
  for(const response of ["account_changed","no-token","offline"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(sibling,"before recovery");
    await failWith("credential");
    await tick();
    await page.getByText(/Há rascunhos ocultos/).waitFor();
    await failWith("gitlab_status:"+response);
    await query();
    assert.equal(await sibling.count(),0);
    await failWith("renewed");
    await query();
    await reopen(sibling);
    await draft.waitFor();
    if(response==="offline")await checkDraft("before recovery");
    else assert.notEqual(await draft.inputValue(),"before recovery");
  }

  // A weaker signal cannot erase evidence of account loss in the same request.
  for(const recoverFirst of [false,true]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(sibling,"closed B");
    await escape();
    await back();
    await sibling.and(page.locator(":focus")).waitFor();
    await failWith("hold-account");
    await tick();
    await page.waitForFunction(()=>typeof window.__releaseIdentity==="function");
    await failWith("read_review_diff:credential_unconfirmed");
    await main.press("Enter");
    await page.getByText(/Há rascunhos ocultos/).waitFor();
    await failWith(null);
    if(recoverFirst)await query();
    await page.evaluate(()=>window.__releaseIdentity());
    await page.clock.fastForward(100);
    if(!recoverFirst){
      await page.getByText(/A conta mudou ou o GitLab recusou/).first().waitFor();
      await query();
    }
    await reopen(sibling);
    await draft.waitFor();
    if(recoverFirst)await checkDraft("closed B");
    else assert.notEqual(await draft.inputValue(),"closed B");
    assert.equal(await calls("publish_discussions"),0);
  }

  // A queued question is private until the exact diff has opened again.
  const questionField=page.getByLabel("Pergunta sobre a revisão");
  const conversationTab=page.getByRole("tab",{name:/^Conversa/});
  for(const [failure,action] of [
    ["stale","recover"],["origin","recover"],["credential_unconfirmed","recover"],["origin","replace"],
    ["origin","deny"],["account_changed","discard"],["denied","discard"],["removed","discard"],
  ]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await openTarget(main);
    await page.locator(".review-stack").waitFor();
    await conversationTab.click();
    await questionField.fill("private question");
    await back();
    await main.and(page.locator(":focus")).waitFor();
    await failWith(failure.includes("_")?"list_incoming_reviews:"+failure:failure);
    await query();
    if(failure==="stale"){
      await openTarget(main);
      await conversationTab.click();
      assert.equal(await questionField.inputValue(),"");
      await questionField.press("x");
      assert(!await questionField.isEditable());
      assert(await button("Como reproduzir?").isDisabled());
      await back();
      await main.and(page.locator(":focus")).waitFor();
    }else await main.waitFor({state:"detached"});
    await failWith(null);
    await query();
    await failWith("hold-diff");
    await openTarget(main);
    await page.waitForFunction(()=>typeof window.__releaseDiff==="function");
    await conversationTab.click();
    assert.equal(await questionField.inputValue(),"");
    assert(await button("Simular pergunta").isDisabled());
    if(action==="replace")await questionField.fill("new question");
    await page.evaluate(deny=>window.__releaseDiff(deny?"denied":null),action==="deny");
    if(action==="deny")await page.locator(".review-session").waitFor({state:"detached"});
    else{
      await page.locator(".review-tabs button").first().click();
      await page.locator(".review-stack").waitFor();
      await conversationTab.click();
      assert.equal(await questionField.inputValue(),action==="recover"?"private question":action==="replace"?"new question":"");
      if(action==="recover"){
        await questionField.fill("");
        await button("Como reproduzir?").click();
        assert.equal(await questionField.inputValue(),"Como reproduzir?");
      }
    }
    assert.equal(await calls("analyze_review"),0);
    assert.equal(await calls("publish_discussions"),0);
    console.log("Private question OK",failure,action);
  }

  if(!personal)for(const mode of ["hold-context","card-temporary","new-grant","new-stamp","discard"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"card edit",true);
    await escape();
    await conversationTab.click();
    await questionField.fill("hidden card question");
    await back();
    await failWith(mode==="discard"?"hold-context":mode);
    await openTarget(main);
    if(mode==="hold-context" || mode==="discard")await page.waitForFunction(()=>!!window.__releaseDiff);
    await conversationTab.click();
    assert.equal(await questionField.inputValue(),"");
    assert(!await questionField.isEditable(),mode);
    assert(await button("Que teste falta?").isDisabled());
    assert(await button("Simular pergunta").isDisabled());
    await questionField.press("Enter");
    await questionField.press("Control+Enter");
    await page.keyboard.insertText("replacement");
    await questionField.evaluate(field=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,"replacement");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await questionField.inputValue(),"");
    if(mode==="discard"){
      await button("Descartar pergunta").press("Enter");
      assert(await button("Confirmar descarte").evaluate(node=>node===document.activeElement));
      await button("Confirmar descarte").press("Enter");
      await questionField.fill("replacement");
      await page.evaluate(()=>window.__releaseDiff());
      await page.clock.fastForward(100);
      assert.equal(await page.locator(".review-included").count(),0);
      assert.equal(await questionField.inputValue(),"replacement");
    }else if(mode==="hold-context" || mode==="card-temporary"){
      if(mode==="hold-context")await page.evaluate(()=>window.__releaseDiff("rate_limited"));
      await failWith(null);
      await button("Conferir novamente").press("Enter");
      await page.waitForFunction(()=>document.querySelector(".review-compose textarea")?.value==="hidden card question");
      assert(await questionField.evaluate(node=>node===document.activeElement));
      await details();
      assert.match(await page.locator(".review-requirement").innerText(),/descarta.*perguntas.*rascunhos.*projeto/i);
      await button("Revogar no projeto").click();
      await page.getByText(/pergunta.*descartada/i).waitFor();
      await conversationTab.click();
      assert.equal(await questionField.inputValue(),"");
    }else{
      await page.getByText(/autorização ou a descrição mudou/i).waitFor();
      await button("Descartar pergunta").waitFor();
    }
    assert.equal(await calls("analyze_review"),1);
    console.log("Protected question OK",mode);
  }

  // Multiple local folders can represent one verified remote.
  for(const mode of ["manual","ask","auto","revision"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode+"&copies";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(mode==="auto" || mode==="revision")await main.waitFor();
    await query();
    await editDraft(main,"copy edit");
    await escape();
    await conversationTab.click();
    await questionField.fill("copy question");
    await back();
    await row(4822).waitFor();
    await failWith("hold-copy");
    if(mode==="manual")await page.locator(".incoming header button.btn").click();
    else await tick();
    await page.waitForFunction(()=>!!window.__releaseIdentity);
    await failWith("read_review_diff:not_requested");
    await row(4822).press("Enter");
    await row(4822).waitFor({state:"detached"});
    await failWith(null);
    await page.evaluate(()=>window.__releaseIdentity());
    await row(4900).waitFor();
    assert.equal(await row(4822).count(),0);
    assert.equal(await sibling.count(),0);
    await reopen(main);
    await checkDraft("copy edit");
    await escape();
    await conversationTab.click();
    assert.equal(await questionField.inputValue(),"copy question");
    console.log("Concurrent copies OK",mode);
  }

  // Only a newer, accepted listing can supersede a late refusal.
  for(const [mode,operation,reason,order] of [
    ["ask","diff","denied","before"],["auto","clear","denied","before"],
    ["revision","diff","not_requested","before"],["manual","clear","denied","before"],
    ["ask","diff","denied","during-check"],["ask","diff","denied","after"],
    ["auto","diff","denied","after"],["revision","diff","denied","outside"],
    ["ask","diff","account_changed","before"],
    ["ask","diff","not_requested","open"],["auto","clear","denied","open"],
    ...personal?[]:[["ask","context","denied","open"]],
    ...personal?[]:[["ask","context","denied","before"]],
  ]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode+"&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(mode==="auto" || mode==="revision")await main.waitFor();
    await query();
    const second=row(4822);
    for(const [target,text] of [[main,"first"],[second,"second"]]){
      await editDraft(target,text,operation==="context" && target===main);
      await escape();
      await conversationTab.click();
      await questionField.fill(text+" question");
      await back();
      await target.and(page.locator(":focus")).waitFor();
    }
    const list=async()=>{
      await failWith("hold-listing");
      if(mode==="manual")await page.locator(".incoming header button.btn").click();
      else if(order==="during-check")await page.evaluate(()=>window.__releaseRule());
      else await tick();
      await page.waitForFunction(()=>!!window.__releaseIdentity);
    };
    if(order==="after")await list();
    if(order==="during-check"){
      await failWith("hold-rule");
      await tick();
      await page.waitForFunction(()=>!!window.__releaseRule);
    }
    await failWith("hold-"+operation);
    const target=order==="outside"?sibling:main;
    await openTarget(target);
    if(operation==="clear"){
      await page.locator(".review-stack").waitFor();
      await details();
      await page.getByText("Limpar histórico desta versão").click();
      await button("Apagar histórico local").click();
    }
    const release=operation==="clear"?"__releaseClear":"__releaseDiff";
    await page.waitForFunction(key=>!!window[key],release);
    if(order!=="open"){
      await back();
      await target.and(page.locator(":focus")).waitFor();
    }
    if(order!=="after")await list();
    await failWith(null);
    await page.evaluate(()=>window.__releaseIdentity());
    if(order!=="open")await row(4900).waitFor();
    await page.evaluate(([key,code])=>window[key](code),[release,reason]);
    await page.clock.fastForward(100);
    if(order==="open"){
      const alert=page.locator(".review-session > [role=alert]");
      await alert.waitFor();
      assert.match(await alert.innerText(),/confirmar o acesso.*Atualizar/s,operation);
      assert.equal(await page.locator(".review-body").count(),0);
      assert.equal(await page.locator(".review-stack").count(),0);
      assert.equal(await dialog.count(),0);
      const reads=await calls("read_review_diff");
      await button("Atualizar").press("Enter");
      await page.locator(".review-stack").waitFor();
      assert.equal(await calls("read_review_diff"),reads+1);
      await tab("Achados 2").click();
      await start.click();
      await checkDraft("first");
      await escape();
      if(operation==="clear")assert.equal(await calls("clear_review_history"),1);
      await back();
      await row(4900).waitFor();
    }
    const lost=order==="after" || reason==="account_changed";
    const counts=[await main.count(),await second.count(),await sibling.count()];
    assert.deepEqual(counts,[lost?0:1,lost?0:1,order==="outside" || reason==="account_changed"?0:1],
      [mode,operation,reason,order].join(" "));
    await query();
    for(const [item,text] of [[main,"first"],[second,"second"]]){
      await reopen(item);
      if(lost){
        await draft.waitFor();
        assert.notEqual(await draft.inputValue(),text);
      }else await checkDraft(text);
      await escape();
      await conversationTab.click();
      assert.equal(await questionField.inputValue(),lost?"":text+" question");
      await back();
      await item.and(page.locator(":focus")).waitFor();
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Listing precedence OK",mode,operation,reason,order);
  }

  // History cleanup can finish after navigation, a verified read or a new query.
  for(const [proof,reason] of [
    ["pending","denied"],["failed","not_requested"],
    ["same","denied"],["same","not_requested"],["project","denied"],["query","denied"],
    ["other","denied"],["other","not_requested"],["same","success"],["same","busy"],
    ["listing","success"],["profile","success"],["offline","success"],["scoped","success"],
  ]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"old analysis");
    await escape();
    await conversationTab.click();
    await questionField.fill("original");
    await details();
    await failWith("hold-clear");
    await page.getByText("Limpar histórico desta versão").click();
    await button("Apagar histórico local").click();
    await page.waitForFunction(()=>!!window.__releaseClear);
    await back();
    await main.waitFor();
    await failWith(null);
    const release=()=>page.evaluate(code=>window.__releaseClear(code==="success"?null:code),reason);
    if(proof==="pending" || proof==="failed"){
      await failWith("hold-offline");
      await page.locator(".incoming header button.btn").click();
      await page.waitForFunction(()=>!!window.__releaseIdentity);
      if(proof==="pending"){
        await release();
        await page.clock.fastForward(100);
        assert.equal(await main.count(),0);
      }
      await page.evaluate(()=>window.__releaseIdentity());
      await page.getByText(/Confira a conexão com o GitLab e tente novamente/).first().waitFor();
      if(proof==="failed")await release();
      await page.clock.fastForward(100);
      await failWith(null);
      await query();
      await reopen(main);
      await draft.waitFor();
      assert.notEqual(await draft.inputValue(),"old analysis");
    }else if(["listing","profile","offline","scoped"].includes(proof)){
      if(proof==="profile" || proof==="listing"){
        await failWith("credential");
        await tick();
        await main.waitFor({state:"detached"});
      }
      await failWith("hold-"+proof);
      await page.locator(".incoming header button.btn").click();
      await page.waitForFunction(()=>!!window.__releaseIdentity);
      await release();
      await page.clock.fastForward(100);
      await page.evaluate(()=>window.__releaseIdentity());
      if(proof==="offline")await page.getByText(/Confira a conexão com o GitLab e tente novamente/).first().waitFor();
      else if(proof==="scoped")await page.getByText(/Desatualizado desde/).first().waitFor();
      else{
        await row(4900).waitFor();
        assert.match(await main.textContent(),/\. Pediu sua revisão$/);
      }
    }else if(proof==="query"){
      await query();
      await release();
      await page.clock.fastForward(100);
      await reopen(main);
      await checkDraft("old analysis");
    }else{
      await openTarget(proof==="other"?sibling:proof==="project"?row(4822):main);
      await page.locator(".review-stack").waitFor();
      await conversationTab.click();
      await questionField.fill("fresh question");
      await release();
      await page.clock.fastForward(100);
      if(reason==="success"){
        await page.waitForFunction(()=>window.__calls.read_review_diff>=3);
        await page.locator(".review-stack").waitFor();
        await conversationTab.click();
        assert.equal(await tab("Achados 2").count(),0);
      }
      assert.equal(await questionField.inputValue({timeout:1500}),"fresh question");
      await back();
      await sibling.waitFor();
      assert.equal(await main.count(),proof==="other" || proof==="project"?0:1);
      if(proof==="project"){
        await page.getByText(/Confirme o acesso ao pedido/).first().waitFor();
        await query();
        await reopen(main);
        await checkDraft("old analysis");
      }
      assert.equal(await row(4822).count(),proof==="other" && reason==="denied"?0:1);
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Delayed cleanup OK",proof,reason);
  }

  // Manual choice survives a push, grants and drafts remain version-specific.
  if(!personal)for(const grant of ["project","review","none"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=revision&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await main.waitFor();
    await openTarget(main);
    await page.locator(".review-stack").waitFor();
    await details();
    if(grant==="none"){
      await button("Informar card").click();
      await button("Sem card").click();
    }else{
      await button("Vincular PI-6034").click();
      await button("Comparar com o card").click();
      await button(grant==="review"?"Só nesta versão":"Usar no projeto").click();
      await button(grant==="review"?"Retirar desta revisão":"Revogar no projeto").waitFor();
    }
    await conversationTab.click();
    await questionField.fill("old version");
    await back();
    await main.waitFor();
    const reads=await calls("mockDescription");
    await failWith("new-sha");
    await tick();
    await openTarget(main);
    await page.locator(".review-stack").waitFor();
    await details();
    await page.locator(".review-side summary").filter({hasText:"dddddddd"}).waitFor();
    if(grant==="none"){
      await button("Informar card").waitFor();
      assert.equal(await button("Vincular PI-6034").count(),0);
    }else{
      await button("Corrigir vínculo").waitFor();
      await button(grant==="project"?"Revogar no projeto":"Comparar com o card").waitFor();
    }
    assert.equal(await calls("mockDescription"),reads+Number(grant==="project"));
    await conversationTab.click();
    assert.equal(await questionField.inputValue(),"");
    assert.equal(await calls("analyze_review"),0);
    console.log("Manual link after push OK",grant);
  }

  // A manual association is not authorization to restore card-derived text.
  if(!personal)for(const mode of ["same","new-grant","no-history"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"private card edit",true);
    await failWith("credential");
    await tick();
    await dialog.waitFor({state:"detached"});
    await page.getByText(/Há rascunhos ocultos/).waitFor();
    await failWith(mode);
    await query();
    await openTarget(main);
    await page.getByText("PI-6034 · Incluído",{exact:true}).first().waitFor();
    if(mode==="same"){
      await tab("Achados 2").click();
      await start.click();
      await checkDraft("private card edit");
    }else{
      assert.equal(await tab("Achados 2").count(),0);
      assert.equal(await calls("restore"),0);
      assert.doesNotMatch(await page.content(),/private card edit/);
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Manual card recovery OK",mode);
  }

  // A row disappearing must not silence stronger connection evidence.
  for(const [mode,reason,failure] of [
    ["manual","not_requested","hold-removed"],["auto","not_requested","hold-revision"],
    ["manual","not_requested","hold-account"],["manual","denied","hold-batch"],
    ["manual","credential_unconfirmed","hold-account"],["manual","credential_unconfirmed","hold-batch"],
    ["ask","not_requested","hold-account"],["auto","denied","hold-batch"],
    ["manual","not_requested","hold-success"],["ask","not_requested","hold-success"],
    ["manual","credential_unconfirmed","hold-success"],["auto","credential_unconfirmed","hold-success"],
  ]){
    const withdrawn=["hold-removed","hold-revision"].includes(failure);
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode+(withdrawn?"":"&single-rule");
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(mode==="auto")await main.waitFor();
    await query();
    await editDraft(sibling,"private B");
    await escape();
    await back();
    await sibling.waitFor();
    await failWith(failure);
    if(mode==="manual")await page.locator(".incoming header button.btn").click();
    else await tick();
    await page.waitForFunction(()=>typeof window.__releaseIdentity==="function");
    await failWith("read_review_diff:"+reason);
    await main.press("Enter");
    await main.waitFor({state:"detached"});
    await failWith(null);
    const uncertain=reason==="credential_unconfirmed";
    if(uncertain)await page.getByText(/Há rascunhos ocultos/).waitFor();
    else{
      await sibling.waitFor();
      await page.clock.fastForward(100);
      await reopen(sibling);
      await checkDraft("private B");
      await selection.check();
      await button("Revisar seleção (1)").click();
      await button("Simular envio de 1 discussão").waitFor();
    }
    await failWith(null);
    await page.evaluate(()=>window.__releaseIdentity());
    await page.clock.fastForward(100);
    if(failure==="hold-success"){
      if(uncertain){
        await page.getByText(/Há rascunhos ocultos/).waitFor();
        assert.equal(await main.count()+await sibling.count(),0);
      }else{
        assert(await button("Simular envio de 1 discussão").isEnabled());
        await escape();
        await back();
        await sibling.waitFor();
        assert.equal(await main.count(),0);
      }
    }else{
      await dialog.waitFor({state:"detached"});
      if(!withdrawn)await page.getByText(/A conta mudou ou o GitLab recusou/).first().waitFor();
      assert.equal(await calls("discard_discussions"),uncertain?0:1);
      if(withdrawn && await page.locator(".review-session").count())await back();
    }
    await query();
    await reopen(sibling);
    await draft.waitFor();
    if(failure==="hold-success")await checkDraft("private B");
    else assert.notEqual(await draft.inputValue(),"private B");
    assert.equal(await calls("publish_discussions"),0);
    console.log("Delayed queue OK",mode,reason,failure);
  }

  // A hidden draft must still be discarded on a refusal during a suspension.
  for(const card of personal?[false]:[false,true]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"private suspended",card);
    await escape();
    await back();
    await main.and(page.locator(":focus")).waitFor();
    await failWith(card?"hold-context":"hold-diff");
    await openTarget(main);
    await page.waitForFunction(()=>typeof window.__releaseDiff==="function");
    await failWith("credential");
    await tick();
    const suspended=page.getByText(/Há rascunhos ocultos/);
    await suspended.waitFor();
    await page.evaluate(()=>window.__releaseDiff("denied"));
    await suspended.waitFor({state:"detached"});
    await failWith(null);
    await query();
    await openTarget(main);
    await page.locator(".review-stack").waitFor();
    if(card){
      await details();
      await button("Vincular PI-6034").waitFor();
    }else{
      await tab("Achados 2").click();
      await start.click();
      await draft.waitFor();
      assert.notEqual(await draft.inputValue(),"private suspended");
    }
    assert.equal(await calls("publish_discussions"),0);
  }

  // Leaving A must not suppress a late refusal or close an unrelated B.
  for(const reason of ["not_requested","denied","superseded"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"old A");
    await escape();
    await back();
    await main.and(page.locator(":focus")).waitFor();
    await failWith("hold-diff");
    await openTarget(main);
    await page.waitForFunction(()=>typeof window.__releaseDiff==="function");
    await back();
    await main.and(page.locator(":focus")).waitFor();
    await failWith(null);
    if(reason==="superseded"){
      await reopen(main);
      await checkDraft("old A");
    }else{
      await openTarget(sibling);
      await page.locator(".review-stack").waitFor();
    }
    await page.evaluate(code=>window.__releaseDiff(code),reason==="superseded"?"denied":reason);
    await page.clock.fastForward(100);
    if(reason==="superseded")await checkDraft("old A");
    else{
      assert(await page.locator(".review-stack").isVisible());
      await back();
      await sibling.waitFor();
      assert.equal(await main.count(),0);
      await query();
      await reopen(main);
      await draft.waitFor();
      assert.notEqual(await draft.inputValue(),"old A");
    }
    assert.equal(await calls("publish_discussions"),0);
  }

  // A late action cannot affect a newer query or weaken a confirmed account loss.
  for(const recovered of [false,true]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await failWith("hold-diff");
    await openTarget(main);
    await page.waitForFunction(()=>typeof window.__releaseDiff==="function");
    await back();
    await main.and(page.locator(":focus")).waitFor();
    await failWith("account");
    await tick();
    const lost=page.getByText(/A conta mudou ou o GitLab recusou/).first();
    await lost.waitFor();
    await failWith(null);
    if(recovered)await query();
    await page.evaluate(()=>window.__releaseDiff("credential_unconfirmed"));
    await page.clock.fastForward(100);
    if(recovered)await main.waitFor();
    else await lost.waitFor();
  }

  // A successful listing started before completion cannot put A back in the queue.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await failWith("hold-success");
  await tick();
  await page.waitForFunction(()=>typeof window.__releaseIdentity==="function");
  await failWith(null);
  await openTarget(main);
  await page.locator(".review-stack").waitFor();
  await details();
  await button("Concluir revisão").click();
  await button("Concluídos (1)").waitFor();
  await page.evaluate(()=>window.__releaseIdentity());
  await page.clock.fastForward(100);
  assert(await button("Concluídos (1)").isVisible());
  assert.equal(await main.count(),0);
  assert.equal(await calls("publish_discussions"),0);

  // Completing B must not conceal a pending project refusal for A.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await failWith("hold-denied");
  await tick();
  await page.waitForFunction(()=>typeof window.__releaseIdentity==="function");
  await openTarget(sibling);
  await page.locator(".review-stack").waitFor();
  await details();
  await button("Concluir revisão").click();
  await page.locator(".review-session").waitFor({state:"detached"});
  await main.waitFor();
  await page.clock.fastForward(100);
  await editDraft(main,"edit after completion");
  await page.evaluate(()=>window.__releaseIdentity());
  await dialog.waitFor({state:"detached"});
  await main.waitFor({state:"detached"});
  assert.equal(await calls("publish_discussions"),0);

  // Local completion invalidates rows, never a current identity failure.
  for(const [mode,failure,action] of [
    ["ask","hold-credential","complete"],["auto","hold-credential","clear"],
    ["ask","hold-account","complete"],["auto","hold-batch","complete"],
    ["ask","hold-user","clear"],["ask","hold-list","complete"],
    ["ask","hold-account","query"],["auto","hold-batch","query"],
  ]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode+"&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(mode==="auto")await main.waitFor();
    await query();
    await editDraft(sibling,"private edit B");
    await escape();
    await back();
    await sibling.waitFor();
    await failWith(failure);
    await tick();
    await page.waitForFunction(()=>typeof window.__releaseIdentity==="function");
    await failWith(null);
    if(action==="query")await query();
    else{
      await openTarget(main);
      await page.locator(".review-stack").waitFor();
      await details();
      if(action==="clear"){
        await page.getByText("Limpar histórico desta versão").click();
        await button("Apagar histórico local").click();
        await page.getByText("Histórico desta versão apagado.").waitFor();
        await back();
      }else await button("Concluir revisão").click();
      await page.locator(".review-session").waitFor({state:"detached"});
    }
    await sibling.waitFor();
    await page.clock.fastForward(100);
    await reopen(sibling);
    await checkDraft("private edit B");
    await selection.check();
    await button("Revisar seleção (1)").click();
    const send=button("Simular envio de 1 discussão");
    await send.waitFor();
    await page.evaluate(()=>window.__releaseIdentity());
    await page.clock.fastForward(50);
    if(action==="query"){
      assert(await send.isEnabled());
      assert.equal(await calls("discard_discussions"),0);
    }else{
      await dialog.waitFor({state:"detached",timeout:3000});
      await page.locator(".incoming header button.btn").waitFor();
      assert.equal(await main.count()+await sibling.count(),0);
      assert.equal(await calls("discard_discussions"),1);
      await query();
      await reopen(sibling);
      await draft.waitFor();
      if(["hold-credential","hold-list"].includes(failure))await checkDraft("private edit B");
      else assert.notEqual(await draft.inputValue(),"private edit B");
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Identity race OK",mode,failure,action);
  }

  // Credential failures can precede any response about the projects.
  for(const mode of ["ask","auto","revision"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode+"&single-rule";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    if(mode!=="ask")await main.waitFor();
    await query();
    await editDraft(sibling,"edit B");
    await button("Revisar seleção (1)").click();
    await button("Simular envio de 1 discussão").waitFor();
    await failWith("credential");
    await tick();
    await dialog.waitFor({state:"detached"});
    await page.getByText(/Há rascunhos ocultos/).waitFor();
    assert.equal(await calls("discard_discussions"),1);
    assert.equal(await main.count()+await sibling.count(),0);
    const polls=await calls("poll_review_rules"),listings=await calls("list_incoming_reviews");
    await failWith("renewed");
    await tick();
    assert.equal(await calls("poll_review_rules"),polls);
    assert.equal(await calls("list_incoming_reviews"),listings);
    await query();
    await reopen(sibling);
    await checkDraft("edit B");
    await dialog.getByText(/@renewed/).waitFor();
    await escape();
    await back();
    await sibling.and(page.locator(":focus")).waitFor();
    await failWith(mode==="ask"?"mixed-account":"manual-account");
    await query();
    await sibling.waitFor({state:"detached"});
    const prior=await calls("list_incoming_reviews");
    await failWith("other-profile");
    await query();
    assert.equal(await calls("list_incoming_reviews"),prior);
    assert.equal(await sibling.count(),0);
    await failWith(null);
    await query();
    await reopen(sibling);
    await draft.waitFor();
    assert.notEqual(await draft.inputValue(),"edit B");
    assert.equal(await calls("publish_discussions"),0);
    console.log("Unverified credential and manual recovery OK",mode);
  }

  // Opening without available lines still allows local completion.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await editDraft(main,"private edit");
  await escape();
  await back();
  await main.and(page.locator(":focus")).waitFor();
  await failWith("empty-patch");
  await openTarget(main);
  await tab("Achados 2").click();
  assert.equal(await start.count(),0);
  assert(await button("Analisar").isDisabled());
  await details();
  await button("Concluir revisão").click();
  await page.locator(".review-session").waitFor({state:"detached"});
  assert.equal(await calls("set_review_done"),1);
  assert.equal(await calls("publish_discussions"),0);
  assert.equal(await calls("restore"),0);
  console.log("Local completion without diff lines OK");

  // Visibility after uncertain reads and failed attempts to obtain write access.
  for(const phase of ["initial","edited","denied"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    if(phase==="initial"){
      await openTarget(main);
      await page.locator(".review-stack").waitFor();
      await analyze();
      await button("Cancelar").waitFor({state:"detached"});
      await failWith("limited");
      await start.click();
    }else{
      await editDraft(main,"private edit");
      await failWith(phase==="edited"?"limited":"permission");
      await button("Revisar seleção (1)").click();
    }
    await dialog.getByRole("alert").waitFor();
    assert.doesNotMatch(await dialog.innerText(),/copi/i);
    assert.equal(await button("Copiar").count(),0);
    assert.equal(await draft.count(),0);
    if(phase!=="initial")await hidden();
    await failWith(phase==="denied"?"read-denied":"incomplete");
    await button("Conferir envios").click();
    if(phase==="denied"){
      await dialog.waitFor({state:"detached"});
      await sibling.waitFor();
      assert.equal(await main.count(),0);
    }else{
      await dialog.getByRole("alert").filter({hasText:/consulta ao GitLab/}).waitFor();
      assert.equal(await draft.count(),0);
      await failWith(null);
      await button("Conferir envios").click();
      await draft.waitFor();
      if(phase==="edited")await checkDraft("private edit");
      assert.equal(await button("Copiar").count(),2);
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Read confirmation before copying OK",phase);
  }

  // The first rule detects the switch before the second rule can start.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask&single-rule&two-rules";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await editDraft(sibling,"edit B");
  await escape();
  await page.getByRole("tab",{name:/^Conversa/}).click();
  const question=page.getByLabel("Pergunta sobre a revisão");
  await question.fill("private question");
  await back();
  await sibling.and(page.locator(":focus")).waitFor();
  const recent=page.locator(".auto-event").filter({hasText:"Análise privada"}).filter({hasText:"service-sheet-api"});
  await page.locator(".nav-automations").click();
  await page.getByRole("tab",{name:/^Atividade/}).click();
  await recent.first().waitFor();
  await page.keyboard.press("Escape");
  await sibling.waitFor();
  const checks=await calls("reviewChecks");
  await failWith("account");
  await tick();
  await sibling.waitFor({state:"detached"});
  assert.equal(await calls("reviewChecks"),checks+1);
  await failWith(null);
  await query();
  await sibling.waitFor();
  await page.locator(".nav-automations").click();
  await page.getByRole("tab",{name:/^Atividade/}).click();
  await page.locator(".auto-note").waitFor();
  assert.equal(await recent.count(),0);
  await page.keyboard.press("Escape");
  await openTarget(sibling);
  await page.getByRole("tab",{name:/^Conversa/}).click();
  assert.equal(await question.inputValue(),"");
  console.log("Account switch clears private activity and questions and stops next rule OK");

  // Overlapping attempts for the same analysis, including a fully closed session.
  for(const phase of ["closed","same","edited","pending","preview"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"original edit");
    if(phase==="preview"){
      await failWith("preview");
      await button("Revisar seleção (1)").click();
      await page.waitForFunction(()=>typeof window.__releasePreview==="function");
      await escape();
      await page.evaluate(()=>window.__releasePreview());
      await page.waitForFunction(()=>window.__calls.discard_discussions===1);
    }else{
      await escape();
      await failWith("hold");
      await start.click();
      await page.waitForFunction(()=>typeof window.__releaseDraft==="function");
      await escape();
      await page.evaluate(()=>{window.__oldCheck=window.__releaseDraft;delete window.__releaseDraft;});
      if(phase==="closed"){
        await back();
        await main.and(page.locator(":focus")).waitFor();
      }else{
        if(phase!=="pending")await failWith(null);
        await start.click();
        if(phase==="pending")await page.waitForFunction(()=>typeof window.__releaseDraft==="function");
        else await checkDraft("original edit");
        if(phase==="edited")await draft.fill("new edit");
      }
      await page.evaluate(()=>window.__oldCheck("denied"));
      await failWith(null);
      if(phase==="pending"){
        await page.evaluate(()=>window.__releaseDraft());
        await dialog.waitFor({state:"detached"});
      }
      if(phase==="closed" || phase==="pending"){
        await page.locator(".incoming header button.btn").waitFor();
        await query();
        await reopen(main);
        await draft.waitFor();
        assert.notEqual(await draft.inputValue(),"original edit");
      }else{
        await selection.check();
        assert.equal(await draft.inputValue(),phase==="edited"?"new edit":"original edit");
      }
    }
    assert.equal(await calls("publish_discussions"),0);
    console.log("Overlapping checks OK",phase);
  }

  // A refusal can arrive after a poll has removed the editor from the tree.
  for(const phase of ["restore","prepare","queue-only"]){
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask";
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await query();
    await editDraft(main,"private edit");
    await failWith("hold");
    if(phase!=="prepare"){
      await escape();
      await start.click();
    }else await button("Revisar seleção (1)").click();
    await page.waitForFunction(()=>typeof window.__releaseDraft==="function");
    await failWith("origin");
    await tick();
    await dialog.waitFor({state:"detached"});
    const notice=page.getByText(/Há rascunhos ocultos/);
    await notice.waitFor();
    const recoverQueue=async()=>{
      await failWith(null);
      await tick();
      await main.waitFor();
    };
    if(phase==="queue-only")await recoverQueue();
    await page.evaluate(()=>window.__releaseDraft("denied"));
    await notice.waitFor({state:"detached"});
    if(phase!=="queue-only")await recoverQueue();
    await reopen(main);
    await draft.waitFor();
    assert.notEqual(await draft.inputValue(),"private edit");
    assert.equal(await calls("publish_discussions"),0);
    console.log("Late refusal after suspension OK",phase);
  }

  // A closed editor cannot invalidate a newer analysis in the same session.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await editDraft(main,"previous analysis");
  await escape();
  await failWith("hold");
  await start.click();
  await page.waitForFunction(()=>typeof window.__releaseDraft==="function");
  await escape();
  await failWith(null);
  await button("Analisar").click();
  await button("Simular análise").click();
  await button("Cancelar").waitFor();
  await button("Cancelar").waitFor({state:"detached"});
  await start.first().click();
  await draft.waitFor();
  assert.notEqual(await draft.inputValue(),"previous analysis");
  await draft.fill("new analysis");
  await page.evaluate(()=>window.__releaseDraft("denied"));
  await selection.check();
  assert.equal(await draft.inputValue(),"new analysis");
  assert.equal(await calls("publish_discussions"),0);
  console.log("Late refusal after a new analysis OK");

  // Manual actions must suspend the review even before a queue refresh.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=manual";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  if(!await page.locator(".sidebar[data-collapsed]").count())await page.keyboard.press("Control+Shift+l");
  await page.locator(".sidebar[data-collapsed]").waitFor();
  const leaveEditor=async target=>{
    await escape();
    await back();
    await target.and(page.locator(":focus")).waitFor();
  };
  const context=async()=>{await details();};
  const otherMr=row(4822);
  for(const [target,text] of [[sibling,"other project"],[otherMr,"other request"]]){
    await editDraft(target,text);
    await leaveEditor(target);
  }
  await main.press("Enter");
  await page.locator(".review-stack").waitFor();
  if(!personal){
    await context();
    await button("Vincular PI-6034").click();
    await button("Comparar com o card").waitFor();
  }
  await analyze();
  await button("Cancelar").waitFor({state:"detached"});
  await start.click();
  await draft.fill("private edit");
  await escape();
  for(const action of ["analysis","question","clear","previous",...personal?[]:["preview","review","project"]]){
    await failWith(action);
    if(action==="analysis"){
      await button("Analisar").click();
      await button("Simular análise").click();
    }else if(action==="question"){
      await page.getByRole("tab",{name:/^Conversa/}).click();
      await page.getByLabel("Pergunta sobre a revisão").fill("Conferir o limite?");
      await button("Simular pergunta").click();
    }else if(action==="clear" || action==="previous"){
      await context();
      const previous=action==="previous";
      await page.getByText(previous?"Limpar versões anteriores":"Limpar histórico desta versão").click();
      await button(previous?"Apagar versões anteriores":"Apagar histórico local").click();
    }else{
      await context();
      await button("Comparar com o card").click();
      if(action!=="preview")await button(action==="review"?"Só nesta versão":"Usar no projeto").click();
    }
    await page.locator(".review-session > [role=alert]").getByText(/Atualizar/).waitFor();
    assert.equal(await page.locator(".review-body").count(),0,action);
    await failWith(null);
    await button("Atualizar").click();
    await tab("Achados 2").click();
    await start.click();
    await checkDraft("private edit");
    await escape();
  }
  await back();
  await main.and(page.locator(":focus")).waitFor();
  for(const [target,text] of [[sibling,"other project"],[otherMr,"other request"]]){
    await reopen(target);
    await checkDraft(text);
    await leaveEditor(target);
  }
  assert.equal(await calls("publish_discussions"),0);
  if(personal)assert.equal(await calls("review_requirement"),0);
  console.log("Manual origin failures and isolated drafts OK");

  // Missing metadata is not a confirmed version change.
  await openTarget(main);
  await page.locator(".review-stack").waitFor();
  await failWith("prepare_investigation:investigation_metadata_unconfirmed");
  await details();
  await button("Investigar no projeto").click();
  await page.getByText(/Não foi possível confirmar os dados da versão/).waitFor();
  assert.equal(await page.locator(".investigation-dialog,.review-body,.publish-dialog").count(),0);
  await failWith(null);
  await button("Atualizar").click();
  await tab("Achados 2").click();
  await start.click();
  await checkDraft("private edit");
  await leaveEditor(main);

  // No explicit proof, no edit. A new check starts without a selection.
  await failWith("missing-proof");
  await reopen(main);
  await dialog.getByRole("alert").waitFor();
  await hidden();
  await failWith(null);
  await button("Conferir envios").click();
  await checkDraft("private edit");
  await leaveEditor(main);

  if(!personal){
    // O filtro da página atravessa a perda e a volta do acesso.
    const filter=page.locator(".list-page .board-search input");
    await filter.fill("!4821");
    await main.waitFor();
    const moves=await calls("mepro_transition");
    await failWith("origin");
    await query();
    await main.waitFor({state:"detached"});
    assert.equal(await filter.inputValue(),"!4821");
    await failWith(null);
    await query();
    await main.waitFor();
    assert.equal(await filter.inputValue(),"!4821");
    await reopen(main);
    await checkDraft("private edit");
    assert.equal(await calls("mepro_transition"),moves);
    assert.equal(await calls("pty_write"),0);
  }
  console.log("Explicit restoration proof and review filters OK");

  // A newer manual query takes precedence over an unfinished rule.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  await failWith("hold-rule");
  await tick();
  await page.waitForFunction(()=>typeof window.__releaseRule==="function");
  await failWith(null);
  await query();
  const manualCount=await calls("list_incoming_reviews");
  await page.evaluate(()=>window.__releaseRule());
  await editDraft(main,"current edit");
  assert.equal(await calls("list_incoming_reviews"),manualCount);
  assert.equal(await draft.inputValue(),"current edit");
  console.log("Manual query supersedes pending rule OK");

  // A delayed check cannot list requests after its rule has been switched off.
  url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue=ask";
  await page.goto(url.href);
  await page.locator(".nav-mrs").click();
  await query();
  const before=await calls("list_incoming_reviews");
  await failWith("hold-rule");
  await tick();
  await page.waitForFunction(()=>typeof window.__releaseRule==="function");
  await page.locator(".nav-automations").click();
  await page.locator("#entry-own-drafts").click();
  await page.locator("#auto-drafts").getByRole("button",{name:"Desligada",exact:true}).click();
  await page.locator("#auto-drafts .auto-confirm .btn-accent").click();
  await page.locator('#auto-drafts [aria-pressed="true"]').getByText("Desligada").waitFor({state:"attached"});
  await page.evaluate(()=>window.__releaseRule());
  await tick();
  assert.equal(await calls("list_incoming_reviews"),before);
  console.log("Rule replacement during check OK");

  for(const [mode,failure,editor] of [
    ["auto","origin","late"], ["manual","origin","closed"], ["ask","check","open"], ["ask","origin","closed"],
    ["auto","origin","confirm"], ["revision","origin","open"], ["revision","origin","closed"],
    ["manual","denied","closed"], ["manual","removed","closed"],
    ...(!personal?[["auto","origin","card"]]:[]),
  ]){
    const manual=mode==="manual", both=failure==="check", lost=["denied","removed"].includes(failure);
    url.search="?retomar&comentarios&sibling&investigate&automacoes&publish&draft-queue="+mode;
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    // Resuming author tasks can advance their own cards before the review opens.
    if(!personal)await page.waitForFunction(()=>window.__calls.mepro_transition===2);
    const moves=await calls("mepro_transition");
    if(manual || mode==="ask")await query();
    await main.waitFor();
    if(!await page.locator(".sidebar[data-collapsed]").count())await page.keyboard.press("Control+Shift+l");
    await page.locator(".sidebar[data-collapsed]").waitFor();
    if(both){
      await editDraft(sibling,"other project");
      await leaveEditor(sibling);
    }
    await editDraft(main,"private edit",editor==="card");
    if(editor==="closed")await escape();
    if(editor==="confirm"){
      await button("Revisar seleção (1)").click();
      await button("Simular envio de 1 discussão").waitFor();
    }
    if(manual){
      await back();
      await main.and(page.locator(":focus")).waitFor();
    }
    const lists=await calls("list_incoming_reviews");
    await failWith(failure);
    await (manual?query():tick());
    await dialog.waitFor({state:"detached"});
    await main.waitFor({state:"detached"});
    await page.locator(".incoming header button.btn").waitFor();
    assert.equal(await page.locator(".review-session").count(),0);
    assert.equal(await sibling.count(),both?0:1);
    assert.equal(await row(4822).count(),failure==="removed"?1:0);
    assert.equal(await calls("discard_discussions"),editor==="confirm"?1:0);
    if(mode==="ask")assert.equal(await calls("list_incoming_reviews"),lists+(both?0:1));
    if(!lost)await page.getByText(/Há rascunhos ocultos/).waitFor();
    assert.equal(await calls("restore"),0);
    await failWith(null);
    await (manual?query():tick());
    await main.waitFor();
    if(both){
      await reopen(sibling);
      await checkDraft("other project");
      await leaveEditor(sibling);
    }
    if(!lost)await failWith("hold");
    await reopen(main);
    if(lost){
      await draft.waitFor();
      assert.notEqual(await draft.inputValue(),"private edit");
      assert.equal(await calls("restore"),0);
    }else{
      await hidden();
      await page.waitForFunction(()=>typeof window.__releaseDraft==="function");
      if(editor==="late"){
        await escape();
        await page.evaluate(()=>window.__releaseDraft("denied"));
        await sibling.waitFor();
        assert.equal(await main.count(),0);
        await failWith(null);
        await query();
        await reopen(main);
        await draft.waitFor();
        assert.notEqual(await draft.inputValue(),"private edit");
      }else if(manual){
        await page.evaluate(()=>window.__releaseDraft("permission"));
        await dialog.getByRole("alert").waitFor();
        await draft.waitFor();
        assert.match(await draft.inputValue(),/Pedidos no limite/);
        assert.equal(await draft.getAttribute("readonly"),"");
        assert.equal(await button("Copiar").count(),2);
        assert.equal(await selection.count(),0);
        assert.doesNotMatch(await dialog.innerHTML(),/private edit/);
        await failWith(null);
        await button("Conferir envios").press("Enter");
      }else await page.evaluate(()=>window.__releaseDraft());
      if(editor!=="late")await checkDraft("private edit");
      if(manual){
        await failWith("permission");
        await selection.check();
        await button("Revisar seleção (1)").click();
        await dialog.getByRole("alert").waitFor();
        await hidden();
        await failWith(null);
        await button("Conferir envios").click();
        await checkDraft("private edit");
      }
    }
    if(editor==="card"){
      await escape();
      await back();
      await main.and(page.locator(":focus")).waitFor();
      await failWith("card-origin");
      await main.press("Enter");
      await page.locator(".review-session > [role=alert]").getByText(/Atualizar/).waitFor();
      assert.equal(await page.locator(".review-stack").count(),0);
      assert.equal(await start.count(),0);
      await failWith(null);
      await button("Atualizar").click();
      await tab("Achados 2").click();
      await start.click();
      await checkDraft("private edit");
    }
    assert.equal(await calls("analyze_review"),both?2:1);
    assert.equal(await calls("mepro_transition"),moves);
    for(const key of ["publish_discussions","prepare_investigation","pty_write","gitlab_reply"])
      assert.equal(await calls(key),0,key);
    if(personal)assert.deepEqual(await page.evaluate(()=>Object.keys(window.__calls).filter(k=>k.startsWith("mepro_"))),[]);
    console.log("Draft queue OK",mode,failure,editor);
  }
  assert.deepEqual(errors,[]);
  console.log("Read-only fallback OK");
} finally {
  await browser.close();
}
