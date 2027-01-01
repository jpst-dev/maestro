// Local IPC only. Run with PREVIEW_URL pointing at /dev/preview.html and --personal for Maestro.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { showChanges } from "./fixtures/changes.mjs";
const require = createRequire(import.meta.url);
let chromium;
try { chromium = require("playwright").chromium; } catch { chromium = require("playwright-core").chromium; }
const me = !process.argv.includes("--personal");
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost","127.0.0.1"].includes(url.hostname) && url.protocol === "http:" && url.pathname === "/dev/preview.html");
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const errors = [];
const service = "src/Frs/FrsService.cs";
const session = me ? "r6" : "v1";

async function scenario(name, run, scene="local", width=900, codex=false) {
  const page = await browser.newPage({viewport:{width,height:width===900?600:900},reducedMotion:"reduce"});
  page.setDefaultTimeout(7000);
  page.on("pageerror",e => errors.push(e.message));
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === url.origin) return route.continue();
    errors.push("External request");
    return route.abort();
  });
  try {
    await showChanges(page,url.href,scene,me,"grafite",width===900,codex);
    const button = name => page.getByRole("button",{name,exact:true});
    const tab = id => page.locator('.session-area [data-tab="'+id+'"]');
    const calls = cmd => page.evaluate(cmd => window.codeCalls.filter(c=>c.cmd===cmd),cmd);
    await run(page,button,tab,calls);
    if (!me) assert.deepEqual(await page.evaluate(()=>window.codeCalls.filter(c => c.cmd.startsWith("mepro_"))),[]);
    console.log(name, "OK");
  } catch(e) { errors.push(name); console.error(name,e); }
  finally { await page.close(); }
}
// Só o Codex, da edição pessoal, recebe os comentários direto. O Claude recebe pelo rascunho do Chat.
const direct = (name, run, scene="local", width=900) => me ? undefined : scenario(name+" (Codex)",run,scene,width,true);
try {
  const settle = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const refresh = async (p,button) => {
    await button("Atualizar árvore e alterações").click();
    await settle(p);
  };
  const draft = ".cm-review-draft .cm-review-input";
  const original = "Também cobrimos a filial que tem níveis próprios?";
  for (const other of [false,true]) await scenario("07-T1 blank edit, other file="+other,async(p,button,tab,calls)=>{
    await button("Guardar comentário").click();
    await p.locator(".cm-review-link").first().click();
    await p.locator(draft).fill(other ? "   " : "");
    const rows=p.locator(".change-row[data-source=local] button");
    if (other) await rows.last().click();
    await p.locator(".diff-card .cm-review-gutter .cm-gutterElement:visible").nth(4).click();
    await p.locator(".cm-review-draft").filter({hasNotText:"linha 142"}).getByText("Cancelar").click();
    if (other) await rows.first().click();
    await settle(p);
    assert.deepEqual(await p.locator(".review-quote span").allTextContents(),[original]);
    await p.locator(".change-notes-bar > button").click();
    await button("Remover comentário").click();
    assert.equal(await p.locator(".review-quote,.cm-review").count(),0);
    assert.deepEqual(await calls("pty_write"),[]);
  },"note");

  for(const mode of ["changed","short","edit","empty","new-short","short-click","short-key","short-center","short-mini"]) await scenario("07-T2 "+mode,async(p,button,tab,calls)=>{
    const field=p.locator(draft);
    const edit=mode==="edit"||mode.startsWith("short");
    const empty=mode==="empty";
    if(empty){
      await field.press("Escape");
      await p.evaluate(path=>window.files[path]=window.files[path].replace("    var required = levels.ToList();",""),service);
      await refresh(p,button);
      await p.locator(".diff-card .cm-review-gutter .cm-gutterElement:visible").nth(6).click();
    }
    if(edit){
      await button("Guardar comentário").click();
      await p.locator(".cm-review-link").first().click();
    }
    await field.fill("Rascunho preservado");
    await p.evaluate(({path,mode})=>{
      const lines=window.files[path].split("\n");
      if(mode.includes("short"))lines.splice(140);
      else lines[141]="    var required = policies.ToHashSet();";
      window.files[path]=lines.join("\n");
    },{path:service,mode});
    await refresh(p,button);
    await settle(p);
    assert.equal(await field.count(),0,"draft is not attached to a different line");
    assert(await button("Comentar linha").isVisible());
    if(mode==="short-center"||mode==="short-mini"){
      await button("Voltar ao lado da sessão").click();
      if(mode==="short-center")await button("Abrir no centro").click();
      const place=mode.slice(6);
      await p.locator('.diff-card[data-place="'+place+'"] .cm-content').waitFor();
    }
    const recover=button("Recuperar rascunho");
    assert(await recover.isVisible(),"keyboard recovery");
    await recover.press("Enter");
    const dialog=p.locator("dialog[open]");
    const restored=dialog.locator("textarea");
    await dialog.getByText(/trecho mudou ou não existe mais/).waitFor();
    assert.equal(await restored.inputValue(),"Rascunho preservado");
    assert.match(await dialog.innerText(),empty?/Linha vazia/:/levels\.ToList/);
    await p.keyboard.press("Escape");
    await recover.press("Enter");
    assert.equal(await restored.inputValue(),"Rascunho preservado");
    assert.equal(await p.locator(".review-quote").count(),0);
    assert.deepEqual(await calls("pty_write"),[]);
    if(mode.startsWith("short-")){
      const cancel=dialog.getByText("Cancelar");
      if(mode!=="short-click")await cancel.press("Enter");
      else await cancel.click();
      await settle(p);
      assert.equal(await p.locator(".diff-scroll:focus").count(),1,"cancel recovery restores local focus");
      assert.deepEqual(await p.locator(".review-quote span").allTextContents(),[original]);
      assert.deepEqual(await calls("pty_write"),[]);
      return;
    }
    if(mode==="edit")await restored.press("Control+Enter");
    else await dialog.getByText("Guardar comentário").click();
    await dialog.waitFor({state:"detached"});
    {
      await p.locator(".change-notes-bar > button").click();
      const quote=await dialog.locator(".review-quote").innerText();
      assert.match(quote,/Rascunho preservado/);
      assert.match(quote,/trecho mudou ou não existe mais/);
      assert.match(quote,empty?/Linha vazia/:/levels\.ToList/);
      if(mode==="changed"){
        for(const index of [1,0]){
          await p.keyboard.press("Escape");
          await p.locator(".change-row[data-source=local] button").nth(index).click();
          await p.locator(".diff-card .cm-content").waitFor();
          await settle(p);
          await p.locator(".change-notes-bar > button").press("Enter");
          assert.match(await dialog.locator(".review-quote").innerText(),/trecho mudou ou não existe mais/);
        }
      }
      await button("Preparar no Chat").click();
    }
    const composer=p.locator(".chat-composer textarea");
    await composer.waitFor();
    const text=await composer.inputValue();
    assert.match(text,/FrsService.cs:142/);
    assert.match(text,/Rascunho preservado/);
    if(!empty)assert.match(text,/levels\.ToList/);
    assert.doesNotMatch(text,/policies|Também cobrimos/);
    assert.deepEqual(await calls("pty_write"),[]);
  },"note");

  await scenario("07-T3 cancel focus",async(p,button)=>{
    for(const action of ["escape","click","keyboard"]){
      await button("Comentar linha").press("Enter");
      await p.locator(draft).fill("Cancelar");
      if(action==="escape")await p.keyboard.press("Escape");
      else if(action==="click")await button("Cancelar").click();
      else await button("Cancelar").press("Enter");
      await settle(p);
      assert(await p.locator(".diff-scroll:focus").count(),action);
    }
    await button("Comentar linha").click();
    await p.locator(draft).fill("outro destino");
    await p.evaluate(()=>{
      const cancel=document.querySelector(".cm-review-actions button");
      document.querySelector(".change-row input").focus();
      cancel.click();
    });
    await settle(p);
    assert(await p.locator(".change-row input:focus").count());
  });

  for(const scene of ["local","clean"])await scenario("07-V1 mini "+scene,async(p,button)=>{
    const area=p.locator(".diff-scroll");
    const visible=()=>area.evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return [...el.querySelectorAll(".cm-changedLine,.cm-deletedChunk > div")].some(row=>{
        const r=row.getBoundingClientRect();
        return row.textContent.trim() && r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1;
      });
    });
    await settle(p);
    await p.waitForTimeout(180);
    assert(await visible(),"one full changed line on first open");
    for(const top of [0,27]){
      await area.evaluate((el,value)=>el.scrollTop=value,top);
      await settle(p);
      const check=async label=>{
        await p.locator(".diff-card .cm-content").waitFor();
        await p.waitForTimeout(200);
        assert.equal(await area.evaluate(e=>e.scrollTop),top,label);
      };
      const rows=p.locator(".change-row:visible button");
      await rows.nth(1).click();
      await settle(p);
      await rows.first().click();
      await check("switch file");
      await refresh(p,button);
      await check("refresh");
      await button("Ampliar painel").click();
      await p.waitForTimeout(280);
      await button("Voltar ao lado da sessão").click();
      await check("restore mini after wide");
    }
  },scene);

  await scenario("07-V1 late file and requested line",async(p,button)=>{
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      api.invoke=async(cmd,...args)=>{
        if(cmd==="git_committed_file")await new Promise(resolve=>window.releaseFile=resolve);
        return invoke(cmd,...args);
      };
    });
    await p.locator(".branch-group").click();
    await p.locator(".change-row[data-source=committed] button").first().click();
    await p.waitForFunction(()=>!!window.releaseFile);
    await settle(p);
    await p.evaluate(()=>window.releaseFile());
    await p.locator(".diff-card .cm-content").waitFor();
    await settle(p);
    assert(await p.locator(".diff-scroll").evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return [...el.querySelectorAll(".cm-changedLine")].some(row=>{
        const r=row.getBoundingClientRect();
        return row.textContent.trim() && r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1;
      });
    }));
    await p.locator(".branch-group").click();
    await p.locator(".change-row[data-source=local] button").first().click();
    await button("Comentar linha").click();
    await p.locator(draft).fill("Rever a linha indicada");
    await button("Guardar comentário").click();
    await p.locator(".diff-scroll").evaluate(el=>el.scrollTop=0);
    await settle(p);
    await p.locator(".change-notes-bar > button").click();
    await p.locator(".review-quote button").first().click();
    await settle(p);
    await p.waitForFunction(()=>{
      const bounds=document.querySelector(".diff-scroll").getBoundingClientRect();
      const row=[...document.querySelectorAll(".diff-card .cm-line")].find(n=>n.textContent.includes("levels.ToList"));
      const r=row?.getBoundingClientRect();
      return r && r.top>=bounds.top-1 && r.bottom<=bounds.bottom+1;
    });
  });

  await scenario("07-V2 keep first",async(p,button)=>{
    const head=p.locator(".cm-review-head");
    assert.equal(await head.locator("svg").count(),1);
    assert(await head.getByText("Local",{exact:true}).isVisible());
    assert.match(await button("Guardar comentário").getAttribute("class"),/btn-accent/);
    assert.equal(await button("Mandar agora").count(),0,"nothing goes straight to Claude");
    await button("Lado a lado").click();
    await p.locator(".cm-mergeView").waitFor();
    await settle(p);
    assert(await head.locator(".cm-review-local").evaluate(el=>{
      const range=document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length===1;
    }),"Local fits on one line");
  },"note");

  // The same comparison must remain a native scroll target during the two IPC reads.
  const activity = p => p.evaluate(async id => {
    const {emit}=await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    const {launch}=window.__spawns.find(x=>x.id===id);
    await emit("pty://activity",{id,launch,instance:"fixture-"+id,status:"finished",tool:null,subagents:0});
  },session);
  const holdRead = async (p, change) => {
    await p.evaluate(({service,change})=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      let pendingRead;
      api.invoke=async(cmd,args,...rest)=>{
        const result=await invoke(cmd,args,...rest);
        if(cmd==="git_committed_changes" && change==="sha")result.revision.headSha="e".repeat(40);
        if(cmd===(change==="sha"?"git_committed_file":"fs_read_file") && args.path===service){
          // Toda releitura do mesmo arquivo espera a seleção, inclusive se a primeira ficar obsoleta.
          pendingRead ??= new Promise(resolve=>window.resumeRead=resolve);
          await pendingRead;
        }
        return result;
      };
      const text=window.files[service];
      window.files[service]=change==="shift"?"// shifted\n"+text:change==="gone"?"// replaced":text+"\n// extra";
    },{service,change});
    await activity(p);
    await p.waitForFunction(()=>!!window.resumeRead);
  };
  const releaseRead = async p => {
    await p.evaluate(()=>window.resumeRead());
    await p.waitForTimeout(350);
  };
  const ask = async p => {
    await p.evaluate(id=>window.preview.permission(id,"bash"),session);
    await p.locator(".chat-perm:visible").first().waitFor();
    await p.waitForTimeout(650); // Past ARM_MS for both accidental and deliberate keys.
  };
  const checkKeys = async (p,calls) => {
    assert(await p.locator(".session-side :focus").count(),"focus stays in the side panel");
    for(const key of ["Enter","Control+Enter","Escape"])await p.keyboard.press(key);
    await p.waitForTimeout(300);
    assert.deepEqual(await calls("permission_respond"),[]);
    assert.deepEqual(await calls("pty_write"),[]);
    await p.locator(".chat-perm:visible").first().focus();
    await p.keyboard.down("Enter");
    await p.keyboard.down("Enter");
    await p.keyboard.up("Enter");
    await p.waitForFunction(()=>window.codeCalls.some(c=>c.cmd==="permission_respond"));
    await settle(p);
    assert.deepEqual((await calls("permission_respond")).map(c=>c.decision.behavior),["allow"]);
  };
  for(const mode of ["close","back","closed","escape","away","remaining","quote","remove"])await direct("07-R5-2 review "+mode,async(p,button,tab,calls)=>{
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      window.writes=[];
      api.invoke=async(cmd,args,...rest)=>{
        if(cmd!=="pty_write")return invoke(cmd,args,...rest);
        if(window.writes.push(args.data)===1)await new Promise(done=>window.releaseReview=done);
      };
    });
    await button("Comentar linha").click();
    await p.locator(draft).fill("Sending");
    await button("Mandar agora").click();
    await p.waitForFunction(()=>!!window.releaseReview);
    const row={quote:"button:first-child",remove:"[aria-label='Remover comentário']"}[mode];
    const remaining=mode==="remaining" || !!row;
    if(remaining){
      await p.locator(".diff-card .cm-review-gutter .cm-gutterElement:visible").nth(4).click();
      await p.locator(draft).fill("Later note");
      await button("Guardar comentário").click();
    }
    const review=p.locator(".change-notes-bar > button"),dialog=p.getByRole("dialog",{name:"Revisar comentários"});
    await review.click();
    const back=button("Voltar"),other=button("Atualizar árvore e alterações");
    if(mode==="close")await dialog.getByRole("button",{name:"Fechar"}).focus();
    else if(row)await dialog.locator(".review-quote").filter({hasText:"Sending"}).locator(row).focus();
    else await back.focus();
    if(mode==="escape")await p.keyboard.press("Escape");
    if(mode==="closed" || mode==="away")await back.click();
    if(mode==="away")await other.focus();
    if(mode==="closed" || mode==="escape")assert(await review.evaluate(e=>e===document.activeElement));
    await p.evaluate(()=>window.releaseReview());
    if(remaining){
      await dialog.locator(".review-quote").filter({hasText:"Sending"}).waitFor({state:"detached"});
      // 07-R6-2: the row with the focus leaves, the keyboard stays in the dialog.
      assert(await (row?dialog:back).evaluate(e=>e===document.activeElement));
      assert.deepEqual(await dialog.locator(".review-quote span").allTextContents(),["Later note"]);
    }else{
      await review.waitFor({state:"detached"});
      if(mode==="away")assert(await other.evaluate(e=>e===document.activeElement));
      else{
        assert.equal(await p.locator(".code-modes:focus").count(),1);
      }
    }
    const writes=await p.evaluate(()=>window.writes);
    assert.equal(writes.length,2);
    assert.match(writes[0],/Sending/);
    assert.equal(writes[1],"\r");
    assert.deepEqual(await calls("fs_write_file"),[]);
  });

  const openCode = async(p,button)=>{
    await button("Editar "+service).click();
    const code=p.locator(".code-editor .cm-content:visible");
    await code.press("Control+Home");
    await settle(p);
    return code;
  };
  // A second key press after an action must not edit the code.
  for(const action of ["save","ctrl","cancel","remove","recover"])await scenario("07-R5-1 second press "+action,async(p,button,tab,calls)=>{
    if(action==="recover"){
      const rows=p.locator(".change-row[data-source=local] button");
      await rows.last().click();
      await button("Comentar linha").click();
      await p.locator(draft).fill("Other file");
      await rows.first().click();
    }
    const code=await openCode(p,button);
    const lines=await p.locator(".code-editor .cm-line").allTextContents();
    if(action==="recover")await button("Recuperar rascunho").press("Enter");
    else{
      await p.locator(".code-editor .cm-review-gutter .cm-gutterElement:visible").nth(4).click();
      await p.locator(draft).fill("Review");
    }
    if(action==="remove"){
      await button("Guardar comentário").press("Enter");
      await p.locator(".code-editor .cm-review-link").last().focus();
    }else if(action==="cancel")await button("Cancelar").focus();
    else if(action!=="ctrl")await button("Guardar comentário").focus();
    for(let i=0;i<2;i++){
      await p.keyboard.press(action==="ctrl"?"Control+Enter":"Enter");
      await settle(p);
    }
    assert.equal(await p.locator(".tab-dirty").count(),0,"the file has no unsaved change");
    assert.deepEqual(await p.locator(".code-editor .cm-line").allTextContents(),lines);
    assert(await p.locator(".code-editor .cm-scroller").evaluate(e=>e===document.activeElement),"the reading keeps the keyboard");
    // The editor covers the chat, so the request arrives without being shown.
    await p.evaluate(id=>window.preview.permission(id,"bash"),session);
    await p.waitForTimeout(600);
    await p.keyboard.press("Enter");
    assert.deepEqual(await calls("permission_respond"),[]);
    // Typing in the code is still one click away.
    await code.press("Enter");
    await settle(p);
    assert.equal(await p.locator(".tab-dirty").count()>0,true);
    assert.deepEqual(await calls("fs_write_file"),[]);
  },"local",1440);

  for(const action of ["save","ctrl","cancel"])await scenario("185-2 shortcuts after "+action,async(p,button,tab,calls)=>{
    const code=await openCode(p,button);
    const saved=await p.evaluate(path=>window.files[path],service);
    const first=p.locator(".code-editor .cm-line").first();
    const before=await first.textContent();
    await code.press("Control+Home");
    await p.keyboard.type("// x");
    await p.locator(".code-editor .cm-review-gutter .cm-gutterElement:visible").nth(4).click();
    await p.locator(draft).fill("Review");
    if(action==="ctrl")await p.keyboard.press("Control+Enter");
    else await button(action==="save"?"Guardar comentário":"Cancelar").press("Enter");
    await settle(p);
    // Keys that edit the text still do nothing.
    for(const key of ["x","Enter","Backspace","Control+Enter","Control+Backspace","Tab"]){
      await p.locator(".code-editor .cm-scroller").focus();
      await p.keyboard.press(key);
    }
    await p.locator(".code-editor .cm-scroller").focus();
    assert.equal(await first.textContent(),"// x"+before);
    await p.keyboard.press("Control+z");
    await settle(p);
    assert.equal(await first.textContent(),before,"undo");
    await p.keyboard.press("Control+y");
    await settle(p);
    assert.equal(await first.textContent(),"// x"+before,"redo");
    await p.keyboard.press("Control+s");
    await settle(p);
    assert.equal((await calls("fs_write_file")).length,1,"saved once");
    assert.equal(await p.locator(".tab-dirty").count(),0);
    assert.equal(await p.evaluate(path=>window.files[path],service),"// x"+saved);
    await p.keyboard.press("Control+f");
    await settle(p);
    assert(await p.locator(".code-editor .cm-search input").first().evaluate(e=>e===document.activeElement),"search");
  },"local",1440);
  for(const action of ["save","ctrl","recover"])await scenario("07-R4-1 repeat "+action,async(p,button,tab,calls)=>{
    if(action==="recover"){
      const rows=p.locator(".change-row[data-source=local] button");
      await rows.last().click();
      await button("Comentar linha").click();
      await p.locator(draft).fill("Other file");
      await rows.first().click();
    }
    const code=await openCode(p,button);
    const original=await p.evaluate(path=>window.files[path],service);
    if(action==="recover")await button("Recuperar rascunho").press("Enter");
    else{
      await p.locator(".code-editor .cm-review-gutter .cm-gutterElement:visible").nth(4).click();
      await p.locator(draft).fill("Review");
    }
    if(action==="ctrl"){
      await p.locator(draft).evaluate(e=>e.dispatchEvent(new KeyboardEvent("keydown",{
        key:"Enter",code:"Enter",ctrlKey:true,isComposing:true,cancelable:true,bubbles:true
      })));
      await settle(p);
      assert.deepEqual(await calls("pty_write"),[]);
      assert(await p.locator(draft).evaluate(e=>e===document.activeElement));
      await p.keyboard.down("Control");
    }else await button("Guardar comentário").focus();
    await p.keyboard.down("Enter");
    await settle(p);
    assert(await p.locator(".code-editor .cm-scroller").evaluate(el=>el===document.activeElement));
    for(let i=0;i<4;i++){
      if(action==="ctrl" && i===2)await p.keyboard.up("Control");
      await p.keyboard.down("Enter");
    }
    await p.keyboard.up("Enter");
    await settle(p);
    assert.equal(await p.locator(".tab-dirty").count(),0);
    await code.press("Control+s");
    await p.waitForTimeout(230);
    assert.equal(await p.locator(".tab-dirty").count(),0);
    assert.deepEqual(await calls("fs_write_file"),[]);
    assert.equal(await p.evaluate(path=>window.files[path],service),original);
    await code.press("Control+Home");
    for(const key of ["a","Enter"]){
      await p.keyboard.down(key);
      await p.keyboard.down(key);
      await p.keyboard.up(key);
    }
    await code.press("Control+s");
    await p.waitForFunction(()=>window.codeCalls.some(c=>c.cmd==="fs_write_file"));
    const saved=await p.evaluate(path=>window.files[path],service);
    assert.match(saved,/^aa\n[ \t]*\n/);
    assert.equal(saved.replace(/^aa\n[ \t]*\n[ \t]*/,""),original);
    assert.deepEqual(await calls("permission_respond"),[]);
  },"local",1440);

  for(const place of ["editor","diff"])await direct("07-R4-2 pending "+place,async(p,button,tab,calls)=>{
    if(place==="editor")await openCode(p,button);
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      window.batches=[];
      api.invoke=async(cmd,args,...rest)=>{
        if(cmd!=="pty_write")return invoke(cmd,args,...rest);
        if(args.data.length>3 && window.batches.push(args.data)===1)await new Promise(done=>window.finishSend=done);
      };
    });
    const plus=p.locator(".cm-review-gutter .cm-gutterElement:visible"),field=p.locator(draft);
    await plus.nth(4).click();
    await field.fill("First");
    await button("Mandar agora").click();
    await p.waitForFunction(()=>!!window.finishSend);
    await plus.nth(2).click();
    await field.fill("Second");
    await field.evaluate(e=>{e.focus();e.setSelectionRange(2,5,"backward")});
    await p.keyboard.press("Control+Enter");
    await settle(p);
    assert.deepEqual(await field.evaluate(e=>[e===document.activeElement,e.selectionStart,e.selectionEnd,e.selectionDirection,e.value]),
      [true,2,5,"backward","Second"]);
    await p.keyboard.press("End");
    await p.keyboard.type(" note");
    assert.equal(await field.inputValue(),"Second note");
    await p.evaluate(()=>window.finishSend());
    await p.waitForFunction(()=>!document.querySelector(".cm-review-text"));
    await p.waitForTimeout(300);
    assert.equal(await p.evaluate(()=>window.batches.length),1);
    assert.equal(await p.locator(".tab-dirty").count(),0);
    assert.deepEqual(await calls("fs_write_file"),[]);
    await p.keyboard.press("Control+Enter");
    await p.waitForFunction(()=>window.batches.length===2);
    await settle(p);
    const sent=await p.evaluate(()=>window.batches);
    assert.match(sent[1],/Second note/);
    assert.doesNotMatch(sent[1],/First/);
    assert.equal(sent.length,2);
  },"local",1440);

  await scenario("07-R4-3 reader between versions",async(p,button)=>{
    const area=p.locator(".diff-scroll");
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      api.invoke=async(cmd,...args)=>{
        const file=await invoke(cmd,...args);
        if(cmd==="git_committed_file")file.after+="\n"+"// long\n".repeat(120);
        return file;
      };
    });
    await refresh(p,button);
    await area.locator(".cm-line").filter({hasText:"long"}).first().waitFor();
    await area.focus();
    await area.evaluate(el=>el.scrollTop=400);
    await holdRead(p,"sha");
    await p.waitForTimeout(300);
    assert.equal(await area.locator(".cm-content").count(),0);
    await releaseRead(p);
    assert.deepEqual(await area.evaluate(el=>[el===document.activeElement,el.scrollTop]),[true,400]);
  },"clean");

  for(const away of [false,true])await scenario("07-R4-P1 return, away="+away,async(p,button,tab,calls)=>{
    await button("Comentar linha").click();
    await p.locator(draft).fill("Keep my text");
    const text=await p.evaluate(path=>window.files[path],service);
    await holdRead(p,"shift");
    await releaseRead(p);
    await button("Recuperar rascunho").press("Enter");
    await p.locator("dialog[open] textarea").fill("Still editing");
    const other=button("Atualizar árvore e alterações");
    if(away){await p.keyboard.press("Escape");await other.focus()}
    await p.evaluate(({service,text})=>window.files[service]=text,{service,text});
    await activity(p);
    await p.locator(draft).waitFor();
    await settle(p);
    assert.equal(await p.locator(draft).inputValue(),"Still editing");
    if(away)assert(await other.evaluate(e=>e===document.activeElement));
    else{
      await ask(p);
      await checkKeys(p,calls);
      assert.equal(await p.locator(draft).inputValue(),"Still editing");
    }
  });

  await scenario("07-R4-P1 two drafts restored in sequence",async(p,button,tab,calls)=>{
    if(await button("Lado a lado").getAttribute("aria-pressed")!=="true")await button("Lado a lado").click();
    for(const i of [6,1]){
      await p.locator(".cm-merge-b .cm-review-gutter .cm-gutterElement:visible").nth(i).click();
      // The focus moves on the next frame. Until then, it is still in the previous note.
      const field = p.locator(draft+":focus");
      await p.waitForFunction(selector=>document.querySelector(selector)?.value==="",draft+":focus");
      await field.fill("Note "+i);
    }
    await button("Lado a lado").click();
    await p.keyboard.press("Escape");
    await p.locator('.diff-card[data-place="mini"]').waitFor();
    const text=await p.evaluate(path=>window.files[path],service);
    const change=async lines=>{
      await p.evaluate(({text,lines,service})=>{
        const contents=text.split("\n");
        for(const line of lines)contents[line-1]="// changed";
        window.files[service]=contents.join("\n");
      },{text,lines,service});
      await activity(p);
    };
    await change([137,142]);
    await button("Recuperar 2 rascunhos").click();
    await p.locator("dialog[open] textarea").first().focus();
    await change([137]);
    await p.locator("dialog[open]:focus").waitFor();
    await p.keyboard.press("Enter");
    await p.keyboard.press("Control+Enter");
    assert.equal(await p.locator("dialog[open] textarea").inputValue(),"Note 1");
    await change([]);
    await p.locator(".recovery").waitFor({state:"detached"});
    await ask(p);
    await checkKeys(p,calls);
    assert.deepEqual(await p.locator(draft).evaluateAll(es=>es.map(e=>e.value).sort()),["Note 1","Note 6"]);
  },"wide");

  for(const mode of ["mini","center","wide","pair","shift","gone","away","pending"])await scenario("07-R3-1 "+mode,async(p,button,tab,calls)=>{
    if(mode==="center")await button("Abrir no centro").click();
    if(["wide","pair"].includes(mode) && (await button("Lado a lado").getAttribute("aria-pressed")==="true")!==(mode==="pair"))
      await button("Lado a lado").click();
    await button("Comentar linha").click();
    const field=p.locator(draft);
    await field.fill("Original");
    await holdRead(p,mode);
    await field.evaluate(el=>{el.focus();el.setSelectionRange(1,4,"backward")});
    if(mode==="away")await button("Atualizar árvore e alterações").focus();
    if(mode==="pending")await ask(p);
    await releaseRead(p);
    if(mode==="away"){
      assert(await button("Atualizar árvore e alterações").evaluate(el=>el===document.activeElement));
      return;
    }
    if(["shift","gone"].includes(mode)){
      assert.equal(await field.count(),0);
      assert.equal(await p.locator(".diff-scroll:focus").count(),1);
      assert.equal(await p.locator(".recovery textarea").inputValue(),"Original");
    }else{
      assert.deepEqual(await field.evaluate(e=>[document.activeElement===e,e.selectionStart,e.selectionEnd,e.selectionDirection]),[true,1,4,"backward"]);
      await p.keyboard.press("x");
      assert.equal(await field.inputValue(),"Oxinal");
    }
    if(!["wide","pair","center"].includes(mode)){
      if(mode!=="pending")await ask(p);
      await checkKeys(p,calls);
    }
  },["wide","pair"].includes(mode)?"wide":"local");

  for(const mode of ["sha","save","edit","remove"])await scenario("07-R3-4/5 "+mode,async(p,button,tab,calls)=>{
    if(mode==="sha"){
      await p.locator(".diff-scroll").focus();
      await holdRead(p,mode);
      assert.equal(await p.locator(".diff-card .cm-content").count(),0);
      assert.equal(await p.locator(".diff-scroll:focus").count(),1);
      await releaseRead(p);
      await p.locator(".diff-card .cm-content").first().waitFor();
    }else{
      await button("Comentar linha").press("Enter");
      await p.locator(draft).fill("Review");
      await button("Guardar comentário").press("Enter");
      await p.locator(".cm-review-text").waitFor();
      if(mode!=="save")await button(mode==="edit"?"Editar":"Remover").first().press("Enter");
    }
    await settle(p);
    assert.equal(await p.locator((mode==="edit"?draft:".diff-scroll")+":focus").count(),1);
    await ask(p);
    await checkKeys(p,calls);
  },mode==="sha"?"clean":"local");

  for(const mode of ["drop","empty","shaDrop","shaEmpty","recover","review"])await scenario("07-R3-1/4/5 exit "+mode,async(p,button,tab,calls)=>{
    const branch=mode.startsWith("sha");
    if(branch)await p.locator(".diff-scroll").focus();
    else{
      await button("Comentar linha").click();
      await p.locator(draft).fill("Original");
    }
    if(mode==="review"){
      await button("Guardar comentário").press("Enter");
      await p.locator(".change-notes-bar > button").press("Enter");
      await button("Remover comentário").press("Enter");
    }else if(mode==="recover"){
      await holdRead(p,"gone");
      await releaseRead(p);
      await button("Recuperar rascunho").press("Enter");
      await button("Guardar comentário").press("Enter");
    }else{
      await p.evaluate(mode=>{
        const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
        api.invoke=async(cmd,...args)=>{
          const result=await invoke(cmd,...args);
          if(cmd==="git_changes"&&!mode.startsWith("sha"))return mode==="empty"?[]:result.slice(1);
          if(cmd==="git_committed_changes"&&mode.startsWith("sha")){
            result.revision.headSha="e".repeat(40);
            result.files=mode==="shaEmpty"?[]:result.files.slice(1);
          }
          return result;
        };
      },mode);
      await activity(p);
      // A clean working tree can select the same path from the branch.
      const reader=p.locator('.diff-card[data-path="'+service+'"]');
      if(branch)await reader.waitFor({state:"detached"});
      else{
        assert.equal(await p.locator(".recovery textarea").inputValue(),"Original");
        assert.equal(await reader.locator(".cm-review").count(),0);
        if(await reader.count())await reader.getByText(/Já commitado/).waitFor();
      }
    }
    await settle(p);
    await ask(p);
    await checkKeys(p,calls);
  },mode.startsWith("sha")?"clean":"local");

  for(const width of [900,1440])await scenario("07-R3-3 scroll "+width,async(p,button)=>{
    if(await button("Lado a lado").getAttribute("aria-pressed")!=="true")await button("Lado a lado").click();
    await p.evaluate(path=>{window.files[path]+="\n"+"// added\n".repeat(120)},service);
    await refresh(p,button);
    await p.locator(".diff-card .cm-line").filter({hasText:"added"}).first().waitFor();
    const area=p.locator(".diff-scroll");
    await area.evaluate(el=>el.scrollTop=400);
    await holdRead(p,"append");
    await releaseRead(p);
    assert.equal(await area.evaluate(el=>el.scrollTop),400);
    await button("Comentar linha").click();
    await p.locator(draft).fill("Note outside the viewport");
    await settle(p);
    await area.focus();
    await area.evaluate(el=>el.scrollTop=400);
    await p.evaluate(()=>{window.resumeRead=null});
    await holdRead(p,"append");
    await releaseRead(p);
    assert.deepEqual(await area.evaluate(el=>[el===document.activeElement,el.scrollTop]),[true,400]);
    await p.keyboard.press("Home");
    await p.waitForTimeout(420);
    assert.equal(await area.evaluate(el=>el.scrollTop),0);
    assert.equal(await p.locator(draft).inputValue(),"Note outside the viewport");
    await p.evaluate(()=>{window.resumeRead=null});
    await holdRead(p,"append");
    await area.evaluate(el=>{
      const watch=new MutationObserver(()=>{
        if(!el.querySelector(".cm-mergeView"))return;
        watch.disconnect();
        el.dispatchEvent(new WheelEvent("wheel",{deltaY:75}));
        el.scrollTop=75;
      });
      watch.observe(el.querySelector(".diff-card-code"),{childList:true});
    });
    await releaseRead(p);
    assert.equal(await area.evaluate(el=>el.scrollTop),75,"new scroll wins over restoration");
  },"wide",width);

  for(const mode of ["mini","center","wide","local"])await scenario("07-R2-1 background "+mode,async(p,button)=>{
    if(mode==="wide")await button("Ampliar painel").click();
    if(mode==="center")await button("Abrir no centro").click();
    const local=mode==="local";
    const scroll=p.locator(".diff-scroll:visible");
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      api.invoke=async(cmd,args,...rest)=>{
        const result=await invoke(cmd,args,...rest);
        if(cmd==="git_committed_changes"){
          result.revision.headSha="d".repeat(40);
          if(window.pauseList)await new Promise(r=>window.releaseList=r);
        }
        if(cmd==="git_committed_file"){
          result.after+="\n"+"// added\n".repeat(65);
          if(window.pauseFile)await new Promise(r=>window.releaseFile=r);
        }
        return result;
      };
    });
    await refresh(p,button);
    if(!local)await p.locator(".diff-card .cm-line").filter({hasText:"added"}).first().waitFor();
    await p.waitForTimeout(280);
    await scroll.focus();
    await scroll.evaluate(e=>{window.reader=e;e.scrollTop=27;window.pauseList=true;window.pauseFile=true});
    const check=async pos=>{
      const state=await p.evaluate(()=>{const el=window.reader;return {
        alive:el.isConnected,focus:el===document.activeElement,top:el.scrollTop,
        max:el.scrollHeight-el.clientHeight,
      }});
      assert(state.alive && state.focus,JSON.stringify(state));
      assert.equal(state.top,pos==="end"?state.max:pos);
    };
    await activity(p);
    await p.waitForFunction(()=>!!window.releaseList);
    await check(27);
    await p.keyboard.press("Home");
    await p.evaluate(()=>window.releaseList());
    if(!local)await p.waitForFunction(()=>!!window.releaseFile);
    await p.waitForTimeout(420);
    await check(0);
    await p.keyboard.press("End");
    await p.evaluate(()=>window.releaseFile?.());
    await p.waitForTimeout(500);
    await check("end");
    await p.keyboard.press("Home");
    await p.waitForTimeout(380);
    await check(0);
    await p.evaluate(()=>{window.releaseList=null;window.pauseFile=false});
    await activity(p);
    await p.waitForFunction(()=>!!window.releaseList);
    await check(0);
    const other=button("Atualizar árvore e alterações");
    await other.focus();
    await p.evaluate(()=>window.releaseList());
    await p.waitForTimeout(300);
    assert(await other.evaluate(el=>el===document.activeElement));
    assert.equal(await scroll.evaluate(el=>el.scrollTop),0);
  },mode==="local"?"local":"clean");

  await scenario("07-R2-1 stale version, file, denied and late list",async(p,button)=>{
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      api.invoke=async(cmd,args,...rest)=>{
        const result=await invoke(cmd,args,...rest);
        if(cmd==="git_committed_changes"){
          if(window.blockList)await new Promise(r=>window.resumeList=r);
          if(window.wrongBranch)result.revision.branch="elsewhere";
          if(window.newVersion)result.revision.baseSha="f".repeat(40);
        }
        if(cmd==="git_committed_file"){
          if(window.deny)throw "denied";
          if(window.blockFile)await new Promise(r=>window.resumeFile=r);
          if(args.revision.baseSha[0]==="f")result.after="Verified version";
        }
        return result;
      };
      window.blockFile=true;window.newVersion=true;
    });
    const code=p.locator(".diff-card .cm-content");
    await refresh(p,button);
    await p.waitForFunction(()=>!!window.resumeFile);
    assert.equal(await code.count(),0,"no previous text while the new version loads");
    await p.evaluate(()=>{window.blockFile=false;window.newVersion=false});
    await p.locator("[data-source=committed] button").nth(1).click();
    await p.locator(".diff-card").getByText(/Verified version/).first().waitFor();
    await refresh(p,button);
    await p.locator(".diff-card").getByText(/HonorsBranchRule/).first().waitFor();
    await p.evaluate(()=>{window.resumeFile();window.deny=true});
    await refresh(p,button);
    await p.locator(".diff-card .code-note").filter({hasText:"denied"}).waitFor();
    assert.equal(await code.count(),0);
    await p.evaluate(()=>{window.deny=false;window.blockList=true});
    await refresh(p,button);
    await p.waitForFunction(()=>!!window.resumeList);
    await p.evaluate(()=>{window.blockList=false;window.wrongBranch=true});
    await refresh(p,button);
    await p.getByText(/Comparação indisponível/).first().waitFor();
    await p.evaluate(()=>{window.wrongBranch=false;window.resumeList()});
    await settle(p);
    assert.equal(await code.count(),0);
    assert.equal(await p.locator("[data-source=committed]").count(),0);
  },"clean");

  for(const order of [[6,1],[1,6]])await scenario("07-R2-2 drafts "+order,async(p,button)=>{
    const split=button("Lado a lado");
    await split.click();
    for(const index of order){
      await p.locator(".cm-merge-b .cm-review-gutter .cm-gutterElement:visible").nth(index).click();
      await p.waitForTimeout(350);
      const input=p.locator(".cm-review-input:focus");
      assert(await input.evaluate((el,line)=>{
        const box=el.closest(".cm-review"), r=box.getBoundingClientRect();
        const area=el.closest(".diff-scroll").getBoundingClientRect();
        return box.getAttribute("aria-label").endsWith(" "+line) && r.top>=area.top-1 && r.bottom<=area.bottom+1;
      },136+index),"the focused draft is visible");
      await input.fill("Note "+index);
    }
    await split.click();
    await split.click();
    await p.waitForTimeout(350);
    assert(await split.evaluate(el=>el===document.activeElement),"the toggle keeps keyboard focus");
    assert(await p.locator(draft).evaluateAll((fields,text)=>{
      const active=fields.find(n=>n.value===text).closest(".cm-review");
      const area=active.closest(".diff-scroll").getBoundingClientRect(),box=active.getBoundingClientRect();
      return box.top>=area.top-1 && box.bottom<=area.bottom+1;
    },"Note "+order[1]),"return to the latest draft");
    assert.deepEqual(await p.locator(draft).evaluateAll(nodes=>nodes.map(n=>n.value)),["Note 1","Note 6"]);
  },"wide");

  for(const width of [900,1440])await scenario("07-R2-2 pair note "+width,async(p,button,tab,calls)=>{
    const split=button("Lado a lado");
    if(await split.getAttribute("aria-pressed")!=="true")await split.click();
    const pair=p.locator(".cm-mergeViewEditors");
    const after=p.locator(".cm-merge-b .cm-review-gutter .cm-gutterElement:visible");
    assert.equal(await p.locator(".cm-merge-a .cm-review-gutter, .cm-mergeView [contenteditable=true]").count(),0);
    await after.nth(6).click();
    await p.locator(draft).fill(original);
    const check=async()=>{
      await p.waitForTimeout(300);
      const form=p.locator(".diff-card .cm-review-draft");
      const bounds=await pair.boundingBox(),box=await form.boundingBox();
      assert(Math.abs(box.x-bounds.x-12)<1 && Math.abs(box.width-bounds.width+24)<1 && Math.abs(box.height-153)<1,
        JSON.stringify({box,bounds}));
      const actions=await form.locator("button").evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().y));
      assert.equal(actions.length,2);
      assert.equal(new Set(actions).size,1);
      assert.equal(await p.locator(draft).inputValue(),original);
      assert.match(await form.innerText(),/linha 142/);
      assert(await form.evaluate(el=>{
        const area=el.closest(".diff-scroll").getBoundingClientRect(),r=el.getBoundingClientRect();
        return r.top>=area.top-1 && r.bottom<=area.bottom+1 &&
          [...el.querySelectorAll("button,textarea")].every(n=>{
            const b=n.getBoundingClientRect();
            return n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
          });
      }),"all actions visible and reachable");
    };
    await check();
    await split.click();
    assert.equal(await p.locator(draft).inputValue(),original);
    assert(await p.locator(".diff-card .cm-review-wrap").evaluate(el=>el.offsetHeight>=el.firstElementChild.offsetHeight),
      "the unified note remains in the document flow");
    await split.click();
    await check();
    await button("Quebrar linhas").click();
    await check();
    await button("Guardar comentário").press("Enter");
    await button("Quebrar linhas").click();
    for(const [index,text] of [[4,"Second"],[5,"Third"]]){
      await after.nth(index).click();
      await p.locator(draft).fill(text);
      await p.waitForTimeout(300);
      assert(await pair.evaluate(el=>el.offsetHeight<1200),"several notes in one changed block stay bounded");
      if(index===5 && width===900){
        await p.setViewportSize({width:1440,height:900});
        await p.waitForTimeout(400);
        await p.setViewportSize({width:900,height:600});
        await p.waitForTimeout(400);
        assert(await p.locator(draft).evaluate(el=>{
          const area=el.closest(".diff-scroll").getBoundingClientRect();
          const box=el.closest(".cm-review").getBoundingClientRect();
          return el===document.activeElement && box.top>=area.top-1 && box.bottom<=area.bottom+1;
        }),"the focused draft stays visible when the window shrinks");
      }
      await button("Guardar comentário").click();
    }
    await p.waitForTimeout(350);
    assert.equal(await p.locator(".diff-card .cm-review").count(),3);
    const initial=await pair.evaluate(el=>el.offsetHeight);
    await p.setViewportSize(width===900?{width:1440,height:900}:{width:900,height:600});
    await p.waitForTimeout(300);
    await p.setViewportSize(width===900?{width:900,height:600}:{width:1440,height:900});
    await p.waitForTimeout(400);
    assert.equal(await pair.evaluate(el=>el.offsetHeight),initial);
    const aligned=await pair.evaluate(el=>{
      const lines=[...el.querySelectorAll(".cm-line")].map(n=>n.getBoundingClientRect());
      const notes=[...el.querySelectorAll(".cm-review")].map(n=>n.getBoundingClientRect());
      return notes.every(r=>lines.every(l=>l.bottom<=r.top+1||l.top>=r.bottom-1));
    });
    assert(aligned,"paired notes must not cover either side");
    const saved=p.locator(".diff-card .cm-review").filter({hasText:original});
    await saved.getByText("Editar").click();
    await p.locator(draft).fill("Cancel this");
    await button("Cancelar").press("Enter");
    await saved.waitFor();
    await saved.getByText("Editar").click();
    await p.locator(draft).fill("Recover me");
    await p.evaluate(path=>window.files[path]="short",service);
    await refresh(p,button);
    await button("Recuperar rascunho").press("Enter");
    assert.equal(await p.locator("dialog[open] textarea").inputValue(),"Recover me");
    assert.deepEqual(await calls("pty_write"),[]);
  },"wide",width);

  await scenario("compact last line, keyboard note and stale snippet",async(p,button,tab,calls)=>{
    const area=p.locator(".diff-scroll");
    await area.evaluate(el=>el.scrollTop=el.scrollHeight);
    await p.locator(".diff-card .cm-line").last().waitFor();
    await button("Comentar linha").press("Enter");
    const input=p.locator(".diff-card textarea");
    await input.fill("Nota pelo teclado");
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const bounds=await area.boundingBox(), send=await button("Guardar comentário").boundingBox();
    assert(send.y+send.height<=bounds.y+bounds.height+1,"actions fit mini reader");
    await button("Guardar comentário").click();
    await p.evaluate(path=>window.files[path]="short",service);
    await button("Atualizar árvore e alterações").click();
    await p.locator(".diff-card .cm-line").filter({hasText:"short"}).waitFor();
    await p.locator(".change-notes-bar > button").click();
    await p.getByText("O trecho mudou ou não existe mais.").waitFor();
    assert.match(await p.locator(".review-quote").innerText(),/142/);
    await button("Voltar").click();
    assert.deepEqual(await calls("pty_write"),[]);
  });

  await scenario("local, committed and center",async(p,button,tab,calls)=>{
    const local = p.locator(".change-row[data-source=local]");
    assert.equal(await local.count(),2);
    const check = local.first().locator("input");
    await check.uncheck();
    assert(await p.locator(".local-title input").evaluate(el=>el.indeterminate));
    await local.last().locator("button").click();
    await local.first().locator("button").press("Enter");
    await p.locator(".branch-group").click();
    const past = p.locator(".change-row[data-source=committed]");
    assert.equal(await past.count(),4);
    assert.equal(await past.locator("input").count(),0);
    await past.first().locator("button").click();
    await p.locator(".comparison-band").filter({hasText:/Já commitado/}).waitFor();
    await p.locator(".diff-card .cm-content").waitFor();
    assert(!await p.locator(".diff-card").getByText(/ParentId/).count());
    assert.equal(await p.locator(".diff-card [aria-label^=Editar]").count(),0);
    await button("Abrir no centro").click();
    await tab("diff:committed:"+service).waitFor();
    await local.first().locator("button").click();
    await tab("diff:local:"+service).waitFor();
    await p.locator(".session-editor .diff-card").getByText(/ParentId/).first().waitFor();
    assert(!await check.isChecked());
    await button("Voltar ao Chat").click();
    assert.equal(await tab("agent").getAttribute("aria-selected"),"true");
    await p.locator(".local-title input").check();
    assert(await check.isChecked());
    await p.locator(".local-title input").uncheck();
    assert.equal(await local.locator("input:checked").count(),0);
    for(const cmd of ["pty_write","permission_respond","git_push","git_commit_all","fs_write_file"]) assert.deepEqual(await calls(cmd),[]);
    assert((await calls("git_committed_file")).every(c=>c.revision.branch && c.path===service));
  });
  await scenario("two columns, ignored files and save",async(p,button,tab,calls)=>{
    const split = button("Lado a lado");
    assert.equal(await split.getAttribute("aria-pressed"),"false");
    await split.click();
    await p.locator(".cm-mergeView").waitFor();
    assert.equal(await p.locator(".diff-card [contenteditable=true]").count(),0);
    await button("Quebrar linhas").click();
    await split.click();
    await button("Editar "+service).click();
    const editor = p.locator(".code-wide-host .cm-content");
    await editor.click();
    await editor.press("Control+End");
    await p.keyboard.type(" pending");
    await editor.press("Control+p");
    const search = p.locator(".code-search input:focus");
    await search.fill("coverage");
    await p.getByText("Nenhum arquivo com esse nome.").waitFor();
    await p.locator(".code-ignored input").check();
    await p.locator(".code-result").waitFor();
    await p.locator(".code-search input").press("Escape");
    await button("Voltar ao lado da sessão").click();
    await tab("file:"+service).click();
    const working = p.locator(".session-editor .code-editor .cm-content");
    assert.match(await working.innerText(), /pending/);
    await working.press("Control+s");
    await p.locator(".session-strip .tab-dirty").waitFor({state:"detached"});
    const saved = await calls("fs_write_file");
    assert.equal(saved.length,1);
    assert.equal(saved[0].path, service);
    assert.match(saved[0].text,/pending/);
    assert.equal(await p.locator(".code-editor").count(),1);
  },"wide");

  await scenario("write conflict, close and later typing",async(p,button,tab)=>{
    await button("Editar "+service).click();
    const editor = p.locator(".session-editor .code-editor .cm-content");
    await editor.click();
    await editor.press("Control+End");
    await p.keyboard.type(" A");
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__, invoke=api.invoke;
      let count=0;
      api.invoke=async(cmd,args,...rest)=>{
        if(cmd==="fs_write_file") {
          if(++count===1) throw "conflito";
          if(count===2) await new Promise(resolve=>window.releaseSave=resolve);
        }
        return invoke(cmd,args,...rest);
      };
    });
    await editor.press("Control+s");
    await button("Recarregar").waitFor();
    await editor.press("Control+s");
    await p.waitForFunction(()=>!!window.releaseSave);
    await p.keyboard.type(" B");
    await p.evaluate(()=>window.releaseSave());
    await button("Recarregar").waitFor({state:"detached"});
    await tab("file:"+service).locator(".tab-dirty").waitFor();
    await editor.press("Control+Shift+w");
    await p.locator("dialog.changes-modal[open]").waitFor();
    await p.keyboard.press("Escape");
    await p.locator("dialog.changes-modal[open]").waitFor({state:"detached"});
    assert.match(await editor.innerText(),/ A B/);
    await editor.press("Control+Shift+w");
    await button("Salvar e fechar").click();
    await tab("file:"+service).waitFor({state:"detached"});
  });

  await scenario("wide close keeps work",async(p,button)=>{
    const input = p.locator(".code-wide-host .cm-content");
    await input.press("Control+End");
    await p.keyboard.type(" unsaved");
    await input.press("Control+Shift+w");
    await p.locator("dialog.changes-modal[open]").waitFor();
    await button("Cancelar").click();
    assert.match(await input.innerText(),/unsaved/);
    await button("Fechar editor").click();
    await p.locator(".code-wide-host").waitFor({state:"hidden"});
    await p.locator(".comparison-band").filter({hasText:/não salva/}).waitFor();
    await button("Editar "+service).click();
    await input.press("Control+End");
    assert.match(await input.innerText(),/unsaved/);
    await input.press("Control+Shift+w");
    await p.locator("dialog.changes-modal[open]").waitFor();
    await button("Descartar").click();
    await p.locator(".code-wide-host").waitFor({state:"hidden"});
  },"editor");

  await scenario("resize with keyboard and pointer",async(p)=>{
    const divider=p.getByRole("separator",{name:"Largura da lista de arquivos"});
    const width=async()=>Math.round((await p.locator(".code-side").boundingBox()).width);
    const before=await width();
    await divider.press("ArrowRight");
    assert.equal(await width(),before+16);
    await divider.press("Shift+ArrowLeft");
    assert.equal(await width(),before-48);
    const box=await divider.boundingBox();
    await p.mouse.move(box.x+0.5,box.y+90);
    await p.mouse.down();
    await p.mouse.move(box.x+48.5,box.y+90);
    await p.mouse.up();
    assert.equal(await width(),before);
  },"wide");

  await scenario("delayed history, base and status failure",async(p,button,tab,calls)=>{
    await p.evaluate(()=>{
      const api=window.__TAURI_INTERNALS__,invoke=api.invoke;
      api.invoke=async(cmd,args,...rest)=>{
        if(cmd==="git_committed_file")await new Promise(r=>window.finishRead=r);
        if(window.failStatus && cmd==="git_changes")throw "status";
        if(window.failBase && cmd==="git_committed_changes")throw "base";
        return invoke(cmd,args,...rest);
      };
    });
    const check=p.locator(".change-row input").first();
    await check.uncheck();
    await p.locator(".branch-group").click();
    await p.locator(".change-row[data-source=committed] button").first().click();
    await p.waitForFunction(()=>!!window.finishRead);
    await p.locator(".change-row[data-source=local] button").first().click();
    await p.evaluate(()=>{window.finishRead();window.failBase=true});
    await button("Atualizar árvore e alterações").click();
    await p.getByText(/Comparação indisponível/).waitFor();
    await p.locator(".diff-card").getByText(/ParentId/).first().waitFor();
    await p.evaluate(()=>window.failStatus=true);
    await button("Atualizar árvore e alterações").click();
    await p.locator(".diff-card").waitFor({state:"detached"});
    await p.evaluate(()=>window.failStatus=false);
    await button("Atualizar árvore e alterações").click();
    await p.locator(".diff-card .cm-content").waitFor();
    assert(!await check.isChecked());
    assert.deepEqual(await calls("pty_write"),[]);
  });

  for (const mode of ["draft","keep","error","switch"]) await direct("review "+mode,async(p,button,tab,calls)=>{
    await p.locator(".change-row[data-source=local] button").last().click();
    await button("Comentar linha").click();
    await p.locator(".diff-card .cm-review-input").fill("Second file note");
    await button("Guardar comentário").click();
    await p.locator(".change-row[data-source=local] button").first().click();
    await button("Editar "+service).click();
    const editor = p.locator(".code-editor .cm-content");
    await editor.click();
    await editor.press("Control+End");
    const marker = p.locator(".code-editor .cm-review-gutter .cm-gutterElement:visible");
    const field = p.locator(".code-editor .cm-review-input");
    await marker.nth(-3).click();
    await field.fill("Nota inicial");
    assert.deepEqual(await calls("pty_write"),[]);
    await p.evaluate(fail=>{
      const api=window.__TAURI_INTERNALS__, invoke=api.invoke;
      window.sent=[];
      api.invoke=async(cmd,args,...rest)=>{
        if(cmd==="pty_write"){
          window.sent.push({id:args.id,data:args.data});
          if(window.sent.length===1){
            await new Promise(resolve=>window.releaseReview=resolve);
            if(fail) throw "Falha simulada";
          }
          return;
        }
        return invoke(cmd,args,...rest);
      };
    },mode==="error");
    if(mode==="keep") await button("Mandar agora").click();
    else {
      await p.keyboard.down("Control");
      await p.keyboard.down("Enter");
      await p.keyboard.down("Enter");
      await p.keyboard.up("Enter");
      await p.keyboard.up("Control");
    }
    await p.waitForFunction(()=>!!window.releaseReview);
    await p.locator(".change-notes-bar > button").click();
    assert(await p.getByRole("button",{name:/Mandando/}).isDisabled());
    await button("Voltar").click();
    await p.locator(".cm-review").filter({hasText:"Nota inicial"}).getByText("Editar").click();
    await field.fill("Nota revisada");
    await field.press("Control+Enter");
    if (await button("Mandar agora").isEnabled()) await button("Mandar agora").click();
    if (mode!=="draft") await button("Guardar comentário").click();
    if (mode==="switch") {
      await p.locator('.session-row[data-session="v1"]').click();
      await p.locator('.workspace-frame:not([data-session-id="v2"])').waitFor();
    }
    await p.evaluate(()=>window.releaseReview());
    if(mode!=="error") await p.waitForFunction(()=>window.sent.length>=2);
    await p.waitForTimeout(500);
    if(mode==="switch") {
      assert(!await p.getByText("Nota revisada").count());
      await p.locator('.session-row[data-session="v2"]').click();
      await tab("file:"+service).click();
    }
    const sent = await p.evaluate(()=>window.sent);
    assert.equal(sent.length,mode==="error"?1:2);
    assert.equal(sent[0].id,"v2");
    assert.match(sent[0].data,/Nota inicial/);
    assert.match(sent[0].data,/Second file note/);
    assert.match(sent[0].data,/FrsServiceTests.cs/);
    assert.doesNotMatch(sent[0].data,/Nota revisada/);
    if (mode==="draft") assert.equal(await field.inputValue(),"Nota revisada");
    else await p.locator(".code-editor .cm-review-text").filter({hasText:"Nota revisada"}).first().waitFor();
    assert.equal(await p.locator(".review-quote").filter({hasText:"Second file note"}).count(),mode==="error"?1:0);
  },"local",1440);
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
