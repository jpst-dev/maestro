// Rascunho do Chat e o que outras telas levam a ele, com dev/preview.html e dados fictícios.
// Use --personal na edição pessoal.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { showChanges } from "./fixtures/changes.mjs";
import { showSession } from "./fixtures/chat-summary.mjs";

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
const id = me ? "r6" : "v1";

const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
const failures = [];
let ran = 0;

async function scenario(name, run, { moment = "done", changes, width = 1440, height = 900 } = {}) {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<title>Página fictícia</title><h3>Pedidos</h3>");
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const site = `http://localhost:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => [url.origin, new URL(site).origin].includes(new URL(route.request().url()).origin) ? route.fallback() : route.abort());
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = id => page.locator(`.session-area [data-tab="${id}"]`);
  const field = page.locator(".chat-composer textarea");
  const refs = page.locator(".chat-ref");
  /** O que foi escrito no terminal do Claude. */
  const written = () => page.evaluate(() => window.effects.filter(([cmd]) => cmd === "pty_write").map(e => e[2]));
  const silent = async () => assert.deepEqual(await page.evaluate(() => window.effects), [], "nada foi enviado nem publicado");
  const focused = () => page.waitForFunction(() => document.activeElement?.matches(".chat-composer textarea"));
  const caret = () => field.evaluate(e => [e.selectionStart, e.selectionEnd, e.value.length]);
  const hold = async () => {
    await page.keyboard.down("Enter");
    for (let i = 0; i < 5; i++) { await page.waitForTimeout(40); await page.keyboard.down("Enter"); }
    await page.keyboard.up("Enter");
  };
  const ask = () => page.evaluate(id => window.preview.permission(id, "bash"), id);
  const shell = async data => {
    await tab("terminal").click();
    await button("Novo terminal").click();
    await page.waitForFunction(() => document.activeElement?.closest(".terminal-view:not([hidden]) .xterm"));
    await page.waitForTimeout(150);
    await page.evaluate(([id, data]) => window.preview.output(id, data), [`${id}-sh1`, "\x1b[2J\x1b[H" + data]);
    await page.waitForTimeout(150);
  };
  /** Seleciona com o mouse, da primeira linha até a linha indicada. */
  const drag = async rows => {
    const box = await page.locator(".terminal-view:not([hidden]) .xterm-screen").boundingBox();
    await page.mouse.move(box.x + 1, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 420, box.y + 8 + 15 * (rows - 1), { steps: 5 });
    await page.mouse.up();
  };
  const quote = button("Levar seleção ao rascunho do Chat");
  const openPage = async path => {
    await page.locator('.session-side [data-tab="browser"]').click();
    const address = page.getByRole("textbox", { name: "Endereço" });
    await address.fill(site + path);
    await address.press("Enter");
    await page.locator("iframe.browser-frame").waitFor();
  };
  const sheet = page.locator(".browser-sheet");
  const note = sheet.getByRole("textbox", { name: "Anotação", exact: true });
  try {
    if (changes) {
      await showChanges(page, url.href, changes, me, "grafite", false);
      await page.evaluate(() => { window.effects.length = 0; });
    } else await showSession(page, url.href, moment, me);
    await run({ page, button, tab, field, refs, written, silent, focused, caret, hold, ask, shell, drag, quote, openPage, sheet, note, site });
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

const cite = page => page.getByRole("button", { name: /^Citar comentário de/ });

const scenarios = [
  ["the draft survives other tabs and a request", async ({ page, tab, field, ask, caret, silent }) => {
    await field.fill("Meu rascunho");
    await tab("terminal").click();
    await field.waitFor({ state: "detached" });
    await tab("chat").click();
    assert.equal(await field.inputValue(), "Meu rascunho");
    assert.deepEqual(await caret(), [12, 12, 12]);
    await ask();
    await page.locator(".chat-perm:visible").first().waitFor();
    await silent();
    await page.waitForTimeout(700);
    await page.locator(".chat-perm:visible").first().getByRole("button", { name: /Permitir/ }).first().click();
    await field.waitFor();
    assert.equal(await field.inputValue(), "Meu rascunho");
  }],
  ["terminal selection goes to the draft", async ({ page, field, shell, drag, quote, focused, caret, hold, silent, tab }) => {
    await field.fill("Veja isto:");
    await shell("PASS um\r\n  FAIL \x1b[31mdois\x1b[0m\r\nfim\r\n");
    assert.equal(await quote.count(), 0);
    await drag(2);
    await quote.waitFor();
    assert.equal(await page.locator(".terminal-view:not([hidden]) .terminal-foot").evaluate(e => e.offsetHeight), 36);
    await quote.focus();
    await hold();
    await focused();
    assert.equal(await field.inputValue(), "Veja isto:\n\nTrecho de Terminal 1\n> PASS um\n>   FAIL dois");
    const [start, end, size] = await caret();
    assert.deepEqual([start, end], [size, size]);
    await silent();
    await tab("sh:1").click();
    await page.waitForTimeout(150);
    assert.equal(await quote.count(), 0, "a seleção foi usada");
    await drag(2);
    await quote.waitFor();
  }],
  ["search results and long selections are not taken", async ({ page, shell, quote, button, silent }) => {
    await shell(Array.from({ length: 520 }, (_, i) => `linha ${i + 1}\r\n`).join(""));
    await page.keyboard.press("Control+Shift+KeyF");
    await page.keyboard.type("linha 7");
    await page.waitForTimeout(250);
    assert.equal(await quote.count(), 0);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    assert.equal(await quote.count(), 0);
    await page.evaluate(async id => (await import("/src/lib/terminals.ts")).getTerminal(id).term.selectAll(), `${id}-sh1`);
    await quote.waitFor();
    assert(await quote.isDisabled());
    await page.getByText("Selecione até 500 linhas").waitFor();
    await silent();
  }],
  ["a request keeps the selection out of the draft", async ({ page, shell, drag, quote, ask, silent }) => {
    await shell("um\r\ndois\r\n");
    await drag(2);
    await quote.waitFor();
    await ask();
    await quote.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(async id => (await import("/src/lib/chatDraft.ts")).readDraft(id).text, id), "");
    await silent();
  }],
  ["browser note", async ({ page, button, field, openPage, sheet, note, focused, hold, silent, site }) => {
    await openPage("pedidos/1?token=segredo#x");
    await button("Anotar").click();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Anotação");
    const take = sheet.getByRole("button", { name: "Levar ao rascunho" });
    assert(await take.isDisabled());
    assert(!await sheet.getByRole("checkbox").isChecked());
    await note.fill("Falta a FRS");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    const pen = page.locator(".browser-pen");
    assert(await pen.evaluate(e => e === document.activeElement && e.textContent === "Anotação"));
    await page.locator('.session-side [data-tab="summary"]').click();
    await page.locator('.session-side [data-tab="browser"]').click();
    await pen.click();
    assert.equal(await note.inputValue(), "Falta a FRS");
    await sheet.getByRole("checkbox").check();
    assert(!(await sheet.innerText()).includes("segredo"));
    await take.focus();
    await hold();
    await focused();
    const text = await field.inputValue();
    assert.match(text, /^Página \/pedidos\/1 · \d+ × \d+ px\nFalta a FRS$/);
    assert(!text.includes("segredo") && !text.includes(site));
    assert.equal(await sheet.count(), 0);
    assert.equal(await pen.textContent(), "Anotar");
    await silent();
  }],
  ["browser note keeps the size chosen before resize", async ({ page, button, field, openPage, sheet, note, focused, silent }) => {
    await openPage("pedidos/1");
    const size = page.locator(".browser-size");
    await size.filter({ hasText: "×" }).waitFor();
    const before = await size.innerText();
    await button("Anotar").click();
    await note.fill("Largura do painel");
    await sheet.getByRole("checkbox").check();
    await page.keyboard.press("Escape");
    const viewport = page.viewportSize();
    await page.setViewportSize({ ...viewport, height: viewport.height + 150 });
    await page.waitForFunction(old => document.querySelector(".browser-size")?.innerText !== old, before);
    await page.locator(".browser-pen").click();
    await sheet.getByRole("button", { name: "Levar ao rascunho" }).click();
    await focused();
    assert.equal(await field.inputValue(), `Página /pedidos/1 · ${before} px\nLargura do painel`);
    await silent();
  }],
  ["the next address does not replace the origin of a saved note", async ({ page, button, field, openPage, sheet, note, focused, silent }) => {
    await openPage("pedidos/1");
    await button("Anotar").click();
    await note.fill("Na primeira página");
    await sheet.getByRole("checkbox").check();
    await page.keyboard.press("Escape");
    await openPage("pedidos/2");
    await page.locator(".browser-pen").click();
    assert.equal(await sheet.getByRole("checkbox").isChecked(), false);
    await sheet.getByRole("button", { name: "Levar ao rascunho" }).click();
    await focused();
    assert.equal(await field.inputValue(), "Na primeira página");
    await silent();
  }],
  ["a page or a note never becomes a command", async ({ page, button, field, openPage, sheet, note, written, focused }) => {
    const take = sheet.getByRole("button", { name: "Levar ao rascunho" });
    await openPage("clear");
    await button("Anotar").click();
    await note.fill("Botão desalinhado");
    await sheet.getByRole("checkbox").check();
    await take.click();
    await focused();
    await field.press("Enter");
    await page.waitForFunction(() => window.effects.some(e => e[0] === "pty_write"));
    assert.match((await written())[0], /^\x1b\[200~Página \/clear · \d+ × \d+ px\nBotão desalinhado\x1b\[201~$/);
    await button("Anotar").click();
    await note.fill("/login não abre");
    await take.click();
    await focused();
    assert.equal(await field.inputValue(), "Anotação: /login não abre");
  }],
  ["browser note stays when the Chat cannot take it", async ({ page, button, openPage, sheet, note, ask, silent }) => {
    await openPage("");
    await button("Anotar").click();
    await note.fill("Guardar");
    await ask();
    await page.locator(".chat-perm:visible").first().waitFor();
    await sheet.getByRole("button", { name: "Levar ao rascunho" }).click();
    await sheet.getByText("O Chat não está disponível. Sua anotação está aqui.").waitFor();
    assert.equal(await note.inputValue(), "Guardar");
    await silent();
    await sheet.getByRole("button", { name: "Descartar" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.equal(await page.locator(".browser-pen").textContent(), "Anotar");
  }],
  ["escape closes the note before the wide panel", async ({ page, button, openPage, sheet, note }) => {
    await openPage("");
    await button("Ampliar painel").click();
    await button("Anotar").click();
    await note.fill("x");
    const inside = await sheet.evaluate(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
    assert(inside);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    assert.equal(await page.locator(".session-side[data-wide]").count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".session-side[data-wide]"));
  }, { width: 900, height: 600 }],
  ["code comments go to the draft", async ({ page, button, field, focused, hold, silent }) => {
    assert.equal(await button("Mandar agora").count(), 0);
    await page.locator(".cm-review-input").press("Control+Enter");
    await page.locator(".change-notes-bar > button").click();
    await page.getByText("Você poderá revisar o texto antes de enviar ao Claude.").waitFor();
    await button("Preparar no Chat").focus();
    await hold();
    await focused();
    const text = await field.inputValue();
    assert.match(text, /FrsService.cs:142/);
    assert.match(text, /níveis próprios\?/);
    await silent();
    await page.locator('.session-area [data-tab="changes"]').click();
    await page.locator(".diff-card .cm-content").first().waitFor();
    assert.equal(await page.locator(".change-notes-bar > button, .cm-review").count(), 0, "saíram da lista");
  }, { changes: "note" }],
  ["code comments wait for an open request", async ({ page, button, ask, silent }) => {
    await button("Guardar comentário").click();
    await ask();
    await page.waitForFunction(async id => (await import("/src/lib/permissions.ts")).openRequests(id).length, id);
    await page.locator(".change-notes-bar > button").click();
    assert(await button("Preparar no Chat").isDisabled());
    await button("Voltar").click();
    assert.equal(await page.locator(".change-notes-bar > button").count(), 1);
    await silent();
  }, { changes: "note" }],
  ...["Enter", "Control+c"].map(key => ["manual key during paste wait "+key, async ({page,field,tab,button,written}) => {
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
      api.invoke = async (cmd,args,...rest) => {
        const result = await invoke(cmd,args,...rest);
        if (cmd === "pty_write" && args.data === "alpha") {
          await new Promise(resolve => window.releasePaste = resolve);
          // Pare o relógio apenas na espera do Enter desta colagem.
          const schedule = window.setTimeout;
          window.setTimeout = (fn,ms,...args) => {
            if (ms !== 150) return schedule(fn,ms,...args);
            window.setTimeout = schedule;
            window.finishWait = fn;
          };
        }
        return result;
      };
    });
    await field.fill("alpha");
    await field.press("Enter");
    await page.waitForFunction(() => !!window.releasePaste);
    await tab("terminal").click();
    await page.locator(".xterm-helper-textarea:focus").waitFor({ state: "attached" });
    if (key === "Enter") await page.keyboard.type("x");
    await page.evaluate(() => window.releasePaste());
    await page.waitForFunction(() => !!window.finishWait);
    await page.keyboard.press(key);
    const before = key === "Enter" ? ["alpha","x","\r"] : ["alpha","\x03"];
    assert.deepEqual(await written(), before);
    await page.evaluate(() => window.finishWait());
    await tab("chat").click();
    await button("Recuperar texto").waitFor();
    assert.deepEqual(await written(), before);
    await field.fill("beta");
    await field.press("Enter");
    await page.waitForTimeout(350);
    assert.deepEqual(await written(), [...before,"beta","\r"]);
    await button("Recuperar texto").click();
    assert.equal(await field.inputValue(),"alpha");
  }, { width: 900, height: 600 }]),
  ...["interrupted","lost","refused"].map(reason => ["unconfirmed paste "+reason, async ({page,field,tab,button,written})=>{
    await page.evaluate(reason=>{
      const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
      api.invoke = async (cmd,args,...rest)=>{
        if (cmd !== "pty_write" || window.releasePaste) return invoke(cmd,args,...rest);
        if (reason !== "refused") await invoke(cmd,args,...rest);
        await new Promise(resolve=>window.releasePaste=resolve);
        if (reason === "lost") throw "Confirmação perdida";
        if (reason === "refused") throw "sessão não encontrada";
      };
    },reason);
    await field.fill("alpha");
    await field.press("Enter");
    await page.waitForFunction(()=>!!window.releasePaste);
    if (reason === "interrupted") {
      await tab("terminal").click();
      await page.locator(".xterm-helper-textarea:focus").waitFor({ state: "attached" });
      await page.keyboard.type("x");
    } else await field.fill("beta");
    await page.evaluate(()=>window.releasePaste());
    await page.waitForTimeout(350);
    if (reason === "refused") {
      assert.equal(await field.inputValue(),"alpha\n\nbeta");
      assert.deepEqual(await written(),[]);
      return;
    }
    if (reason === "interrupted") {
      await tab("chat").click();
      await field.fill("beta");
    }
    await field.press("Enter");
    await page.waitForTimeout(300);
    const before = reason==="lost" ? ["alpha"] : ["alpha","x"];
    assert.deepEqual(await written(),before);
    assert.equal(await field.inputValue(),"beta");
    await tab("terminal").click();
    await page.keyboard.press(reason==="lost"?"Control+c":"Enter");
    await tab("chat").click();
    if (reason==="lost") {
      await button("Recuperar texto").click();
      assert.equal(await field.inputValue(),"alpha\n\nbeta");
      await field.fill("beta");
    }
    await field.press("Enter");
    await page.waitForTimeout(350);
    assert.deepEqual(await written(),[...before,reason==="lost"?"\x03":"\r","beta","\r"]);
  }]),
  ["typing during a pending delivery keeps the second draft", async ({page, field, shell, drag, quote, focused, written}) => {
    await shell("primeiro\r\n");
    await drag(1);
    await quote.click();
    await focused();
    const first = await field.inputValue();
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
      api.invoke = async (cmd, args, ...rest) => {
        const result = await invoke(cmd, args, ...rest);
        if (cmd === "pty_write" && !window.releasePaste)
          await new Promise(resolve => window.releasePaste = resolve);
        return result;
      };
    });
    await field.press("Enter");
    await page.waitForFunction(() => !!window.releasePaste);
    await field.fill("segundo");
    await field.press("Enter");
    assert.equal(await field.inputValue(), "segundo");
    await page.evaluate(() => window.releasePaste());
    await page.waitForFunction(() => !document.querySelector(".chat-send")?.disabled);
    assert.deepEqual(await written(), ["\x1b[200~" + first + "\x1b[201~", "\r"]);
    await field.press("Enter");
    await page.waitForFunction(() => window.effects.filter(e => e[0] === "pty_write").length >= 4);
    assert.deepEqual(await written(), ["\x1b[200~" + first + "\x1b[201~", "\r", "segundo", "\r"]);
  }],
  ["held Enter on the queue button does not stop Claude", async ({page, field, shell, drag, quote, focused, hold, written}) => {
    await shell("status ok\r\n");
    await drag(1);
    await quote.click();
    await focused();
    const text = await field.inputValue();
    assert.match(text, /status ok/);
    await page.locator(".chat-send").focus();
    await hold();
    await page.waitForTimeout(260);
    assert.deepEqual(await written(), ["\x1b[200~" + text + "\x1b[201~", "\r"]);
  }, { moment: "review" }],
  ["works while Claude is working", async ({ field, shell, drag, quote, focused, silent }) => {
    await shell("um\r\n");
    await drag(1);
    await quote.click();
    await focused();
    assert.equal(await field.inputValue(), "Trecho de Terminal 1\n> um");
    await silent();
  }, { moment: "review" }],
  ...(me ? [
    ["merge request comments", async ({ page, button, field, refs, written, focused, hold, silent }) => {
      await field.fill("/review");
      await cite(page).first().focus();
      await hold();
      await focused();
      assert.equal(await refs.count(), 1);
      await cite(page).first().click();
      assert.equal(await refs.count(), 1, "o mesmo comentário entra uma vez");
      await cite(page).nth(1).click();
      assert.equal(await refs.count(), 2);
      assert.equal(await page.evaluate(() => window.opened.length), 0, "citar não abre o GitLab");
      assert.equal(await field.inputValue(), "/review");
      assert(await cite(page).evaluateAll(nodes => nodes.every(n => {
        const mid = e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
        return Math.abs(mid(n) - mid(n.closest("li").querySelector(".board-thread-who b"))) <= 1.5;
      })), "Citar fica na linha do autor");
      assert(await cite(page).evaluateAll(nodes => nodes.every(n => {
        const li = n.closest("li");
        return li.querySelector(".thread-initials").getBoundingClientRect().right <= li.querySelector(".board-thread-who b").getBoundingClientRect().left;
      })), "as iniciais ficam antes do nome");
      const title = await refs.first().locator("b").textContent();
      assert.match(title, /MR !418/);
      await button("Remover referência " + title).click();
      assert.equal(await refs.count(), 1);
      await focused();
      await silent();
      const body = await refs.locator("p").textContent();
      await field.press("Enter");
      await page.waitForFunction(() => window.effects.some(e => e[0] === "pty_write"));
      const text = (await written()).join("");
      assert(text.includes("> " + body.split("\n")[0]) && text.includes("/review"));
      assert(text.indexOf("> ") < text.indexOf("/review"), "o comando não começa a mensagem");
      await refs.waitFor({ state: "detached" });
      assert.equal(await field.inputValue(), "");
    }],
    ["a reference alone can be recovered after an uncertain write", async ({ page, button, field, refs, focused }) => {
      await cite(page).first().click();
      await focused();
      assert.equal(await field.getAttribute("placeholder"), "O que o Claude deve fazer com essa referência?");
      await page.evaluate(() => {
        const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
        api.invoke = (cmd, args, ...rest) => cmd === "pty_write" ? Promise.reject("Falha simulada") : invoke(cmd, args, ...rest);
      });
      await button("Enviar").click();
      await button("Recuperar texto").waitFor();
      assert.equal(await refs.count(), 0);
      await button("Recuperar texto").click();
      assert.equal(await refs.count(), 1);
    }],
    ["references leave only when GitLab refuses the account", async ({ page, field, refs }) => {
      await field.fill("Meu texto");
      await cite(page).first().click();
      await refs.waitFor();
      await page.evaluate(() => {
        const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
        api.invoke = (cmd, args, ...rest) => cmd === "review_status" ? Promise.reject(window.refusal) : invoke(cmd, args, ...rest);
      });
      const refresh = async reason => {
        await page.evaluate(reason => { window.refusal = reason; }, reason);
        await page.locator(".sidebar").getByText("MRs no GitLab").click();
        await page.getByRole("button", { name: /^Atualizar/ }).first().click();
        await page.waitForTimeout(500);
        await page.locator('[data-task="r6"] .task-open, .session-row[data-session="r6"]').first().click();
        await field.waitFor();
      };
      await refresh("Sem conexão com o GitLab");
      assert.equal(await refs.count(), 1, "uma falha passageira não tira nada");
      await refresh("Token do GitLab inválido ou vencido");
      assert.equal(await refs.count(), 0);
      await page.getByText("O conteúdo citado do GitLab saiu do rascunho porque a conta ou o acesso mudou.").waitFor();
      assert.equal(await field.inputValue(), "Meu texto");
    }],
    ["card description", async ({ page, refs, focused, silent }) => {
      await page.getByRole("button", { name: "Citar o card PI-6034 na mensagem" }).click();
      await focused();
      assert.match(await refs.locator("b").textContent(), /^PI-6034 · /);
      assert.match(await refs.locator("p").textContent(), /Exigir a FRS no nível 3/);
      await silent();
    }, { moment: "card" }],
    ["no citing while a request is open", async ({ page, ask, silent }) => {
      await cite(page).first().waitFor();
      await ask();
      await cite(page).first().waitFor({ state: "detached" });
      await silent();
    }],
    ["many references keep the field on screen", async ({ page, field, refs }) => {
      if (!await page.locator(".session-side:visible").count()) await page.locator(".task-details-btn").click();
      const n = await cite(page).count();
      for (let i = 0; i < n; i++) {
        if (!await cite(page).nth(i).isVisible()) await page.locator('.session-side [data-tab="summary"]').click();
        await cite(page).nth(i).click();
      }
      assert.equal(await refs.count(), n);
      const { bottom, scroll } = await field.evaluate(e => ({ bottom: e.getBoundingClientRect().bottom, scroll: document.documentElement.scrollWidth - innerWidth }));
      assert(bottom < 600 && scroll <= 0);
      assert(await page.locator(".chat-refs").evaluate(e => e.clientHeight <= 84));
    }, { width: 900, height: 600 }],
  ] : []),
];

const queue = scenarios.filter(([name])=>name.includes(process.env.ONLY ?? ""));
const worker = async () => { for (let next; (next = queue.shift());) { ran++; await scenario(...next); } };
try { await Promise.all([worker(), worker(), worker()]); } finally { await browser.close(); }
console.log(`${ran - failures.length}/${ran}`);
if (failures.length) { console.error("Falhas:", failures.join(", ")); process.exitCode = 1; }
