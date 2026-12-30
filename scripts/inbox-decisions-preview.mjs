// Local preview only. Exercise browser activation, not just synthetic click handlers.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try { return require("playwright").chromium; }
  catch { return require("playwright-core").chromium; }
}

const me = !process.argv.includes("--personal");
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
url.search = me ? "?demo" : "?vitrine";
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const answers = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => {
    if (msg.text().startsWith("permission_respond ")) answers.push(JSON.parse(msg.text().slice(19)));
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
  const id = me ? "r1" : "v1";
  const queue = page.locator(".inbox-focus");
  const selected = page.locator('.inbox-item[aria-current="true"]');
  const arm = () => page.waitForTimeout(460);
  const key = k => page.keyboard.press(k);
  const request = kind => page.evaluate(([s, k]) => window.preview.permission(s, k), [id, kind]);
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  if (!me) await request("bash");
  await key("Control+Shift+E");
  const approve = queue.locator("[data-act]").first();
  await queue.locator(".chat-perm").waitFor();
  const question = await request("single");
  const command = await request("bash");
  await arm();
  const first = await selected.getAttribute("data-row");
  assert.equal(first, "task:" + id);

  for (const input of ["mouse", "Space"]) {
    await approve.focus();
    if (input === "mouse") {
      await approve.hover();
      await page.mouse.down();
    } else await page.keyboard.down(input);
    await key("j");
    await page.locator('.inbox-item[aria-current=true]:focus').waitFor();
    assert.notEqual(await selected.getAttribute("data-row"), first);
    await key("k");
    await arm();
    if (input === "mouse") await page.mouse.up();
    else await page.keyboard.up(input);
    assert.equal(await selected.getAttribute("data-row"), first);
    assert.equal(answers.length, 0, input + " after A-B-A");
  }
  await approve.dblclick();
  assert.equal(answers.length, 1);
  assert.deepEqual(answers[0].decision, { behavior: "allow" });
  await arm();
  const option = queue.getByRole("radio").first();
  const submit = queue.locator("[data-enter]");
  assert(await submit.isDisabled());
  await option.focus();
  await page.keyboard.down("Enter");
  await arm();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.equal(await option.getAttribute("aria-checked"), "true");
  assert.equal(answers.length, 1);
  await key("2");
  assert.equal(await option.getAttribute("aria-checked"), "false");
  assert(await queue.getByRole("radio").nth(1).evaluate(el => document.activeElement === el));
  assert(await submit.isEnabled());
  assert.equal(answers.length, 1);
  await page.keyboard.down("Enter");
  await arm();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.equal(answers.length, 2);
  assert.deepEqual(Object.values(answers[1].decision.updatedInput.answers), ["Exigir configuração própria da filial"]);
  assert.equal(answers[1].id, question);
  await queue.locator(".chat-perm-detail").waitFor();
  await selected.focus();
  const last = await request("single");
  await arm();
  await page.keyboard.down("1");
  await arm();
  await page.keyboard.down("1");
  await page.keyboard.up("1");
  assert.equal(answers.length, 3);
  assert(await submit.isDisabled());
  await key("2");
  assert.equal(answers.length, 3);
  await submit.dblclick();
  assert.equal(answers.length, 4);
  assert.deepEqual(Object.values(answers[3].decision.updatedInput.answers), ["Exigir configuração própria da filial"]);
  assert.deepEqual(answers.slice(1).map(a => a.id), [question, command, last]);
  assert.equal(new Set(answers.map(a => a.id)).size, 4);
  // A hook can be answered elsewhere while the button is held down. Even a long
  // release over the same command must not answer the new request.
  const old = await request("bash");
  await page.locator('[data-row="task:' + id + '"]').click();
  const replacement = await request("bash");
  await arm();
  const writes = () => page.evaluate(() => (window.__calls.pty_write ?? 0) + (window.__calls.feedback_send ?? 0));
  const before = await writes();
  await approve.hover();
  await page.mouse.down();
  await page.evaluate(async id => {
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    await emit("chat://permission-closed", { id });
  }, old);
  await arm();
  await page.mouse.up();
  assert.equal(answers.length, 4);
  await key("Control+Shift+L");
  await page.locator(".main-column[inert]").waitFor();
  await arm();
  await key("1");
  await key("Escape");
  await page.locator(".sidebar[data-collapsed]").waitFor();
  assert.equal(answers.length, 4);
  await arm();
  await queue.getByRole("button", { name: "Recusar…" }).dblclick();
  const note = queue.locator("textarea");
  await note.fill("revise");
  await note.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await note.press("Shift+Enter");
  assert.equal(answers.length, 4);
  await note.press("Escape");
  assert.equal(await note.inputValue(), "");
  await queue.getByRole("button", { name: "Recusar", exact: true }).dblclick();
  assert.equal(answers.length, 5);
  assert.equal(answers[4].id, replacement);
  assert.equal(answers[4].decision.behavior, "deny");
  assert.equal(await writes(), before);
  console.log("Closed elsewhere, overlay, refusal and IME OK", { old, replacement });
  // Returning to an unchanged request restores reading position, including in Strict Mode.
  const long = Array.from({ length: 65 }, (_, i) => "example --file " + i).join("\n");
  const askLong = (requestId, command) => page.evaluate(async ({ id, requestId, command }) => {
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    const { launch } = window.__spawns.find(s => s.id === id);
    await emit("chat://permission", { launch, instance: "fixture-" + id, session: id,
      id: requestId, toolName: "Bash", toolInput: { command }, suggestions: null });
  }, { id, requestId, command });
  await askLong(701, long);
  await page.locator('[data-row="task:' + id + '"]').click();
  assert.equal(await queue.locator(".chat-pre").textContent(), long);
  const body = queue.locator(".inbox-focus-in");
  const footer = queue.locator(".inbox-footer");
  await page.locator(".inbox-filters button").filter({ hasText: "Decidir" }).click();
  for (const width of [900, 1440]) {
    await page.setViewportSize({ width, height: width === 900 ? 600 : 900 });
    await arm();
    const top = (await footer.boundingBox()).y;
    const end = await body.evaluate(el => el.scrollHeight - el.clientHeight);
    assert(end > 294);
    for (const offset of [end, 294]) {
      await body.evaluate((el, y) => new Promise(resolve => {
        el.addEventListener("scroll", () => resolve(), { once: true });
        el.scrollTop = y;
      }), offset);
      await key("Control+Shift+B");
      await page.locator(".tasks").waitFor();
      await key("Control+Shift+E");
      await queue.waitFor();
      await arm();
      assert.equal(await selected.getAttribute("data-row"), first);
      assert.match(await page.locator(".inbox-filters [aria-pressed=true]").innerText(), /Decidir/);
      assert.equal(await body.evaluate(el => el.scrollTop), offset);
      assert.equal((await footer.boundingBox()).y, top);
    }
  }
  // Resolver targets a row explicitly, even if it was the last one read.
  await page.setViewportSize({ width: 900, height: 600 });
  await page.locator(".inbox-filters button").filter({ hasText: "Tudo" }).click();
  const list = page.locator(".inbox-list");
  const other = page.locator('.inbox-item:not([aria-current=true])').last();
  for (const same of [true, false]) {
    if (same) await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    else await other.click();
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await arm();
    if (same) assert(await body.evaluate(el => el.scrollTop > 294));
    await key("Control+Shift+B");
    await page.locator('.task-card[data-task="' + id + '"]').getByRole("button", { name: me ? /^Resolver:/ : /^Ver pedido:/ }).click();
    await queue.waitFor();
    await arm();
    assert.equal(await selected.getAttribute("data-row"), first);
    assert(await selected.evaluate(el => {
      const row = el.getBoundingClientRect(), pane = el.closest(".inbox-list").getBoundingClientRect();
      return document.activeElement === el && row.top >= pane.top - 1 && row.bottom <= pane.bottom + 1;
    }), "Resolver must focus a visible row");
    assert.equal(await body.evaluate(el => el.scrollTop), 0, "Resolver starts at the top");
  }
  await body.evaluate(el => { el.scrollTop = 294; });
  await arm();
  assert.equal(await body.evaluate(el => el.scrollTop), 294);
  await askLong(702, "new\n" + long);
  await page.evaluate(async () => {
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    await emit("chat://permission-closed", { id: 701 });
  });
  await arm();
  assert.equal(await queue.locator(".chat-pre").textContent(), "new\n" + long);
  assert.equal(await body.evaluate(el => el.scrollTop), 0);
  assert.equal(answers.length, 5);
  console.log("Long command, fixed actions, middle/end return and new cause OK");
  // A number focuses the radio. A fresh Enter advances just this question.
  await page.goto(url.href);
  await page.locator(".task-header h1").waitFor();
  if (!me) await request("ask");
  await key("Control+Shift+E");
  await page.locator('[data-row="task:' + (me ? "r7" : id) + '"]').click();
  const step = queue.locator(".chat-perm-qhead");
  await step.waitFor();
  await arm();
  await key("1");
  assert.match(await step.innerText(), /1 de 2/);
  assert(await option.evaluate(el => el === document.activeElement && el.getAttribute("aria-checked") === "true"));
  await page.keyboard.down("Enter");
  await arm();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.match(await step.innerText(), /2 de 2/);
  assert.equal(answers.length, 5);
  const checks = queue.getByRole("checkbox");
  assert.equal(await checks.count(), 3);
  await key("1");
  await key("2");
  assert.equal(await queue.getByRole("checkbox", { checked: true }).count(), 2);
  await checks.first().press("Enter");
  assert.equal(await checks.first().getAttribute("aria-checked"), "false");
  assert.equal(answers.length, 5);
  await submit.press("Enter");
  assert.equal(answers.length, 6);
  assert.deepEqual(Object.values(answers[5].decision.updatedInput.answers), ["Só nos itens (Recommended)", "Integração"]);
  console.log("Number, fresh Enter, held Enter and multiple selection OK");
  assert.deepEqual(errors, []);
  if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
  console.log("Interrupted gestures, deliberate answers and held keys OK", answers.map(a => a.id));
} finally {
  await browser.close();
}
