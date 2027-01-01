// Vite + IPC fictício. PREVIEW_URL aponta para a prévia local. Use --personal na edição pessoal.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try { chromium = require("playwright").chromium; } catch { chromium = require("playwright-core").chromium; }
const me = !process.argv.includes("--personal");
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
url.search = me ? "?demo&cards" : "?vitrine";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });

// A different provider keeps review polling alive even when the profile lookup fails.
async function checkAccount(mode) {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(7000);
  try {
    await page.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    const mockProfile = ({ me, mode }) => {
      const ipc = window.__TAURI_INTERNALS__, invoke = ipc.invoke;
      ipc.invoke = async (cmd, ...args) => {
        if (!me && cmd === "gitlab_status") return { userId: 7, username: "demo", scopes: ["read_api"] };
        if (cmd === (me ? "gitlab_status" : "github_status")) {
          if (mode === "pending") return new Promise(() => {});
          if (mode === "disconnected") return null;
          if (!me) throw "Profile unavailable";
        }
        return invoke(cmd, ...args);
      };
    };
    await page.route("**/dev/preview.html?html-proxy*", route => route.fulfill({
      contentType: "text/javascript",
      body: 'import "/dev/mock.ts";(' + mockProfile + ')(' + JSON.stringify({ me, mode }) + ');await import("/src/main.tsx")',
    }));
    await page.goto(url.href + (me && mode === "failed" ? "&account-error" : ""), { timeout: 30000 });
    await page.locator(".task-header h1").waitFor();
    await page.keyboard.press("Control+Shift+B");
    const search = page.locator(".tasks .board-search input");
    await search.fill(me ? "PI-6034" : "APP-64");
    const ci = page.locator(me ? ".task-card[data-task=r6]" : ".task-card[data-task=v5]").getByRole("button", { name: /^CI:/ });
    await ci.press("Enter");
    if (mode === "failed") await page.locator('[data-part="ci"]:focus').waitFor();
    else {
      await page.waitForFunction(() => window.__dialogs?.some(text => text.includes("conta atual")));
      assert(await search.isVisible());
    }
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    console.log("account", mode, "OK");
  } finally {
    await page.close();
  }
}

// The poll starts before the gesture. Release its response between down and up.
async function check(view, change, control, key = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  try {
    await page.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    await page.clock.install();
    await page.goto(url.href, { timeout: 30000 });
    await page.locator(".task-header h1").waitFor();
    await page.keyboard.press("Control+Shift+B");
    await page.locator(`.task-views button[data-view="${view}"]`).click();
    const search = page.locator(".tasks .board-search input");
    const primary = control === "primary";
    if (primary) {
      await page.locator(".page-header .pick").first().click();
      await page.getByRole("menuitemradio", { name: "Projeto", exact: true }).click();
    }
    const query = primary ? (me ? "PF-94532" : "PAG-51") : (me ? "PI-6034" : "APP-64");
    const number = primary ? (me ? 430 : 208) : (me ? 418 : 64);
    const id = primary ? (me ? "b1" : "v4") : (me ? "r6" : "v5");
    await search.fill(query);
    const row = page.locator(".task-card[data-task=" + id + "]");
    const chip = row.locator(".cr-chip").filter({ hasText: /[!#]\d+/ });
    await chip.waitFor();
    const menu = control === "provider" || control === "build" || control === "away";
    const trigger = row.getByRole("button", { name: /^Mais ações/ });
    if (menu) await trigger.press("Enter");
    const button = menu ? page.getByRole("menuitem", { name: control === "build" ? /^Abrir o build/ : /^Abrir o (MR|PR) [!#]/ })
      : primary ? row.getByRole("button", { name: /^Fazer merge/ })
      : control === "trigger" ? trigger
      : control === "chip" ? chip : row.getByRole("button", { name: new RegExp("^" + control + ":") });
    await button.focus();
    await page.evaluate(({ change, number }) => {
      const api = window.__TAURI_INTERNALS__, original = api.invoke;
      const hold = new Promise(resolve => { window.releasePoll = resolve; });
      window.effects = [];
      api.invoke = async (cmd, args, ...extra) => {
        if (cmd === "plugin:opener|open_url") return void window.effects.push(args.url);
        if (/^(pty_write|permission_respond|mepro_transition|git_commit|git_push|consultation_approve|gitlab_merge|send_message)/.test(cmd))
          window.effects.push(cmd);
        const result = await original(cmd, args, ...extra);
        if (cmd === "build_status" && args.branch === "feature/PI-6034" && change === "build")
          return { ...result, builds: result.builds.map(b => ({ ...b, id: "2002", webUrl: "https://teamcity.exemplo.dev/build/2002" })) };
        if (cmd !== "review_status" || result?.cr?.number !== number) return result;
        window.pollPending = true;
        await hold;
        if (change === "remove") return { ...result, cr: null };
        if (change === "merged") return { ...result, cr: { ...result.cr, state: "merged" } };
        const cr = { ...result.cr, comments: 77 };
        if (change === "request") {
          cr.number = 988;
          cr.webUrl = cr.webUrl.replace(/\d+$/, "988");
          if (cr.gitlab) cr.gitlab = { ...cr.gitlab, iid: 988 };
        }
        if (change === "revision") {
          cr.headSha = "b".repeat(40);
          if (cr.gitlab) cr.gitlab = { ...cr.gitlab, headSha: cr.headSha };
        }
        if (change === "account") cr.gitlab = { ...cr.gitlab, accountId: 8 };
        if (change === "access") cr.gitlab = { ...cr.gitlab, role: "other" };
        return { ...result, cr };
      };
    }, { change, number });
    await page.clock.fastForward(61000);
    await page.waitForFunction(() => window.pollPending);
    if (key) await page.keyboard.down("Space");
    else {
      await button.hover();
      await page.mouse.down();
    }
    if (control === "away") await search.focus();
    await page.evaluate(() => window.releasePoll());
    if (change === "account") {
      // A divergência de conta já oculta o MR inteiro, inclusive a contagem nova.
      await chip.waitFor({ state: "detached" });
      assert.equal(await row.getByRole("button", { name: /^Comentários:/ }).count(), 0);
    } else if (change === "remove") await chip.waitFor({ state: "detached" });
    else if (change === "merged") await button.waitFor({ state: "detached" });
    else await row.getByRole("button", { name: /^Comentários:.*77/ }).waitFor();
    const stable = change === "status";
    if (stable) assert(await button.evaluate(el => el === document.activeElement));
    if (key) await page.keyboard.up("Space");
    else await page.mouse.up();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const effects = () => page.evaluate(() => window.effects);
    const provider = me ? "https://gitlab.com/g/r/-/merge_requests/" : "https://github.com/exemplo/repo/pull/";
    assert.deepEqual(await effects(), stable ? [provider + number] : []);
    assert(await search.isVisible(), "an interrupted gesture navigated away from Tasks");
    assert.equal(await search.inputValue(), query);
    if (primary) assert.equal(await page.locator(".inbox-focus:visible, [role=dialog]:visible, dialog[open], .modal:visible").count(), 0);
    if (menu || control === "trigger") {
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      if (!stable) assert(await (control === "away" ? search : trigger).evaluate(el => el === document.activeElement), "wrong focus after invalidation");
    }
    if (control === "trigger" || control === "away") {
      await trigger.press("Space");
      assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    } else if (change === "request" || change === "build") {
      if (menu) await trigger.press("Enter");
      await button.press("Enter");
      if (control === "chip" || control === "Aprovação") {
        await page.locator(".mr-pane .mr-bar .mono").filter({ hasText: "988" }).waitFor();
      } else if (control === "CI" || control === "Comentários") {
        await page.locator(control === "CI" ? '[data-part="ci"]:focus' : '[data-part="comments"]:focus').waitFor();
        assert.match(await page.locator(".task-summary .summary-request").innerText(), change === "request" ? /988/ : /418/);
      } else {
        assert.deepEqual(await effects(), [change === "build" ? "https://teamcity.exemplo.dev/build/2002" : provider + "988"]);
      }
    }
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    assert.deepEqual(errors, []);
    console.log(view, change, control, key ? "Space" : "mouse", "OK");
  } finally {
    await page.close();
  }
}

try {
  for (const mode of ["failed", "pending", "disconnected"]) await checkAccount(mode);
  for (const view of ["board", "list"]) {
    const space = view === "list";
    for (const mode of ["merged", "request", "remove", "status"])
      for (const key of [true, false]) await check(view, mode, "primary", key);
    await check(view, "request", "trigger", true);
    await check(view, "request", "away", true);
    for (const name of ["CI", "Comentários", "Aprovação", "Merge", "chip", "provider"])
      await check(view, "request", name, space);
    await check(view, "revision", "chip", !space);
    await check(view, "remove", "provider", space);
    await check(view, "status", "provider", !space);
    await check(view, "status", "Merge", space);
    if (me) {
      await check(view, "account", "chip", space);
      await check(view, "access", "provider", !space);
      await check(view, "build", "build", space);
      await check(view, "build", "CI", !space);
    }
  }
} finally {
  await browser.close();
}
