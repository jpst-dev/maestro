// Local fixtures only. Set PREVIEW_URL to the running Vite preview and pass --personal for Maestro.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost","127.0.0.1"].includes(url.hostname) && url.pathname==="/dev/preview.html");
const me = !process.argv.includes("--personal");
const browser = await require("playwright-core").chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const button=name=>page.getByRole("button",{name,exact:true});
  const tab = name => page.getByRole("tab", { name, exact: true });
  // Em janelas estreitas os Detalhes começam recolhidos e abrem por cima do diff.
  const details = async () => { if (await button("Detalhes").getAttribute("aria-pressed") === "false") await button("Detalhes").click(); };
  const enter=name=>button(name).and(page.locator(":enabled")).press("Enter");
  const investigate=async()=>{await details();await enter("Investigar no projeto");};
  const escape=()=>page.keyboard.press("Escape");
  // Por cima do diff, os Detalhes fecham antes da revisão.
  const leave=async()=>{
    if(await page.locator(".review-session").count() && page.viewportSize().width<1200 && await page.locator(".review-side").count())await escape();
    await escape();
  };
  const calls=name=>page.evaluate(k=>window.__calls[k]??0,name);
  const dialog=page.locator(".investigation-dialog");
  const row=project=>page.locator(".incoming .mr-open").filter({hasText:project});
  let baseline;
  const protectedCalls=()=>page.evaluate(()=>Object.fromEntries(Object.entries(window.__calls)
    .filter(([key])=>/^(pty_spawn|pty_write|git_commit_all|git_push|gitlab_reply|mr_reply|worktree_create|worktree_remove|mepro_transition|mepro_bug_task|ask_review|analyze_review|prepare_discussions|publish_discussions|run_recipe|send_feedback)$/.test(key))));
  async function open(mode="", urgent=false){
    url.search="?retomar&comentarios&investigate="+mode;
    await page.goto(url.href);
    if (urgent) {
      await page.locator('.sidebar [data-session="r1"]').click();
      await page.waitForFunction(() => window.__spawns?.some(s => s.id === "r1"));
      await page.locator('.sidebar [data-session="r0"]').click();
    }
    await page.locator(".nav-mrs").click();
    await enter("Consultar pedidos");
    const picker=page.getByRole("dialog",{name:"Projetos para revisar"});
    await picker.getByLabel(/meweb/).check();
    await picker.getByLabel(/service-sheet-api/).check();
    await picker.getByText("Consultar pedidos").press("Enter");
    await row("meweb").waitFor();
    // The mock resumes a separate author task before the review.
    baseline=await protectedCalls();
    assert.equal(await page.locator(".incoming .mr-open").filter({hasText:"!4821"}).count(),2);
    if(!mode && page.viewportSize().width===900){
      if(!await page.locator(".sidebar[data-collapsed]").count())await page.keyboard.press("Control+Shift+l");
      await page.locator(".sidebar[data-collapsed]").waitFor();
      if(me){
        await row("meweb").press("Enter");
        await page.locator(".review-stack").waitFor();
        await details();
        await button("Vincular PI-6034").click();
        await button("Corrigir vínculo").waitFor();
        await page.locator(".review-top button").first().click();
        // O filtro da página acha o pedido pelo card vinculado.
        await page.locator(".list-page .board-search input").fill("PI-6034");
        await row("meweb").waitFor();
        assert.equal(await row("service-sheet-api").count(),0);
      }
    }
    await row("meweb").press("Enter");
    await page.locator(".review-stack").waitFor();
    assert.equal(await calls("prepare_investigation"),0);
    assert.equal(await calls("start_investigation"),0);
    assert.deepEqual(await protectedCalls(),baseline);
    await investigate();
  }
  await page.setViewportSize({width:900,height:600});
  const heldRead=async mode=>{
    await open(mode);
    await enter("Abrir em leitura");
    await enter("Ler arquivo");
    await dialog.getByRole("status").waitFor();
    assert.equal(await calls("read_investigation"),1);
    await escape();
    await dialog.waitFor({state:"detached"});
  };
  const releaseRead=async()=>{
    const logs=await calls("log_write");
    await page.evaluate(()=>window.dispatchEvent(new Event("preview-release-read")));
    await page.waitForFunction(n=>window.__calls.log_write>n,logs);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
  };
  const focused=locator=>locator.evaluate(el=>el===document.activeElement);
  for(const [mode,target] of [
    ["held-change","trigger"],["held-change","tab"],["held-change","analyze"],
    ["held-metadata","history"],["held-metadata","analyze"],["held-unconfirmed","analyze"],["held-unconfirmed","cancel"],
  ]){
    await heldRead(mode);
    const tab=page.locator(".review-tabs button").first();
    if(target==="history"){
      await details();
      await page.getByText("Limpar versões anteriores").click();
      await enter("Apagar versões anteriores");
      await page.getByText("Histórico das versões anteriores apagado.").waitFor();
    }
    if(target==="tab")await tab.focus();
    if(target==="analyze"){
      await button("Analisar").focus();
      assert(await focused(button("Analisar")));
    }
    if(target==="cancel"){
      await enter("Analisar");
      await enter("Simular análise");
      assert(await focused(button("Cancelar")));
    }
    await releaseRead();
    await page.getByText(mode==="held-change"?/A versão ou o perfil mudou/:/Confira o diff novamente/).waitFor();
    if(target==="cancel")await button("Cancelar").waitFor({state:"detached"});
    assert(await focused(target==="tab"?tab:page.locator(".review-top button").first()),mode+" / "+target);
    await leave();
    await page.locator(".review-session").waitFor({state:"detached"});
    await row("meweb").waitFor();
  }
  for(const mode of ["late-start","late-read"]){
    await open(mode);
    if(mode==="late-read")await enter("Abrir em leitura");
    await page.evaluate(()=>window.__slow=800);
    await enter(mode==="late-start"?"Abrir em leitura":"Ler arquivo");
    await dialog.getByRole("status").waitFor();
    await escape();
    await dialog.waitFor({state:"detached"});
    await page.getByText(/Não foi possível confirmar o acesso ao projeto/).first().waitFor();
    assert.equal(await row("meweb").count(),0);
    assert.equal(await row("service-sheet-api").count(),1);
  }
  for(const mode of ["blocked","residue","read-lock"]){
    url.search="?retomar&investigate="+mode+"&disconnected";
    await page.goto(url.href);
    await button("Tarefas").click();
    await enter("Ambientes locais");
    if(mode!=="blocked"){
      const label=mode==="residue"?/\.creating/:/em uso/;
      await dialog.getByText(label).waitFor();
      assert.equal(await button("Conferir limpeza").count(),0);
      await enter("Verificar novamente");
      await dialog.getByText(label).waitFor();
      assert.equal(await calls("request_cleanup"),0);
      continue;
    }
    await enter("Conferir limpeza");
    await enter("Confirmar remoção");
    await dialog.getByRole("alert").waitFor();
    assert.match(await dialog.innerText(),/em uso/);
    assert.match(await dialog.innerText(),/review-worktrees/);
    assert.doesNotMatch(await dialog.innerText(),/Commit aaaaaaaa|\/view/);
    assert.equal(await dialog.locator(".mono").count(),1);
    await dialog.getByText(/Limpeza interrompida/).waitFor();
    await enter("Conferir limpeza");
    await dialog.getByText(/Retomar limpeza/).waitFor();
    assert.equal(await calls("confirm_cleanup"),1);
    assert.equal(await calls("request_cleanup"),2);
    await enter("Confirmar remoção");
    await dialog.getByText("Ambiente removido").waitFor();
    await escape();
    await page.getByRole("button",{name:/^Todas/}).and(page.locator(":focus")).waitFor();
    assert.equal(await button("Ambientes locais").count(),0);
  }
  await open("blocked-reader");
  await enter("Abrir em leitura");
  await enter("Limpar ambiente");
  await enter("Confirmar remoção");
  await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.innerText(),/Tarefas → Ambientes locais/);
  assert.match(await dialog.innerText(),/\.removing/);
  assert.doesNotMatch(await dialog.innerText(),/\/view/);
  assert.equal(await calls("confirm_cleanup"),1);
  for(const mode of ["removed","busy"]){
    await open(mode);
    await enter(mode==="removed"?"Retomar em leitura":"Abrir em leitura");
    await enter("Conferir novamente");
    await button("Abrir em leitura").waitFor();
    assert.equal(await calls("start_investigation"),1);
    assert.equal(await calls("prepare_investigation"),2);
  }
  await open("missing");
  await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.innerText(),/Projetos\/meweb/);
  assert.equal(await calls("start_investigation"),0);
  await open("expired");
  await enter("Abrir em leitura");
  await enter("Conferir novamente");
  await button("Retomar em leitura").waitFor();
  assert.equal(await calls("start_investigation"),1);
  assert.equal(await calls("prepare_investigation"),2);
  for(const [mode,next] of [["source"],["unconfirmed"],["denied"],["held-denial","service-sheet-api"],["held-denial","meweb"]]){
    url.search="?retomar&sibling&publish&comentarios&investigate="+mode;
    await page.goto(url.href);
    await page.locator(".nav-mrs").click();
    await enter("Consultar pedidos");
    const picker=page.getByRole("dialog",{name:"Projetos para revisar"});
    await picker.getByLabel(/meweb/).check();
    await picker.getByLabel(/service-sheet-api/).check();
    await picker.getByText("Consultar pedidos").press("Enter");
    await row("!4822").waitFor();
    await row("!4821").filter({hasText:"meweb"}).press("Enter");
    await page.locator(".review-stack").waitFor();
    await enter("Analisar");
    await enter("Simular análise");
    await button("Cancelar").waitFor();
    await button("Cancelar").waitFor({state:"hidden"});
    const pub=page.locator(".publish-dialog");
    const edit=pub.getByLabel("Comentário 1");
    const openDraft=async()=>{
      await enter("Preparar discussões");
      await pub.getByLabel("Selecionar achado 1").check();
      await edit.waitFor();
    };
    await openDraft();
    await edit.fill("Synthetic draft");
    await escape();
    await pub.waitFor({state:"detached"});
    await investigate();
    await enter("Abrir em leitura");
    await enter("Ler arquivo");
    if(next){
      await dialog.getByRole("status").waitFor();
      assert.equal(await calls("read_investigation"),1);
      await escape();
      await dialog.waitFor({state:"detached"});
      await leave();
      await page.locator(".review-session").waitFor({state:"detached"});
      const target=project=>row("!4821").filter({hasText:project});
      await target(next).press("Enter");
      await page.locator(".review-top .task-header-project").filter({hasText:next}).waitFor();
      await page.locator(".review-stack").waitFor();
      await releaseRead();
      assert.deepEqual(await page.locator(".review-top .task-header-project").allTextContents(),[next]);
      await leave();
      await row("!4822").waitFor();
      assert.equal(await row("!4821").count(),2);
      await target("meweb").press("Enter");
      await page.locator(".review-stack").waitFor();
    } else if(mode==="source"){
      await dialog.locator("pre").waitFor();
      await enter("Ler arquivo");
      await dialog.getByRole("alert").waitFor();
      assert.equal(await dialog.locator("pre,select,details").count(),0);
      assert(await calls("discard_investigation")>0);
      await button("Conferir novamente").waitFor();
      await enter("Voltar à revisão");
      await page.locator(".review-tabs button").filter({hasText:/^Alterações/}).click();
      await page.locator(".review-stack").waitFor();
    } else if(mode==="unconfirmed"){
      await dialog.waitFor({state:"detached"});
      await page.getByText(/Confira o diff novamente/).waitFor();
      assert.equal(await page.locator(".review-stack").count(),0);
      assert.equal(await button("Preparar discussões").count(),0);
      assert.equal(await calls("read_review_diff"),1);
      await page.locator(".review-note").getByRole("button",{name:"Atualizar"}).click();
      await page.getByText(/Limite de consultas ao GitLab/).waitFor();
      assert.equal(await page.locator(".review-tabs,.review-body").count(),0);
      assert.equal(await calls("read_review_diff"),2);
      await page.locator(".review-note").getByRole("button",{name:"Atualizar"}).click();
      await page.getByText(/Confira o diff novamente/).waitFor();
      await leave();
      await row("!4821").filter({hasText:"meweb"}).press("Enter");
      await page.getByText(/Confira o diff novamente/).waitFor();
      assert.equal(await page.locator(".review-tabs,.review-body").count(),0);
      assert.equal(await calls("read_review_diff"),4);
      await page.locator(".review-note").getByRole("button",{name:"Atualizar"}).click();
      await page.locator(".review-stack").waitFor();
      assert.equal(await calls("read_review_diff"),5);
      assert.equal(await calls("start_investigation"),1);
    } else {
      await page.getByText(/Não foi possível confirmar o acesso ao projeto/).first().waitFor();
      assert.equal(await row("meweb").count(),0);
      assert.equal(await row("service-sheet-api").count(),1);
      await button("Tentar novamente").click();
      await row("!4821").filter({hasText:"meweb"}).press("Enter");
      await page.locator(".review-stack").waitFor();
    }
    await page.locator(".review-tabs button").filter({hasText:/^Achados/}).click();
    await openDraft();
    assert.equal((await edit.inputValue())==="Synthetic draft",mode!=="denied");
    assert.equal(await calls("publish_discussions"),0);
    await escape();
    await pub.waitFor({state:"detached"});
    await leave();
    await row("!4822").waitFor();
  }
  console.log("Cleanup recovery, residue, focus, expired preview and draft scope OK");
  for(const state of ["disconnected","account-error"]){
    url.search="?retomar&comentarios&investigate=offline&"+state;
    await page.goto(url.href);
    await button("Tarefas").click();
    await enter("Ambientes locais");
    await dialog.getByText(/aaaaaaaa/).first().waitFor();
    assert.equal(await dialog.getByText("Conferir limpeza").count(),2);
    await dialog.getByText("Conferir limpeza").first().press("Enter");
    await enter("Cancelar");
    assert.equal(await calls("confirm_cleanup"),0);
    await dialog.getByText("Conferir limpeza").first().press("Enter");
    await enter("Confirmar remoção");
    await dialog.getByText("Ambiente removido").waitFor();
    assert.equal(await calls("prepare_investigation"),0);
    assert.equal(await calls("read_investigation"),0);
    if(!me)assert.deepEqual(await page.evaluate(()=>Object.keys(window.__calls).filter(k=>k.startsWith("mepro_"))),[]);
  }
  for(const mode of ["limited","temporary"]){
    await open(mode);
    await enter("Abrir em leitura");
    await enter("Ler arquivo");
    await dialog.locator("pre").waitFor();
    assert(await dialog.locator("pre").evaluate(el=>el===document.activeElement));
    await enter("Ler arquivo");
    await dialog.getByRole("alert").waitFor();
    assert(await dialog.getByRole("alert").evaluate(el=>el===document.activeElement));
    assert.equal(await dialog.locator("pre,select,details").count(),0);
    assert.equal(await calls("discard_investigation"),0);
    assert.equal(await calls("read_investigation"),2);
    await button("Tentar leitura novamente").click();
    await dialog.locator("pre").waitFor();
    assert.equal(await calls("prepare_investigation"),1);
    assert.equal(await calls("start_investigation"),1);
  }
  await open("retry-start");
  await enter("Abrir em leitura");
  await enter("Conferir novamente");
  await button("Abrir em leitura").waitFor();
  assert.equal(await calls("start_investigation"),1);
  assert.equal(await calls("prepare_investigation"),2);
  for(const width of [900,1380]){
    await page.setViewportSize({width,height:width===900?600:830});
    // Start each width on the author session, even after the previous urgent switch.
    await page.evaluate(() => localStorage.setItem("selectedSession", "r0"));
    await open("", true);
    await button("Abrir em leitura").waitFor();
    assert.match(await dialog.innerText(),/group\/meweb/);
    assert.equal(await calls("start_investigation"),0);
    assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().bottom<=innerHeight));
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await escape();
    await dialog.waitFor({state:"detached"});
    assert(await button("Investigar no projeto").evaluate(el=>el===document.activeElement));
    await investigate();
    await enter("Abrir em leitura");
    await page.getByLabel("Filtrar arquivos").fill("Order");
    await enter("Ler arquivo");
    await dialog.getByText(/record Order/).waitFor();
    await dialog.getByText(/Windows-1252/).waitFor();
    await dialog.getByText(/Itens omitidos/).waitFor();
    await enter("Limpar ambiente");
    await button("Confirmar remoção").waitFor();
    await escape();
    await dialog.getByText(/record Order/).waitFor();
    assert.equal(await calls("confirm_cleanup"),0);
    await escape();
    await dialog.waitFor({state:"detached"});
    await leave();
    if(me && width===900)await page.locator(".list-page .board-search input").fill("");
    await page.locator(".review-stack").waitFor({state:"hidden"});
    await row("service-sheet-api").press("Enter");
    await page.locator(".review-stack").waitFor();
    await investigate();
    await button("Abrir em leitura").waitFor();
    assert.match(await dialog.innerText(),/group\/service-sheet-api/);
    await escape();
    await dialog.waitFor({state:"detached"});
    await leave();
    await page.locator(".review-stack").waitFor({state:"hidden"});
    await row("meweb").press("Enter");
    await page.locator(".review-stack").waitFor();
    await investigate();
    await dialog.getByText(/group\/meweb/).waitFor();
    await enter("Retomar em leitura");
    await enter("Limpar ambiente");
    await enter("Confirmar remoção");
    await dialog.getByText("Ambiente removido").waitFor();
    await dialog.getByRole("button",{name:"Fechar",exact:true}).press("Enter");
    assert.equal(await calls("confirm_cleanup"),1);
    assert.deepEqual(await protectedCalls(),baseline);
    if(!me)assert.deepEqual(await page.evaluate(()=>Object.keys(window.__calls).filter(k=>k.startsWith("mepro_"))),[]);
    await page.evaluate(()=>window.preview.permission("r1","bash"));
    await page.keyboard.press("Control+Shift+e");
    await page.locator(".inbox-item").filter({hasText:"Autorizar comando"}).click();
    await page.locator(".inbox-focus").getByRole("button",{name:"Abrir sessão"}).click();
    await page.locator(".session-area").waitFor();
    assert.equal(await calls("permission_respond"),0);
    console.log(width,"reader, keyboard, same IID, cleanup and urgent session OK");
  }
  await open();
  await escape();
  await dialog.waitFor({state:"detached"});
  await enter("Analisar");
  await enter("Simular análise");
  await button("Preparar discussões").waitFor();
  await investigate();
  const first=dialog.getByRole("checkbox").first();
  await first.waitFor();
  assert(!await first.isChecked());
  await dialog.getByText(/Somente diff ·/).waitFor();
  await first.check();
  await enter("Abrir em leitura");
  await dialog.locator("details").waitFor();
  assert.equal(await dialog.getByText("Preparar discussões").count(),0);
  await escape();
  await dialog.waitFor({state:"detached"});
  await leave();
  await button("Tarefas").click();
  await enter("Ambientes locais");
  await enter("Conferir limpeza");
  await enter("Cancelar");
  await enter("Conferir limpeza");
  await enter("Confirmar remoção");
  await dialog.getByText("Ambiente removido").waitFor();
  assert.equal(await calls("confirm_cleanup"),1);
  assert.equal(await calls("publish_discussions"),0);
  if(me){
    await open();
    await escape();
    await dialog.waitFor({state:"detached"});
    const analyze=async()=>{
      await enter("Analisar");
      await enter("Simular análise");
      await button("Cancelar").waitFor();
      await button("Cancelar").waitFor({state:"hidden"});
    };
    await analyze();
    await details();
    await button("Vincular PI-6034").click();
    await button("Comparar com o card").click();
    await button("Usar no projeto").click();
    await button("Revogar no projeto").waitFor();
    await analyze();
    await investigate();
    await dialog.getByText(/Somente diff .*análise anterior/).waitFor();
    assert(!/PI-6034/.test(await dialog.innerText()));
  }
  await open("unsafe");
  await dialog.getByText(/garantir o isolamento/).waitFor();
  assert.equal(await calls("start_investigation"),0);
  await escape();
  await page.locator(".review-stack").waitFor();
  await open("dirty");
  await enter("Abrir em leitura");
  await enter("Limpar ambiente");
  await dialog.getByText(/Limpeza bloqueada/).waitFor();
  assert.equal(await calls("confirm_cleanup"),0);
  await dialog.getByText(/review-worktrees/).waitFor();
  await open("changed");
  await enter("Abrir em leitura");
  await page.getByText(/A versão ou o perfil mudou/).waitFor();
  await page.locator(".review-top button:focus").waitFor();
  await leave();
  await row("meweb").waitFor();
  await open("denied");
  await enter("Abrir em leitura");
  await enter("Ler arquivo");
  await row("service-sheet-api").waitFor();
  assert.equal(await row("meweb").count(),0);
  assert.deepEqual(errors,[]);
  console.log("Unsupported permissions, dirty folder, SHA change and access loss OK");
} finally { await browser.close(); }
