// Local, simulated agents only. Start npm run dev (--personal) or npm run dev:me.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";

const require = createRequire(import.meta.url);
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const personal = process.argv.includes("--personal");
const shots = process.env.OPINION_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const chromium = (() => {
  try { return require("playwright").chromium; }
  catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; return require("playwright-core").chromium; }
})();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const wide = { width: 1380, height: 860 }, narrow = { width: 900, height: 600 };
  const context = await browser.newContext({ viewport: wide, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30_000);
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  const tab = page.locator('[data-tab="opinion"]');
  const panel = page.locator(".opinion-panel");
  const inbox = page.locator(".nav-attention:visible").first();
  const button = name => page.getByRole("button", { name, exact: true });
  const allow = page.getByRole("button", { name: /^Autorizar (uma consulta|e chamar a aba)$/ });
  const isolated = page.getByRole("radio", { name: /em segundo plano/ });
  const checkout = page.getByRole("radio", { name: /Checkout em uma página/ });
  const calls = name => page.evaluate(k => window.__calls[k] ?? 0, name);
  const arm = () => page.waitForTimeout(450);
  const set = (state, id) => page.evaluate(([s, i]) => window.opinion.set(s, i), [state, id]);
  const check = async () => {
    if (personal) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    assert.deepEqual(errors, []);
    assert(!await page.evaluate(() => /O cupom é aplicado|return subtotal|src\/desconto/.test(window.opinion.stored() + JSON.stringify(localStorage))));
  };
  const open = async (mode, size = wide) => {
    console.log(mode, size.width);
    await page.setViewportSize(size);
    url.search = "?opinion=" + mode;
    await page.goto(url.href);
    await inbox.waitFor();
  };
  const shot = async name => {
    await check();
    await page.evaluate(() => document.fonts.ready);
    if (shots) await page.screenshot({ path: shots + "/" + name + ".png" });
    assert(await page.evaluate(() => [...document.querySelectorAll(".opinion-content,.inbox-focus,.task-tabs,.opinion-box")].every(el => el.scrollWidth <= el.clientWidth + 1)), "horizontal overflow " + name);
  };

  await open(personal ? "off" : "request");
  await page.locator(".task-tabs").waitFor();
  await page.evaluate(() => window.opinion.changed());
  await arm();
  assert.equal(await calls("consultation_view"), personal ? 1 : 0);
  assert.equal(await tab.count(), 0);
  assert.equal(await page.getByText("Dupla", { exact: true }).count(), 0);
  assert.equal(await calls("consultation_review"), 0);
  assert.equal(await page.locator(".opinion-version").count(), 0);
  assert.equal(await calls("consultation_confirm"), 0);
  await check();
  if (personal) {
    // Focus can reveal the warning between pointerdown and click, including on touch.
    const visibleNotice = control => control.evaluate(el => {
      const pane = document.querySelector(".inbox-focus-in, .opinion-content").getBoundingClientRect();
      const rect = document.getElementById(el.getAttribute("aria-describedby")).getBoundingClientRect();
      return rect.top >= pane.top - 1 && rect.bottom <= pane.bottom + 1;
    });
    const readNotice = async () => {
      await allow.evaluate(el => document.getElementById(el.getAttribute("aria-describedby")).scrollIntoView({ block: "nearest" }));
      assert(await visibleNotice(allow));
    };
    const setAccess = mode => page.evaluate(async permissionMode => {
      const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
      const { launch } = window.__spawns.find(s => s.id === "shop");
      await emit("pty://activity", { id: "shop", launch, instance: "fixture-shop", status: "working",
        summary: "Analisando", tool: null, subagents: 0, error: null, permissionMode });
    }, mode);
    // Waiting past the guard interval cannot validate an old physical gesture.
    for (const size of [narrow, { width: 1440, height: 900 }]) {
      for (const input of ["mouse", "Space"]) {
        for (const change of ["broad-tab", "broad", "recheck", "replace", "broad-shortcut"]) {
          const inTab = change === "broad-tab";
          await open("request&quiet", size);
          await (inTab ? tab : inbox).click();
          await allow.waitFor();
          await setAccess("default");
          await arm();
          await allow.focus();
          await readNotice();
          await arm();
          const notice = page.locator(inTab ? ".opinion-panel dd[id]" : ".inbox-focus dd[id]");
          const initial = await notice.textContent();
          assert(!initial.includes("acesso amplo"));
          if (input === "mouse") {
            await allow.hover();
            await page.mouse.down();
          } else await page.keyboard.down(input);
          if (change.startsWith("broad")) {
            await setAccess("bypassPermissions");
            await notice.filter({ hasText: "acesso amplo" }).waitFor();
          } else if (change === "recheck") {
            await page.evaluate(() => { window.opinion.hold(); return window.opinion.changed(); });
            await page.getByText("Conferindo acesso à consulta…").waitFor();
            await page.evaluate(() => window.opinion.release());
            await notice.waitFor();
            assert.equal(await notice.textContent(), initial);
          } else {
            await set("request", "new-request");
            await page.locator('.inbox-focus [data-opinion="new-request"]').waitFor();
          }
          await readNotice();
          await arm();
          if (change === "broad-shortcut") {
            await page.keyboard.press("1");
            await arm();
            assert.equal(await calls("consultation_confirm"), 0, "shortcut during interrupted press");
          }
          if (input === "mouse") await page.mouse.up();
          else {
            await page.keyboard.down(input); // auto-repeat must not start a new gesture
            await page.keyboard.up(input);
          }
          await arm();
          assert.equal(await calls("consultation_confirm"), 0, input + " released after " + change);
          await readNotice();
          if (input === "mouse") await allow.click();
          else await allow.press(input);
          await arm();
          assert.equal(await calls("consultation_confirm"), 1);
          await check();
          console.log(input, change, size.width, "interrupted then deliberate OK");
        }
      }
    }

    for (const [gesture, mode] of [["click", "request"], ["tap", "request"], ["click", "busy"], ["tap", "busy"]]) {
      await open(mode + "&quiet", narrow);
      await inbox.click();
      const go = mode === "request" ? allow : button("Tentar de novo");
      const ipc = mode === "request" ? "consultation_confirm" : "consultation_retry";
      await go.waitFor();
      await arm();
      const frame = page.locator(".inbox-focus");
      const bounds = await frame.boundingBox();
      assert.equal(await visibleNotice(go), false);
      await go[gesture]();
      await arm();
      assert.equal(await calls(ipc), 0, gesture + " must only reveal " + mode);
      assert(await visibleNotice(go));
      assert.deepEqual(await frame.boundingBox(), bounds, "revealing the warning must not scroll the window");
      await go[gesture]();
      await arm();
      assert.equal(await calls(ipc), 1);
      await check();
    }

    await open("request&quiet", narrow);
    await inbox.click();
    await allow.waitFor();
    await arm();
    await page.keyboard.down("1");
    await arm();
    assert(await visibleNotice(allow));
    await page.keyboard.down("1");
    await page.keyboard.up("1");
    assert.equal(await calls("consultation_confirm"), 0, "held shortcut");
    await allow.hover();
    await page.mouse.down();
    await set("request", "replacement");
    await page.locator('.inbox-focus [data-opinion="replacement"]').waitFor();
    await arm();
    await page.mouse.up();
    assert.equal(await calls("consultation_confirm"), 0, "request changed during pointer activation");
    await button("Recusar").click();
    await page.waitForFunction(() => window.__calls.consultation_cancel === 1);
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    await page.evaluate(() => localStorage.setItem("selectedSession", "other"));
    await open("history");
    await button("Tarefas").click();
    await page.getByRole("button", { name: /Retomar.*Desconto/ }).first().click();
    await page.waitForFunction(() => window.__spawns?.some(s => s.id === "shop"));
    await page.locator('[data-tab="chat"][aria-pressed=true]').waitFor();
    await check();

    await open("request&tabs&quiet", narrow);
    await tab.click();
    const version = panel.getByRole("combobox", { name: "Versão para revisar" });
    await version.focus();
    await page.keyboard.press("ArrowDown");
    await panel.getByText("const total = 36;").waitFor();
    assert(await version.evaluate(el => document.activeElement === el));
    assert(!/total = 42/.test(await panel.innerText()));
    await panel.getByText("const total = 30;").waitFor();
    await panel.getByText(/carrinho.ts — conflito/).waitFor();
    assert.equal(await calls("consultation_confirm"), 0);
    await panel.locator(".opinion-files").scrollIntoViewIfNeeded();
    await shot("22-indice-900");

    // Nothing in the version is long enough to prove that an isolated agent read it.
    await open("request&tabs&quiet", narrow);
    await tab.click();
    await page.evaluate(() => window.opinion.tiny());
    await version.selectOption("local");
    await panel.getByText(/curtos demais/).waitFor();
    assert(await panel.getByRole("radio", { name: /segundo plano/ }).isDisabled());
    assert(await button("Autorizar uma consulta").isDisabled());
    await panel.getByText(/curtos demais/).scrollIntoViewIfNeeded();
    await shot("24-curtos-900");
    await checkout.check();
    assert(await allow.isEnabled());
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    await open("request&tabs&quiet", narrow);
    await tab.click();
    await version.selectOption("staged");
    await panel.getByText("const total = 36;").waitFor();
    await inbox.click();
    const selector = page.locator(".inbox-focus select");
    await selector.waitFor();
    assert.equal(await selector.inputValue(), "staged");
    for (const kind of ["local", "staged"]) {
      await selector.selectOption(kind);
      await page.locator(".inbox-focus .opinion-files").waitFor();
      assert.equal(await selector.inputValue(), kind);
      const text = await page.locator(".inbox-focus .opinion-files").innerText();
      assert.equal(text.includes("total = 42"), kind === "local");
      assert.equal(text.includes("total = 30"), kind === "staged");
    }
    await checkout.check();
    await readNotice();
    await arm();
    await allow.click();
    await button("Parar consulta").waitFor();
    assert.equal(await calls("consultation_confirm"), 1);
    await set("partial");
    await page.getByText("Ver parecer", { exact: true }).waitFor();
    await arm();
    await page.getByText("Ver parecer", { exact: true }).click();
    await panel.getByText(/versão anterior/).waitFor();
    await panel.getByText(/Não devolvido/).waitFor();
    assert.equal(await calls("consultation_confirm"), 1);
    await shot("23-anterior-900");

    // A later save is external to Maestro. The panel stays open and receives no event.
    await open("request&quiet", narrow);
    await tab.click();
    await version.selectOption("local");
    await panel.getByText("const total = 42;").waitFor();
    await arm();
    await allow.click();
    await button("Parar consulta").waitFor();
    await set("returned");
    await panel.getByText(/Devolvido na chamada/).waitFor();
    assert.equal(await panel.getByText(/versão anterior/).count(), 0);
    // Git may fail for a moment. The answer goes away and comes back by itself, without being an earlier version.
    await page.evaluate(() => window.opinion.unread(true));
    await panel.getByText(/não está disponível com o acesso atual/).waitFor({ timeout: 8000 });
    await page.evaluate(() => window.opinion.unread(false));
    await panel.getByText(/Devolvido na chamada/).waitFor({ timeout: 8000 });
    assert.equal(await panel.getByText(/versão anterior/).count(), 0);
    await page.evaluate(() => window.opinion.edit());
    await panel.getByText(/versão anterior/).waitFor({ timeout: 8000 });
    assert.equal(await calls("consultation_confirm"), 1);
    await check();

    await open("request&two");
    await inbox.click();
    const selected = page.locator(".inbox-item[aria-current=true]");
    await allow.waitFor();
    await selected.focus();
    const first = await selected.innerText();
    await page.keyboard.press("j");
    assert.notEqual(await selected.innerText(), first);
    await page.keyboard.press("k");
    assert.equal(await selected.innerText(), first);
    await page.keyboard.press("1");
    await arm();
    await inbox.focus();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_confirm"), 0);
    const other = await context.newPage();
    await other.goto(new URL("?opinion=empty", url).href);
    await other.locator(".task-tabs").waitFor();
    await other.evaluate(() => window.opinion.changed());
    await other.evaluate(() => window.opinion.open());
    await arm();
    assert.equal(await other.locator("[data-tab=opinion]").count(), 0);
    assert.equal(await other.evaluate(() => window.__calls.consultation_confirm ?? 0), 0);
    await other.close();
    await page.bringToFront();
    await check();

    await open("returned");
    await tab.click();
    await panel.getByText("Parecer disponível").waitFor();
    await page.locator('[data-tab="chat"]').click();
    await page.evaluate(() => window.opinion.deny());
    await tab.click();
    await panel.waitFor();
    assert.equal(await panel.locator(".opinion-report").count(), 0, "cached answer while revalidating access");
    await panel.getByText(/conteúdo não está disponível/).waitFor();
    await check();
    await open("request");
    await tab.waitFor();
    await page.evaluate(() => window.opinion.deny());
    await inbox.click();
    await page.locator(".inbox-focus").waitFor();
    assert.equal(await allow.count(), 0);
    await page.getByText(/confirmar o acesso/).waitFor();
    await check();

    await open("request", { width: 900, height: 1100 });
    await inbox.click();
    await button("Mostrar a barra lateral").click();
    await page.locator(".inbox-item").focus();
    await arm();
    assert(await page.locator(".main-column[inert] .inbox-focus").count());
    assert.equal(await allow.isVisible(), false);
    assert(!await page.locator(".main-column").evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_confirm"), 0);
    await page.setViewportSize({ width: 1380, height: 1100 });
    await allow.click();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    for (const via of ["sidebar", "tasks"]) {
      await open("kept&retain");
      const row = page.locator(".session-row").filter({ hasText: "Parecer" });
      await row.waitFor();
      if (via === "sidebar") await row.click();
      else {
        await button("Tarefas").click();
        await page.locator(".task-open:visible").filter({ hasText: "Desconto" }).first().click();
      }
      await panel.getByText(/Não devolvido/).waitFor();
      assert.equal(await calls("pty_spawn"), 0);
      await check();
    }
    await open("error&retain");
    await page.waitForFunction(() => window.__calls.consultation_view);
    await arm();
    const before = await calls("consultation_view");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(n => window.__calls.consultation_view > n, before);
    assert.equal(await calls("pty_spawn"), 0);
    await check();

    await open("long&prior");
    await tab.click();
    await allow.waitFor();
    await arm();
    assert(!await panel.locator(".opinion-report").evaluate(el => el.getBoundingClientRect().top < innerHeight));
    await inbox.click();
    await page.locator(".inbox-others").getByText("Ver parecer").click();
    await panel.getByText("Parecer disponível").waitFor();
    await arm();
    assert(await panel.locator(".opinion-report").evaluate(el => el.getBoundingClientRect().top < innerHeight));
    await inbox.click();
    await allow.waitFor();
    assert.equal(await page.locator(".inbox-others").count(), 0);
    await check();

    await open("empty&busy");
    const chat = page.locator('[data-tab="agent"]');
    await chat.focus();
    await set("request");
    await tab.waitFor();
    assert(await chat.evaluate(el => el === document.activeElement));
    await button("Ver pedido de opinião").waitFor();
    await shot("02-aviso");
    await page.evaluate(() => window.opinion.changed());
    await chat.press("ArrowLeft");
    assert(await tab.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Space");
    await allow.waitFor();
    await allow.evaluate(b => b.click());
    assert.equal(await calls("consultation_confirm"), 0);
    await shot("01-pedido");
    const accessibility = await panel.ariaSnapshot();
    assert(accessibility.includes("Autorizar uma consulta") && accessibility.includes("sem pedir outra confirmação"));
    // Version, target and authorization, in this order.
    await panel.focus();
    await page.keyboard.press("Tab");
    assert(await version.evaluate(el => el.matches(":focus-visible") && el.value === ""));
    await page.keyboard.press("Tab");
    assert(await isolated.evaluate(el => el.matches(":focus-visible") && el.checked));
    await page.keyboard.press("Tab");
    assert(await allow.evaluate(b => b.matches(":focus-visible") && !!b.getAttribute("aria-describedby")));
    assert.deepEqual(await page.evaluate(() => window.opinion.notices.filter(n => n.opinion)), [
      { sessionId: "shop", opinion: true, title: "Maestro", body: "Uma tarefa pede uma segunda opinião." },
    ]);
    await inbox.click();
    await allow.waitFor();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_confirm"), 0);
    await shot("03-decidir");
    await arm();
    await page.keyboard.press("1");
    if (!await calls("consultation_confirm")) { await arm(); await page.keyboard.press("1"); }
    await button("Tentar de novo").waitFor();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_retry"), 0);
    assert.equal(await calls("consultation_confirm"), 1);
    await page.locator(".inbox-item[aria-current=true]").press("Enter");
    await panel.getByText(/Já há uma consulta/).waitFor();
    await shot("08-ocupada");
    await arm();
    await button("Tentar de novo").dblclick();
    await button("Parar consulta").waitFor();
    assert.equal(await calls("consultation_retry"), 1);
    assert.equal(await calls("consultation_cancel"), 0);
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await shot("04-andamento");
    assert(await panel.locator(".meter i").first().evaluate(el => getComputedStyle(el).animationName === "none" || parseFloat(getComputedStyle(el).animationDuration) <= 0.01));
    await set("returned");
    await panel.getByText(/Devolvido na chamada/).waitFor();
    await shot("05-parecer");
    await set("partial");
    await panel.getByText(/Feito sobre uma versão/).waitFor();
    await shot("06-parcial");
    await set("login");
    await button("Abrir um terminal").waitFor();
    await shot("07-falha");
    const writes = await calls("pty_write");
    await button("Abrir um terminal").click();
    await page.locator('[data-tab^="sh:"][aria-selected=true]').waitFor();
    assert.equal(await calls("pty_write"), writes);
    await check();

    await open("request&quiet", narrow);
    await button("Ver pedido de opinião").click();
    await allow.waitFor();
    await shot("09-pedido-900");
    // At 900 px the sidebar floats above both columns. Force an actual right overlay
    // with the widest docked sidebar just above the compact breakpoint.
    await page.evaluate(() => localStorage.setItem("sidebarWidth", "480"));
    await open("request&quiet", { width: 1001, height: 600 });
    await button("Ver pedido de opinião").click();
    await allow.waitFor();
    await button("Mostrar a barra lateral").click();
    await page.locator(".session-side[data-shut]").waitFor();
    await button("Detalhes").click();
    await page.locator('.session-side[data-overlay]').waitFor();
    assert.equal(await button("Detalhes").getAttribute("aria-pressed"), "true");
    await page.locator(".opinion-panel[inert]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator('.task-details-btn[aria-pressed=false]').waitFor();
    assert(await button("Detalhes").evaluate(b => b === document.activeElement));
    for (const common of [true, false]) {
      await button("Detalhes").click();
      await page.locator(".session-side[data-overlay]").waitFor();
      await page.evaluate(value => window.opinion.open(value), common);
      await page.locator(`.session-center:not([inert]) [data-tab="${common ? "agent" : "opinion"}"][aria-selected="true"]`).waitFor();
      assert.equal(await calls("consultation_confirm"), 0);
    }
    await button("Recolher a barra lateral").click();
    await page.evaluate(() => localStorage.removeItem("sidebarWidth"));
    await page.setViewportSize(narrow);
    await tab.focus();
    await page.keyboard.press("Control+Tab");
    await page.locator('[data-tab=chat][aria-pressed=true]').waitFor();
    await page.keyboard.press("Control+Shift+Tab");
    await allow.waitFor();
    await set("returned");
    await panel.getByText("Parecer disponível").waitFor();
    await shot("10-parecer-900");
    await set("long-report");
    assert(await panel.evaluate(el => el.scrollHeight > el.clientHeight));
    await set("long", "long");
    await allow.waitFor();
    assert.equal(await panel.locator(".opinion-question p").evaluate(el => el.textContent.length), 20000);
    assert.equal(await panel.locator("bdi").count(), 50);
    await shot("13-extensa");
    await set("hidden");
    await panel.getByText(/confirmar o acesso/).waitFor();
    assert.equal(await allow.count(), 0);
    assert.equal(await panel.locator("bdi").count(), 0);
    await set("error");
    await panel.getByText(/conferir esta tarefa/).waitFor();
    await set("history");
    await panel.getByText("Consultas anteriores desta tarefa").waitFor();
    await set("empty");
    await tab.waitFor({ state: "detached" });
    await page.evaluate(() => window.opinion.open());
    await arm();
    assert.equal(await panel.count(), 0);
    assert.equal(await calls("notify_session"), 0);
    await check();

    for (const [theme, n] of [["noite", 11], ["cafe", 12]]) {
      await open("request&theme=" + theme);
      await tab.press("Enter");
      await allow.waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      await shot(n + "-" + theme);
    }
    await open("request&codex&pausadas&checking");
    await tab.click();
    assert.equal(await page.locator('[data-tab="chat"]').count(), 0);
    await panel.getByText(/Anthropic/).waitFor();
    await panel.getByText(/automações estiverem pausadas/).waitFor();
    await arm();
    await allow.click();
    await panel.getByText("Conferindo a consulta").waitFor();
    await arm();
    await button("Desistir").click();
    await panel.getByText("Consulta recusada").waitFor();
    assert.equal(await calls("consultation_cancel"), 1);
    await set("held");
    await panel.getByText(/fim do processo/).waitFor();
    assert.equal(await button("Parar consulta").count(), 0);
    await set("uncertain");
    await panel.getByText(/Entrega incerta/).waitFor();
    await set("pending");
    await panel.getByText(/Repasse sem confirmação/).waitFor();
    await check();

    await open("storage");
    await tab.click();
    await allow.waitFor();
    assert(await allow.isDisabled());
    await page.evaluate(() => { window.__dialogNo = true; });
    await button("Recuperar registro…").click();
    assert.equal(await calls("consultation_recover"), 0);
    await page.evaluate(() => { window.__dialogNo = false; });
    await button("Recuperar registro…").click();
    await panel.getByText(/anterior preservado/).waitFor();
    assert.equal(await calls("consultation_recover"), 1);
    await set("newer");
    await panel.getByText(/versão mais nova/).waitFor();
    assert.equal(await button("Recuperar registro…").count(), 0);
    await set("limit");
    await panel.getByText(/limite de consultas/).waitFor();
    assert(await allow.isDisabled());
    await set("expires");
    await panel.getByText("Pedido expirado").waitFor();
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    await open("request&broad", narrow);
    await tab.waitFor();
    await page.evaluate(() => window.opinion.open());
    await panel.getByText(/acesso amplo/).waitFor();
    await page.evaluate(() => window.opinion.open(true));
    await chat.and(page.locator("[aria-selected=true]")).waitFor();
    await inbox.click();
    await button("Mostrar a barra lateral").click();
    await page.locator(".inbox-list").waitFor();
    await page.locator(".inbox-item").focus();
    await arm();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_confirm"), 0);
    assert.equal(await allow.count(), 0);
    await button("Recolher a barra lateral").click();
    await page.locator(".inbox-item").focus();
    await allow.waitFor();
    assert.equal(await calls("consultation_confirm"), 0);
    await page.keyboard.press("2");
    assert.equal(await calls("consultation_cancel"), 0);
    await arm();
    await page.keyboard.press("2");
    if (!await calls("consultation_cancel")) { await arm(); await page.keyboard.press("2"); }
    await page.getByText("Tudo em dia").waitFor();
    assert.equal(await calls("consultation_cancel"), 1);
    await set("kept", "kept");
    await page.getByText("Ver parecer", { exact: true }).waitFor();
    assert(!await page.getByText(/return subtotal/).count());
    await arm();
    await page.keyboard.press("e");
    await page.getByText("Tudo em dia").waitFor();
    await check();

    await open("kept&retain");
    await inbox.click();
    await page.getByText("Ver parecer", { exact: true }).waitFor();
    await arm();
    await page.getByText("Ver parecer", { exact: true }).click();
    await panel.getByText(/Não devolvido/).waitFor();
    assert.equal(await calls("pty_spawn"), 0);
    await inbox.click();
    await page.getByText("Tudo em dia").waitFor();
    await page.reload();
    await inbox.click();
    await page.getByText("Ver parecer", { exact: true }).waitFor();
    assert.equal(await calls("pty_spawn"), 0);
    await check();

    await open("request");
    await tab.click();
    await arm();
    await allow.focus();
    await allow.evaluate(b => b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true })))
      .then(accepted => assert.equal(accepted, false, "held Enter must cancel default activation"));
    await set("request", "replaced");
    await page.locator('[data-opinion="replaced"]').waitFor();
    assert(!await allow.evaluate(b => b === document.activeElement));
    await arm();
    await allow.click();
    await button("Parar consulta").waitFor();
    await page.evaluate(() => { window.opinion.hold(); window.dispatchEvent(new Event("focus")); });
    await panel.getByText("Conferindo acesso à consulta…").waitFor();
    assert.equal(await panel.locator(".opinion-question").count(), 0);
    await arm();
    await button("Parar consulta").click();
    await panel.getByText("Cancelada", { exact: true }).waitFor();
    await page.evaluate(() => window.opinion.release());
    await arm();
    assert.equal(await button("Parar consulta").count(), 0);
    assert.equal(await calls("consultation_cancel"), 1);
    await check();

    // The choice survives a new check of the access, in both surfaces, by keyboard and by mouse.
    const recheck = async () => {
      await page.evaluate(() => { window.opinion.hold(); window.dispatchEvent(new Event("focus")); });
      await page.getByText("Conferindo acesso à consulta…").waitFor();
      assert.equal(await allow.count(), 0);
      await page.evaluate(() => window.opinion.release());
      await allow.waitFor();
    };
    const isFocused = locator => locator.evaluate(el => el === document.activeElement && el.matches(":focus-visible"));
    const fromInbox = page.getByRole("button", { name: /^Abrir sessão/ });
    for (const start of ["panel", "inbox"]) {
      for (const keyboard of [false, true]) {
        await open("request&tabs&quiet", narrow);
        await tab.waitFor();
        await (start === "panel" ? tab : inbox).click();
        await allow.waitFor();
        assert(await isolated.isChecked());
        assert(await page.getByRole("radio", { name: /Regras de frete/ }).isDisabled());
        if (keyboard) {
          await isolated.focus();
          await page.keyboard.press("ArrowDown");
          assert(await checkout.isChecked() && await isFocused(checkout));
          // The busy one is skipped.
          await page.keyboard.press("ArrowDown");
          assert(await isolated.isChecked());
          await page.keyboard.press("ArrowUp");
        } else await checkout.check();
        assert(await checkout.isChecked());
        await recheck();
        assert(await checkout.isChecked(), "choice lost when the focus returned");
        // Nothing takes the focus by itself. Tab returns to the two choices in order.
        assert(!await isFocused(allow));
        if (keyboard) {
          await page.keyboard.press("Tab");
          assert(await isFocused(page.locator(".opinion-version select:visible")));
          await page.keyboard.press("Tab");
          assert(await isFocused(checkout), "focus lost after the check");
        }
        // The same request in the other surface.
        for (const next of start === "panel" ? [inbox, fromInbox] : [fromInbox, inbox]) {
          await next.click();
          await allow.waitFor();
          assert(await checkout.isChecked(), "choice lost in the other surface");
        }
        if (start === "panel" && !keyboard) await shot("14-escolha-900");
        await arm();
        if (keyboard) {
          await checkout.focus();
          await page.keyboard.press("Tab");
          assert(await isFocused(allow));
          await page.keyboard.press("Enter");
          if (!await calls("consultation_confirm")) { await arm(); await page.keyboard.press("Enter"); }
        } else {
          if (start === "inbox") await readNotice();
          await allow.click();
        }
        // Its terminal is not open here, so nothing is written and nothing changes by itself.
        await page.getByText(/Nada foi escrito lá\..*na aba “Checkout em uma página”/).waitFor();
        assert.equal(await calls("consultation_by_hand"), 0);
        assert.equal(await calls("consultation_confirm"), 1);
        await check();
      }
    }

    // One click calls the other tab, and the person stays where they are.
    const row = name => page.locator(".session-row").filter({ hasText: name }).first();
    const boxOf = async text => {
      await button("Tarefas").click();
      await page.getByRole("button", { name: /Retomar.*Checkout/ }).first().click();
      await page.waitForFunction(() => window.__spawns?.some(s => s.id === "other"));
      await arm();
      await page.evaluate(t => window.preview.output("other", "\x1b[2J\x1b[H──────\r\n❯ " + t + "\r\n──────\x1b[1A\r\x1b[" + (t.length + 2) + "C"), text);
      if (await button("Mostrar a barra lateral").isVisible()) await button("Mostrar a barra lateral").click();
      await row("Desconto do cliente").click();
    };
    for (const start of ["panel", "inbox"]) {
      await open("request&tabs&quiet");
      await boxOf("");
      await (start === "panel" ? tab : inbox).click();
      await allow.waitFor();
      await checkout.focus();
      await page.keyboard.press("Space");
      assert.equal(await allow.innerText().then(text => text.split("\n")[0].trim()), "Autorizar e chamar a aba");
      await page.getByText(/com um código de uso único/).waitFor();
      if (start === "panel") await shot("24-chamar-a-aba");
      const written = await calls("pty_write");
      await arm();
      await page.keyboard.press("Tab");
      assert(await isFocused(allow));
      await page.keyboard.press("Enter");
      if (!await calls("consultation_confirm")) { await arm(); await page.keyboard.press("Enter"); }
      if (start === "inbox") {
        // Nothing else is asked from the person.
        await page.getByText("Tudo em dia").waitFor();
        await row("Desconto do cliente").click();
        await tab.click();
      }
      await panel.getByText(/enviou o pedido na aba “Checkout em uma página”/).waitFor();
      assert.deepEqual([await calls("consultation_confirm"), await calls("consultation_call"), await calls("consultation_enter"), await calls("pty_write")], [1, 1, 1, written]);
      if (start === "panel") await shot("25-aba-chamada");
      await set("heard");
      await panel.getByText(/recebeu o pedido/).waitFor();
      await set("read");
      await panel.getByText(/leu a pergunta/).waitFor();
      await set("answered");
      await panel.getByText("Parecer disponível").waitFor();
      await check();
    }
    // One shared choice. The second question stays on MCP in the same turn.
    await open("request&tabs&quiet&duo", narrow);
    await boxOf("");
    await page.locator(".sidebar[data-collapsed]").waitFor();
    await tab.click();
    const twice = page.getByRole("checkbox", { name: /Permitir até duas rodadas/ });
    const swap = page.getByRole("checkbox", { name: /Inverter funções/ });
    assert(await twice.isDisabled() && !await twice.isChecked());
    await version.selectOption("staged");
    await panel.getByText("const total = 36;").waitFor();
    await checkout.check();
    await swap.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    assert(await isFocused(twice));
    await page.keyboard.press("Space");
    await shot("30-dupla-900");
    await inbox.click();
    assert(await twice.isChecked() && await swap.isChecked());
    const pair = button("Autorizar até duas rodadas e chamar a aba");
    await pair.focus();
    await arm();
    await page.keyboard.press("Enter");
    await page.getByText("Tudo em dia").waitFor();
    await button("Mostrar a barra lateral").click();
    await row("Desconto do cliente").click();
    if (await button("Recolher a barra lateral").isVisible()) await button("Recolher a barra lateral").click();
    await tab.click();
    await panel.getByText(/enviou o pedido na aba/).waitFor();
    await set("reviewing");
    await panel.getByText(/Avaliação pendente/).waitFor();
    await button("Parar consulta").waitFor();
    await set("clarifying");
    await panel.getByText("Rodada 2 · Esclarecimento").waitFor();
    await panel.getByText(/A regra dá 36/).waitFor();
    assert.equal(await button("Ir para a aba").count(), 0);
    await set("resolved");
    await panel.getByText(/O total não muda/).waitFor();
    assert.equal(await panel.locator(".opinion-round").count(), 2);
    assert.deepEqual([await calls("consultation_confirm"), await calls("consultation_call"), await calls("consultation_enter")], [1, 1, 1]);
    await shot("31-dupla-900");
    const secondReport = panel.locator(".opinion-round").last().locator(".opinion-report");
    await page.keyboard.press("Tab");
    await secondReport.focus();
    assert(await isFocused(secondReport));
    await page.evaluate(() => { window.opinion.hold(); return window.opinion.changed(); });
    await secondReport.getByText("Conferindo acesso à consulta…").waitFor();
    assert(await isFocused(secondReport));
    assert(!/O total não muda|A regra dá 36/.test(await page.locator("body").innerText()));
    await page.evaluate(() => window.opinion.release());
    await panel.getByText(/O total não muda/).waitFor();
    assert(await isFocused(secondReport));
    await page.evaluate(() => { window.opinion.deny(); return window.opinion.changed(); });
    await panel.getByText(/conteúdo não está disponível/).waitFor();
    assert(!/O total não muda|A regra dá 36/.test(await page.locator("body").innerText()));

    // A draft that the screen shows late never goes with the message, and a stop counts before the Enter.
    for (const start of ["panel", "inbox"]) for (const what of ["late draft", "first columns", "late change", "slow screen", "stop", "stop after a failed read"]) {
      await open("request&tabs&quiet");
      await boxOf("");
      await (start === "panel" ? tab : inbox).click();
      await checkout.check();
      await page.evaluate(async kind => {
        const { getTerminal } = await import("/src/lib/terminals.ts");
        const out = window.preview.output.bind(window.preview);
        if (kind === "late draft") getTerminal("other").term.input("rascunho ", true);
        window.preview.output = async (id, data) => {
          if (id !== "other" || !data.includes("Código")) return out(id, data);
          if (kind === "late draft") return out(id, "rascunho " + data);
          if (kind === "first columns") return out(id, "\x1b[2J\x1b[H──────\r\n❯ " + data.replace(" Código", "\r\nXYCódigo") + "\r\n──────\x1b[1A\r\x1b[3C");
          if (kind === "slow screen") { setTimeout(() => void out(id, data), 900); return; }
          if (kind === "late change") {
            // Maestro takes long to check the access, and the box changes meanwhile.
            const tauri = window.__TAURI_INTERNALS__, invoke = tauri.invoke;
            tauri.invoke = async (cmd, ...rest) => {
              if (cmd === "consultation_enter") {
                await out(id, " rascunho");
                await new Promise(resolve => setTimeout(resolve, 200));
              }
              return invoke(cmd, ...rest);
            };
            return out(id, data);
          }
          if (kind !== "stop") {
            const tauri = window.__TAURI_INTERNALS__, invoke = tauri.invoke;
            tauri.invoke = (cmd, ...rest) => {
              if (cmd !== "consultation_view") return invoke(cmd, ...rest);
              tauri.invoke = invoke;
              return Promise.reject("unconfirmed");
            };
          }
          // The screen takes long, so that only the stop can keep the Enter from going.
          const stop = () => {
            window.__failed = document.body.innerText.includes("Não foi possível conferir esta tarefa");
            [...document.querySelectorAll("button")].find(b => b.textContent === "Parar consulta")?.click();
          };
          setTimeout(stop, 60);
          setTimeout(() => void out(id, data), 500);
        };
      }, what);
      await page.waitForTimeout(1100);
      if (start === "inbox") await readNotice();
      await allow.click();
      if (what.startsWith("stop")) {
        await page.waitForFunction(() => window.__calls.consultation_cancel === 1);
        assert.equal(await page.evaluate(() => window.__failed), what !== "stop", start + " " + what);
        await page.waitForTimeout(700);
      }
      else if (what === "slow screen") await page.waitForFunction(() => window.__calls.consultation_enter === 1);
      else await page.getByText(/sem o Enter/).waitFor();
      await page.waitForTimeout(300);
      assert.deepEqual([await calls("consultation_call"), await calls("consultation_enter"), await calls("consultation_cancel")],
        [1, what === "slow screen" || what === "late change" ? 1 : 0, what.startsWith("stop") ? 1 : 0], start + " " + what);
      if (what === "late draft" && start === "panel") await shot("29-rascunho-atrasado");
      await check();
    }
    // A text that waits there is never touched. The card tells why, and only another click lets the person ask there.
    await open("request&tabs&quiet");
    await boxOf("rascunho");
    await tab.click();
    await checkout.check();
    await arm();
    await allow.click();
    await panel.getByText(/Há um texto não enviado na aba[^.]*\. Nada foi escrito lá/).waitFor();
    assert.equal(await calls("consultation_call"), 0);
    await shot("26-aba-com-rascunho");
    await arm();
    await button("Pedir na aba").click();
    await page.locator(".session-row.active, .session-row[aria-current]").filter({ hasText: "Checkout" }).first().waitFor();
    assert.deepEqual([await calls("consultation_by_hand"), await calls("consultation_call"), await calls("consultation_enter")], [1, 0, 0]);
    await row("Desconto do cliente").click();
    await tab.click();
    await panel.getByText(/Vá até a aba “Checkout em uma página” e envie: Atenda a consulta do Maestro\./).waitFor();
    assert.equal(await button("Pedir na aba").count(), 0);
    await shot("28-pedir-na-aba");
    await set("typed");
    await panel.getByText(/sem o Enter/).waitFor();
    await shot("27-falta-o-enter");
    await inbox.click();
    await button("Ir para a aba").waitFor();
    await set("missed");
    await page.getByText(/o Maestro não envia de novo/).waitFor();
    await arm();
    await button("Parar consulta").click();
    await page.getByText("Tudo em dia").waitFor();
    assert.equal(await calls("consultation_cancel"), 1);
    await check();

    // A lost target never becomes another one by itself, and a new request starts from the beginning.
    await open("request&tabs&quiet", narrow);
    await tab.click();
    for (const loss of ["closed", "another conversation", "busy"]) {
      await checkout.check();
      const before = await page.evaluate(what => {
        const all = window.opinion.offered();
        window.opinion.offer(what === "closed" ? all.slice(1)
          : all.map(t => t.opening !== 7 ? t : what === "busy" ? { ...t, busy: true } : { ...t, opening: 8 }));
        return all;
      }, loss);
      await panel.getByText(/A aba escolhida fechou/).waitFor();
      assert.equal(await panel.locator("input[type=radio]:checked").count(), 0, loss);
      assert(await allow.isDisabled());
      if (loss === "closed") await shot("15-escolha-perdida-900");
      // The tab is still there, so the keyboard stays on it.
      if (loss === "another conversation") assert(await checkout.evaluate(el => el === document.activeElement));
      await page.evaluate(all => window.opinion.offer(all), before);
      await page.waitForFunction(() => [...document.querySelectorAll(".opinion-panel input[type=radio]")].some(el => el.parentElement.textContent.includes("Checkout") && !el.disabled));
      assert.equal(await panel.locator("input[type=radio]:checked").count(), 0, "came back by itself");
      assert(await allow.isDisabled());
    }
    await checkout.check();
    await set("request", "next");
    await page.locator("[data-opinion=next]").waitFor();
    assert(await isolated.isChecked());
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    // Tabs with the same name are told apart before the click and after it.
    await open("request&tabs&twins&quiet", narrow);
    await tab.click();
    await allow.waitFor();
    const names = await panel.locator(".choice").evaluateAll(all => all.map(el => el.textContent).filter(text => text.includes("Checkout")));
    assert.equal(names.length, 3);
    assert.equal(new Set(names).size, 3);
    const twin = page.getByRole("radio", { name: /\(feature\/LOJA-139\)/ });
    await twin.check();
    await panel.getByRole("group", { name: "Quem responde", exact: true }).scrollIntoViewIfNeeded();
    await shot("16-homonimas-900");
    await arm();
    await allow.click();
    await panel.getByText(/na aba “Checkout em uma página” \(feature\/LOJA-139\), envie/).waitFor();
    await set("answered");
    await panel.getByText(/na aba “Checkout em uma página” \(feature\/LOJA-139\)/).first().waitFor();
    await check();

    // Four of them, in two pairs, before the click and after it.
    await open("request&tabs&twins&pairs&quiet", narrow);
    await tab.click();
    await allow.waitFor();
    const paired = await panel.locator(".choice").evaluateAll(all => all.map(el => el.textContent.match(/“Checkout em uma página” \([^)]*\)/)?.[0]).filter(Boolean));
    assert.equal(paired.length, 4);
    assert.equal(new Set(paired).size, 4);
    const last = page.getByRole("radio", { name: /\(feature\/LOJA-139, 2ª de 2 iguais/ });
    assert.equal(await last.count(), 1);
    await last.check();
    await panel.getByRole("group", { name: "Quem responde", exact: true }).scrollIntoViewIfNeeded();
    await shot("18-dois-pares-900");
    await arm();
    await allow.click();
    await panel.getByText(/na aba “Checkout em uma página” \(feature\/LOJA-139, 2ª de 2 iguais[^)]*\), envie/).waitFor();
    await shot("19-dois-pares-enviada-900");
    // Taken is not delivered yet.
    await set("reading");
    await panel.getByText(/2ª de 2 iguais[^)]*\) pediu a pergunta/).waitFor();
    assert.equal(await panel.getByText(/leu a pergunta/).count(), 0);
    await shot("23-conferindo-a-entrega-900");
    await set("read");
    await panel.getByText(/2ª de 2 iguais[^)]*\) leu a pergunta/).waitFor();
    await set("answered");
    await panel.getByText(/na aba “Checkout em uma página” \(feature\/LOJA-139, 2ª de 2 iguais/).first().waitFor();
    await check();

    // So does a question that still waits for the click. The choice and the way out stay, and nothing can be authorized.
    await open("request&tabs&twins&quiet", narrow);
    await tab.click();
    const question = panel.getByText(/O cupom é aplicado/).first();
    await question.waitFor();
    await twin.check();
    await page.evaluate(() => { window.opinion.hold(); return window.opinion.changed(); });
    await panel.getByText("Conferindo acesso à consulta…").waitFor();
    assert(!/cupom é aplicado/.test(await page.locator("body").innerText()));
    assert(await allow.isDisabled());
    assert(await button("Recusar").isEnabled());
    assert(await twin.evaluate(el => el === document.activeElement && el.checked));
    await shot("20-pergunta-em-conferencia-900");
    await page.evaluate(() => window.opinion.release());
    await question.waitFor();
    assert(await twin.isChecked());
    await arm();
    assert(await allow.isEnabled());
    assert.equal(await calls("consultation_confirm"), 0);
    await check();

    // The keyboard stays on the authorization while the access is checked, and nothing counts until a moment after it.
    for (const start of ["panel", "inbox"]) {
      for (const state of ["request&tabs&quiet", "busy&quiet"]) {
        const go = state.startsWith("busy") ? button("Tentar de novo") : allow;
        const sent = async () => await calls("consultation_confirm") + await calls("consultation_retry");
        await open(state, narrow);
        await tab.waitFor();
        await (start === "panel" ? tab : inbox).click();
        await go.waitFor();
        if (state.startsWith("request")) await checkout.check();
        await go.scrollIntoViewIfNeeded();
        await go.focus();
        await arm();
        await page.evaluate(() => { window.opinion.hold(); return window.opinion.changed(); });
        await page.getByText("Conferindo acesso à consulta…").waitFor();
        await arm();
        assert(await go.evaluate(el => el === document.activeElement), "focus lost while the access is checked");
        for (const key of ["Enter", "Space", "1"]) await page.keyboard.press(key);
        await go.click({ force: true });
        assert.equal(await sent(), 0, "authorized while the access is checked");
        if (start === "inbox" && state.startsWith("request")) await shot("21-foco-em-conferencia-900");
        await page.evaluate(() => window.opinion.release());
        await page.waitForFunction(() => !document.querySelector(".opinion-box [aria-disabled=true]"));
        await page.keyboard.press("Enter");
        assert.equal(await sent(), 0, "authorized by a key from before the content came back");
        assert(await go.evaluate(el => el === document.activeElement), "focus lost after the check");
        await arm();
        await page.keyboard.press("Enter");
        if (!await sent()) { await arm(); await page.keyboard.press("Enter"); }
        // An isolated agent that started asks nothing else from the person, so it leaves the inbox.
        await (start === "inbox" && state.startsWith("busy") ? page.getByText("Tudo em dia") : button("Parar consulta")).waitFor();
        assert.equal(await sent(), 1);
        await check();
      }
    }

    // The inbox keeps the way to stop, as the tab does, when the window comes back and the reading takes long.
    await open("request&tabs&quiet", narrow);
    await inbox.click();
    await allow.waitFor();
    await checkout.check();
    await readNotice();
    await arm();
    await allow.click();
    await button("Parar consulta").waitFor();
    await page.evaluate(() => { window.opinion.hold(); window.dispatchEvent(new Event("focus")); });
    await page.locator(".opinion-inbox").getByText("Conferindo acesso à consulta…").waitFor();
    assert(!/cupom é aplicado/.test(await page.locator("body").innerText()));
    await shot("22-parar-na-caixa-900");
    await arm();
    await page.locator(".inbox-focus").focus();
    await page.keyboard.press("1");
    assert.equal(await calls("consultation_cancel"), 0);
    await button("Parar consulta").click();
    await page.waitForFunction(() => window.__calls.consultation_cancel === 1);
    await page.evaluate(() => window.opinion.release());
    await page.getByText("Tudo em dia").waitFor();
    await check();

    // An answer that is already on the screen goes away when a link is lost, without focus, click or reload.
    await open("request&tabs&twins&quiet", narrow);
    await tab.click();
    await twin.check();
    await arm();
    await allow.click();
    await panel.getByText(/Nada foi escrito lá/).waitFor();
    await set("answered");
    const report = panel.locator(".opinion-report");
    await report.getByText(/o total pode ficar negativo/).waitFor();
    // It goes away before the answer of the check, and the keyboard keeps its place.
    await report.focus();
    await page.evaluate(() => { window.opinion.hold(); return window.opinion.changed(); });
    await report.getByText("Conferindo acesso à consulta…").waitFor();
    assert(!/total pode ficar|cupom é aplicado/.test(await page.locator("body").innerText()));
    assert(await report.evaluate(el => el === document.activeElement));
    await page.evaluate(() => window.opinion.release());
    await report.getByText(/o total pode ficar negativo/).waitFor();
    assert(await report.evaluate(el => el === document.activeElement));
    await page.evaluate(() => { window.opinion.deny(); return window.opinion.changed(); });
    await report.waitFor({ state: "detached" });
    await panel.getByText(/conteúdo não está disponível/).waitFor();
    assert(!/total pode ficar|cupom é aplicado/.test(await page.locator("body").innerText()));
    assert.equal(await calls("notify_session"), 0);
    await shot("17-vinculo-perdido-900");
  }
  console.log(personal ? "Maestro pessoal OK" : "ME.Maestro OK");
} finally {
  await browser.close();
}
