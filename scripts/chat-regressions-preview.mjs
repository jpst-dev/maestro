// Local simulated transcript only. Optional PREVIEW_SHOTS captures the review cases at 1×.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { showSession } from "./fixtures/chat-summary.mjs";

const require = createRequire(import.meta.url);
let chromium;
try { chromium = require("playwright").chromium; } catch { chromium = require("playwright-core").chromium; }
const me = !process.argv.includes("--personal");
const id = me ? "r6" : "v1";
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.protocol === "http:" && url.pathname === "/dev/preview.html");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const longCommand = "npm run " + "long-task-".repeat(32) + "end";
const lines = marker => Array.from({ length: 200 }, (_, i) => "Linha " + (i + 1) + ([0, 149, 199].includes(i) ? " " + marker : "")).join("\n");

async function commands(page) {
  const entries = [];
  const line = (type, content) => entries.push({ type, uuid: "case-" + entries.length, message: { content } });
  line("user", "Confira as ferramentas");
  for (const [i, [command, content]] of [
    ["npm run lint", lines("SaidaAlvo")],
    ["git status", "fatal: not a git repository"],
    ["npm run build", "The user doesn't want to proceed with this tool use. The tool use was rejected."],
    ["npm run check", "[Request interrupted by user for tool use]"],
    [longCommand, "permission denied"],
  ].entries()) {
    const key = "fail-" + i;
    line("assistant", [{ type: "tool_use", id: key, name: "Bash", input: { command } }]);
    line("user", [{ type: "tool_result", tool_use_id: key, content, is_error: true }]);
  }
  line("assistant", [{ type: "text", text: "Fim dos resultados simulados." }]);
  await page.evaluate(({ id, entries }) => window.preview.transcript(id, entries, true), { id, entries });
  await page.getByText("Fim dos resultados simulados.").first().waitFor();
}

async function labels(page, shot) {
  const buttons = page.locator(".chat-outcome button");
  await shot("commands");
  const labels = await buttons.allInnerTexts();
  assert.equal(labels.length, 5);
  assert.match(labels[0], /Erro local.*npm run lint/s);
  assert.match(labels[1], /Erro local.*git status/s);
  assert.match(labels[2], /recusado.*npm run build/s);
  assert.match(labels[3], /interrompido.*npm run check/s);
  assert.match(labels[4], /Erro local.*npm run long-task/s);
  assert(await buttons.last().evaluate(b => {
    const target = b.querySelector(".chat-tool-target");
    const scroll = b.closest(".chat-scroll");
    return target.scrollWidth > target.clientWidth && getComputedStyle(target).textOverflow === "ellipsis" &&
      b.getBoundingClientRect().height < 36 && scroll.scrollWidth <= scroll.clientWidth;
  }));
  await buttons.last().press("Enter");
  const details = page.locator(".chat-failure .chat-tool-body");
  assert.equal(await details.locator("pre").first().textContent(), longCommand);
  assert.equal(await details.locator("pre").last().textContent(), "permission denied");
  await shot("detail");
  await buttons.last().press("Enter");
}

async function search(page, shot) {
  await page.locator(".chat-composer textarea").focus();
  await page.keyboard.press("Control+f");
  const field = page.locator(".chat-find input");
  for (const term of ["SaidaAlvo", "MensagemAlvo"]) {
    if (term === "MensagemAlvo") await page.evaluate(({ id, text }) => window.preview.transcript(id,
      [{ type: "user", uuid: "long-user", message: { content: text } }]), { id, text: lines(term) });
    await field.fill(term);
    await page.getByText("1 de 3", { exact: true }).waitFor();
    for (const [key, n] of [["", 1], ["Enter", 2], ["Enter", 3], ["Shift+Enter", 2], ["Shift+Enter", 1]]) {
      if (key) await field.press(key);
      await page.getByText(n + " de 3", { exact: true }).waitFor();
      const hit = await page.evaluate(() => {
        const range = [...CSS.highlights.get("chat-find-current")][0];
        const r = range.getBoundingClientRect();
        const area = el => {
          const rect = el.getBoundingClientRect();
          return [rect.top, rect.bottom, el.scrollTop, r.top >= rect.top && r.bottom <= rect.bottom];
        };
        const pre = range.startContainer.parentElement.closest(".chat-pre");
        const center = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { visible: range.startContainer.parentElement.contains(center), top: r.top, bottom: r.bottom, chat: area(document.querySelector(".chat-scroll")), pre: pre && area(pre) };
      });
      if (n === 1 && !key) await shot(term + "-first");
      if (n === 2 && key === "Enter") {
        console.log(term, JSON.stringify(hit));
        await shot(term);
      }
      assert(hit.visible && hit.chat[3] && (term === "MensagemAlvo" || hit.pre?.[3]), JSON.stringify(hit));
    }
  }
  const scroller = page.locator(".chat-scroll");
  for (const offset of [65, -10]) {
    const before = await scroller.evaluate((el, offset) => {
      el.scrollTop = offset > 0 ? offset : el.scrollHeight - el.clientHeight + offset;
      return el.scrollTop;
    }, offset);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const text = "Resposta recebida " + offset;
    await page.evaluate(({ id, text }) => window.preview.transcript(id,
      [{ type: "assistant", uuid: text, message: { content: [{ type: "text", text }] } }]), { id, text });
    await page.getByText(text, { exact: true }).first().waitFor();
    assert.equal(await scroller.evaluate(el => el.scrollTop), before);
  }
  await field.press("Escape");
}

async function stages(page, shot) {
  const toggle = page.locator('[data-fold="pr"] > button');
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.foldWrites = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key === "summary.folds") window.foldWrites++;
      return original.call(this, key, value);
    };
  });
  const saved = () => page.evaluate(() => [localStorage.getItem("summary.folds"), window.foldWrites]);
  for (const name of ["CI", "Comentários"]) {
    for (const count of [2, 3, 4]) {
      if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
      const before = await saved();
      await page.keyboard.press("Control+Shift+B");
      await page.locator(".tasks .board-search input").fill(me ? "!418" : "#212");
      const task = page.locator(me ? '[data-task="r6"].task-card' : '[data-task="v3"].task-card');
      const button = task.getByRole("button", { name: new RegExp("^" + name + ":") });
      const target = page.locator('[data-fold="pr"] [data-part="' + (name === "CI" ? "ci" : "comments") + '"]');
      await button.focus();
      try {
        await page.keyboard.down("Enter");
        await target.waitFor();
        await page.waitForFunction(() => document.activeElement.matches('[data-fold="pr"] [data-part]'));
        for (let i = 1; i < count; i++) await page.keyboard.down("Enter");
      } finally {
        await page.keyboard.up("Enter");
      }
      assert.equal(await toggle.getAttribute("aria-expanded"), "true", name + " × " + count);
      assert(await target.evaluate(el => document.activeElement === el));
      assert.deepEqual(await saved(), before);
      if (count === 4) await shot(name === "CI" ? "ci" : "review");
      if (me && name === "Comentários") {
        assert.equal(await target.getAttribute("aria-expanded"), "true");
        await page.keyboard.press("Enter");
        assert.equal(await target.getAttribute("aria-expanded"), "false");
      }
      await toggle.focus();
      const opened = await saved();
      await page.keyboard.down("Enter");
      const collapsed = await saved();
      try {
        for (let i = 1; i < count; i++) await page.keyboard.down("Enter");
      } finally {
        await page.keyboard.up("Enter");
      }
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert(collapsed[1] > opened[1]);
      assert.deepEqual(await saved(), collapsed);
    }
  }
}

async function pdd(page, shot) {
  await page.unroute("**/dev/preview.html?html-proxy*");
  await page.evaluate(() => localStorage.removeItem("sidebarCollapsed"));
  await page.goto(url.href + "?demo");
  await page.locator(".task-header h1").waitFor();
  if (await page.locator(".sidebar[data-collapsed]").count()) await page.getByRole("button", { name: "Mostrar a barra lateral" }).click();
  await page.locator(".sidebar .session-row[data-kind=maestro]").first().click();
  await page.locator(".chat-said").first().waitFor();
  if (page.viewportSize().width === 900 && !(await page.locator(".sidebar[data-collapsed]").count())) await page.locator(".sidebar-top button").first().click();
  const effects = () => page.evaluate(() => [window.__calls.pty_write, window.__calls.permission_respond]);
  const before = await effects();
  await page.evaluate(() => window.preview.transcript("m1",
    [1, 2, 3].map(i => ({ type: "queue", operation: "enqueue", text: "Mensagem simulada " + i }))));
  await page.locator("[data-queued]").nth(2).waitFor();
  await shot("pdd");
  const box = await page.locator(".chat-queue").evaluate(el => {
    const css = getComputedStyle(el);
    return [css.borderBottomWidth, css.borderBottomLeftRadius, css.borderBottomRightRadius,
      el.getBoundingClientRect().bottom, document.querySelector(".chat-composer-wrap").getBoundingClientRect().top];
  });
  console.log("PDD", box);
  // Os pedidos prontos ficam no campo: a fila encosta nele, como nas outras conversas.
  assert.deepEqual(box.slice(0, 3), ["0px", "0px", "0px"]);
  assert(box[3] >= box[4]);
  assert.deepEqual(await effects(), before);
}

try {
  for (const width of [900, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: width === 900 ? 600 : 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.setDefaultTimeout(7000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === url.origin
      ? route.continue() : (errors.push("External request"), route.abort()));
    const shot = async name => {
      if (!process.env.PREVIEW_SHOTS) return;
      await page.screenshot({ path: join(process.env.PREVIEW_SHOTS, [me ? "me" : "personal", width, name].join("-") + ".png") });
    };
    const check = async test => {
      try {
        await test(page, shot);
        console.log(width, test.name, "OK");
      } catch (error) {
        console.error(width, test.name, error.message);
        process.exitCode = 1;
      }
    };
    await showSession(page, url.href, "review", me, "noite", width === 900);
    await shot("approved");
    await commands(page);
    await check(labels);
    await check(search);
    if (!me) {
      // The default personal session has no PR. Use the existing GitHub fixture.
      const sidebar = page.locator(".sidebar");
      if (await sidebar.getAttribute("data-collapsed") !== null) await page.getByRole("button", { name: "Mostrar a barra lateral" }).click();
      await sidebar.getByText("Webhook de estorno", { exact: true }).click();
      await page.locator(".stage-review-toggle").waitFor();
      if (width === 900 && await sidebar.getAttribute("data-collapsed") === null) await page.locator(".sidebar-top button").first().click();
    }
    await check(stages);
    assert.deepEqual(await page.evaluate(() => [...window.effects, ...window.opened]), []);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    if (me) await check(pdd);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
