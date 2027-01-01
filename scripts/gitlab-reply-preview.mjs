// Local preview with synthetic data. Run against dev:me or dev.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
url.search = "?retomar&comentarios&hold-reply";
const browser = await require("playwright-core").chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  // A chamada simulada precisa pertencer à sessão retomada, assim como no app.
  const openForReply = async (...ids) => {
    await page.goto(url.href);
    for (const id of ids) {
      await page.locator(`.rail-session[data-session="${id}"]`).click();
      await page.waitForFunction(id => window.__spawns?.some(s => s.id === id), id);
    }
    await page.waitForFunction(() => window.__calls?.review_status >= 6);
  };
  for (const outcome of ["success", "incomplete", "uncertain", "partial", "refused", "cancel", "close"]) {
    url.search = "?retomar&comentarios&hold-reply" + (outcome === "success" ? "&edited-reply" :
      outcome === "incomplete" ? "&edited-reply&missing-body" : "");
    await openForReply("r6");
    if (outcome === "success") await page.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      const real = tauri.invoke;
      tauri.invoke = (cmd, args, options) => {
        if (cmd === "gitlab_reply") window.__approved = structuredClone(args.replies);
        return real.call(tauri, cmd, args, options);
      };
    });
    await page.evaluate(() => window.preview.tool("r6", "mr_reply", {
      replies: [{ thread: "d1", body: "fixture", resolve: true, lastNote: 99, lastNoteVersion: "ignored" }],
    }));
    const dialog = page.getByRole("dialog", { name: "Responder no GitLab" });
    const send = dialog.getByRole("button", { name: /Enviar e resolver/ });
    await dialog.waitFor();
    if (outcome === "success") {
      const shown = dialog.locator(".reply-original");
      assert.match(await shown.innerText(), /Ana Luz/);
      assert.match(await shown.innerText(), /Ainda não resolva/);
      assert(await shown.locator(".reply-original-body").evaluate(el=>el.scrollHeight <= el.clientHeight + 1));
    }
    if (outcome === "incomplete") {
      assert(await send.isDisabled());
      assert.match(await dialog.innerText(), /confira o fio/i);
      await dialog.getByRole("button", {name:"Não enviar"}).click();
      assert.equal(await page.evaluate(() => window.__calls.gitlab_reply ?? 0), 0);
      continue;
    }
    if (outcome === "cancel" || outcome === "close") {
      if (outcome === "close") await dialog.evaluate(el => el.close());
      else await send.press("Escape");
      await page.waitForFunction(() => window.__mcpReplies?.length === 1);
      await page.locator("dialog.reply-dialog").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => window.__calls.gitlab_reply ?? 0), 0);
      assert.match(await page.evaluate(() => window.__mcpReplies[0].text), /^Respostas não enviadas/);
      continue;
    }
    if (outcome === "partial") await send.click();
    else await send.press("Enter");
    await page.waitForFunction(() => typeof window.__rejectReply === "function");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
    await frame();
    assert(await dialog.isVisible(), "The pending request must not be reported as cancelled");
    await dialog.evaluate(el => el.close());
    await frame();
    assert(await dialog.evaluate(el => el.open && el.matches(":modal")));
    assert(await dialog.getByRole("button", { name: "Não enviar" }).isDisabled());
    assert(await dialog.getByRole("button", { name: "Enviando…" }).isDisabled());
    assert.equal(await dialog.getByRole("textbox").inputValue(), "fixture");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => window.__mcpReplies?.length ?? 0), 0);
    assert.equal(await page.evaluate(() => window.__calls.gitlab_reply), 1);
    if (outcome === "refused") {
      await dialog.evaluate(el => {
        el.close();
        window.__rejectReply("GitLab respondeu 403");
      });
      await dialog.getByRole("alert").waitFor();
      assert(await send.isEnabled());
      assert.equal(await page.evaluate(() => window.__mcpReplies?.length ?? 0), 0);
      await dialog.getByRole("button", { name: "Não enviar" }).click();
      await page.waitForFunction(() => window.__mcpReplies?.length === 1);
      await page.locator("dialog.reply-dialog").waitFor({ state: "detached" });
      assert.match(await page.evaluate(() => window.__mcpReplies[0].text), /^Respostas não enviadas/);
      continue;
    }
    const partial = outcome === "partial";
    // A consulta inicial terminou. O próximo polling periódico só ocorre após 60 s.
    const before = await page.evaluate(() => window.__calls.review_status);
    const result = "GitLab respondeu 307. Confira o MR antes de tentar novamente. " +
      (partial ? "Já saíram: d1." : "Nenhuma resposta confirmada.");
    if (outcome === "success") await dialog.evaluate(el => {
      el.close();
      window.__resolveReply("Confirmado");
    });
    else await page.evaluate(text => window.__rejectReply("gitlab_write_uncertain:" + text), result);
    await page.waitForFunction(() => window.__mcpReplies?.length === 1);
    await page.locator("dialog.reply-dialog").waitFor({ state: "detached" });
    await page.waitForFunction(n => window.__calls.review_status > n, before);
    assert(await page.evaluate(() => performance.now() < 60000));
    const { replies, notices, writes } = await page.evaluate(() => ({
      replies: window.__mcpReplies, notices: window.__dialogs ?? [], writes: window.__calls.gitlab_reply,
    }));
    if (outcome === "success") {
      assert.deepEqual(replies, [{ requestId: 1, ok: true, text: "Confirmado" }]);
      // A versão vem da leitura do quadro, nunca das sugestões recebidas pelo MCP.
      assert.deepEqual(await page.evaluate(() => window.__approved),
        [{ thread: "d1", body: "fixture", resolve: true, lastNote: 19, lastNoteVersion: "v19-edited" }]);
    }
    else {
      assert.deepEqual(replies, [{ requestId: 1, ok: false, text: result }]);
      assert(notices.includes(result));
    }
    assert.equal(writes, 1);
    assert.equal(await dialog.count(), 0);
    await page.evaluate(() => window.preview.tool("r6", "mr_reply", {
      replies: [{ thread: "d1", body: "next", resolve: false }],
    }));
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("textbox").inputValue(), "next");
    await dialog.getByRole("button", { name: "Não enviar" }).click();
    await page.waitForFunction(() => window.__mcpReplies.length === 2);
    assert.equal(await page.evaluate(() => window.__calls.gitlab_reply), 1);
  }
  // Two calls in the same turn must not both acquire the editor before the first render.
  await openForReply("r6");
  await page.evaluate(() => Promise.all(["one", "two"].map(body =>
    window.preview.tool("r6", "mr_reply", { replies: [{ thread: "d1", body, resolve: false }] })
  )));
  const first = page.locator("dialog.reply-dialog");
  assert.equal(await first.getByRole("textbox").inputValue(), "one");
  const [blocked] = await page.evaluate(() => window.__mcpReplies ?? []);
  assert.equal(blocked?.requestId, 2);
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /pendente/);
  await first.getByRole("button", { name: "Não enviar" }).click();
  await page.waitForFunction(() => window.__mcpReplies?.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__mcpReplies.map(r => r.requestId)), [2, 1]);
  assert.equal(await page.evaluate(() => window.__calls.gitlab_reply ?? 0), 0);

  // Release the first request and schedule the second before React commits the close.
  for (const sameSession of [false, true]) {
    for (const outcome of ["success", "uncertain", "pending", "refused", "editing"]) {
      await openForReply("r1", "r6");
      await page.evaluate(() => window.preview.tool("r6", "mr_reply", {
        replies: [{ thread: "d1", body: "first", resolve: true }],
      }));
      const dialog = page.locator("dialog.reply-dialog");
      const editor = dialog.getByRole("textbox");
      await editor.fill("first edit");
      if (outcome !== "editing") {
        await dialog.getByRole("button", { name: /Enviar e resolver/ }).press("Enter");
        await page.waitForFunction(() => typeof window.__rejectReply === "function");
      }
      const completed = outcome === "success" || outcome === "uncertain";
      await page.evaluate(async ({ sameSession, outcome, completed }) => {
        if (outcome === "success") window.__resolveReply("confirmed");
        if (outcome === "uncertain") window.__rejectReply("gitlab_write_uncertain:check MR");
        if (completed) {
          // Drain microtasks only. A timer here could let the old dialog unmount.
          for (let i = 0; i < 50 && !window.__mcpReplies?.length; i++) await Promise.resolve();
          if (!window.__mcpReplies?.length) throw new Error("First result missing before handoff");
        }
        return window.preview.tool(sameSession ? "r6" : "r1", "mr_reply", {
          replies: [{ thread: sameSession ? "d1" : "d3", body: "second", resolve: false }],
        });
      }, { sameSession, outcome, completed });
      await frame();
      const expectedWrites = outcome === "editing" ? 0 : 1;
      assert.equal(await page.evaluate(() => window.__calls.gitlab_reply ?? 0), expectedWrites);
      if (completed) {
        assert.equal(await editor.inputValue(), "second", "The next request inherited the previous draft");
        assert(await dialog.getByRole("button", { name: "Enviar respostas" }).isEnabled());
        assert((await dialog.innerText()).includes(sameSession ? "!418" : "!421"));
      } else {
        assert.equal(await editor.inputValue(), "first edit");
        assert((await dialog.innerText()).includes("!418"));
        const busy = await page.evaluate(() => window.__mcpReplies);
        assert.equal(busy?.length, 1);
        assert.equal(busy[0].requestId, 2);
        assert.equal(busy[0].ok, false);
        assert.match(busy[0].text, /pendente/);
        if (outcome === "pending") {
          assert(await editor.isDisabled());
          await page.evaluate(() => window.__resolveReply("confirmed"));
        } else if (outcome === "refused") {
          await page.evaluate(() => window.__rejectReply("GitLab respondeu 429"));
          await dialog.getByRole("alert").waitFor();
          assert(await editor.isEnabled());
          assert.equal(await editor.inputValue(), "first edit");
        }
      }
      if (outcome !== "pending") await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => window.__mcpReplies?.length === 2);
      const replies = await page.evaluate(() => window.__mcpReplies);
      assert.deepEqual(replies.map(r => r.requestId), completed ? [1, 2] : [2, 1]);
      if (completed) assert.equal(replies[0].ok, outcome === "success");
      if (outcome === "pending") assert.match(replies[1].text, /^confirmed/);
      else assert.match(replies[1].text, /^Respostas não enviadas/);
      assert.equal(await page.evaluate(() => window.__calls.gitlab_reply ?? 0), expectedWrites);
    }
  }
  console.log("Reply handoff and overlapping requests OK");
  url.search = "?retomar&baseNotice&redirect-lookup";
  await page.goto(url.href);
  await page.waitForFunction(() => window.__calls?.review_status >= 6);
  const guidance = "GitLab respondeu 301. Confira o endereço do GitLab em Configurações e o origin do projeto.";
  const button = name => page.getByRole("button", { name, exact: true });
  const openDetails = async () => {
    const toggle = page.locator(".task-details-btn");
    await toggle.waitFor();
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.press("Enter");
  };
  await button("Tarefas").press("Enter");
  const card = page.locator(".task-card").filter({ hasText: "PI-6037" });
  await page.locator(".board-search input").fill("6037");
  await card.locator(".task-note[data-tone=danger]").waitFor();
  await card.locator(".task-open").press("Enter");
  await openDetails();
  await page.getByText(guidance, { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Reply outcomes, repeated Escape and keyboard access to GitLab guidance OK");
} finally {
  await browser.close();
}
