import { prepareSession, conversation } from "./chat-summary.mjs";
import { installFiles } from "./changes.mjs";

// Install on the loopback preview before the first review poll. No native commands.
function installShip(config) {
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  const s = window.shipping = { head:"a".repeat(40), tree:"t1", calls:[], done:[], ...config };
  const origin = () => JSON.stringify([s.server,s.owner ?? "alpha",s.repo]);
  if (s.poll) {
    const interval = window.setInterval.bind(window);
    window.setInterval = (fn,delay,...args) => {
      if (delay === 60_000) (s.ticks ??= []).push(fn);
      return interval(fn,delay,...args);
    };
  }
  api.invoke = async (cmd,args,...rest) => {
    const run = () => invoke(cmd,args,...rest);
    if (cmd === "review_status") {
      const originId = origin();
      if (s.lookup === "error") throw "Consulta indisponível";
      if (s.lookup === "hold") {
        const others = s.lookupRelease;
        await new Promise(resolve => s.lookupRelease = () => { others?.(); resolve(); });
      }
      if (s.lookup === "none" || s.lookup === "hold") return {originId, cr:null};
      const cr = (await run())?.cr ?? (s.lookup === "own" && args.branch.startsWith("feature/LOJA-142") ?
        {provider:"github", number:18, title:"Ajuste do desconto", state:"open", targetBranch:"develop",
          headSha:s.head, ci:"passed", comments:0, approvedBy:[], webUrl:"https://example.test/pr/18"} : null);
      if (cr && s.lookup === "merged") return {originId,cr:{...cr,state:"merged"}};
      if (cr && s.lookup === "other") return {originId,cr:{...cr,gitlab:{...cr.gitlab,role:"other"}}};
      return {originId,cr};
    }
    if (cmd === "github_status" && s.noToken) return null;
    if (cmd === "ship_info") {
      const originId = origin();
      const fail = s.failInfo, repo = s.repo, owner = s.owner ?? "alpha", server = s.server ?? "git.example.test";
      if (s.holdInfo) await new Promise(resolve => s.infoRelease = resolve);
      if (fail) throw "Destino indisponível";
      const info = await run();
      const label = server+"/"+owner+"/"+(repo ?? info.repo);
      const destination = s.noDestination ? null : {id:label+"-id",label};
      return {...info, ...(repo ? {repo} : {}), provider:s.separate ? null : info.provider,
        originId, destination, branches:["develop","release/26.12","master","main"]};
    }
    if (cmd === "git_committed_changes" && s.newBranch) return {...await run(), files:[]};
    if (cmd === "git_summary") {
      const summary = await run();
      if (s.failRead) throw "HEAD indisponível";
      if (s.holdHead) await new Promise(resolve => s.headRelease = resolve);
      return {...summary, branch:s.wrongBranch ? "other" : summary.branch, headSha:s.head};
    }
    if (cmd === "fs_read_file" && args.forDiff) {
      const blob = s.unverified ? null : args.path.endsWith("Tests.cs") ? s.tree : "same";
      return {...await run(),blob};
    }
    if (cmd === "git_changes") {
      if (s.unavailable) throw "Não foi possível listar";
      const files = (await run()).filter(f => !s.done.includes(f.path));
      return s.prefix ? [...files.map(f=>({...f,path:"scope/"+f.path})),{path:"other/secret",status:"M"}] : files;
    }
    if (cmd === "git_local_stats") {
      const fail = s.failStats, added = {t2:13,t3:14}[s.tree], stats = await run();
      if (added && stats.files[1]) stats.files[1].added = added;
      if (s.holdStats) await new Promise(resolve => (s.statsRelease ??= []).push(resolve));
      if (fail) throw "Sem estatísticas";
      return {...stats,prefix:s.prefix ? "scope/" : ""};
    }
    if (cmd === "ship_snapshot") {
      // The file changes after the totals were read and before the tree is.
      if (s.nextTree) [s.tree, s.nextTree] = [s.nextTree, undefined];
      const tree = s.tree;
      if (s.holdSnapshot) await new Promise(resolve => s.snapshotRelease = resolve);
      if (s.failSnapshot) throw "Falha de leitura";
      // Only the tests file changes with the tree. "t4" keeps the totals of "t1".
      // "gone" is still listed by Git but adds nothing to the commit. Neither does a file already committed.
      const gone = [...s.gone ?? [], ...s.done], files = args.paths ?? (await api.invoke("git_changes",args)).map(f=>f.path);
      return {tree, files:files.filter(path=>!gone.includes(path)).map(path=>({path, id:"100644 "+(path.endsWith("Tests.cs") ? tree : "same")}))};
    }
    if (["git_commit_all","git_push","change_request_open"].includes(cmd)) {
      s.calls.push({cmd,...args});
      if (s.hold === cmd) await new Promise(resolve => s.release = resolve);
      if (cmd === "git_commit_all") {
        if (s.stale || args.tree !== s.tree) {
          s.tree = "t2";
          throw new Error("Os arquivos mudaram desde que você conferiu.");
        }
        s.done.push(...(args.paths ?? args.expected).map(p=>p.replace(/^scope\//,"")));
        if (s.lostCommit) throw "Resposta perdida";
        return "a3f09d1";
      }
      if (cmd === "git_push") {
        if (s.lostPush) throw "Resposta perdida";
        if (s.failPush) throw "O push falhou: sem conexão";
        return;
      }
      if (s.failOpenPush) throw "O push falhou: sem conexão";
      if (s.lostOpen) throw "A conexão caiu durante a abertura";
      if (s.otherAddress) return {created:false,url:null,note:"O GitLab devolveu outro endereço de MR. Confira o pedido no GitLab."};
      if (s.noToken || s.fallback) return {created:false,url:"https://example.test/new",note:"Confira na página."};
      if (s.exists) return {created:true,url:null,note:"Já existia um PR desta branch."};
      return {created:true,url:"https://example.test/request",note:null};
    }
    return run();
  };
}

export async function activity(page, id, status) {
  await page.evaluate(async ({id,status}) => {
    const {emit} = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    const {launch} = window.__spawns.find(s=>s.id===id);
    await emit("pty://activity",{id, launch, instance:"fixture-"+id, status,
      tool:status === "working" ? "Bash" : null, subagents:0});
  },{id,status});
  await page.locator('.session-area [data-tab="agent"] .session-busy').waitFor({state:status==="working"?"visible":"hidden"});
}

export async function showShip(page, url, me, config = {}, theme = "noite", folded = page.viewportSize().width === 900) {
  const origin = new URL(url);
  if (origin.protocol !== "http:" || !["127.0.0.1","localhost"].includes(origin.hostname) || origin.pathname !== "/dev/preview.html")
    throw new Error("Only the local preview is supported");
  const id = me ? "r6" : "v1";
  const options = JSON.stringify(["done",me,theme,folded]);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort());
  await page.route("**/dev/preview.html?html-proxy*", route => route.fulfill({
    contentType:"text/javascript",
    body:'import "/dev/mock.ts"; ('+prepareSession.toString()+')(...'+options+'); ('+installFiles.toString()+')('+!!config.clean+'); ('+
      installShip.toString()+')('+JSON.stringify(config)+'); await import("/src/main.tsx");',
  }));
  await page.goto(url+(me ? "?demo&cards" : "?vitrine"));
  await page.locator(".task-header h1").waitFor();
  if (me && !(await page.locator(".task-header").innerText()).includes("FRS")) {
    await page.keyboard.press("Control+Shift+B");
    await page.locator('[data-task="r6"] .task-open').click();
  }
  await page.waitForFunction(id=>window.__spawns?.some(s=>s.id===id),id);
  await page.locator('.session-area [data-tab="chat"]').click();
  // The demo marks this session as working 400 ms after it opens. Finishing before that leaves it stuck.
  if (me) await page.locator('.session-area [data-tab="agent"] .session-busy').waitFor();
  await activity(page,id,"finished");
  await page.evaluate(({id,entries})=>window.preview.transcript(id,entries,true),{id,entries:conversation("done",me)});
  await page.locator('.session-area [data-tab="changes"]').click();
  await page.getByRole("button",{name:"Atualizar árvore e alterações"}).click();
  await page.locator(".ship-footer").waitFor();
  await page.evaluate(()=>document.fonts.ready);
  return id;
}
