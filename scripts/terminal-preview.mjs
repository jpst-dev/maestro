// Terminal da sessão com dev/preview.html: nenhum shell nem agente real.
// Use --personal na edição pessoal.
import assert from "node:assert/strict";
import { createServer } from "node:http";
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
const id = me ? "r1" : "v1";
const shell = n => `${id}-sh${n}`;

const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
const failures = [];
let ran = 0;

async function scenario(name, run, { width = 1440, height = 900, mac = false } = {}) {
  let loads = 0;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (!req.url.includes("favicon")) loads++;
    res.end("<title>Página fictícia</title><h3>Servidor</h3>");
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const site = `http://localhost:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  if (mac) await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
  await page.route("**/*", route => [url.origin, new URL(site).origin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = id => page.locator(`.session-area [data-tab="${id}"]`);
  const view = page.locator(".terminal-view:not([hidden])");
  const foot = view.locator(".terminal-foot");
  const find = page.getByRole("textbox", { name: "Buscar neste terminal" });
  const count = text => page.waitForFunction(t => document.querySelector(".terminal-view:not([hidden]) .terminal-find-count")?.textContent === t, text);
  const hold = async key => {
    await page.keyboard.down(key);
    for (let i = 0; i < 4; i++) { await page.waitForTimeout(40); await page.keyboard.down(key); }
    await page.keyboard.up(key);
  };
  const output = (terminal, data) => page.evaluate(([id, data]) => window.preview.output(id, data), [terminal, data]);
  /** O que foi ao Rust desde a última limpeza: o comando, o terminal e as teclas. */
  const sent = (...cmds) => page.evaluate(cmds => window.__sent.filter(c => cmds.includes(c.cmd)), cmds);
  const clear = () => page.evaluate(() => { window.__sent.length = 0; });
  const inTerminal = () => page.waitForFunction(() => document.activeElement?.closest(".terminal-view:not([hidden]) .xterm"));
  /** Clica num endereço da tela: coluna e linha a partir de zero, a uns 8 × 15 px. */
  const follow = async (column, row = 0) => {
    const screen = await view.locator(".xterm-screen").boundingBox();
    await page.mouse.move(screen.x + 8 * column, screen.y + 8 + 15 * row, { steps: 3 });
    await page.waitForFunction(() => document.querySelector(".terminal-view:not([hidden]) .xterm-cursor-pointer"));
    await page.mouse.down();
    await page.mouse.up();
  };
  const newShell = async () => {
    await button("Novo terminal").click();
    await inTerminal();
    await page.waitForTimeout(120);
  };
  /** O programa encerra sozinho, como com `exit`. */
  const quit = terminal => page.evaluate(id => window.__TAURI_INTERNALS__.invoke("pty_kill", { id, launch: window.__spawns.find(s => s.id === id).launch }), terminal);
  const lines = (n, text = "linha") => Array.from({ length: n }, (_, i) => `${text} ${i + 1}\r\n`).join("");
  try {
    await page.goto(url.href + (me ? "?demo" : "?vitrine"));
    await page.locator(".task-header h1").waitFor();
    await page.evaluate(() => {
      window.__sent = [];
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      ipc.invoke = (cmd, args, options) => {
        window.__sent.push({ cmd, id: args?.id, data: args?.data });
        return invoke(cmd, args, options);
      };
    });
    // A demonstração muda a sessão 400 ms depois de abrir o agente.
    await page.waitForTimeout(700);
    await tab("terminal").click();
    await inTerminal();
    await run({ page, button, tab, view, foot, output, sent, clear, inTerminal, newShell, lines, quit, find, count, hold, follow, site, loads: () => loads });
    assert.deepEqual(errors, []);
    if (!me) assert.deepEqual(await page.evaluate(() => Object.keys(window.__calls).filter(k => k.startsWith("mepro_"))), []);
    console.log(name, "OK");
  } catch (error) {
    console.error(name, error);
    failures.push(name);
  } finally {
    await page.close();
    server.close();
  }
}

const scenarios = [
  ...["sidebar", "window"].flatMap(target => ["terminal", "chat", ...(me ? ["maestro"] : [])].map(mode =>
    [`spontaneous exit keeps ${target} focus in ${mode}`, async ({page, tab, newShell, find, clear, quit, sent}) => {
      const who = mode === "maestro" ? "m1" : me ? "r6" : id;
      await page.locator(`.sidebar button[data-session="${who}"]`).click();
      await tab("terminal").click();
      if (mode !== "terminal") {
        await tab("chat").click();
        await page.locator(".chat-composer textarea").fill("Rascunho a revisar");
      }
      if (mode === "maestro") await page.keyboard.press("Control+Shift+Backquote");
      else await newShell();
      await page.waitForFunction(id => window.__spawns.some(s => s.id === id), who + "-sh1");
      await page.keyboard.press("Control+Shift+KeyF");
      await find.fill("trecho");
      const nav = target === "sidebar" ? page.locator(".sidebar .nav-mrs") : page.getByRole("button", {name:"Minimizar", exact:true});
      if (target === "sidebar") await nav.focus();
      else {
        for (let i=0; i<25 && !await nav.evaluate(e=>e===document.activeElement); i++) await page.keyboard.press("Shift+Tab");
        assert(await nav.evaluate(e=>e===document.activeElement));
      }
      await clear();
      await quit(who + "-sh1");
      await tab("sh:1").waitFor({ state: "detached" });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const kept = await nav.evaluate(e => document.activeElement === e);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(250);
      assert.deepEqual(await sent("pty_write", "permission_respond"), []);
      assert(kept, "the focused button must keep focus");
      if (target === "sidebar") await page.locator(".mrs-page").waitFor();
    }])),
  ...["Enter", "Escape"].map(key =>
    [`held key cannot change terminal: ${key}`, async ({page, tab, newShell, clear, sent, inTerminal}) => {
      await newShell();
      await clear();
      await page.keyboard.down(key);
      await tab("terminal").click();
      await inTerminal();
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      await page.keyboard.press(key);
      const data = key === "Enter" ? "\r" : "\x1b";
      assert.deepEqual(await sent("pty_write"), [shell(1), id].map(id => ({cmd:"pty_write", id, data})));
    }]),
  ["fixed footer on the agent and on a shell", async ({ foot, newShell }) => {
    assert.equal((await foot.boundingBox()).height, 36);
    assert.match(await foot.textContent(), /^Claude/);
    await newShell();
    assert.equal((await foot.boundingBox()).height, 36);
    assert.match(await foot.textContent(), /^PowerShell/);
  }],
  ["switching views neither resizes nor starts a process", async ({ page, tab, sent, clear, newShell, foot }) => {
    await foot.waitFor();
    await newShell();
    await tab("agent").click();
    await page.waitForTimeout(200);
    await clear();
    for (let i = 0; i < 5; i++) {
      await tab("chat").click();
      await page.locator(".session-area .chat-scroll").waitFor();
      await page.waitForTimeout(60);
      await tab("terminal").click();
      await page.waitForTimeout(60);
      await tab("sh:1").click();
      await page.waitForTimeout(60);
      await tab("agent").click();
      await page.waitForTimeout(60);
    }
    assert.deepEqual(await sent("pty_resize", "pty_spawn", "pty_write"), []);
  }],
  ["back to the end of the output", async ({ page, button, output, sent, clear, inTerminal, newShell, lines, view }) => {
    await newShell();
    const end = button("Ir ao fim da saída");
    await output(shell(1), lines(200));
    await page.waitForTimeout(150);
    assert.equal(await end.count(), 0);
    await clear();
    await view.locator(".xterm-screen").hover();
    await page.mouse.wheel(0, -600);
    await end.waitFor();
    // Saída nova não puxa quem está lendo acima.
    await output(shell(1), lines(20, "nova"));
    await page.waitForTimeout(150);
    assert.equal(await end.count(), 1);
    await end.click();
    await end.waitFor({ state: "detached" });
    await inTerminal();
    assert.deepEqual(await sent("pty_write", "pty_resize"), []);
  }],
  ["rename from the tab, its double click and the footer", async ({ page, button, tab, foot, sent, clear, newShell }) => {
    await newShell();
    await newShell();
    const dialog = page.locator("dialog.rename-terminal");
    const field = dialog.getByRole("textbox", { name: "Nome do terminal" });
    const selected = () => field.evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd));
    await clear();
    const openers = [
      async () => { await tab("sh:2").focus(); await page.keyboard.press("F2"); },
      () => tab("sh:2").dblclick(),
      () => foot.getByRole("button", { name: "Renomear Terminal 2", exact: true }).click(),
    ];
    for (const open of openers) {
      await open();
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute("aria-label"), "Renomear terminal");
      assert.equal(await selected(), "Terminal 2");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    await openers[0]();
    await field.fill("   ");
    assert(await dialog.getByRole("button", { name: "Renomear" }).isDisabled());
    await field.fill("Servidor");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await tab("sh:2").textContent(), "Servidor");
    assert.equal(await tab("sh:2").getAttribute("data-tip"), "Servidor");
    await button("Fechar Servidor").waitFor();
    assert.equal(await tab("sh:1").textContent(), "Terminal 1");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.tab), "sh:2");
    assert.deepEqual(await sent("pty_write"), []);
  }],
  ["F2 inside the terminal belongs to the shell", async ({ page, sent, clear, newShell }) => {
    await newShell();
    await clear();
    await page.keyboard.press("F2");
    await page.waitForTimeout(100);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.deepEqual((await sent("pty_write")).map(c => [c.id, c.data]), [[shell(1), "\x1bOQ"]]);
  }],
  ["held Enter while renaming stays out of the shell", async ({ page, tab, foot, sent, clear, newShell, hold }) => {
    await newShell();
    await clear();
    const field = page.locator("dialog[open]").getByRole("textbox");
    // No rodapé, a mesma pressão não abre e confirma, nem confirma e reabre.
    await foot.getByRole("button", { name: "Renomear Terminal 1", exact: true }).focus();
    await hold("Enter");
    await field.fill("Testes");
    await hold("Enter");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await foot.getByRole("button", { name: "Renomear Testes", exact: true }).waitFor();
    await tab("sh:1").focus();
    await page.keyboard.press("F2");
    await field.fill("Servidor");
    await hold("Enter");
    assert.equal(await tab("sh:1").textContent(), "Servidor");
    assert.deepEqual(await sent("pty_write"), []);
  }],
  ["the dialog closes with its terminal", async ({ page, tab, newShell, quit }) => {
    await newShell();
    await newShell();
    await tab("sh:2").dblclick();
    await page.locator("dialog[open]").waitFor();
    await quit(shell(2));
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    await tab("sh:2").waitFor({ state: "detached" });
    assert.equal(await tab("sh:1").getAttribute("aria-selected"), "true");
  }],
  // Quem digitava num terminal que encerrou não continua no programa que ficou.
  ...[["the name", 1], ["the name", 2], ["the search", 1], ["the search", 2], ["the shell itself", 1]].map(([where, shells]) =>
    [`typing in ${where} stops when shell ${shells} ends`, async ({ page, tab, button, newShell, sent, clear, quit, inTerminal }) => {
      await page.evaluate(id => window.preview.permission(id, "bash"), id);
      for (let i = 0; i < shells; i++) await newShell();
      if (where === "the name") {
        await tab(`sh:${shells}`).focus();
        await page.keyboard.press("F2");
        await page.locator("dialog[open]").waitFor();
      } else if (where === "the search") await page.keyboard.press("Control+Shift+KeyF");
      await page.keyboard.type("Serv");
      await clear();
      await quit(shell(shells));
      await page.keyboard.type("id");
      await tab(`sh:${shells}`).waitFor({ state: "detached" });
      await page.waitForTimeout(300);
      for (const key of ["o", "r", "Space", "Enter", "Escape"]) await page.keyboard.press(key);
      // As teclas ainda dadas ao shell que encerrava são dele.
      const others = (await sent("pty_write", "permission_respond")).filter(c => c.id !== shell(shells));
      assert.deepEqual(others, []);
      // O próximo Tab segue do centro, e a aba leva ao terminal.
      await page.keyboard.press("Tab");
      assert(await page.evaluate(() => !!document.activeElement.closest(".session-center")));
      await tab(shells === 1 ? "terminal" : "sh:1").click();
      await inTerminal();
      assert.equal(await button("Buscar neste terminal").count(), 1);
    }]),
  ["a shell that ends does not send a name to the Chat", async ({ page, tab, newShell, sent, clear, quit }) => {
    await tab("chat").click();
    await newShell();
    await tab("sh:1").focus();
    await page.keyboard.press("F2");
    await page.keyboard.type("Serv");
    await clear();
    await quit(shell(1));
    await tab("sh:1").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    await page.keyboard.type("idor");
    await page.keyboard.press("Enter");
    assert.deepEqual(await sent("pty_write", "permission_respond"), []);
    assert.equal(await page.evaluate(() => document.querySelector(".chat-composer textarea")?.value ?? ""), "");
  }],
  ...["terminal", "chat"].map(mode => [`a shell that ends does not take the focus from the sidebar to the ${mode}`, async ({ page, tab, newShell, sent, clear, quit }) => {
    await tab(mode).click();
    await newShell();
    await page.locator(`.sidebar button[data-session="${id}"]`).focus();
    await page.keyboard.press("F2");
    await page.locator(".sidebar input").first().waitFor();
    await page.keyboard.type("Fre");
    await clear();
    await quit(shell(1));
    await tab("sh:1").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    await page.keyboard.type("te");
    assert.equal(await page.evaluate(() => document.activeElement.value), "Frete");
    assert.deepEqual(await sent("pty_write"), []);
  }]),
  ["typing in the search stops when Claude reopens", async ({ page, tab, button, sent, clear, find }) => {
    if (!me) return;
    const child = page.locator('.sidebar button[data-session="r6"]');
    await child.click();
    await page.waitForFunction(() => window.__spawns.some(s => s.id === "r6"));
    await page.waitForTimeout(600);
    await page.evaluate(() => window.preview.activity("r6", "working"));
    await page.locator('.sidebar button[data-session="m1"]').click();
    await button("Permissões do maestro").click();
    await page.locator(".grant-pop input[type=checkbox]").first().check();
    await page.locator(".grant-pop .btn-accent").click();
    await page.keyboard.press("Escape");
    // A tarefa ocupada só reabre com a permissão nova quando para.
    const spawns = await page.evaluate(() => window.__spawns.length);
    await child.click();
    await tab("terminal").click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("Serv");
    await clear();
    await page.evaluate(() => window.preview.activity("r6", "finished"));
    await page.waitForFunction(n => window.__spawns.length > n, spawns);
    await page.waitForTimeout(400);
    await page.keyboard.type("idor");
    await page.keyboard.press("Enter");
    assert.equal(await find.count(), 0);
    assert.deepEqual(await sent("pty_write"), []);
  }],
  ["a menu keeps the search closed", async ({ page, button, find, sent, clear }) => {
    await button("Opções da tarefa").click();
    await page.locator(".popover").waitFor();
    await clear();
    await page.keyboard.press("Control+Shift+KeyF");
    await page.waitForTimeout(150);
    assert.equal(await find.count(), 0);
    await page.keyboard.press("Escape");
    await page.locator(".popover").waitFor({ state: "detached" });
    assert.deepEqual(await sent("pty_write"), []);
  }],
  ["dragging over an address selects it", async ({ page, view, output, newShell, site }) => {
    await newShell();
    await output(shell(1), `\x1b[2J\x1b[H${site}pedidos\r\n`);
    await page.waitForTimeout(100);
    const screen = await view.locator(".xterm-screen").boundingBox();
    await page.mouse.move(screen.x + 20, screen.y + 8, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(screen.x + 120, screen.y + 8, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.equal(await page.locator("iframe.browser-frame").count(), 0);
  }],
  ["an address cut between two outputs", async ({ page, button, output, newShell }) => {
    await newShell();
    await output(shell(1), "  Local: http://localhost:51");
    await output(shell(1), "73/pedidos\r\n");
    await button("Abrir localhost:5173/pedidos no Navegador").click();
    await button("Servidores e páginas recentes").click();
    assert.equal(await page.locator(".browser-menu").getByText("localhost:51", { exact: true }).count(), 0);
  }],
  ["clearing the history leaves nothing to scroll to", async ({ page, button, output, newShell, lines, view }) => {
    await newShell();
    await output(shell(1), lines(200));
    await page.waitForTimeout(100);
    await view.locator(".xterm-screen").hover();
    await page.mouse.wheel(0, -400);
    await button("Ir ao fim da saída").waitFor();
    await output(shell(1), "\x1b[2J\x1b[3J\x1b[H");
    await button("Ir ao fim da saída").waitFor({ state: "detached" });
  }],
  ["find in the output", async ({ page, button, output, sent, clear, inTerminal, newShell, lines, find, count, hold }) => {
    await newShell();
    await output(shell(1), lines(300) + "Falhou um\r\nfalhou DOIS\r\nFALHOU três\r\n");
    await page.waitForTimeout(150);
    await clear();
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("falhou");
    await count("1 / 3");
    await page.keyboard.press("Enter");
    await count("2 / 3");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await count("1 / 3");
    await page.keyboard.press("Shift+Enter");
    await count("3 / 3");
    await button("Anterior").click();
    await count("2 / 3");
    await button("Próximo").click();
    await count("3 / 3");
    // Saída nova atualiza a contagem sem mudar o resultado atual.
    await output(shell(1), "falhou quatro\r\n");
    await count("3 / 4");
    await find.fill("nada disso");
    await count("0 / 0");
    await find.fill("");
    await count("");
    await find.fill("linha");
    await count("1 / 300");
    await hold("Enter");
    await hold("Escape");
    assert.equal(await find.count(), 0);
    await inTerminal();
    assert.equal(await page.locator(".xterm-decoration").count(), 0);
    // Fechar também pelo botão, com Enter segurado.
    await button("Buscar neste terminal").click();
    assert.equal(await find.inputValue(), "");
    await button("Fechar a busca").focus();
    await hold("Enter");
    await inTerminal();
    assert.deepEqual(await sent("pty_write", "pty_resize"), []);
  }],
  ["the search takes the focus before the next key", async ({ page, find }) => {
    // Sem esperar uma tarefa nova: uma tecla rápida depois do atalho iria ao Claude.
    assert.equal(await page.evaluate(async () => {
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", key: "F", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      for (let i = 0; i < 100; i++) await null;
      return document.activeElement.getAttribute("aria-label");
    }), await find.getAttribute("aria-label"));
  }],
  ["a request arriving during a search gets no key", async ({ page, sent, clear, find, count, output, inTerminal, foot }) => {
    await output(id, "falhou aqui\r\n");
    await clear();
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("falhou aqui");
    await count("1 / 1");
    await page.evaluate(id => window.preview.permission(id, "bash"), id);
    await page.evaluate(id => window.preview.activity(id, "input"), id);
    await page.waitForTimeout(600);
    assert(await find.evaluate(e => e === document.activeElement));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await inTerminal();
    await foot.locator("[data-asking]").waitFor();
    assert.deepEqual(await sent("pty_write", "pty_resize", "permission_respond"), []);
  }],
  ["each terminal keeps its search", async ({ page, tab, output, newShell, find, count, sent, clear }) => {
    await newShell();
    await newShell();
    await output(shell(2), "abc abc\r\n");
    await clear();
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("abc");
    await count("1 / 2");
    await tab("sh:1").click();
    assert.equal(await find.count(), 0);
    await tab("sh:2").click();
    assert.equal(await find.inputValue(), "abc");
    await count("1 / 2");
    // Com a busca aberta, o atalho volta ao campo.
    await page.keyboard.press("Control+Shift+KeyF");
    assert(await find.evaluate(e => e === document.activeElement && e.selectionEnd === 3 && e.selectionStart === 0));
    assert.deepEqual(await sent("pty_write", "pty_resize", "pty_spawn"), []);
  }],
  ["the shortcut stays out of the Chat, the tools and the dialogs", async ({ page, tab, newShell, find }) => {
    await tab("chat").click();
    await page.locator(".session-area .chat-scroll").waitFor();
    await page.keyboard.press("Control+Shift+KeyF");
    assert.equal(await find.count(), 0);
    assert.equal(await page.locator(".chat-find").count(), 0);
    await page.keyboard.press("Control+KeyF");
    await page.locator(".chat-find").waitFor();
    await page.keyboard.press("Escape");
    await newShell();
    if (!await tab("summary").isVisible()) await page.locator(".task-details-btn").click();
    await tab("summary").focus();
    await page.keyboard.press("Control+Shift+KeyF");
    assert.equal(await find.count(), 0);
    await tab("sh:1").focus();
    await page.keyboard.press("F2");
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Control+Shift+KeyF");
    assert.equal(await find.count(), 0);
  }],
  ["on macOS the Chat keeps its own search", async ({ page, tab, newShell, find }) => {
    await tab("chat").click();
    await page.locator(".session-area .chat-scroll").waitFor();
    await page.keyboard.press("Meta+KeyF");
    await page.locator(".chat-find").waitFor();
    assert.equal(await find.count(), 0);
    await page.keyboard.press("Escape");
    await newShell();
    await page.keyboard.press("Meta+KeyF");
    await find.waitFor();
    await page.keyboard.press("Escape");
    // No editor, a busca é a do arquivo.
    if (!await tab("changes").isVisible()) await page.locator(".task-details-btn").click();
    await page.keyboard.press("Meta+KeyP");
    await page.getByRole("dialog").or(page.locator(".code-find, .file-search")).first().waitFor({ timeout: 1000 }).catch(() => {});
    await page.keyboard.type("Pedido");
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.locator(".session-editor:not([hidden]) .cm-content").first().click();
    await page.keyboard.press("Meta+KeyF");
    await page.locator(".cm-search").waitFor();
    assert.equal(await find.count(), 0);
  }, { mac: true }],
  ["the terminal ends during a search", async ({ page, tab, newShell, output, count, quit }) => {
    await newShell();
    await newShell();
    await output(shell(2), "abc abc\r\n");
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("abc");
    await count("1 / 2");
    await output(shell(2), "abc\r\n");
    await quit(shell(2));
    await tab("sh:2").waitFor({ state: "detached" });
    // A busca adiada pela última saída não pode falhar num terminal que já saiu.
    await page.waitForTimeout(400);
  }],
  ...[[1440, 900], [900, 600]].map(([width, height]) => [`local server beside the terminal at ${width} × ${height}`, async ({ page, button, tab, output, newShell, sent, clear, site, loads, hold, follow }) => {
    const label = `Abrir ${site.slice(7, -1)} no Navegador`;
    const address = page.getByRole("textbox", { name: "Endereço" });
    const opened = async () => {
      await page.waitForFunction(site => document.querySelector("iframe.browser-frame")?.src === site, site);
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Endereço");
    };
    await newShell();
    await newShell();
    await output(shell(2), `\x1b[2J\x1b[H  Local:   \x1b[36m${site}\x1b[0m\r\n`);
    await button(label).waitFor();
    await tab("sh:1").click();
    assert.equal(await button(label).count(), 0);
    await tab("sh:2").click();
    await clear();
    await button(label).focus();
    await hold("Enter");
    await opened();
    await page.waitForTimeout(200);
    assert.equal(loads(), 1);
    // Um pedido em seguida não recebe as teclas.
    await page.evaluate(id => window.preview.permission(id, "bash"), id);
    await page.waitForTimeout(700);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
    assert.deepEqual(await sent("pty_write", "permission_respond"), []);
    const count = loads();
    // O endereço no texto faz o mesmo e preserva a página.
    await tab("sh:2").click();
    await follow(16);
    await opened();
    await page.waitForTimeout(200);
    assert.equal(loads(), count);
    assert.deepEqual(await sent("pty_write", "permission_respond", "plugin:opener|open_url"), []);
  }, { width, height }]),
  ["an address broken across lines is one link", async ({ page, output, newShell, site, follow }) => {
    await newShell();
    const long = site + "a".repeat(200);
    await output(shell(1), `\x1b[2J\x1b[H${long}\r\n`);
    await page.waitForTimeout(100);
    await follow(5, 1);
    await page.waitForFunction(long => document.querySelector("iframe.browser-frame")?.src === long, long);
  }],
  ["the coordinator and other sites open outside", async ({ page, tab, button, output, newShell, sent, clear, site, follow }) => {
    const click = async () => {
      await follow(5);
      await page.waitForTimeout(100);
    };
    await newShell();
    await clear();
    await output(shell(1), "\x1b[2J\x1b[H\x1b]8;;https://exemplo.com/\x07site de exemplo\x1b]8;;\x07\r\n");
    await page.waitForTimeout(100);
    await click();
    assert.equal((await sent("plugin:opener|open_url")).length, 1);
    if (!me) return;
    await page.locator('.sidebar button[data-session="m1"]').click();
    await tab("agent").waitFor();
    await tab("terminal").click();
    await page.waitForTimeout(300);
    await output("m1", `\x1b[2J\x1b[H${site}\r\n`);
    await page.waitForTimeout(100);
    assert.equal(await button(`Abrir ${site.slice(7, -1)} no Navegador`).count(), 0);
    await click();
    assert.equal((await sent("plugin:opener|open_url")).length, 2);
    assert.equal(await page.locator("iframe.browser-frame").count(), 0);
  }],
  ["long names, five shells and output during a search", async ({ page, tab, view, output, newShell, sent, clear, find }) => {
    for (let n = 1; n <= 5; n++) {
      await newShell();
      await tab(`sh:${n}`).focus();
      await page.keyboard.press("F2");
      await page.locator("dialog[open] input").fill(`Servidor da homologação número ${n} e mais`);
      await page.keyboard.press("Enter");
      await page.locator("dialog.rename-terminal").waitFor({ state: "detached" });
    }
    assert.equal((await tab("sh:5").innerText()).trim().length, 30);
    await page.waitForTimeout(200);
    await clear();
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("alvo");
    for (let n = 0; n < 40; n++) {
      await output(shell(5), `alvo ${n}\r\n`);
      await page.waitForTimeout(15);
    }
    await page.waitForTimeout(400);
    assert.match(await view.locator(".terminal-find").innerText(), / \/ 40/);
    assert(await find.evaluate(node => node === document.activeElement));
    assert.deepEqual(await sent("pty_write", "pty_resize"), []);
    // Nada passa da largura da janela nem do rodapé.
    const { page: wide, foot } = await page.evaluate(() => {
      const node = document.querySelector(".terminal-view:not([hidden]) .terminal-foot");
      return { page: document.documentElement.scrollWidth - innerWidth, foot: node.scrollWidth - node.clientWidth };
    });
    assert.deepEqual([wide, foot], [0, 0]);
  }, { width: 900, height: 600 }],
  ["a request on the agent's terminal leads to the Chat", async ({ page, button, foot, sent, clear }) => {
    await page.evaluate(id => window.preview.chat(id, false), id);
    assert.equal(await button("Ver no Chat").count(), 0);
    await page.evaluate(id => window.preview.permission(id, "bash"), id);
    await page.evaluate(id => window.preview.activity(id, "input"), id);
    await foot.locator("[data-asking]").waitFor();
    await clear();
    await button("Ver no Chat").click();
    await page.locator(".session-area .chat-perm").first().waitFor();
    assert.deepEqual(await sent("pty_write", "permission_respond"), []);
  }],
];

try {
  const queue = scenarios.filter(([name]) => name.includes(process.env.ONLY ?? ""));
  ran = queue.length;
  const worker = async () => { for (let next; (next = queue.shift());) await scenario(...next); };
  await Promise.all([worker(), worker(), worker()]);
} finally {
  await browser.close();
}
console.log(`${ran - failures.length}/${ran}`);
assert.deepEqual(failures, []);
