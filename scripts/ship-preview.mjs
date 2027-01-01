// Local preview only. No Tauri, Git commands, provider calls or external browser.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { showShip, activity } from "./fixtures/ship.mjs";

const require = createRequire(import.meta.url);
let chromium;
try {chromium = require("playwright").chromium;} catch {chromium = require("playwright-core").chromium;}
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const me = !process.argv.includes("--personal");
const url = process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html";
const kind = me ? "MR" : "PR", sha = "a3f09d1", head = "a".repeat(40);
const commit = "git_commit_all", push = "git_push", open = "change_request_open";
const failures = [];
// ONLY="08-T1" runs the scenarios whose name matches. Useful to split the suite.
const only = new RegExp(process.env.ONLY ?? "");

async function scenario(name, config, run, width = 900) {
  if (!only.test(name)) return;
  const p = await browser.newPage({viewport:{width,height:width===900?600:900},reducedMotion:"reduce"});
  const errors = [];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const button = name => p.getByRole("button",{name,exact:true});
  const modal = p.locator(".ship-dialog[open]");
  const calls = () => p.evaluate(()=>window.shipping.calls);
  const set = values => p.evaluate(values=>Object.assign(window.shipping,values),values);
  const close = () => p.keyboard.press("Escape");
  const prepare = async () => {
    await button("Preparar commit").click();
    await modal.waitFor();
    await modal.locator('.ship-choices [aria-pressed=true]').waitFor();
    assert.equal(await modal.locator('.ship-choices [aria-pressed=true]').innerText(),"Só commit");
  };
  try {
    const id = await showShip(p,url,me,config);
    // The simulated activity schedules a re-read after 800 ms. These scenarios control each read.
    if (/^08-(T2|N)/.test(name)) await p.waitForTimeout(1000);
    await run({p,id,button,modal,calls,set,close,prepare,
      agent:status=>activity(p,id,status), release:()=>p.evaluate(()=>window.shipping.release()),
      menu:async()=>{await button("Mais opções de entrega").click(); await p.getByRole("menuitem").first().click();},
    });
    const effects = await calls();
    assert.deepEqual(await p.evaluate(me=>window.codeCalls.filter(c=>["pty_write","fs_write_file"].includes(c.cmd) ||
      (!me && c.cmd.startsWith("mepro_"))),me),[]);
    assert.deepEqual(errors,[]);
    console.log(name,"OK",JSON.stringify(effects.map(c=>[c.cmd,c.commit,c.target])));
  } catch(e) {
    failures.push(name);
    console.error(name,e,errors,await p.locator(".ship-footer,.ship-dialog").allInnerTexts().catch(()=>[]));
  } finally { await p.close(); }
}

try {
  await scenario("local selection and keyboard",{prefix:true},async({p,button,modal,prepare,close,calls})=>{
    await p.locator('.change-row input').first().uncheck();
    await prepare();
    assert.match(await modal.innerText(),/Fora do commit/);
    assert.doesNotMatch(await modal.innerText(),/other\/secret/);
    const text = modal.getByLabel("Mensagem do commit");
    await text.fill(" ");
    assert(await button("Commitar").isDisabled());
    await text.fill("Review local");
    await text.press("Enter");
    await text.press("Control+Enter");
    await button("Commit e push").click();
    await close();
    await prepare();
    assert.match(await text.inputValue(),/^Review local/);
    assert.deepEqual(await calls(),[]);
    await button("Commitar").dblclick();
    await button("Voltar às alterações").click();
    const args = await calls();
    assert.deepEqual(args.map(c=>c.cmd),[commit]);
    assert.deepEqual(args[0].paths,["scope/tests/Frs/FrsServiceTests.cs"]);
    assert.equal(args[0].expected.length,3);
    assert.equal(args[0].tree,"t1");
  });
  for (const mode of ["clean","moved","wrong","failed","held","last"]) {
    await scenario("clean "+mode,{clean:true,lookup:"none"},async({p,modal,button,calls,set,menu})=>{
      await set({holdHead:mode==="held",failRead:mode==="failed",wrongBranch:mode==="wrong"});
      await menu();
      const send = button("Abrir "+kind);
      if (mode==="held") {
        await p.waitForFunction(()=>!!window.shipping.headRelease);
        assert(await send.isDisabled());
      } else if (mode==="failed" || mode==="wrong") {
        await modal.getByText("Confira o destino de novo").waitFor();
      } else {
        await modal.getByText(head).waitFor();
        if (mode==="moved") await set({head:"b".repeat(40)});
        if (mode==="last") await set({hold:open});
        await send.click();
        if (mode==="moved") await modal.getByText("Confira o destino de novo").waitFor();
        else {
          if (mode==="last") {
            await p.waitForFunction(()=>!!window.shipping.release);
            await set({head:"b".repeat(40)});
            await p.evaluate(()=>window.shipping.release());
          }
          await button("Voltar às alterações").waitFor();
          assert.deepEqual((await calls()).map(c=>[c.cmd,c.commit]),[[open,head]]);
          return;
        }
      }
      assert.deepEqual(await calls(),[]);
    });
  }
  for (const lookup of ["own","none"]) await scenario("lookup changed project "+lookup,
    {lookup,repo:"frs",owner:"alpha",server:me?"gitlab.com":"github.com"},async({p,prepare,button,modal,calls,set})=>{
      await set({owner:"beta"});
      await button("Atualizar árvore e alterações").click();
      await prepare();
      await button("Commit e push").click();
      await modal.getByText(/beta\/frs/).first().waitFor();
      assert.doesNotMatch(await modal.innerText(),/atualiza o (MR !|PR #)|pedido existente/);
      assert.equal(await button("Abrir "+kind).count(),0);
      assert.match(await modal.innerText(),/não confirmado/);
      await button("Commitar e enviar").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>c.cmd),[commit,push]);
      assert.match((await calls())[1].destination,/beta\/frs/);
    });
  for (const lookup of ["error","hold","own",...(me?["other"]:[])]) {
    await scenario("lookup "+lookup,{lookup},async({prepare,button,modal,calls})=>{
      await prepare();
      assert.equal(await button("Abrir "+kind).count(),0);
      await button("Commit e push").click();
      const text = await modal.innerText();
      if (lookup==="own") assert.match(text,/atualiza o (MR !|PR #)/);
      else if (lookup==="other") assert.match(text,/pedido existente/);
      else assert.match(text,/não confirmado/);
      assert.deepEqual(await calls(),[]);
    });
  }
  for (const mode of ["same","clean","changed","failed","pending"]) await scenario("R4 refresh during commit "+mode,
    {hold:commit,lookup:"none",repo:"frs"},async({p,button,modal,prepare,calls,set,agent,release})=>{
    await prepare();
    await button("Commit e push").click();
    await button("Commitar e enviar").click();
    await p.waitForFunction(()=>!!window.shipping.release);
    const [first] = await calls();
    await set({holdInfo:true, failInfo:mode==="failed", owner:mode==="changed"?"beta":"alpha",
      done:mode==="clean"?first.expected:[]});
    await agent("finished");
    await p.waitForFunction(()=>!!window.shipping.infoRelease);
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
    const resume = () => p.evaluate(()=>{window.shipping.holdInfo=false; window.shipping.infoRelease();});
    if (mode!=="pending") {
      await resume();
      if (mode==="changed" || mode==="failed") await modal.getByText("Confira o destino de novo").waitFor();
      else await modal.getByText("git.example.test/alpha/frs",{exact:true}).waitFor();
    }
    await release();
    await p.locator(".ship-footer").getByText(/Push pendente|Entrega concluída/).waitFor();
    if (mode==="pending") await resume();
    if (mode==="same" || mode==="clean") {
      const sent = await calls();
      assert.deepEqual(sent.map(c=>c.cmd),[commit,push]);
      assert.deepEqual([sent[1].root,sent[1].commit,sent[1].destination],[first.root,sha,"git.example.test/alpha/frs-id"]);
      await modal.getByText("Branch enviada").waitFor();
    } else {
      await modal.getByText("Falta enviar a branch").waitFor();
      assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
    }
  });
  for (const mode of ["toggle","away","back","hidden","close","busy","request"]) {
    await scenario("interruption "+mode,{hold:commit,lookup:"none"},async({p,id,button,prepare,close,agent,release,calls})=>{
      await prepare();
      const create = mode==="request";
      await button(create?"Abrir "+kind:"Commit e push").click();
      const submit=button(create?"Commitar e abrir "+kind:"Commitar e enviar");
      if (mode==="busy") {
        await agent("working");
        assert(await submit.isDisabled());
        return assert.deepEqual(await calls(),[]);
      }
      await submit.click();
      await p.waitForFunction(()=>!!window.shipping.release);
      const select = async id => {
        await p.locator('.session-row[data-session="'+id+'"]').evaluate(el=>el.click());
        await p.locator('.workspace-frame[data-session-id="'+id+'"]').waitFor();
      };
      const tab = key => p.locator('.session-area [data-tab="'+key+'"]').evaluate(el=>el.click());
      if (mode==="toggle" || create) { await agent("working"); await agent("finished"); }
      if (mode==="away" || mode==="back") {
        await select(me?"r7":"v2");
        if (mode==="back") { await select(id); await tab("changes"); }
      }
      if (mode==="hidden") { await tab("summary"); await tab("changes"); }
      if (mode==="close") await close();
      await release();
      if (mode==="away") { await select(id); await tab("changes"); }
      await p.locator(".ship-footer").getByText("Push pendente").waitFor();
      assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
      if (!await button("Tentar enviar de novo").count()) await button("Ver pendência").click();
      await agent("working");
      assert(await button("Tentar enviar de novo").isDisabled());
      await agent("finished");
      await button("Tentar enviar de novo").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>[c.cmd,c.commit]),[[commit,undefined],[push,sha]]);
    },1440);
  }
  if (me) await scenario("R4 other MR address",{lookup:"none",otherAddress:true},async({button,modal,prepare,calls})=>{
    await prepare();
    await button("Abrir MR").click();
    await button("Commitar e abrir MR").click();
    await modal.getByText("Branch enviada").waitFor();
    assert.match(await modal.innerText(),/Confira o pedido no GitLab/);
    assert.doesNotMatch(await modal.innerText(),/MR aberto|Abrir no navegador|Tentar enviar|Abrir MR/);
    await button("Voltar às alterações").click();
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit,open]);
  });
  for (const mode of ["success","merged","lostOpen","lostCommit","fallback","exists",...(!me?["noToken"]:[])]) {
    await scenario("request "+mode,{lookup:mode==="merged"?"merged":"none",[mode]:true},async({p,button,modal,prepare,close,calls})=>{
      await prepare();
      await button(mode==="noToken"?"Continuar no GitHub":"Abrir "+kind).click();
      await modal.getByLabel("Título do "+kind).fill("Example");
      await modal.getByLabel("Branch de destino").selectOption("release/26.12");
      await modal.getByLabel("Descrição").fill("Example body");
      await modal.getByLabel("Abrir como rascunho").check();
      await modal.getByLabel("Título do "+kind).press("Enter");
      assert.deepEqual(await calls(),[]);
      await button(mode==="noToken"?"Commitar e continuar":"Commitar e abrir "+kind).click();
      if (mode.startsWith("lost")) {
        await modal.getByText("Resultado incerto").waitFor();
        await close();
        await button("Ver pendência").click();
        assert.equal(await button("Tentar enviar de novo").count(),0);
        assert.equal(await button("Commitar e abrir "+kind).count(),0);
        assert.equal(await modal.locator("code").getByText(sha).count(),mode==="lostOpen"?1:0);
      } else {
        await button("Voltar às alterações").waitFor();
        assert.equal((await p.evaluate(()=>window.opened)).length,["success","merged"].includes(mode)?1:0);
      }
      const effects = await calls();
      assert.deepEqual(effects.map(c=>c.cmd),mode==="lostCommit"?[commit]:[commit,open]);
      if(effects[1]) assert.deepEqual([effects[1].commit,effects[1].target,effects[1].draft],[sha,"release/26.12",true]);
    });
  }
  for (const mode of ["lostPush","failOpenPush"]) {
    await scenario(mode,{[mode]:true, lookup:"none"},async({prepare,button,modal,calls,set})=>{
      await prepare();
      const simple = mode==="lostPush";
      await button(simple?"Commit e push":"Abrir "+kind).click();
      await button(simple?"Commitar e enviar":"Commitar e abrir "+kind).click();
      if(simple){
        await modal.getByText("Resultado incerto").waitFor();
        assert.equal(await button("Tentar enviar de novo").count(),0);
        await modal.getByLabel("Já conferi o resultado").check();
      }
      await set({lostPush:false});
      await button("Tentar enviar de novo").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>[c.cmd,c.commit]),[[commit,undefined],[simple?push:open,sha],[push,sha]]);
    });
  }
  await scenario("request appears during commit",{hold:commit,lookup:"none",poll:true},async({p,prepare,button,modal,calls,release})=>{
    await prepare();
    await button("Abrir "+kind).click();
    await button("Commitar e abrir "+kind).click();
    await p.waitForFunction(()=>!!window.shipping.release);
    await p.evaluate(()=>{
      window.shipping.lookup="own";
      for (const tick of window.shipping.ticks) tick();
    });
    await modal.getByText("Confira o destino de novo").waitFor();
    await release();
    await modal.getByText("Falta enviar a branch").waitFor();
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
    await button("Tentar enviar de novo").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit,push]);
  });
  await scenario("pending snapshot after changing selection",{holdSnapshot:true},async({p,prepare,button,close,calls,set})=>{
    await prepare();
    await p.waitForFunction(()=>!!window.shipping.snapshotRelease);
    assert(await button("Commitar").isDisabled());
    await close();
    await set({holdSnapshot:false,tree:"t2"});
    await p.locator(".change-row input").nth(1).uncheck();
    await prepare();
    await p.evaluate(()=>window.shipping.snapshotRelease());
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t2"]);
  });
  await scenario("recheck bytes",{stale:true},async({button,modal,prepare,calls,set})=>{
    await prepare();
    await button("Commitar").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    assert.doesNotMatch(await modal.innerText(),/linha 73/);
    await set({stale:false});
    await button("Conferi a nova versão").click();
    assert.equal((await calls()).length,1);
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1","t2"]);
  });
  await scenario("reviewed bytes after refresh",{},async({button,modal,prepare,calls,set,close})=>{
    await prepare();
    await close();
    await set({tree:"t2"});
    await button("Atualizar árvore e alterações").click();
    await button("Conferir lista").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    assert.deepEqual(await calls(),[]);
  });
  await scenario("dirty editor",{},async({p,button,calls,menu,modal})=>{
    await p.locator('.diff-card button[aria-label^="Editar "]').first().click();
    const editor = p.locator(".code-editor .cm-content");
    await editor.press("Control+End");
    await editor.press("Z");
    await button("Ver edição").waitFor();
    await menu();
    await modal.getByText(/versão salva pode entrar/).waitFor();
    assert.deepEqual(await calls(),[]);
  },1440);
  for (const width of [900,1440]) await scenario("permission focus "+width,{},async({p,id,button,prepare,close,calls})=>{
    await prepare();
    for (const key of ["Tab","Shift+Tab","Control+p","Control+s","Control+k","Control+Shift+m"]) {
      await p.keyboard.press(key);
      assert(await p.locator(".ship-dialog :focus").count(),key);
    }
    await p.evaluate(id=>window.preview.permission(id,"bash"),id);
    await p.locator(".chat-perm:visible").first().waitFor();
    await p.waitForTimeout(600);
    await close();
    assert(await button("Preparar commit").evaluate(el=>el===document.activeElement));
    for (const key of ["Enter","Control+Enter","Escape"]) await p.keyboard.press(key);
    assert.deepEqual(await calls(),[]);
    assert.deepEqual(await p.evaluate(()=>window.codeCalls.filter(c=>c.cmd==="permission_respond")),[]);
    await p.locator(".chat-perm:visible").first().focus();
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>window.codeCalls.some(c=>c.cmd==="permission_respond"));
    assert.equal(await p.evaluate(()=>window.codeCalls.filter(c=>c.cmd==="permission_respond").length),1);
  },width);
  // 08-T1 · Closing during the commit must not leave the next key to a later permission.
  const decisions = p => p.evaluate(()=>window.codeCalls.filter(c=>c.cmd==="permission_respond").length);
  const permission = async (p,id) => {
    await p.evaluate(id=>window.preview.permission(id,"bash"),id);
    await p.locator(".chat-perm:visible").first().waitFor();
    await p.waitForTimeout(600);
  };
  const deliberate = async p => {
    assert.equal(await decisions(p),0);
    await p.locator(".chat-perm:visible").first().focus();
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>window.codeCalls.some(c=>c.cmd==="permission_respond"));
    assert.equal(await decisions(p),1);
  };
  for (const width of [900,1440]) for (const [way,key,early] of [
    ["Escape","Enter"],["Escape","Escape"],["Fechar","Enter"],["Fechar janela","Escape"],["Escape","Enter",true],
  ]) await scenario(`08-T1 close by ${way}, ${early?"early":"late"} ${key} ${width}`,{hold:commit},async({p,id,button,modal,prepare,release,calls})=>{
    await prepare();
    await button("Commitar").click();
    await p.waitForFunction(()=>!!window.shipping.release);
    await p.waitForTimeout(200);
    assert.equal(await modal.locator(":focus").count(),1,"focus stays in the dialog while it waits");
    if (way==="Escape") await p.keyboard.press(way); else await modal.getByRole("button",{name:way,exact:true}).click();
    await modal.waitFor({state:"hidden"});
    if (early) await permission(p,id);
    assert.equal(await p.locator(".code-modes:focus").count(),1,"focus returns to the panel");
    await release();
    await p.waitForTimeout(300);
    if (!early) await permission(p,id);
    await p.keyboard.press(key);
    await p.waitForTimeout(200);
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
    await deliberate(p);
  },width);
  await scenario("08-T1 return after the last file",{newBranch:true},async({p,id,button,modal,prepare})=>{
    await prepare();
    await button("Commitar").click();
    await button("Voltar às alterações").click();
    await modal.waitFor({state:"hidden"});
    await p.waitForTimeout(400);
    assert.equal(await p.locator(".session-side :focus").count(),1);
    await permission(p,id);
    await p.keyboard.press("Enter");
    await deliberate(p);
  });

  // 08-T2 · The new version is only accepted with the totals read after the refusal.
  const accept = "Conferi a nova versão";
  const freeStats = p => p.evaluate(()=>{
    window.shipping.holdStats = false;
    for (const done of window.shipping.statsRelease.splice(0)) done();
  });
  const heldStats = (p,n=1) => p.waitForFunction(n=>window.shipping.statsRelease?.length>=n,n);
  for (const mode of ["commit","push"]) await scenario("08-T2 totals pending "+mode,{stale:true},async({p,button,modal,prepare,calls,set})=>{
    await prepare();
    if (mode==="push") await button("Commit e push").click();
    await modal.getByText("+16").first().waitFor();
    await set({holdStats:true});
    await modal.locator("footer .btn-accent").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await heldStats(p);
    await p.waitForTimeout(250);
    assert(await button(accept).isDisabled(),"totals are still from the previous version");
    await set({stale:false});
    await freeStats(p);
    await modal.getByText("+17").first().waitFor();
    await button(accept).click();
    await modal.getByText("Mensagem do commit").waitFor();
    assert.match(await modal.innerText(),/\+17/);
    assert.equal((await calls()).length,1);
    if (mode==="push") await button("Commit e push").click();
    await modal.locator("footer .btn-accent").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>[c.cmd,c.tree]),[[commit,"t1"],[commit,"t2"],...(mode==="push"?[[push,undefined]]:[])]);
  });
  await scenario("08-T2 totals failed",{stale:true},async({button,modal,prepare,calls,set,close})=>{
    await prepare();
    await set({failStats:true});
    await button("Commitar").click();
    const again = modal.getByRole("button",{name:"Tentar novamente",exact:true});
    await again.waitFor();
    assert.equal(await button(accept).count(),0);
    assert.match(await modal.innerText(),/O conteúdo mudou/);
    await again.click();
    await again.waitFor();
    await close();
    await set({failStats:false,stale:false});
    await modal.waitFor({state:"hidden"});
    await button("Atualizar árvore e alterações").click();
    await button("Conferir lista").click();
    await modal.getByText("+17").first().waitFor();
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1","t2"]);
  });
  await scenario("08-T2 another change before accepting",{stale:true},async({p,button,modal,prepare,calls,set})=>{
    await prepare();
    await button("Commitar").click();
    await modal.getByText("+17").first().waitFor();
    await p.waitForFunction(()=>!document.querySelector(".ship-dialog footer .btn-accent").disabled);
    await set({stale:false,tree:"t3"});
    await button(accept).click();
    await modal.getByText("+18").first().waitFor();
    await modal.getByText("O conteúdo mudou").waitFor();
    assert.equal((await calls()).length,1);
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1","t3"]);
  });
  await scenario("08-T2 answer from before the refusal",{stale:true},async({p,button,modal,prepare,calls,set})=>{
    await prepare();
    await p.waitForFunction(()=>!document.querySelector(".ship-dialog footer .btn-accent").disabled);
    await set({holdStats:true});
    await button("Atualizar árvore e alterações").evaluate(el=>el.click());
    await heldStats(p);
    await button("Commitar").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await heldStats(p,2);
    await p.evaluate(()=>window.shipping.statsRelease.shift()());
    await p.waitForTimeout(300);
    assert(await button(accept).isDisabled());
    await set({stale:false});
    await freeStats(p);
    await modal.getByText("+17").first().waitFor();
    await button(accept).click();
    assert.equal((await calls()).length,1);
  });
  await scenario("08-T2 nothing selected after the refusal",{stale:true},async({p,button,modal,prepare,calls,close,set})=>{
    await prepare();
    await button("Commitar").click();
    await modal.getByText("+17").first().waitFor();
    await close();
    await set({stale:false});
    const boxes = p.locator(".change-row input");
    for (const i of [0,1]) await boxes.nth(i).uncheck();
    await button("Conferir lista").click();
    await modal.getByText("Nenhum arquivo marcado").waitFor();
    assert(await button(accept).isDisabled());
    await close();
    await boxes.nth(1).check();
    await button("Conferir lista").click();
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>[c.tree,c.paths?.length]),[["t1",undefined],["t2",1]]);
  });
  await scenario("08-T2 another task and back",{stale:true},async({p,id,button,modal,prepare,calls,set})=>{
    const select = async id => {
      await p.locator('.session-row[data-session="'+id+'"]').evaluate(el=>el.click());
      await p.locator('.workspace-frame[data-session-id="'+id+'"]').waitFor();
    };
    await prepare();
    await set({holdStats:true});
    await button("Commitar").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await heldStats(p);
    await select(me?"r7":"v2");
    await select(id);
    await p.locator('.session-area [data-tab="changes"]').evaluate(el=>el.click());
    await set({stale:false});
    await freeStats(p);
    await button("Conferir lista").click();
    await modal.getByText("+17").first().waitFor();
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1","t2"]);
  },1440);

  // 08-N2 · The form never offers a tree next to totals read before it.
  const ready = p => p.waitForFunction(()=>!document.querySelector(".ship-dialog footer .btn-accent").disabled);
  const tab = (p,id) => p.locator('.session-area [data-tab="'+id+'"]').first().click();
  for (const how of ["between","empty","unverified"]) await scenario("08-N2 displayed version "+how,
    {prefix:how==="between",unverified:how==="unverified"},async({p,agent,button,modal,calls,set})=>{
      const rows = p.locator(".change-row[data-source=local] button");
      const path = "tests/Frs/FrsServiceTests.cs";
      const replace = value => p.evaluate(({path,value})=>{
        window.files[path] = window.files[path].replace(/Assert\.(True|Null)\(result\)/,"Assert."+value+"(result)");
        window.shipping.tree = value==="True" ? "t1" : "t4";
      },{path,value});
      if (how==="between") await replace("Null");
      await rows.last().click();
      await p.locator(".diff-card .cm-content").filter({hasText:how==="between"?"Assert.Null(result)":"Assert.True(result)"}).first().waitFor();
      await rows.first().click();
      await p.locator('.diff-card[data-path$="Service.cs"] .cm-content').first().waitFor();
      if (how==="empty") {
        await set({done:["src/Frs/FrsService.cs",path]});
        await button("Atualizar árvore e alterações").click();
        await p.getByText("Tudo em dia",{exact:true}).first().waitFor();
        await set({done:[]});
        await replace("Null");
      } else if (how==="between") await replace("True");
      await agent("finished");
      await p.waitForTimeout(1250);
      if (await button("Preparar commit").isVisible()) {
        await button("Preparar commit").click();
        await modal.waitFor();
        await p.locator(".ship-dialog footer .btn-accent:enabled, .ship-dialog .ship-review").first().waitFor();
        if (await button("Commitar").isEnabled({timeout:500}).catch(()=>false)) await button("Commitar").click();
      } else await button("Conferir lista").click();
      assert.deepEqual(await calls(),[]);
      await modal.getByText("O conteúdo mudou").waitFor();
      await button(accept).click();
      await button("Commitar").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>[c.cmd,c.tree]),[[commit,how==="empty"?"t4":"t1"]]);
    },1440);
  for (const how of ["activity","reopen"]) await scenario("08-N2 local diff seen before "+how,
    {prefix:how==="reopen"},async({p,agent,button,modal,calls})=>{
      const rows = p.locator(".change-row[data-source=local] button");
      const path = "tests/Frs/FrsServiceTests.cs";
      await rows.last().click();
      await p.locator('.diff-card .cm-content').filter({hasText:"Assert.True(result)"}).first().waitFor();
      await rows.first().click();
      await p.locator('.diff-card[data-path$="Service.cs"] .cm-content').first().waitFor();
      if (how==="reopen") await tab(p,"summary");
      await p.evaluate(path=>{
        window.files[path] = window.files[path].replace("Assert.True(result)","Assert.Null(result)");
        window.shipping.tree = "t4"; // Same totals and selection as before.
      },path);
      if (how==="reopen") await tab(p,"changes");
      else await agent("finished");
      await button("Conferir lista").click();
      await modal.getByText("O conteúdo mudou").waitFor();
      assert.equal(await button("Commitar").count(),0);
      assert.deepEqual(await calls(),[]);
      await button(accept).click();
      await button("Commitar").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>[c.cmd,c.tree]),[[commit,"t4"]]);
    },1440);
  for (const how of ["toggle","hide"]) for (const mode of ["commit","push"])
    await scenario(`08-N2 outside edit, then ${how}, ${mode}`,{},async({p,button,modal,prepare,calls,set})=>{
      await set({tree:"t2"});
      if (how==="toggle") {
        const box = p.locator(".change-row input").first();
        await box.uncheck();
        await box.check();
      } else {
        await tab(p,"summary");
        await p.waitForTimeout(300);
        await tab(p,"changes");
      }
      await p.waitForTimeout(400);
      // The changed file was already read, so the person confirms it after touching the selection.
      if (how==="toggle") {
        await button("Conferir lista").click();
        await modal.getByText("O conteúdo mudou").waitFor();
        await button(accept).click();
      } else await prepare();
      if (mode==="push") await button("Commit e push").click();
      await ready(p);
      assert.match(await modal.innerText(),/\+17/);
      await modal.locator("footer .btn-accent").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual((await calls()).map(c=>[c.cmd,c.tree]),[[commit,"t2"],...(mode==="push"?[[push,undefined]]:[])]);
    },1440);
  // 08-R3-1 · Same totals, other content. Only the content of the file can tell.
  for (const when of ["before","between"]) await scenario("08-R3-1 same totals, selection changed, edit "+when,{},async({p,button,modal,calls,set})=>{
    const box = p.locator(".change-row input").last();
    if (when==="before") await set({tree:"t4"});
    await box.uncheck();
    await p.waitForTimeout(300);
    if (when==="between") await set({tree:"t4"});
    await box.check();
    await p.waitForTimeout(400);
    await button("Conferir lista").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    assert.deepEqual(await calls(),[]);
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t4"]);
  });
  await scenario("08-R3-1 edit in a file left out",{},async({p,button,prepare,calls,set})=>{
    await p.locator(".change-row input").last().uncheck();
    await p.waitForTimeout(300);
    await set({tree:"t4"});
    await p.locator(".change-row input").first().uncheck();
    await p.locator(".change-row input").first().check();
    await p.waitForTimeout(400);
    await prepare();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t4"]);
  });
  await scenario("08-R3-1 selection changed, same content",{},async({p,button,prepare,calls})=>{
    for (const box of await p.locator(".change-row input").all()) { await box.uncheck(); await box.check(); }
    await p.waitForTimeout(400);
    await prepare();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1"]);
  });
  // 183-2 · A file that was committed starts over. One left out keeps its reference.
  const tests = "tests/Frs/FrsServiceTests.cs";
  for (const mode of ["committed","left out"]) await scenario("183-2 file "+mode+" changes after a partial commit",{},async({p,button,modal,prepare,calls,set})=>{
    const boxes = p.locator(".change-row input"), committed = mode==="committed";
    await p.waitForTimeout(1000);
    await (committed ? boxes.first() : boxes.last()).uncheck();
    await p.waitForTimeout(300);
    await prepare();
    await button("Commitar").click();
    await button("Voltar às alterações").click();
    await modal.waitFor({state:"hidden"});
    await p.waitForTimeout(300);
    assert.equal((await calls()).length,1);
    if (!committed) {
      await set({tree:"t4"});
      await boxes.last().check();
      await p.waitForTimeout(400);
      await button("Conferir lista").click();
      return modal.getByText("O conteúdo mudou").waitFor();
    }
    // The same file changes again and the dialog opens before the first reading ends.
    await set({done:[],tree:"t4",holdSnapshot:true,snapshotRelease:undefined});
    await button("Atualizar árvore e alterações").click();
    await p.waitForFunction(()=>!!window.shipping.snapshotRelease);
    await button("Preparar commit").click();
    await set({holdSnapshot:false});
    await p.evaluate(()=>window.shipping.snapshotRelease());
    await p.waitForTimeout(500);
    assert.doesNotMatch(await modal.innerText(),/O conteúdo mudou/);
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>[c.tree,c.paths]),[["t1",[tests]],["t4",[tests]]]);
  });
  await scenario("183-3 selection changed before the first reading ends",{holdSnapshot:true},async({p,button,modal,calls,set})=>{
    const box = p.locator(".change-row input").last();
    await p.waitForTimeout(1000);
    await p.waitForFunction(()=>!!window.shipping.snapshotRelease);
    await set({holdSnapshot:false});
    await box.uncheck();
    await p.waitForTimeout(300);
    await p.evaluate(()=>window.shipping.snapshotRelease());
    await set({tree:"t4"});
    await box.check();
    await p.waitForTimeout(400);
    await button("Conferir lista").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    assert.deepEqual(await calls(),[]);
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t4"]);
  });
  await scenario("183-4 listed file no longer in the commit",{},async({p,button,modal,calls,set})=>{
    const box = p.locator(".change-row input").last();
    await p.waitForTimeout(1000);
    const toggle = async gone => {
      await box.uncheck();
      await p.waitForTimeout(300);
      await set({gone});
      await box.check();
      await p.waitForTimeout(400);
    };
    await toggle([tests]);
    await button("Conferir lista").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await button(accept).click();
    await button("Cancelar").click();
    // Once accepted, the same absence is not a change. The return of the content is.
    await toggle([tests]);
    await button("Preparar commit").waitFor();
    await toggle([]);
    await button("Conferir lista").waitFor();
    assert.deepEqual(await calls(),[]);
  });
  await scenario("08-N2 outside edit warns before the commit",{},async({button,modal,calls,set})=>{
    await set({tree:"t2"});
    await button("Preparar commit").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await modal.getByText("+17").first().waitFor();
    assert.deepEqual(await calls(),[]);
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t2"]);
  });
  await scenario("08-N2 opening waits for the totals",{},async({p,button,modal,prepare,close,calls,set})=>{
    await set({holdStats:true});
    await prepare();
    await heldStats(p);
    await p.waitForTimeout(300);
    assert(await button("Commitar").isDisabled());
    await close();
    await set({failStats:true,holdStats:false});
    await prepare();
    await modal.getByRole("button",{name:"Tentar novamente",exact:true}).waitFor();
    assert.equal(await button("Commitar").count(),0);
    await set({failStats:false});
    await modal.getByRole("button",{name:"Tentar novamente",exact:true}).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1"]);
  });
  // 08-N3 · A change between the totals and the tree is noticed.
  await scenario("08-N3 first opening",{failSnapshot:true},async({button,modal,calls,set})=>{
    await set({failSnapshot:false,nextTree:"t2"});
    await button("Preparar commit").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    await modal.getByText("+17").first().waitFor();
    await button(accept).click();
    assert.deepEqual(await calls(),[]);
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t2"]);
  });
  await scenario("08-N3 after a refusal",{stale:true},async({p,button,modal,prepare,calls,set})=>{
    await prepare();
    await ready(p);
    await set({nextTree:"t3"});
    await button("Commitar").click();
    await modal.getByText("O conteúdo mudou").waitFor();
    const again = modal.getByRole("button",{name:"Tentar novamente",exact:true});
    await again.waitFor();
    assert.equal(await button(accept).count(),0);
    await set({stale:false});
    await again.click();
    await modal.getByText("+18").first().waitFor();
    await button(accept).click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.tree),["t1","t3"]);
  });
  // 08-N1 · The footer menu may leave with the focus on it.
  const more = "Mais opções de entrega";
  for (const at of ["button","item"]) await scenario("08-N1 request disappears, focus on the "+at,{lookup:"own",poll:true},async({p,id,button,set})=>{
    await button(more).focus();
    if (at==="item") {
      await p.keyboard.press("Enter");
      await p.locator('[role="menuitem"]:focus').waitFor();
    }
    await set({lookup:"none"});
    await p.evaluate(()=>window.shipping.ticks.forEach(f=>f()));
    await button(more).waitFor({state:"detached"});
    await p.waitForTimeout(150);
    assert.equal(await p.locator(".ship-footer .btn-accent:focus").count(),1);
    await permission(p,id);
    await p.keyboard.press("Escape");
    await deliberate(p);
  },1440);
  await scenario("08-N1 first file of the agent",{lookup:"none",done:["src/Frs/FrsService.cs","tests/Frs/FrsServiceTests.cs"]},async({p,id,button,set,agent})=>{
    await button(more).focus();
    await agent("working");
    await set({done:[]});
    await agent("finished");
    await agent("working");
    await button(more).waitFor({state:"detached"});
    await p.waitForTimeout(150);
    assert.equal(await p.locator(".code-modes:focus").count(),1);
    await permission(p,id);
    await p.keyboard.press("Enter");
    await deliberate(p);
  },1440);
  await scenario("08-N1 focus elsewhere is kept",{lookup:"own",poll:true},async({p,button,set})=>{
    const box = p.getByLabel("Mensagem para o Claude").first();
    await box.focus();
    await set({lookup:"none"});
    await p.evaluate(()=>window.shipping.ticks.forEach(f=>f()));
    await button(more).waitFor({state:"detached"});
    await p.waitForTimeout(150);
    assert(await box.evaluate(el=>el===document.activeElement));
  },1440);

  // 08-T3 · Every send needs the same verified write destination.
  const reload = p => p.getByRole("button",{name:"Atualizar árvore e alterações",exact:true}).click();
  const retry = "Tentar enviar de novo", confirm = "Confirmo o envio desta revisão para este destino";
  const pushed = [[commit,undefined],[push,sha],[push,sha]];
  const effects = async calls => (await calls()).map(c=>[c.cmd,c.commit]);
  await scenario("08-T3 separate write destination",{lookup:"none",repo:"frs",owner:"beta",separate:true},
    async({button,modal,prepare,calls})=>{
    await prepare();
    await button("Commit e push").click();
    assert.match(await modal.innerText(),/mesmo projeto/);
    assert.equal(await button("Abrir "+kind).count(),0);
    await modal.getByText("git.example.test/beta/frs").waitFor();
    await button("Commitar e enviar").click();
    await button("Voltar às alterações").waitFor();
    assert.equal((await calls())[1].destination,"git.example.test/beta/frs-id");
  });
  for (const mode of ["push","request","clean"]) await scenario("08-T3 recheck before "+mode,
    {lookup:"none",repo:"frs",clean:mode==="clean"},async({p,button,modal,prepare,calls,set,agent,menu})=>{
    if (mode==="clean") await menu();
    else {
      await prepare();
      await button(mode==="request"?"Abrir "+kind:"Commit e push").click();
    }
    await modal.getByText("git.example.test/alpha/frs").waitFor();
    const submit = button(mode==="push"?"Commitar e enviar":mode==="request"?"Commitar e abrir "+kind:"Abrir "+kind);
    await set({owner:"beta",holdInfo:true});
    await agent("working");
    await agent("finished");
    await p.waitForFunction(()=>!!window.shipping.infoRelease);
    assert(await submit.isDisabled());
    await p.evaluate(()=>window.shipping.infoRelease());
    await modal.getByText("Confira o destino de novo").waitFor();
    assert.deepEqual(await effects(calls),[]);
  });
  for (const create of [false,true]) await scenario("08-T3 pending read "+(create?"request":"push"),
    {failPush:true,failOpenPush:true,lookup:"none",repo:"frs"},async({p,button,modal,prepare,calls,set,agent})=>{
    await prepare();
    await button(create?"Abrir "+kind:"Commit e push").click();
    await button(create?"Commitar e abrir "+kind:"Commitar e enviar").click();
    await modal.getByText("Falta enviar a branch").waitFor();
    await p.waitForFunction(()=>!document.querySelector(".ship-dialog footer .btn-accent").disabled);
    await set({owner:"beta",holdInfo:true});
    await agent("working");
    await agent("finished");
    await p.waitForFunction(()=>!!window.shipping.infoRelease);
    assert(await button(retry).isDisabled(),"the old destination must not authorize a retry during a refresh");
    await p.evaluate(()=>window.shipping.infoRelease());
    await modal.getByText(/Volte à pasta/).waitFor();
    assert(await button(retry).isDisabled(),"same repo name in a new namespace");
    assert.deepEqual(await effects(calls),[[commit,undefined],[create?open:push,sha]]);
    assert.equal((await calls())[1].destination,"git.example.test/alpha/frs-id");
  });
  for (const mode of ["failInfo","holdInfo","noDestination"]) await scenario("08-T3 destination learned later "+mode,
    {[mode]:true,lookup:"none",repo:"frs"},async({button,modal,prepare,calls,set})=>{
    await prepare();
    assert(await button("Commit e push").isDisabled());
    assert.equal(await button("Abrir "+kind).count(),0);
    assert.deepEqual(await effects(calls),[]);
    if (mode==="holdInfo") {
      await button("Commitar").click();
      await button("Voltar às alterações").waitFor();
      assert.deepEqual(await effects(calls),[[commit,undefined]]);
      return;
    }
    await set({failInfo:false,noDestination:false});
    await button("Atualizar destino").click();
    await button("Commit e push").click();
    await modal.getByText("git.example.test/alpha/frs").waitFor();
    await button("Commitar e enviar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual(await effects(calls),pushed.slice(0,2));
    assert.equal((await calls())[1].destination,"git.example.test/alpha/frs-id");
  });
  await scenario("08-T3 other destination after the first reading",{failPush:true,repo:"frs"},async({p,button,modal,prepare,close,calls,set})=>{
    await prepare();
    await button("Commit e push").click();
    await button("Commitar e enviar").click();
    await modal.getByText("Falta enviar a branch").waitFor();
    await close();
    const see = async server => {
      await set({failInfo:!server,server});
      await reload(p);
      await p.waitForTimeout(300);
      await button("Ver pendência").click();
    };
    await see(null);
    assert(await button(retry).isDisabled());
    await close();
    await see("other.example.test");
    await modal.getByText(/Volte à pasta/).waitFor();
    assert.equal(await modal.getByLabel(confirm).count(),0);
    assert(await button(retry).isDisabled());
    await close();
    await see("git.example.test");
    await set({failPush:false});
    await button(retry).click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual(await effects(calls),pushed);
    assert.deepEqual((await calls()).slice(1).map(c=>c.destination),["git.example.test/alpha/frs-id","git.example.test/alpha/frs-id"]);
  });
  await scenario("08-T3 known destination",{failPush:true,repo:"frs"},async({p,button,modal,prepare,close,calls,set})=>{
    await prepare();
    await button("Commit e push").click();
    await button("Commitar e enviar").click();
    await modal.getByText("Falta enviar a branch").waitFor();
    assert.equal(await modal.getByLabel(confirm).count(),0);
    await close();
    await set({repo:"other"});
    await reload(p);
    await p.waitForTimeout(300);
    await button("Ver pendência").click();
    assert(await button(retry).isDisabled());
    await close();
    await set({repo:"frs",failInfo:true});
    await reload(p);
    await p.waitForTimeout(300);
    await button("Ver pendência").click();
    assert(await button(retry).isDisabled());
    await set({failInfo:false,failPush:false});
    await button("Atualizar destino").click();
    await p.waitForFunction(()=>!document.querySelector(".ship-dialog footer .btn-accent").disabled);
    await button(retry).click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual(await effects(calls),pushed);
  });
  for (const mode of ["info","lookup"]) await scenario("08-T3 local commit while the destination loads "+mode,
    {holdInfo:mode==="info",lookup:mode==="lookup"?"hold":"none"},async({p,button,modal,prepare,calls})=>{
    await prepare();
    const text = modal.getByLabel("Mensagem do commit");
    await text.fill("Review local");
    const free = mode==="info"?"infoRelease":"lookupRelease";
    await p.waitForFunction(free=>!!window.shipping[free],free);
    await p.evaluate(free=>{window.shipping.holdInfo=false; window.shipping.lookup="none"; window.shipping[free]();},free);
    await button("Abrir "+kind).waitFor();
    assert.equal(await text.inputValue(),"Review local");
    await button("Abrir "+kind).click();
    assert.notEqual(await modal.getByLabel("Branch de destino").inputValue(),"");
    await button("Só commit").click();
    await button("Commitar").click();
    await button("Voltar às alterações").waitFor();
    assert.deepEqual((await calls()).map(c=>c.cmd),[commit]);
  });
  await scenario("08-T3 push form still stops on another destination",{repo:"frs"},async({p,agent,button,modal,prepare,calls,set})=>{
    await prepare();
    await button("Commit e push").click();
    await set({repo:"other"});
    await agent("working");
    await agent("finished");
    await modal.getByText("Confira o destino de novo").waitFor();
    assert.deepEqual(await calls(),[]);
  });
  assert.deepEqual(failures,[]);
} finally { await browser.close(); }
