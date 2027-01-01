// Prévia local com dados fictícios. Requer Playwright e Chromium, como screenshots.mjs.
// npm run dev:me   e, em outro terminal,   node scripts/base-notices-preview.mjs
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
  const me = !process.argv.includes("--personal");
  const button = name => page.getByRole("button", { name, exact: true });
  const openDetails = async () => {
    const toggle = page.locator(".task-details-btn");
    await toggle.waitFor();
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.press("Enter");
  };
  const nav = page.locator(".nav-automations");
  const calls = key => page.evaluate(k => window.__calls[k] ?? 0, key);
  for (const width of [900, 1380]) {
    await page.setViewportSize({width, height: width === 900 ? 600 : 830});
    url.search = "?retomar&baseNotice&automacoes";
    await page.goto(url.href);
    await button("Tarefas").press("Enter");
    const base = page.locator(".task-card").filter({hasText:"PI-6037"});
    const notice = base.getByRole("button",{name:/Abrir Detalhes · Conflito · 2 commits atrás de develop/});
    await notice.waitFor();
    assert.equal(await base.count(),1);
    if (width === 900) {
      await page.locator(".sidebar[data-collapsed]").waitFor();
    }
    if (me) {
      await page.locator(".page-header .pick").last().click();
      await page.getByRole("menuitemradio",{name:/PI-5877/}).click();
      await notice.waitFor();
    }
    await notice.press("Enter");
    const summary = page.locator(".base-notice");
    await summary.getByText(/Conflito · 2 commits atrás de develop/).waitFor();
    assert(await summary.evaluate(e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().top>=0));
    await page.locator(".base-notice:focus").waitFor();
    assert.equal(await calls("pty_write"),0);
    await page.keyboard.press("Tab");
    assert(await page.evaluate(()=>!document.activeElement?.closest(".xterm")));
    await page.keyboard.press("Shift+Tab");
    assert.equal(await calls("pty_write"),0);
    assert.equal(await calls("poll_review_rules"),0);
    if (!me) assert.deepEqual(await page.evaluate(()=>Object.keys(window.__calls).filter(k=>k.startsWith("mepro_"))),[]);
    if (await page.locator(".sidebar[data-collapsed]").count()) await page.locator(".sidebar-top button").first().click();
    await page.locator(".sidebar button").filter({hasText:"Precisa de você"}).first().press("Enter");
    const row = page.locator('.inbox-item[title*="PI-6037"]');
    await row.getByText("Conflito de merge").waitFor();
    assert.equal(await row.count(),1);
    await nav.press("Enter");
    const openModes = async () => {
      await page.locator("#entry-own-base").click();
    };
    await openModes();
    const rule = page.locator("#auto-base");
    const mode = name => rule.locator(".auto-modes").getByRole("button",{name,exact:true});
    const turned = name => rule.locator('.auto-modes [aria-pressed="true"]').getByText(name,{exact:true}).waitFor({state:"attached"});
    // As duas mudanças são confirmadas no contexto.
    await mode("Desligada").click();
    await rule.locator(".auto-confirm .btn-accent").click();
    await turned("Desligada");
    await mode("Perguntar").click();
    await rule.locator(".auto-confirm").getByText(/Ao abrir os Detalhes/).waitFor();
    await rule.locator(".auto-confirm").getByRole("button",{name:"Ligar"}).press("Enter");
    await turned("Perguntar");
    // Automações volta para Precisa de você, de onde saiu; de lá, Esc volta para a tarefa.
    await page.locator(".auto-back").click();
    await page.keyboard.press("Escape");
    await row.waitFor();
    await page.keyboard.press("Escape");
    await summary.getByText(/2 commits atrás de develop/).waitFor();
    assert.equal(await calls("pty_write"),0);
    assert.equal(await calls("poll_review_rules"),0);
    await nav.press("Enter");
    await openModes();
    // De um modo para outro, sem passar por Desligada.
    await mode("Automática").click();
    await rule.locator(".auto-confirm").getByText(/5 minutos/).waitFor();
    const prior = await calls("checkBase");
    await rule.locator(".auto-confirm").getByRole("button",{name:"Ligar no automático"}).press("Enter");
    await turned("Automática");
    await page.waitForFunction(n=>window.__calls.checkBase>n,prior);
    await button("Tarefas").click();
    await base.getByText("Conflito de merge",{exact:true}).waitFor();
    assert.equal(await notice.count(),0);
    assert.equal(await calls("poll_review_rules"),0);
    assert.equal(await calls("pty_write"),0);
    console.log("Base notices, summary, conflict, ask and no automatic dispatch OK",width);
  }
  url.search = "?retomar&baseNotice&stale-base";
  await page.goto(url.href);
  await button("Tarefas").click();
  const card = page.locator(".task-card").filter({hasText:"PI-6037"});
  await card.locator(".task-open").press("Enter");
  await openDetails();
  const unknown = page.locator(".base-notice").getByText("Não foi possível conferir a base");
  await unknown.waitFor();
  await page.getByText("A develop avançou no GitLab. Rode git fetch para contar os commits").waitFor();
  await button("Conferir novamente").press("Enter");
  await page.waitForFunction(()=>window.__calls.checkBase >= 2);
  await unknown.waitFor();
  assert.equal(await calls("pty_write"),0);
  assert.equal(await page.locator(".details-rows").filter({hasText:"↓"}).count(),0);
  for (const scenario of ["failed-summary", "failed-lookup"]) {
    url.search = "?retomar&baseNotice&" + scenario;
    await page.goto(url.href);
    await button("Tarefas").click();
    await page.locator(".board-search input").fill("6037");
    await card.locator(".task-open").click();
    await page.waitForFunction(()=>window.__calls.git_summary > 0);
    if (scenario === "failed-summary") await page.waitForFunction(()=>window.__calls.checkBase > 0);
    await unknown.waitFor();
    if (scenario === "failed-lookup") {
      await button("Conferir novamente").click();
      await page.locator(".base-notice").getByText(/2 commits atrás de develop/).waitFor();
    }
    assert.equal(await calls("pty_write"),0);
  }
  url.search = "?retomar&baseNotice&merged-base";
  await page.goto(url.href);
  await button("Tarefas").press("Enter");
  // Com QA no fluxo, o merge não encerra a tarefa; sem ele, sobra arquivar. Nos dois, ela sai do quadro.
  const after = page.locator('[aria-controls="tasks-after"]');
  if (await after.getAttribute("aria-expanded") === "false") await after.press("Enter");
  const merged = page.locator("#tasks-after .rail-item").filter({hasText:"PI-6037"});
  await merged.waitFor();
  assert.equal(await card.count(),0);
  if (me) {
    await merged.hover();
    await merged.getByRole("button",{name:/^Mais ações/}).click();
    await page.getByRole("menuitem",{name:/Arquivar/}).waitFor();
    await page.keyboard.press("Escape");
  } else await merged.getByRole("button",{name:/^Arquivar/}).waitFor();
  assert.equal(await merged.getByText(/atrás de develop/).count(),0);
  assert.equal(await calls("checkBase"),0);
  console.log("Stale base, manual retry and merged MR cleanup option OK");
  await page.clock.install();
  for (const mode of ["auto","ask"]) {
    url.search = "?retomar&baseNotice&behind-only&" + mode;
    await page.goto(url.href);
    await button("Tarefas").click();
    await card.locator(".task-open").click();
    const summary = page.locator(".base-notice");
    await summary.getByText(/2 commits atrás de develop/).waitFor();
    const before = await calls("checkBase");
    await page.evaluate(() => {
      const baseSha = "b".repeat(40);
      window.__gitSummary = {branch:"feature/PI-6037",base:"develop",baseRef:"refs/remotes/origin/develop",
        headSha:"d".repeat(40),baseSha,remoteSha:baseSha,counted:true,ahead:1,behind:0,files:[]};
      window.__baseRead = result => new Promise(resolve => {
        window.__release = () => resolve({...result,comparisons:{r7:window.__gitSummary}});
      });
    });
    await page.clock.fastForward(30_200);
    await summary.getByText("Conferindo a base…").waitFor();
    await page.waitForFunction(()=>!!window.__release);
    await page.evaluate(()=>window.__release());
    await summary.getByText("Em dia com develop").waitFor();
    await page.clock.fastForward(31_000);
    assert.equal(await calls("checkBase"),before+1);
    assert.equal(await calls("pty_write"),0);
    console.log("Local update without a push rechecked once", mode);
  }
  url.search = "?retomar&baseNotice&behind-only&two-tasks";
  await page.goto(url.href);
  await button("Tarefas").click();
  const delay = card.getByRole("button",{name:/Abrir Detalhes · 2 commits atrás/});
  await delay.waitFor();
  const second = page.locator(".task-card").filter({hasText:"PI-6034"});
  await second.getByRole("button",{name:/Abrir Detalhes · 2 commits atrás/}).waitFor();
  await page.evaluate(() => {
    const previous = window.__review;
    window.__review = branch => branch === "feature/PI-6034" ? {...previous(branch),conflict:true} : previous(branch);
    window.__baseRead = result => new Promise(resolve => {
      window.__compared = Object.keys(result.comparisons);
      window.__release = () => resolve(result);
    });
  });
  await page.clock.fastForward(61_000);
  await page.waitForFunction(()=>!!window.__release);
  assert.equal(await delay.count(),1,"unchanged task lost its notice during another lookup");
  assert.deepEqual(await page.evaluate(()=>window.__compared),["r6"]);
  await page.evaluate(()=>window.__release());
  await second.getByRole("button",{name:/Abrir Detalhes · Conflito/}).waitFor();
  await page.evaluate(() => {
    window.__baseRead = result => ({...result,comparisons:{},temporary:["r7","r6"]});
  });
  const beforeFailure = await calls("checkBase");
  await page.clock.fastForward(301_000);
  await page.waitForFunction(n=>window.__calls.checkBase>n,beforeFailure);
  await card.getByText(/Última leitura/).waitFor();
  await page.evaluate(()=>delete window.__baseRead);
  await page.clock.fastForward(31_000);
  await delay.waitFor();
  assert.equal(await card.getByText(/Última leitura/).count(),0);
  assert.equal(await calls("pty_write"),0);
  console.log("Another task changed, then a temporary failure recovered without losing the first notice");
  await page.evaluate(() => {
    window.__baseRead = result => ({...result,comparisons:{},temporary:["r7","r6"]});
  });
  await page.clock.fastForward(301_000);
  await card.getByText(/Última leitura/).waitFor();
  await page.clock.fastForward(61_000);
  await card.getByText(/Última leitura/).waitFor({state:"detached"});
  assert.equal(await delay.count(),0);
  console.log("Expired network failure no longer counts as a decision");
  url.search = "?retomar&baseNotice&behind-only";
  await page.goto(url.href);
  await button("Tarefas").click();
  const single = card.getByRole("button",{name:/Abrir Detalhes · 2 commits atrás/});
  await single.waitFor();
  await page.evaluate(() => {
    window.__baseRead = result => {
      const sum = result.comparisons.r7;
      result.comparisons.r7 = {...sum,remoteSha:"c".repeat(40),counted:false,behind:0};
      return result;
    };
  });
  await page.clock.fastForward(301_000);
  const lower = /pelo menos 2 commits atrás de develop/;
  await card.getByRole("button",{name:/^Abrir Detalhes · .*pelo menos 2 commits atrás de develop/}).click();
  const panel = page.locator(".base-notice");
  await panel.getByText("A develop avançou no GitLab. Rode git fetch para contar os commits").waitFor();
  await panel.getByText(lower).waitFor();
  assert.equal(await panel.getByText(/Em dia/).count(),0);
  await page.evaluate(()=>delete window.__baseRead);
  await button("Conferir novamente").click();
  await panel.getByText("2 commits atrás de develop",{exact:true}).waitFor();
  await button("Tarefas").click();
  assert.equal(await single.count(),0);
  for (const conflict of [true,false,true]) {
    const n = await calls("checkBase");
    await page.evaluate(conflict => {
      const previous = window.__review;
      window.__review = branch => branch === "feature/PI-6037" ? {...previous(branch),conflict} : previous(branch);
    },conflict);
    await page.clock.fastForward(61_000);
    await page.waitForFunction(n=>window.__calls.checkBase>n,n);
    if (conflict) {
      await card.getByRole("button",{name:/Abrir Detalhes · Conflito/}).click();
      await panel.getByText(/Conflito · 2 commits/).waitFor();
      await button("Tarefas").click();
    }
    assert.equal(await card.getByRole("button",{name:/Abrir Detalhes ·/}).count(),0);
  }
  console.log("Stale reference retained the last distance and a new conflict was announced again");
  url.search = "?retomar&baseNotice&no-base";
  await page.goto(url.href);
  await button("Tarefas").click();
  await card.locator(".task-open").click();
  await panel.locator(".summary-sub:not(.summary-warn)").filter({hasText:"Sem MR e sem base definida"}).waitFor();
  assert.equal(await calls("checkBase"),0);
  assert.equal(await calls("pty_write"),0);
  console.log("Old task without a base stays neutral");
  url.search = "?retomar&baseNotice&handling-base";
  await page.goto(url.href);
  await button("Tarefas").click();
  await card.getByRole("button",{name:/Abrir Detalhes · Conflito/}).waitFor();
  await page.evaluate(()=>window.preview.activity("r7","working"));
  const now = page.locator('[aria-controls="tasks-now"]');
  if (await now.getAttribute("aria-expanded") === "false") await now.click();
  await page.locator(".now-tile").getByText("Resolvendo conflito",{exact:true}).waitFor();
  assert.equal(await card.getByRole("button",{name:/Abrir Detalhes ·/}).count(),0);
  await page.evaluate(()=>window.preview.activity("r7","idle"));
  await card.getByRole("button",{name:/Abrir Detalhes · Conflito/}).waitFor();
  assert.equal(await calls("pty_write"),0);
  console.log("Conflict handling shows as working until idle");
  await card.getByRole("button",{name:/Abrir Detalhes · Conflito/}).click();
  await panel.getByText(/Conflito · 2 commits/).waitFor();
  await button("Tarefas").click();
  const conflictReads = await calls("checkBase");
  await page.evaluate(() => {
    const previous = window.__review;
    window.__review = branch => branch === "feature/PI-6037" ? {...previous(branch),conflict:false} : previous(branch);
  });
  await page.clock.fastForward(61_000);
  await page.waitForFunction(n=>window.__calls.checkBase>n,conflictReads);
  await page.locator("[data-stage=review] .task-card").filter({hasText:"PI-6037"}).waitFor();
  assert.equal(await card.getByRole("button",{name:/Abrir Detalhes ·/}).count(),0);
  console.log("Resolving an acknowledged conflict does not repeat the same delay");
  url.search = "?retomar&baseNotice&no-base&new-worktree";
  await page.goto(url.href);
  await page.locator("button.tree-heading").filter({ hasText: "Projetos" }).click();
  await button("Nova tarefa em meweb").press("Enter");
  await page.locator("#task-entry").fill("Conferir estoque");
  await page.locator(".new-task-dialog .btn-accent").click();
  await page.waitForFunction(()=>window.__calls.worktree_create === 1);
  await openDetails();
  await page.locator(".base-notice").getByText("2 commits atrás de develop",{exact:true}).waitFor();
  assert.equal(await calls("pty_write"),0);
  console.log("New task dialog uses the resolved worktree base before its first MR");
  url.search = "?retomar&baseNotice&push-recheck";
  await page.goto(url.href);
  await button("Tarefas").click();
  const conflictAlert = card.getByRole("button",{name:/Abrir Detalhes · Conflito/});
  await conflictAlert.click();
  await panel.getByText(/Conflito · 2 commits/).waitFor();
  await button("Tarefas").click();
  await page.evaluate(() => {
    const headSha = "d".repeat(40);
    const previous = window.__review;
    window.__review = branch => branch === "feature/PI-6037"
      ? {...previous(branch),headSha,...window.__mergeCheck} : previous(branch);
    window.__baseRead = result => {
      result.comparisons.r7.headSha = headSha;
      return result;
    };
  });
  for (const [conflict,conflictChecked,expected] of [
    [true,true,false], [false,false,false], [true,true,false], [false,true,false], [true,true,true],
  ]) {
    const prior = await calls("checkBase");
    await page.evaluate(check => { window.__mergeCheck = check; },{conflict,conflictChecked});
    await page.clock.fastForward(61_000);
    await page.waitForFunction(n=>window.__calls.checkBase>n,prior);
    await page.clock.runFor(100);
    assert.equal(await conflictAlert.count(), Number(expected), "a pending merge check cannot clear the acknowledgement");
  }
  assert.equal(await calls("pty_write"),0);
  console.log("Push and pending merge check preserve acknowledgement until a confirmed resolution");
  url.search = "?retomar&baseNotice&pending-lookup";
  await page.goto(url.href);
  await page.waitForFunction(()=>!!window.__releaseLookup);
  await button("Tarefas").click();
  await card.locator(".task-open").click();
  await openDetails();
  await panel.waitFor();
  assert.match(await panel.innerText(),/Conferindo a base…/);
  assert.equal(await panel.locator(".summary-warn").count(),0);
  assert.equal(await calls("checkBase"),0);
  await page.evaluate(()=>window.__releaseLookup());
  await panel.getByText(/Conflito · 2 commits/).waitFor();
  console.log("First MR lookup stays neutral until the result arrives");
  url.search = "?retomar&baseNotice&behind-only&two-tasks&polling";
  await page.goto(url.href);
  await button("Tarefas").click();
  await card.getByRole("button",{name:/Abrir Detalhes · 2 commits/}).waitFor();
  await page.evaluate(()=>{
    const previous = window.__review;
    window.__review = branch => branch === "feature/PI-6034" ? {...previous(branch),conflict:true} : previous(branch);
    window.__batches = [];
    window.__baseRead = result => {
      window.__batches.push(Object.keys(result.comparisons).sort());
      return result;
    };
  });
  for (let minute = 1; minute <= 11; minute++) {
    await page.clock.fastForward(60_000);
    await page.clock.runFor(250);
  }
  assert.deepEqual(await page.evaluate(()=>window.__batches),[["r6"],["r7"],["r6","r7"]]);
  console.log("After a one-task refresh periodic checks regroup without an early read");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
