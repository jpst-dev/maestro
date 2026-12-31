// Regressões de navegação com dev/preview.html. Use --personal na edição pessoal.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try {
    return require("playwright").chromium;
  } catch {
    return require("playwright-core").chromium;
  }
}

const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.protocol === "http:" && url.pathname === "/dev/preview.html");
const me = !process.argv.includes("--personal");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
const failures = [];

async function scenario(name, run, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.addEventListener("keyup", e => {
      if (window.missRelease && (e.key === "Escape" || e.key === "Enter")) {
        e.stopImmediatePropagation();
        window.missRelease = false;
      }
    }, true);
  });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = id => page.locator(`.session-area [data-tab="${id}"]`);
  const responses = () => page.evaluate(() => window.__calls.permission_respond ?? 0);
  const spawns = id => page.evaluate(id => (window.__spawns ?? []).filter(s => s.id === id).length, id);
  const files = page.locator('.session-strip [data-tab^="file:"]');
  const editor = page.locator(".session-editor .code-editor .cm-content:visible");
  const openFile = async () => {
    await page.locator('.diff-card button[aria-label^="Editar "]:visible').first().click();
    if (await page.locator(".session-side[data-wide]").count()) {
      await page.locator(".code-wide-host .cm-content:visible").waitFor();
      await button("Voltar ao lado da sessão").click();
      await files.first().click();
    }
    await editor.waitFor();
  };
  const open = async search => {
    await page.goto(url.href + search);
    await page.locator(".task-header h1").waitFor();
  };
  const card = page.locator(".session-area .chat-perm");
  const request = async () => {
    await open(me ? "?demo&cards" : "?vitrine&central");
    await tab("chat").click();
    await card.waitFor();
  };
  try {
    await run({ page, button, tab, card, request, responses, spawns, files, editor, openFile, open });
    assert.deepEqual(errors, []);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    console.log(name, "OK");
  } catch (error) {
    console.error(name, error);
    failures.push(name);
  } finally {
    await page.close();
  }
}

async function recordTerminalWrites(page) {
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
    window.writes = [];
    api.invoke = (command, args, ...rest) => {
      if (command === "pty_write") window.writes.push([args.id, args.data]);
      return invoke(command, args, ...rest);
    };
  });
  return () => page.evaluate(() => window.writes);
}

try {
  for (const path of ["terminal", "agent", "shell", "from-chat", "request"]) {
    await scenario(`Enter held across terminal focus: ${path}`, async ({ page, open, request, button, tab, card, responses }) => {
      if (path === "request") await request();
      else {
        await open(me ? "?demo" : "?vitrine");
        await tab("chat").click();
      }
      const input = page.locator(".xterm-helper-textarea:focus");
      if (path !== "from-chat") {
        await tab("terminal").click();
        await input.waitFor({ state: "attached" });
      }
      if (path === "shell") await button("Novo terminal").click();
      const control = tab(path === "shell" ? "sh:1" : path === "agent" ? "agent" : "terminal");
      await control.waitFor();
      if (path === "shell" || path === "agent") assert.equal(await control.getAttribute("aria-selected"), "true");
      else assert.equal(await control.getAttribute("aria-pressed"), String(path !== "from-chat"));
      await page.locator(".task-header h1").click();
      for (let i = 0; i < 65 && !await control.evaluate(el => document.activeElement === el); i++)
        await page.keyboard.press("Tab");
      await control.and(page.locator(":focus")).waitFor();
      const writes = await recordTerminalWrites(page);
      await page.keyboard.down("Enter");
      await input.waitFor({ state: "attached" });
      assert.deepEqual(await writes(), []);
      await page.keyboard.down("Enter");
      await page.waitForTimeout(550);
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      assert.deepEqual(await writes(), []);
      assert.equal(await responses(), 0);
      if (path === "request") {
        await tab("chat").click();
        await card.waitFor();
        return;
      }
      const id = (me ? "r1" : "v1") + (path === "shell" ? "-sh1" : "");
      const enter = [id, "\r"];
      await page.keyboard.down("Enter");
      assert.deepEqual(await writes(), [enter]);
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      assert.deepEqual(await writes(), [enter, enter]);
      if (path === "terminal") {
        // Um Esc do xterm não libera o Enter retido na interface, mesmo se a janela perder o keyup.
        await control.focus();
        await page.keyboard.down("Enter");
        await input.waitFor({ state: "attached" });
        await page.keyboard.press("Escape");
        await page.keyboard.down("Enter");
        const expected = [enter, enter, [id, "\x1b"]];
        assert.deepEqual(await writes(), expected);
        await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.missRelease = true; });
        await page.keyboard.up("Enter");
        await page.keyboard.press("Enter");
        assert.deepEqual(await writes(), [...expected, enter]);
        // Na direção inversa, Enter no terminal não libera o Esc que fechou o painel.
        await tab("changes").click();
        await button("Ampliar painel").click();
        await page.locator(".task-header h1").click();
        await page.keyboard.down("Escape");
        await input.waitFor({ state: "attached" });
        await page.keyboard.press("Enter");
        await page.keyboard.down("Escape");
        await page.keyboard.up("Escape");
        assert.deepEqual(await writes(), [...expected, enter, enter]);
      }
    });
  }

  await scenario("Escape held over a menu only closes the menu", async ({ page, open, button, tab }) => {
    await open(me ? "?demo" : "?vitrine");
    await tab("changes").click();
    const wide = page.locator(".session-side[data-wide]");
    if (!await wide.count()) await button("Ampliar painel").click();
    await wide.waitFor();
    await page.locator(".session-row[data-session]:visible").first().click({ button: "right" });
    await page.locator(".popover").waitFor();
    await page.keyboard.down("Escape");
    await page.locator(".popover").waitFor({ state: "detached" });
    for (let i = 0; i < 3; i++) await page.keyboard.down("Escape");
    await page.waitForTimeout(100);
    assert.equal(await wide.count(), 1);
    await page.keyboard.up("Escape");
    await page.keyboard.press("Escape");
    await wide.waitFor({ state: "detached" });
  });

  await scenario("Escape held over a menu keeps the overlaid sidebar", async ({ page, open }) => {
    await open(me ? "?demo" : "?vitrine");
    const collapsed = page.locator(".sidebar[data-collapsed]");
    await collapsed.waitFor({ state: "attached" });
    await page.keyboard.press("Control+Shift+L");
    await page.locator(".sidebar:not([data-collapsed])").waitFor();
    await page.locator(".session-row[data-session]:visible").first().click({ button: "right" });
    await page.locator(".popover").waitFor();
    await page.keyboard.down("Escape");
    await page.locator(".popover").waitFor({ state: "detached" });
    for (let i = 0; i < 3; i++) await page.keyboard.down("Escape");
    await page.waitForTimeout(100);
    assert.equal(await collapsed.count(), 0);
    await page.keyboard.up("Escape");
    await page.keyboard.press("Escape");
    await collapsed.waitFor({ state: "attached" });
  }, 900);

  for (const path of ["wide", "tasks"]) {
    await scenario(`Escape held across ${path} never writes to the terminal`, async ({ page, open, button, tab, responses }) => {
      await open(me ? "?demo" : "?vitrine");
      await tab("terminal").click();
      await page.locator(".terminal-host .xterm-screen:visible").first().click();
      const input = page.locator(".xterm-helper-textarea:focus");
      await input.waitFor({ state: "attached" });
      const writes = await recordTerminalWrites(page);
      const leave = async () => {
        if (path === "tasks") {
          await page.keyboard.press("Control+Shift+B");
          await page.locator(".tasks h1").click();
        } else {
          await tab("changes").click();
          await button("Ampliar painel").click();
          await page.locator(".task-header h1").click();
        }
        await page.keyboard.down("Escape");
        await input.waitFor({ state: "attached" });
      };
      await leave();
      await page.keyboard.down("Escape");
      await page.waitForTimeout(550);
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
      assert.deepEqual(await writes(), []);
      // Nova tecla e sua repetição no xterm. Simular também um keyup perdido fora da janela.
      const esc = [me ? "r1" : "v1", "\x1b"];
      await page.keyboard.down("Escape");
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
      assert.deepEqual(await writes(), [esc, esc]);
      await leave();
      await page.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        window.missRelease = true;
      });
      await page.keyboard.down("Escape");
      assert.deepEqual(await writes(), [esc, esc]);
      await page.keyboard.up("Escape");
      await page.keyboard.press("Escape");
      assert.deepEqual(await writes(), [esc, esc, esc]);
      assert.equal(await responses(), 0);
    });
  }

  for (const path of ["inactive", "last", "neighbor", "explicit", "terminal", "session", "dirty", "reopen"]) {
    await scenario(`Delayed file after close: ${path}`, async ({ page, open, tab, button, editor }) => {
      await open(me ? "?demo" : "?vitrine");
      await tab("chat").click();
      await page.evaluate(() => {
        const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
        api.invoke = async (command, args, ...rest) => {
          if (command === "fs_find") return ["src/App.tsx"];
          if (command === "fs_read_file" && args.path === "README.md" && !window.releaseRead) {
            await new Promise(resolve => { window.releaseRead = resolve; });
            const file = await invoke(command, args, ...rest);
            window.readDone = true;
            return file;
          }
          return invoke(command, args, ...rest);
        };
      });
      await page.keyboard.press("Control+Shift+P");
      await page.locator(".code-search input").fill("App");
      await page.locator(".code-result").first().click();
      await editor.waitFor();
      const row = name => page.locator(`.code-row[title="${name}"]`);
      const file = name => tab("file:" + name);
      const first = "src/App.tsx", second = "package.json", pending = "README.md";
      const two = ["inactive", "neighbor", "dirty"].includes(path);
      if (two) {
        await row(second).click();
        await file(second).dblclick();
        await editor.waitFor();
      }
      if (path === "dirty") {
        await editor.press("Control+Home");
        await page.keyboard.type("preservar ");
      }
      await row(pending).click();
      await page.waitForFunction(() => !!window.releaseRead);
      const closed = path === "neighbor" ? second : first;
      await button("Fechar " + closed).click();
      await file(closed).waitFor({ state: "detached" });
      const change = async id => {
        await page.locator(`button.session-row[data-session="${id}"]`).click();
        await page.locator(`.workspace-frame[data-session-id="${id}"]`).waitFor();
      };
      if (path === "explicit") await tab("chat").click();
      if (path === "terminal") await button("Novo terminal").click();
      if (path === "session") await change(me ? "r7" : "v2");
      if (path === "reopen") {
        // A segunda leitura termina primeiro. Fechar essa aba antes da primeira resposta.
        await row(pending).click();
        await file(pending).waitFor();
        await button("Fechar " + pending).click();
        await file(pending).waitFor({ state: "detached" });
      }
      await page.evaluate(() => window.releaseRead());
      await page.waitForFunction(() => window.readDone);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      if (path === "session") {
        assert.equal(await file(pending).count(), 0);
        await change(me ? "r1" : "v1");
      }
      assert.equal(await file(closed).count(), 0);
      if (["explicit", "terminal", "session", "reopen"].includes(path)) {
        assert.equal(await file(pending).count(), 0);
        assert.equal(await tab(path === "terminal" ? "sh:1" : "agent").getAttribute("aria-selected"), "true");
      } else {
        assert.equal(await file(pending).count(), 1);
        assert.equal(await file(pending).getAttribute("aria-selected"), "true");
        if (two) await file(closed === first ? second : first).click();
        if (path === "dirty") assert.match(await editor.innerText(), /preservar/);
        await file(pending).click({ button: "middle" });
        await file(pending).waitFor({ state: "detached" });
      }
    });
  }

  for (const [path, key, width] of [
    ["wide", "Enter"], ["wide", "Escape"], ["held", "Escape"], ["expander", null],
    ["tasks", "Enter"], ["file", "Enter"], ["overlay", "Escape", 1001], ["wide", "Enter", 900],
  ]) {
    await scenario(`Return with old request: ${path} ${key ?? ""} ${width ?? 1440}`, async ({ page, button, tab, card, request, responses, files, openFile }) => {
      if (path === "overlay") await page.addInitScript(() => localStorage.setItem("sidebarWidth", "480"));
      await request();
      if (path === "tasks") {
        await page.keyboard.press("Control+Shift+B");
        await page.locator(".tasks h1").click();
      } else {
        if (path === "overlay") await page.keyboard.press("Control+Shift+L");
        await tab("changes").click();
        await page.locator(".diff-card:visible").first().waitFor();
        if (path === "file") await openFile();
        else if (path === "overlay") await page.locator(".session-side[data-overlay]").waitFor();
        else await button("Ampliar painel").click();
        if (path !== "expander") await page.locator(".task-header h1").click();
      }
      await page.waitForTimeout(1650);
      assert.equal(await responses(), 0);
      if (path === "file") await files.first().click({ button: "middle" });
      else if (path === "held") await page.keyboard.down("Escape");
      else await page.keyboard.press("Escape");
      await card.waitFor();
      // Conferir também depois de vencer o tempo de proteção de uma nova montagem.
      await page.waitForTimeout(500);
      const focus = await page.evaluate(() => ({
        decision: !!document.activeElement.closest(".chat-perm"),
        visible: document.activeElement !== document.body && !!document.activeElement.getClientRects().length,
      }));
      if (path === "held") {
        await page.keyboard.down("Escape");
        await page.keyboard.up("Escape");
      } else if (key) await page.keyboard.press(key);
      else await button("Ampliar painel").and(page.locator(":focus")).waitFor();
      assert.equal(await responses(), 0, "navigation decided a request");
      assert.deepEqual(focus, { decision: false, visible: true });
      await card.waitFor();
    }, width);
  }

  // O diálogo nativo e a lateral podem devolver o foco ao controle anterior.
  for (const path of ["palette", "sidebar"]) {
    await scenario(`Return from ${path} with a focused request`, async ({ page, card, open, tab, responses }) => {
      await open("?retomar");
      await tab("chat").click();
      await page.evaluate(() => window.preview.permission("r0", "bash"));
      await card.and(page.locator(":focus")).waitFor();
      await page.keyboard.press(path === "palette" ? "Control+Shift+K" : "Control+Shift+L");
      await page.locator(path === "palette" ? "dialog.palette input:focus" : ".sidebar:not([data-collapsed])").waitFor();
      await page.waitForTimeout(500);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      await page.keyboard.press("Escape");
      assert.equal(await responses(), 0);
      assert(!await card.evaluate(el => el.contains(document.activeElement)));
    }, 900);
  }

  // Repetição nativa em um botão também pode gerar clique. A primeira tecla parte fora do pedido.
  await scenario("Held keys, fresh request and deliberate answer", async ({ page, card, open, tab, responses }) => {
    await open("?retomar");
    await tab("chat").click();
    await page.locator(".chat-composer textarea").waitFor();
    await page.evaluate(() => window.preview.permission("r0", "bash"));
    await card.and(page.locator(":focus")).waitFor();
    await page.waitForTimeout(500);
    for (const [key, target] of [["Escape", card], ["Enter", card], ["Enter", card.getByText("Permitir uma vez")]]) {
      await page.locator(".task-header h1").click();
      await page.keyboard.down(key);
      await target.focus();
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      assert.equal(await responses(), 0);
    }
    await card.press("Enter");
    await card.waitFor({ state: "detached" });
    assert.equal(await responses(), 1);
    await page.waitForTimeout(1550);
    await page.evaluate(() => window.preview.permission("r0", "bash"));
    await card.and(page.locator(":focus")).waitFor();
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    assert.equal(await responses(), 2);
  });

  await scenario("Draft and dialog during inspection", async ({ page, card, request, responses, openFile, files }) => {
    await request();
    await card.getByRole("button", { name: "Recusar…" }).click();
    const note = card.locator("textarea");
    await note.fill("Preciso conferir");
    await card.getByRole("button", { name: "Ver alterações" }).click();
    await openFile();
    await files.first().click({ button: "middle" });
    await note.waitFor();
    await page.waitForTimeout(500);
    await page.keyboard.press("Enter");
    assert.equal(await responses(), 0);
    assert.equal(await note.inputValue(), "Preciso conferir");
    await page.keyboard.press("Control+Shift+K");
    await page.locator("dialog.palette input:focus").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog.palette").waitFor({ state: "detached" });
    assert.equal(await responses(), 0);
  });

  for (const path of ["Escape", "file", "dirty"]) {
    await scenario(`Inspect paused session: ${path}`, async ({ page, open, button, tab, openFile, editor, files, spawns }) => {
      // A edição pessoal não tem o retorno do QA. A pendência de revisão leva à mesma etapa Código.
      const id = me ? "b2" : "r1";
      await open("?retomar&comentarios&cards");
      await page.locator(".nav-attention").click();
      await page.locator(".inbox-item", { hasText: me ? "PF-94533" : "PF-1234" }).click();
      await page.locator(".inbox-focus").getByRole("button", { name: "Mais ações" }).click();
      await page.getByRole("menuitem", { name: /^Código · Ver alterações/ }).click();
      await page.locator(".session-side[data-wide] .diff-card").first().waitFor();
      assert.equal(await page.locator(".workspace-frame[data-session-id]").getAttribute("data-session-id"), id);
      assert.equal(await spawns(id), 0);
      if (path === "Escape") {
        await page.locator(".task-header h1").click();
        await page.keyboard.press("Escape");
      } else {
        await openFile();
        if (path === "dirty") {
          await editor.press("Control+Home");
          await page.keyboard.type("rascunho ");
          await page.keyboard.press("Control+Shift+P");
          await page.locator('.code-row[title="README.md"]').click();
          await files.nth(1).waitFor();
          await page.keyboard.press("Control+Tab");
          await button("Retomar sessão").waitFor();
          await page.keyboard.press("Control+Tab");
          await editor.waitFor();
          assert.equal(await spawns(id), 0);
          await files.nth(1).click({ button: "middle" });
          await files.first().click({ button: "middle" });
          await button("Cancelar").click();
          assert.match(await editor.innerText(), /rascunho/);
          assert.equal(await spawns(id), 0);
          await files.first().click({ button: "middle" });
          await button("Descartar").click();
        } else await files.first().click({ button: "middle" });
      }
      await tab("agent").and(page.locator('[aria-selected="true"]')).waitFor();
      await page.waitForTimeout(750);
      assert.equal(await spawns(id), 0, "inspection resumed the agent");
      await button("Retomar sessão").waitFor();
      if (path === "Escape") {
        await page.getByRole("heading", { name: "Sessão pausada" }).and(page.locator(":focus")).waitFor();
        await page.keyboard.press("Tab");
        await button("Retomar sessão").and(page.locator(":focus")).waitFor();
      }
      assert.equal(await page.locator(".session-area .xterm-helper-textarea:visible, .session-area .chat-composer:visible").count(), 0);
      await page.keyboard.press("Control+Shift+B");
      await page.locator(".tasks h1").waitFor();
      await page.keyboard.press("Escape");
      await tab("agent").waitFor();
      assert.equal(await spawns(id), 0);
      await (path === "Escape" ? tab("chat") : path === "file" ? tab("terminal") : button("Retomar sessão")).click();
      await page.waitForFunction(id => window.__spawns?.some(s => s.id === id), id);
      await tab("changes").click();
      await button("Ampliar painel").click();
      await page.keyboard.press("Escape");
      await tab("chat").click();
      await tab("terminal").click();
      await page.locator(".session-area .xterm-helper-textarea:visible").waitFor();
      assert.equal(await spawns(id), 1);
      assert.equal(await spawns("r0"), 1);
      assert.equal(await page.evaluate(() => window.__calls.pty_write ?? 0), 0);
    });
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
