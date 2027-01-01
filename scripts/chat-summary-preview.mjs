// Vite dev/preview.html, local mock IPC only. Set PREVIEW_URL and use --personal for Maestro.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { showSession } from "./fixtures/chat-summary.mjs";

const require = createRequire(import.meta.url);
let chromium;
try { chromium = require("playwright").chromium; } catch { chromium = require("playwright-core").chromium; }
const me = !process.argv.includes("--personal");
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost","127.0.0.1"].includes(url.hostname) && url.protocol === "http:" && url.pathname === "/dev/preview.html");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  if (me) for (const width of [900, 1440]) {
    await citationPermission(width);
    for (const scenario of ["restore", "header", "503", "403", "account"]) await qaRemoved(width, scenario);
    await qaPermission(width);
    await qaDraft(width);
  }
  await destinations();
  await pausedReview();
  for (const scene of ["review", "card", "done", "queue", "queue-wide", "qa", "permission"]) {
    const moment = scene === "queue-wide" ? "queue" : scene;
    const small = ["queue", "qa", "permission"].includes(scene);
    const page = await browser.newPage({ viewport: small ? { width: 900, height: 600 } : { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.setDefaultTimeout(9000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin === url.origin) return route.continue();
      errors.push("External request");
      return route.abort();
    });
    await showSession(page, url.href, moment, me, "grafite", small);
    const marks = page.locator(".chat-history-mark");
    const summary = page.locator(".task-summary");
    const tab = id => page.locator('.session-area [data-tab="' + id + '"]');
    const initial = await page.evaluate(() => window.__spawns.length);
    assert.equal(await marks.count(), moment === "card" ? 2 : 4);
    const queue = page.locator(".chat-queue");
    const queueTop = moment === "queue" ? (await queue.boundingBox()).y : null;
    await marks.first().hover();
    assert(await marks.first().locator(".chat-history-card").isVisible());
    await marks.first().press("End");
    assert(await marks.last().evaluate(el => document.activeElement === el));
    await marks.last().press("ArrowUp");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.equal(await marks.first().getAttribute("aria-current"), "true");
    for (const selector of [".chat-scroll", ".task-summary .summary"]) {
      const width = await page.locator(selector).evaluate(el => {
        const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
        return parseFloat(getComputedStyle(el, "::-webkit-scrollbar").width) - parseFloat(thumb.borderLeftWidth) - parseFloat(thumb.borderRightWidth);
      });
      assert.equal(width, 4);
    }
    assert(await summary.evaluate(el => {
      const footer = el.querySelector(".task-summary-footer").getBoundingClientRect();
      return footer.bottom <= el.closest(".session-side").getBoundingClientRect().bottom + 1;
    }), "model and context clipped");
    assert.equal(await summary.locator('[data-fold="history"]').getAttribute("data-open"), "false");
    assert.equal(await summary.locator('[data-fold="activity"]').count(), 0);
    if (me) {
      await summary.locator(".stage-card").getByText("PI-6034", { exact: true }).waitFor();
      if (moment === "qa") {
        await summary.getByText("Retorno do QA", { exact: true }).waitFor();
        assert.equal(await summary.locator('[data-fold="task"]').getAttribute("data-open"), "false");
        assert.match(await summary.innerText(), /Integrado em develop/);
        await summary.locator(".stage-return").getByText("Analisar com Claude").waitFor();
      } else if (moment === "card") {
        assert.match(await summary.innerText(), /Lívia Rocha/);
        assert.match(await summary.innerText(), /PI-6023/);
        assert.match(await summary.innerText(), /PI-5877/);
      } else {
        await summary.getByText("2 em aberto").waitFor();
        const text = await summary.innerText();
        assert(text.indexOf("#981") >= 0 && text.indexOf("#981") < text.indexOf("Marina Lopes"));
        assert(text.indexOf("Rafael Costa") < text.indexOf("Plano do Claude"));
        assert.match(text, /FrsService.cs:142/);
        assert(await summary.locator(".thread-location").first().evaluate(el =>
          Math.abs(el.firstElementChild.getBoundingClientRect().top - el.lastElementChild.getBoundingClientRect().top) < 10));
        assert(await summary.locator(".stage-comments .mono").first().evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          "file and line must be readable");
      }
    } else {
      assert.equal(await summary.locator(".stage-card").count(), 0);
      assert.doesNotMatch(await summary.innerText(), /ME\.PRO|Retorno do QA/);
    }
    if (me && ["review", "card", "qa"].includes(moment)) {
      const history = summary.locator('[data-fold="history"]');
      if (moment === "card") assert.doesNotMatch(await history.innerText(), /novidade/);
      else {
        const label = "2 novidades";
        await history.getByText(label).waitFor();
        await history.locator("> button").click();
        assert((await history.innerText()).includes(label));
        await history.getByText("Marcar como visto").click();
        await history.getByText(label).waitFor({ state: "hidden" });
      }
      if (moment === "review") {
        const review = summary.locator('[data-fold="pr"] > button');
        await review.click();
        for (const [step, part] of [["CI", "ci"], ["Comentários", "comments"]]) {
          await page.keyboard.press("Control+Shift+B");
          await page.locator(".tasks .board-search input").fill("!418");
          await page.locator('.task-card[data-task="r6"]').getByRole("button", { name: new RegExp("^" + step + ":") }).click();
          await summary.locator('[data-fold="pr"][data-open="true"] [data-part="' + part + '"]:focus').waitFor();
        }
        const comments = summary.locator('[data-part="comments"]');
        await comments.click();
        assert.equal(await summary.locator(".board-threads").count(), 0);
        await comments.click();
        await summary.locator(".stage-run").click();
        await page.locator('.session-area [data-tab="terminal"][aria-selected="true"], .session-area [data-tab="terminal"][aria-pressed="true"]').waitFor();
        await tab("chat").click();
        await summary.locator(".stage-changes").click();
        await page.locator('.session-side [data-tab="changes"][aria-selected="true"]').waitFor();
        await page.locator('.session-side [data-tab="summary"]').click();
      }
    }
    if (moment === "done") {
      assert.match(await summary.locator('[data-fold="task"]').innerText(), /3 de 3/);
      assert.equal(await summary.locator('.summary-todos [data-s="completed"]').count(), 3);
      assert.match(await page.locator(".chat-col").innerText(), /12 testes passaram localmente/);
      assert.doesNotMatch(await page.locator(".chat-batch").last().innerText(), /testes passaram/);
      await page.locator(".chat-local-result").getByText(/12 testes passaram/).click();
      await page.locator(".chat-tools").getByText("dotnet test", { exact: true }).first().waitFor();
    }
    if (moment === "review" || moment === "queue") {
      assert.equal(await page.locator(".chat-run").count(), 1);
      assert.equal(await page.locator(".chat-col .chat-status").count(), 0);
      assert.equal(await page.locator(".chat-col").getByText("Parar", { exact: true }).count(), 1);
      assert.match(await page.locator(".chat-col").innerText(), /2 testes falharam localmente/);
      assert.doesNotMatch(await page.locator(".chat-col").innerText(), /Atualizou a lista de tarefas/);
      const compose = page.locator(".chat-composer");
      assert.equal((await compose.boundingBox()).height, small ? 78 : 87);
      assert.doesNotMatch(await compose.locator("textarea").getAttribute("placeholder"), /fila/i);
    }
    if (moment === "queue") {
      const queued = page.locator("[data-queued]");
      assert.equal((await queue.boundingBox()).y, queueTop);
      const box = await queue.boundingBox();
      assert.equal(box.y + box.height, (await page.locator(".chat-composer").boundingBox()).y);
      assert(await queue.evaluate(el => !!el.closest(".chat-dock")));
      const field = page.locator(".chat-composer textarea");
      await field.fill("linha 1\nlinha 2\nlinha 3");
      const messages = Array.from({ length: 18 }, (_, i) =>
        "Amostra longa " + i + "\n" + "pedido ".repeat(50) + (i === 17 ? "Metade do pedido\n" : "") +
        "texto ".repeat(50) + (i === 17 ? "Último trecho" : ""));
      const updateQueue = (operation, texts) => page.evaluate(([id, operation, texts]) =>
        window.preview.transcript(id, texts.map(text => ({ type: "queue", operation, text }))), [me ? "r6" : "v1", operation, texts]);
      await updateQueue("enqueue", messages);
      await queued.nth(18).waitFor();
      assert(await queue.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= innerHeight / 4));
      const beforeScroll = await queue.boundingBox();
      const checkJump = async () => {
        const jump = page.locator(".chat-to-end");
        await jump.waitFor();
        const bounds = await jump.evaluate(el => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect();
          return { jump: el.getBoundingClientRect().bottom, scroll: rect(".chat-scroll").bottom,
            queue: rect(".chat-queue").top, draft: rect(".chat-composer").top };
        });
        assert(bounds.jump <= Math.min(bounds.scroll, bounds.queue, bounds.draft), JSON.stringify(bounds));
      };
      await page.locator(".chat-scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
      await marks.first().press("Enter");
      assert.deepEqual(await queue.boundingBox(), beforeScroll);
      await checkJump();
      assert(await field.evaluate(el => el.getBoundingClientRect().bottom < innerHeight));
      await page.keyboard.press("Control+f");
      const search = page.locator(".chat-find input");
      await search.fill("Amostra longa ");
      await page.getByText("1 de 18", { exact: true }).waitFor();
      await search.press("Enter");
      await page.getByText("2 de 18", { exact: true }).waitFor();
      for (const term of ["Último trecho", "Amostra longa 17", "Metade do pedido"]) {
        await search.fill(term);
        await page.waitForFunction(term => {
          const queue = document.querySelector(".chat-queue");
          const match = Array.from(CSS.highlights.get("chat-find-current") ?? [])[0];
          if (match?.toString() !== term) return false;
          const hit = match.getBoundingClientRect();
          const area = queue.getBoundingClientRect();
          return hit.top >= area.top && hit.bottom <= area.bottom;
        }, term);
        await checkJump();
      }
      await queue.evaluate(el => { el.scrollTop = 0; });
      await updateQueue("enqueue", ["Outra mensagem"]);
      await queued.nth(19).waitFor();
      await page.waitForFunction(() => CSS.highlights.has("chat-find-current"));
      assert.equal(await queue.evaluate(el => el.scrollTop), 0);
      await page.keyboard.press("Escape");
      await updateQueue("remove", [...messages, "Outra mensagem"]);
      await queued.nth(1).waitFor({ state: "hidden" });
      assert.equal(await queued.count(), 1);
      assert.equal(await queued.locator("button").count(), 0);
      await page.evaluate(id => window.preview.transcript(id, [{ type: "queue", operation: "enqueue", text: "Confere também a filial que tem configuração própria." }]), me ? "r6" : "v1");
      await queued.nth(1).waitFor();
      assert.equal(await marks.count(), 4);
      for (const [operation, count] of [["dequeue", 1], ["popAll", 0]]) {
        await page.evaluate(([id, operation]) => window.preview.transcript(id, [{ type: "queue", operation }]), [me ? "r6" : "v1", operation]);
        await page.waitForFunction(n => document.querySelectorAll("[data-queued]").length === n, count);
      }
    }
    if (moment === "permission") {
      const request = page.locator(".chat-perm");
      await request.getByRole("button", { name: "Terminal", exact: true }).click();
      await tab("chat").click();
      await request.getByText("Ver alterações").click();
      await page.locator('.session-side [data-tab="changes"][aria-selected="true"]').waitFor();
      await page.locator('.session-side [data-tab="summary"]').click();
      await request.getByText("Recusar…").click();
      await request.locator("textarea").fill("Rever antes");
      await tab("terminal").press("Enter");
      await tab("chat").click();
      assert.equal(await request.locator("textarea").inputValue(), "Rever antes");
    } else {
      const field = page.locator(".chat-composer textarea");
      await field.fill("Aguardando revisão");
      if (moment === "queue") await page.getByText("Entra na fila", { exact: true }).waitFor();
      if (moment === "card") {
        await page.getByRole("button", { name: "Anexar arquivos" }).click();
        await page.locator(".chat-attachment-name").nth(1).waitFor();
      }
      await page.keyboard.press("Control+f");
      const input = page.locator(".chat-find input");
      await input.fill("dotnet test");
      await page.locator(".chat-find-count").filter({ hasText: /1 de/ }).waitFor();
      await input.fill("filial");
      await input.press("Enter");
      await input.press("Shift+Enter");
      await page.keyboard.down("Escape");
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
      assert.equal(await field.evaluate(el => el === document.activeElement), true);
      assert.deepEqual(await page.evaluate(() => window.effects), []);
      await tab("terminal").click();
      await tab("chat").click();
      assert.equal(await field.inputValue(), "Aguardando revisão");
      if (moment === "card") assert.equal(await page.locator(".chat-attachment-name").count(), 2);
    }
    if (moment === "card") {
      const id = me ? "r6" : "v1";
      await page.evaluate(id => window.preview.transcript(id, Array.from({ length: 100 }, (_, i) => ({
        type: "user", uuid: "long-" + i, message: { content: "Mesmo pedido" },
      })), true), id);
      await marks.nth(99).waitFor();
      assert.equal((await marks.last().boundingBox()).height, 16);
      await marks.last().press("Home");
      await marks.first().locator(".chat-history-card").waitFor();
      await page.keyboard.press("Enter");
      assert.equal(await marks.first().getAttribute("aria-current"), "true");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      assert.equal(await marks.last().getAttribute("aria-current"), "true");
      assert.equal(await page.locator('.chat-history-mark[aria-current]').count(), 1);
      await page.evaluate(id => window.preview.transcript(id, [{ type: "user", uuid: "one", message: { content: "Apenas um" } }], true), id);
      await marks.first().waitFor({ state: "hidden" });
    }
    assert.equal(await page.evaluate(() => window.__spawns.length), initial);
    assert.deepEqual(await page.evaluate(() => window.effects), []);
    assert.deepEqual(await page.evaluate(() => window.opened), []);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(scene, "OK");
  }
} finally {
  await browser.close();
}

async function destinations() {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
  await page.route("**/dev/preview.html?html-proxy*", r => r.fulfill({ contentType: "text/javascript",
    body: 'import "/dev/mock.ts"; await import("/scripts/fixtures/summary-destinations.tsx");' }));
  await page.goto(url.href);
  await page.waitForFunction(() => window.render);
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  const events = () => page.evaluate(() => window.events);
  await page.evaluate(() => {
    window.render(1, "ci");
    window.render(2, "ci", true);
  });
  await frames();
  assert.deepEqual(await events(), []);
  await page.evaluate(() => {
    document.querySelector("#elsewhere").focus();
    window.render(2, "ci");
  });
  await frames();
  assert.deepEqual(await events(), [2]);
  assert.equal(await page.evaluate(() => document.activeElement.id), "elsewhere");
  await page.evaluate(() => {
    window.render(3, "comments");
    window.render(3, "comments", false, 419);
  });
  await page.getByText(/revisão mudou/).waitFor();
  await frames();
  assert.deepEqual(await events(), [2, 3]);
  for (const [id, target, selector] of [
    [4, "comments", '[data-part="comments"]'], [5, "review", '[data-fold="pr"] > button'],
    [6, "pr", '[data-fold="pr"] > button'], [7, "task", '[data-fold="data"] > button'],
    [8, "overlap", '[data-fold="overlap"] > button'], [9, "base", "[data-reveal-notice]"],
    [10, "feedback", "[data-reveal-notice]"], [11, "ci", '[data-part="ci"]'],
  ]) {
    await page.evaluate(([id, target]) => window.render(id, target), [id, target]);
    await frames();
    assert.equal(await page.evaluate(selector => document.activeElement.matches(selector), selector), true, target);
    assert.equal((await events()).at(-1), id);
  }
  assert.deepEqual(await events(), [2,3,4,5,6,7,8,9,10,11]);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("summary.folds"))), { pr: false, comments: false });
  assert.deepEqual(errors, []);
  await page.close();
  console.log("destinations OK");
}

async function citationPermission(width) {
  const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
  try {
    await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
    await page.clock.install();
    await showSession(page, url.href, "card", true, "noite", width === 900);
    await page.locator(".chat-composer textarea:visible").fill("Texto meu");
    await page.clock.fastForward(1700);
    const title = page.locator(".stage-card .stage-title");
    await title.focus();
    await page.keyboard.press("Tab");
    const cite = page.getByRole("button", { name: "Citar o card PI-6034 na mensagem" });
    assert(await cite.evaluate(el => el === document.activeElement));
    const reads = await page.evaluate(() => window.__calls.mepro_cards);
    const id = await page.evaluate(() => window.preview.permission("r6", "bash"));
    const request = page.locator(".chat-perm:visible");
    await request.waitFor();
    await cite.waitFor({ state: "detached" });
    await page.clock.fastForward(520);
    const key = width === 900 ? "Enter" : "Escape";
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.deepEqual(await page.evaluate(() => window.effects), []);
    assert.equal(await page.locator(".session-side .summary:focus").count(), 1);
    assert.equal(await title.getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => window.__calls.mepro_cards), reads);
    assert.equal(await page.evaluate(async () => (await import("/src/lib/chatDraft.ts")).readDraft("r6").text), "Texto meu");
    await request.focus();
    await page.keyboard.press(key);
    await page.waitForFunction(() => window.effects.length > 0);
    assert.deepEqual(await page.evaluate(() => window.effects.map(([cmd, id]) => [cmd, id])), [["permission_respond", id]]);
    console.log(`Card citation keeps permission pending ${width} OK`);
  } finally {
    await page.close();
  }
}

async function requestPermission(page) {
  await page.evaluate(async () => {
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    const { launch } = window.__spawns.find(s => s.id === "r6");
    const context = { launch, instance: "fixture-r6" };
    await emit("pty://activity", { ...context, id: "r6", status: "input", tool: null, subagents: 0 });
    await emit("chat://permission", { ...context, session: "r6", id: 6034, toolName: "Bash", toolInput: { command: "exemplo" }, suggestions: null });
  });
  await page.locator(".chat-perm:visible").waitFor();
}

async function qaRemoved(width, scenario) {
  const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
  try {
    await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
    await page.clock.install();
    await showSession(page, url.href, "qa", true, "noite", width === 900);
    await page.locator(".chat-composer textarea:visible").fill("Texto meu");
    const back = page.locator(".stage-return");
    await back.getByRole("button", { name: "Ver retorno no card" }).focus();
    const loss = scenario === "restore" ? "503" : scenario === "header" ? "403" : scenario;
    if (scenario === "header") {
      await page.keyboard.press("Shift+Tab");
      if (width === 1440) await page.keyboard.press("Shift+Tab");
      assert.equal(await page.locator(width === 900 ? ".stage-title:focus" : ".stage-key button:focus").count(), 1);
    } else {
      if (loss !== "account") await page.keyboard.press("Tab");
      if (loss === "503") await page.keyboard.press("Tab");
      assert.equal(await back.locator(":focus").innerText(), loss === "503" ? "Responder" : loss === "403" ? "Analisar com Claude" : "Ver retorno no card");
    }
    async function refresh(error) {
      await page.evaluate(error => {
        window.qaLoss = error;
        window.__changes = [{ key: "PI-6034", fields: true, parent: "PI-6023" }];
      }, error);
      await page.clock.fastForward(128000);
    }
    await refresh(loss);
    if (scenario === "restore") {
      await back.waitFor({ state: "detached" });
      await page.keyboard.press("Tab");
      if (width === 1440) await page.keyboard.press("Tab");
      assert.equal(await page.locator(width === 900 ? ".stage-key button:focus" : ".stage-title:focus").count(), 1);
      await refresh(null);
      await back.waitFor();
    } else if (width === 1440) {
      await back.waitFor({ state: "detached" });
      await page.clock.fastForward(700);
    }
    await requestPermission(page);
    if (scenario !== "restore") await back.waitFor({ state: "detached" });
    if (loss === "403") assert.equal(await page.locator(".stage-card").count(), 0);
    const request = page.locator(".chat-perm:visible");
    await page.clock.fastForward(600);
    const key = width === 900 ? "Enter" : "Escape";
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.deepEqual(await page.evaluate(() => window.effects), []);
    assert.equal(await page.locator(".session-side .summary:focus").count(), 1);
    assert.equal(await page.evaluate(async () => (await import("/src/lib/chatDraft.ts")).readDraft("r6").text), "Texto meu");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".session-side :focus").count(), 1);
    await request.focus();
    await page.keyboard.press(key);
    await page.waitForFunction(() => window.effects.length > 0);
    assert.deepEqual(await page.evaluate(() => window.effects.map(([cmd]) => cmd)), ["permission_respond"]);
    console.log(`QA focus ${scenario} ${width} OK`);
  } finally {
    await page.close();
  }
}

async function qaPermission(width) {
  const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
  await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
  await page.clock.install();
  await showSession(page, url.href, "qa", true, "noite", width === 900);
  const back = page.locator(".stage-return");
  const action = back.getByRole("button", { name: width === 900 ? "Responder" : "Analisar com Claude" });
  await action.focus();
  await page.keyboard.down("Space");
  if (width === 900) {
    await page.evaluate(() => {
      window.qaComment = { author: "Outra pessoa" };
      window.__changes = [{ key: "PI-6034", fields: false, parent: "PI-6023" }];
    });
    await page.clock.fastForward(128000);
    await back.getByText("Outra pessoa").waitFor();
  }
  await requestPermission(page);
  await page.keyboard.up("Space");
  assert.equal(await back.locator(":focus").count(), 1);
  await page.keyboard.press(width === 900 ? "Escape" : "Enter");
  assert.deepEqual(await page.evaluate(() => window.effects), []);
  assert.equal(await page.evaluate(() => window.__calls.mepro_card_page ?? 0), 0);
  await page.close();
  console.log(`QA keeps focus on permission arrival ${width} OK`);
}

async function qaDraft(width) {
  const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
  await page.clock.install();
  await showSession(page, url.href, "qa", true, "noite", width === 900);
  const back = page.locator(".stage-return");
  const composer = page.locator(".chat-composer textarea:visible");
  const analyze = back.getByRole("button", { name: "Analisar com Claude", exact: true });
  assert.match(await back.innerText(), /Paula Nunes/);
  assert.equal(await back.locator("time").innerText(), "14:32");
  assert.equal(await back.locator(".thread-initials").innerText(), "PN");
  const reply = back.getByRole("button", { name: "Responder", exact: true });
  assert.equal((await analyze.boundingBox()).y, (await reply.boundingBox()).y);
  assert.equal(await page.evaluate(() => window.__calls.mepro_card_page ?? 0), 0);
  await composer.fill("Minha pergunta");
  const initial = await page.evaluate(() => window.__spawns.length);
  // A tecla ou o ponteiro começaram em uma versão e terminaram em outra.
  const change = async (comment) => {
    await page.evaluate(value => {
      window.qaComment = value;
      window.__changes = [{ key: "PI-6034", fields: false, parent: "PI-6023" }];
    }, comment);
    await page.clock.fastForward(128000);
  };
  const replacement = { author: "Autora B", at: "2026-12-30T14:33:00", body: "Outro comentário." };
  for (const [button, comment, mouse] of [[analyze, replacement], [reply, {}], [analyze, null], [analyze, {}, true]]) {
    await button.focus();
    if (mouse) {
      const rect = await button.boundingBox();
      await page.mouse.move(rect.x + 8, rect.y + 10);
      await page.mouse.down();
    } else await page.keyboard.down("Space");
    await change(comment);
    if (comment) await back.getByText(comment.author ?? "Paula Nunes").waitFor();
    else await back.locator(".stage-said").waitFor({ state: "detached" });
    if (mouse) await page.mouse.up();
    else await page.keyboard.up("Space");
    assert.equal(await composer.inputValue(), "Minha pergunta");
    assert.equal(await page.locator(".chat-ref").count(), 0);
    assert.equal(await page.evaluate(() => window.__calls.mepro_card_page ?? 0), 0);
  }
  await analyze.focus();
  await page.keyboard.down("Space");
  const news = await page.evaluate(() => window.__calls.mepro_card_news);
  await change({});
  await page.waitForFunction(n => window.__calls.mepro_card_news > n, news);
  await page.keyboard.up("Space");
  await composer.and(page.locator(":focus")).waitFor();
  assert.match(await composer.inputValue(), /^Minha pergunta\n\nInvestigue o retorno do QA no card PI-6034/);
  await analyze.click();
  assert.equal((await composer.inputValue()).match(/Investigue/g).length, 1);
  const refs = page.locator(".chat-ref");
  assert.equal(await refs.count(), 1);
  assert.match(await refs.innerText(), /Paula Nunes/);
  assert.equal(await page.evaluate(() => window.__calls.mepro_card_page ?? 0), 0);
  await reply.focus();
  await page.keyboard.down("Enter");
  const field = page.getByRole("textbox", { name: "Comentar no card PI-6034" });
  await field.and(page.locator(":focus")).waitFor();
  for (let n = 0; n < 4; n++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.equal(await field.inputValue(), "");
  await page.keyboard.press("Enter");
  assert.equal(await field.inputValue(), "\n");
  assert.equal(await page.evaluate(() => window.__calls.mepro_card_page), 1);
  assert.equal(await page.evaluate(() => window.__spawns.length), initial);
  assert.deepEqual(await page.evaluate(() => window.effects), []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`QA draft and reply ${width} OK`);
}

async function pausedReview() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", r => new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort());
  await page.goto(url.href + "?retomar&comentarios&cards");
  await page.locator(".nav-attention").click();
  await page.locator(".inbox-item", { hasText: "PF-1234" }).first().click();
  const spawned = () => page.evaluate(() => window.__spawns?.some(s => s.id === "r1") ?? false);
  assert.equal(await spawned(), false);
  await page.locator(".inbox-focus").getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: /^Revisão · Ver no Resumo/ }).click();
  await page.locator('[data-session-id="r1"] .stage-comments').waitFor();
  await page.locator('[data-fold="pr"] > button:focus').waitFor();
  assert.equal(await spawned(), false, "opening the paused review spawned an agent");
  for (const mode of ["board", "list"]) {
    await page.keyboard.press("Control+Shift+B");
    await page.locator('button[data-view="' + mode + '"]').click();
    await page.locator(".tasks .board-search input").fill("PF-1234");
    await page.locator('.task-card[data-task="r1"]').getByRole("button", { name: /^Comentários:/ }).press("Enter");
    await page.locator('[data-session-id="r1"] [data-part="comments"]:focus').waitFor();
    assert.equal(await spawned(), false, "delivery inspection resumed a paused session");
  }
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Retomar sessão" }).waitFor();
  assert.equal(await spawned(), false);
  assert.equal(await page.evaluate(() => window.__calls.pty_write ?? 0), 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("paused review OK");
}
