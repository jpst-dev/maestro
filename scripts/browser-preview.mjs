// Navegador do painel com dev/preview.html e uma página fictícia de outra origem.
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

const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
const failures = [];
let ran = 0;

async function scenario(name, run, { width = 1440, height = 900, panel = 480 } = {}) {
  // Um servidor por cenário: a contagem de carregamentos é só dele.
  let loads = 0;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url.includes("favicon")) return res.end();
    if (req.url.startsWith("/lenta")) return; // nunca termina de abrir
    loads++;
    res.end(`<title>Página fictícia</title><body style="margin:0"><h3>${req.url}</h3><input id="field"><a id="link" href="/link">link</a><div style="height:3000px"></div>`);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  const site = `http://localhost:${port}/`;
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(size => { if (window === top) localStorage.setItem("detailsWidth", String(size)); }, panel);
  await page.route("**/*", route => [url.origin, new URL(site).origin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = id => page.locator(`.session-area [data-tab="${id}"]`);
  const address = page.getByRole("textbox", { name: "Endereço" });
  const frame = page.locator("iframe.browser-frame");
  const inside = () => page.frames().find(f => f.url().startsWith(site));
  const settled = async (path, count) => {
    await page.waitForFunction(([site]) => document.querySelector("iframe.browser-frame")?.src.startsWith(site), [site]);
    for (let i = 0; i < 50 && (loads !== count || !inside()); i++) await page.waitForTimeout(40);
    assert.equal(loads, count);
    await inside().waitForLoadState();
    assert.equal(await frame.getAttribute("src"), site + path);
  };
  const go = async path => { await address.fill(site + path); await address.press("Enter"); };
  const fill = async () => { await inside().fill("#field", "rascunho"); await inside().evaluate(() => scrollTo(0, 700)); };
  const kept = async count => {
    assert.deepEqual(await inside().evaluate(() => [document.querySelector("#field").value, scrollY]), ["rascunho", 700]);
    assert.equal(loads, count);
  };
  const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.tagName);
  const frameWidth = () => frame.evaluate(e => e.getBoundingClientRect().width);
  const wide = () => page.locator(".session-side[data-wide]").count();
  const pick = async name => {
    await page.locator(".browser-bottom .pick").click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  try {
    await page.goto(url.href + (me ? "?demo" : "?vitrine"));
    await page.locator(".task-header h1").waitFor();
    if (!await tab("browser").isVisible()) await page.locator(".task-details-btn").click();
    await tab("browser").click();
    await address.waitFor();
    await run({ port, site, loads: () => loads, page, button, tab, address, frame, inside, settled, go, fill, kept, focused, frameWidth, wide, pick });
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

const found = (page, urls) => page.evaluate(([id, text]) => window.preview.output(id, text), [id, urls.map(u => `  Local: ${u}\r\n`).join("")]);

const scenarios = [
  ["address, history and reload", async ({ port, site, loads, page, button, address, settled }) => {
    await address.fill(String(port));
    await address.press("Enter");
    await settled("", 1);
    await address.fill(`localhost:${port}/regras`);
    await address.press("Enter");
    await settled("regras", 2);
    assert(await button("Avançar").isDisabled());
    await button("Voltar").click();
    await settled("", 3);
    assert(await button("Voltar").isDisabled());
    await button("Avançar").click();
    await settled("regras", 4);
    await button("Recarregar").click();
    await settled("regras", 5);
    // O mesmo endereço recarrega sem criar outra entrada.
    await address.press("Enter");
    await settled("regras", 6);
    await button("Voltar").click();
    await settled("", 7);
    assert(await button("Voltar").isDisabled());
    await page.locator(".task-header h1").click();
    assert.equal(await address.inputValue(), `localhost:${port}`);
  }],
  ["held Enter opens once", async ({ port, site, loads, page, address, settled }) => {
    await address.fill(site);
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.waitForTimeout(300);
    await settled("", 1);
  }],
  ["invalid address and Escape", async ({ port, site, loads, page, address, settled, go, focused, wide, button }) => {
    await go("");
    await settled("", 1);
    for (const bad of ["qualquer coisa", "javascript:alert(1)", `http://ana:senha@localhost:${port}/`, url.origin + "/"]) {
      await address.fill(bad);
      await address.press("Enter");
      await page.getByText("Digite uma porta ou um endereço válido.").waitFor();
      assert.equal(await address.getAttribute("aria-invalid"), "true");
      assert.equal(await address.inputValue(), bad);
    }
    await settled("", 1);
    await button("Ampliar painel").click();
    await address.focus();
    await address.press("Escape");
    assert.equal(await address.inputValue(), site);
    assert.equal(await page.getByText("Digite uma porta ou um endereço válido.").count(), 0);
    assert.equal(await wide(), 1);
    assert.equal(await focused(), "Endereço");
    await address.press("Escape");
    assert.equal(await wide(), 0);
    assert.equal(await focused(), "Endereço");
    await settled("", 1);
  }],
  ["page moved by a link", async ({ port, site, loads, page, button, settled, go, inside }) => {
    await go("");
    await settled("", 1);
    const note = page.locator(".browser-moved");
    assert.equal(await note.count(), 0);
    await inside().click("#link");
    await note.waitFor();
    assert.equal(loads(), 2);
    await button("Recarregar").click();
    await settled("", 3);
    assert.equal(await note.count(), 0);
  }],
  ["going back before a slow page opens is not a move", async ({ page, button, settled, go, inside }) => {
    await go("");
    await settled("", 1);
    await go("lenta");
    await page.waitForTimeout(200);
    await button("Voltar").click();
    await settled("", 2);
    await page.waitForTimeout(200);
    assert.equal(await page.locator(".browser-moved").count(), 0);
    await inside().click("#link");
    await page.locator(".browser-moved").waitFor();
  }],
  ["Escape in the field only closes an empty menu", async ({ page, button, address, wide }) => {
    const menu = page.getByRole("menu", { name: "Servidores e páginas recentes" });
    await button("Ampliar painel").click();
    for (const text of ["", "rascunho"]) {
      await address.fill(text);
      await address.press("ArrowDown");
      await menu.waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
      assert.equal(await wide(), 1);
      assert.equal(await address.inputValue(), text);
    }
  }],
  ["servers and recent pages", async ({ port, site, loads, page, button, address, settled, go, focused }) => {
    await page.getByText("Abrir uma página").waitFor();
    await found(page, [site, site.slice(0, -1), "http://localhost:4173/"]);
    await found(page, [site.slice(0, -1)]);
    await page.locator(".browser-empty").getByRole("button", { name: `localhost:${port}` }).click();
    await settled("", 1);
    assert.equal(await focused(), "Endereço");
    await go("regras");
    await settled("regras", 2);
    await go("pedidos");
    await settled("pedidos", 3);
    await address.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Servidores e páginas recentes" });
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), [`localhost:${port}`, "localhost:4173", `localhost:${port}/regras`]);
    assert.deepEqual(await menu.locator(".menu-heading").allTextContents(), ["Do terminal desta sessão", "Recentes"]);
    await page.keyboard.press("Escape");
    assert.equal(await menu.count(), 0);
    assert.equal(await focused(), "Servidores e páginas recentes");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await settled("regras", 4);
    assert.equal(await focused(), "Endereço");
    await button("Voltar").click();
  }],
  ["click on the page closes a menu and keeps its focus", async ({ port, site, loads, page, button, settled, go, inside }) => {
    await go("");
    await settled("", 1);
    for (const open of [() => button("Servidores e páginas recentes").click(), () => page.locator(".browser-bottom .pick").click(),
      async () => { await button("Opções da tarefa").focus(); await page.keyboard.press("Enter"); }]) {
      await open();
      await page.locator(".popover").waitFor();
      await inside().click("#field");
      await page.locator(".popover").waitFor({ state: "detached" });
      await page.keyboard.type("a");
    }
    assert.equal(await inside().inputValue("#field"), "aaa");
    await settled("", 1);
  }],
  ["no key in the browser answers a permission", async ({ port, site, loads, page, tab, button, settled, address, focused, go }) => {
    const answers = () => page.evaluate(() => window.__calls.permission_respond ?? 0);
    await page.evaluate(id => window.preview.chat(id, false), id);
    await tab("chat").click();
    const press = async () => {
      await page.evaluate(id => window.preview.permission(id, "bash"), id);
      await page.locator(".session-area .chat-perm").first().waitFor();
      await page.waitForTimeout(700);
      assert.notEqual(await focused(), "BODY");
      assert.equal(await page.evaluate(() => !!document.activeElement.closest(".chat-perm")), false);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      assert.equal(await answers(), 0);
    };
    await found(page, [site]);
    await page.locator(".browser-empty").getByRole("button", { name: `localhost:${port}` }).focus();
    await page.keyboard.press("Enter");
    await settled("", 1);
    await press();
    await go("regras");
    await button("Voltar").focus();
    await page.keyboard.press("Enter");
    assert(await button("Voltar").isDisabled());
    await press();
    await address.press("ArrowDown");
    await page.keyboard.press("Enter");
    await press();
  }],
  ["page survives other tools and pages", async ({ port, site, loads, page, tab, button, settled, go, fill, kept }) => {
    await go("");
    await settled("", 1);
    await fill();
    for (const other of ["summary", "changes"]) {
      await tab(other).click();
      await tab("browser").click();
      await kept(1);
    }
    await button("Ampliar painel").click();
    await kept(1);
    await button("Voltar ao lado da sessão").click();
    await kept(1);
    await page.locator(".task-details-btn").click();
    await page.locator(".session-side[data-shut]").waitFor();
    await tab("browser").click();
    await kept(1);
    await page.locator(".sidebar-nav").getByRole("button", { name: /^Tarefas/ }).click();
    await page.locator(".task-header h1").waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.locator(".task-header h1").waitFor();
    await kept(1);
  }],
  ["session switch keeps the address", async ({ port, site, loads, page, tab, address, settled, go, pick, button, frameWidth, inside }) => {
    await go("");
    await settled("", 1);
    await go("regras");
    await settled("regras", 2);
    await pick(/Celular/);
    await inside().click("#link");
    await page.locator(".browser-moved").waitFor();
    await address.fill("rascunho");
    const title = await page.locator(".task-header h1").textContent();
    await page.keyboard.press("Control+Shift+Digit2");
    await page.waitForFunction(t => document.querySelector(".task-header h1")?.textContent !== t, title);
    await page.keyboard.press("Control+Shift+Digit1");
    await page.waitForFunction(t => document.querySelector(".task-header h1")?.textContent === t, title);
    if (!await address.isVisible()) await tab("browser").click();
    await settled("regras", 4);
    assert.equal(await page.locator(".browser-moved").count(), 0);
    assert.equal(await address.inputValue(), "rascunho");
    assert.equal(await frameWidth(), 390);
    assert(await button("Voltar").isEnabled());
  }],
  ["phone fits beside the chat", async ({ port, site, loads, settled, go, fill, kept, pick, frameWidth, wide, page }) => {
    await go("");
    await settled("", 1);
    await fill();
    await pick(/Celular/);
    assert.equal(await frameWidth(), 390);
    assert.equal(await wide(), 0);
    await page.locator(".browser-size", { hasText: /^390 × \d+$/ }).waitFor();
    await kept(1);
  }],
  ["narrow panel expands for the phone", async ({ port, site, loads, settled, go, fill, kept, pick, frameWidth, wide }) => {
    await go("");
    await settled("", 1);
    await fill();
    await pick(/Celular/);
    assert.equal(await wide(), 1);
    assert.equal(await frameWidth(), 390);
    await kept(1);
  }, { panel: 304 }],
  ["tablet expands and falls back beside the chat", async ({ port, site, loads, page, tab, button, settled, go, fill, kept, pick, frameWidth, wide }) => {
    await go("");
    await settled("", 1);
    await fill();
    await pick(/Tablet/);
    assert.equal(await wide(), 1);
    assert.equal(await frameWidth(), 768);
    await kept(1);
    // Outra ferramenta no painel ampliado não perde a largura.
    await tab("changes").click();
    await tab("browser").click();
    assert.equal(await frameWidth(), 768);
    await button("Voltar ao lado da sessão").click();
    await page.locator(".browser-bottom .pick", { hasText: "Ajustar" }).waitFor();
    assert(await frameWidth() > 400 && await frameWidth() <= 480);
    await kept(1);
    await pick(/Tablet/);
    await page.locator(".task-details-btn").click().catch(() => page.keyboard.press("Control+Shift+O"));
    await tab("browser").click();
    assert(await frameWidth() <= 480 || await wide() === 1);
    await kept(1);
  }],
  ["Escape closes the menu before the wide panel", async ({ port, site, loads, page, settled, go, wide, button }) => {
    await go("");
    await settled("", 1);
    await button("Ampliar painel").click();
    await page.locator(".browser-bottom .pick").click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".popover").count(), 0);
    assert.equal(await wide(), 1);
    await page.keyboard.press("Escape");
    assert.equal(await wide(), 0);
  }],
  ["tablet at 900 × 600 scrolls sideways", async ({ port, site, loads, page, settled, go, pick, frameWidth }) => {
    await go("");
    await settled("", 1);
    await pick(/Tablet/);
    assert.equal(await frameWidth(), 768);
    const stage = page.locator(".browser-stage");
    const [client, scroll] = await stage.evaluate(e => [e.clientWidth, e.scrollWidth]);
    assert.equal(scroll, Math.max(client, 768));
    await stage.evaluate(e => { e.scrollLeft = 0; });
    assert(await page.locator("iframe.browser-frame").evaluate(e => e.getBoundingClientRect().left >= e.parentElement.getBoundingClientRect().left));
    const bottom = await page.locator(".browser-bottom").boundingBox();
    assert(bottom.y + bottom.height <= 600);
  }, { width: 900, height: 600 }],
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
