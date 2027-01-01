// Página do PDD na prévia: conversa, Resumo, Andamento, janelas, citação, volta, permissões e janela mínima.
//   npx vite --mode me --port 1420 e node scripts/pdd-preview.mjs
//   npx vite --port 1420 e node scripts/pdd-preview.mjs --personal   (sem ME.PRO: a sessão salva abre sem consultar nada)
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
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
const STEPS = "?demo&pdd-steps";

/** Uma página por cenário, para rodarem ao mesmo tempo. */
async function scene(query, { width = 1440, height = 900, answers } = {}) {
  const page = await browser.newPage({ viewport: { width, height } });
  // `answers`: troca a resposta de alguns comandos antes de o app abrir, com o relógio na mão do teste.
  if (answers) {
    await page.clock.install();
    await page.addInitScript(fakeAnswers);
    await page.addInitScript(answers);
  }
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const group = page.locator(".work-group").first();
  const maestro = page.locator(".sidebar .session-row[data-kind=maestro]").first();
  const compact = width === 900;
  await page.goto(new URL(query, url).href);
  await page.locator(".task-header h1").waitFor();
  if (compact) await page.getByRole("button", { name: "Mostrar a barra lateral" }).click();
  await group.locator(".session-row").first().waitFor();
  await maestro.click();
  if (compact) await page.locator(".sidebar[data-collapsed]").waitFor();
  await page.locator(".pdd-header").waitFor();
  await page.locator(".chat-said").first().waitFor();
  const box = page.getByRole("textbox", { name: "Mensagem para o maestro" });
  const t = {
    page, group, maestro, box, errors,
    side: page.locator(".pdd-side"),
    tab: (name) => page.locator(`.session-area [data-tab="${name}"]`),
    row: (id) => page.locator(`.pdd-track[data-pdd-task="${id}"]`),
    window: page.locator("dialog.pdd-dialog[open]"),
    button: (name, exact = true) => page.getByRole("button", { name, exact }),
    calls: (name) => page.evaluate((k) => window.__calls[k] ?? 0, name),
    focused: () => page.evaluate(() => document.activeElement?.closest("[data-pdd-task]")?.dataset.pddTask ?? null),
    filters: () => page.locator(".pdd-filters [aria-pressed]").allInnerTexts().then(x => x.map(said => said.replace(/\s+/g, " "))),
    /** O maestro parado, pronto para receber. */
    idle: () => page.evaluate(() => window.preview.activity("m1", "finished", "Pronto")),
  };
  return t;
}
/** `window.__answer[comando] = (args, normal) => …`; `window.__asked` guarda os pedidos, na ordem. */
function fakeAnswers() {
  window.__answer = {};
  window.__asked = [];
  let normal;
  const bridge = (window.__TAURI_INTERNALS__ = {});
  Object.defineProperty(bridge, "invoke", {
    set: (next) => { normal = next; },
    get: () => async (cmd, args, options) => {
      window.__asked.push({ cmd, args });
      const own = window.__answer[cmd];
      return own ? own(args, () => normal(cmd, args, options)) : normal(cmd, args, options);
    },
  });
}
/** Passa o tempo até a próxima consulta automática. */
const later = async ({ page }, seconds) => { await page.clock.fastForward(seconds * 1000); await page.waitForTimeout(400); };
/** O menu da sessão, sem passar pela janela aberta por cima. */
const closeSession = async ({ page }, line) => {
  await line.evaluate((el) => el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 300 })));
  await page.locator("[role=menuitem]", { hasText: /^Fechar a sessão/ }).evaluate((el) => el.click());
  // Com worktree, o app pergunta o que fazer com ela.
  const keep = page.getByRole("button", { name: "Fechar e manter worktree" });
  await keep.waitFor({ timeout: 1500 }).then(() => keep.click(), () => {});
};
const gitlabOut = "Token do GitLab inválido ou vencido";
const meproOut = "ME.PRO respondeu 403";

/** O que enviaria algo ou responderia por alguém. */
const effects = async ({ calls }) => [await calls("pty_write"), await calls("permission_respond"), await calls("feedback_send"), await calls("mepro_comment")];

const scenes = {
  ...Object.fromEntries(["match", "further", "lists", "history"].map(mode => ["14-R6 latest status " + mode, async () => {
    const t = await scene(STEPS + "&cards", { answers: () => {} });
    const { page, side, maestro, window: win } = t;
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    const before = await effects(t);
    const trees = await t.calls("mepro_tree");
    const expected = mode === "match" ? "Code Review" : "Ready for Testing";
    await page.evaluate(() => {
      window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "next", items: [
        { key: "NEW-1", parent: "PI-5877", fields: true },
      ] });
    });
    await later(t, 121);
    await page.locator(".nav-cards").click();
    await page.evaluate(mode => {
      window.delayed = [];
      if (mode === "match" || mode === "further") window.__answer.mepro_card_page = async (_, normal) => {
        const value = await normal();
        value.card.status = "Code Review";
        return new Promise(resolve => window.delayed.push(() => resolve(value)));
      };
    }, mode);
    await page.locator('article [data-card="PI-6024"]').click();
    const pane = page.locator(".card-pane");
    const status = pane.locator(".card-head .card-status");
    if (mode === "history" || mode === "lists") await t.button("Editar o título").waitFor();
    else await page.waitForFunction(() => window.delayed.length === 1);
    const history = await t.calls("mepro_card_history");
    if (mode === "history") {
      await pane.getByRole("tab", { name: /^Histórico/ }).click();
      await pane.locator(".card-changes li").first().waitFor();
    }
    await page.evaluate(({ mode, expected }) => {
      const changed = (cards, status) => cards.map(c => c.key === "PI-6024" ? { ...c, status, statusCategoria: "in_progress" } : c);
      window.__answer.mepro_tree = async (_, normal) => changed(await normal(), expected);
      if (mode !== "lists") return;
      window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "end", items: [
        { key: "PI-6024", parent: "PI-5877", fields: true },
      ] });
      for (const cmd of ["mepro_my_cards", "mepro_cards"]) window.__answer[cmd] = async (_, normal) => {
        const value = await normal();
        return new Promise(resolve => window.delayed.push(() => resolve({ ...value, cards: changed(value.cards, "In Development") })));
      };
    }, { mode, expected });
    await later(t, 121);
    assert.equal(await t.calls("mepro_tree"), trees + 2);
    if (mode === "lists") assert.equal(await page.evaluate(() => window.delayed.length), 2);
    await page.evaluate(() => window.delayed.forEach(release => release()));
    await t.button("Editar o título").waitFor();
    await page.waitForTimeout(120);
    assert.equal(await status.innerText(), expected);
    if (mode === "history") {
      await page.evaluate(() => { delete window.__answer.mepro_tree; });
      await later(t, 121);
      assert.equal(await status.innerText(), "To Do");
      assert.equal(await t.calls("mepro_card_history"), history + 3);
    } else {
      await t.button("Abrir tarefa").click();
      const summary = page.locator(".stage-card .stage-status");
      if (!await summary.isVisible()) await page.locator(".task-details-btn[aria-label=Resumo]").click();
      assert.equal(await summary.innerText(), expected);
      await maestro.click();
      await side.locator('[data-pdd-story="PI-6024"]').click();
      assert.match(await win.innerText(), new RegExp(expected));
    }
    assert.deepEqual(await effects(t), before);
    assert.equal(await t.calls("mepro_transition"), 0);
    return t;
  }])),

  "14-R5 status from Cards reaches the summary and the story before an older tree": async () => {
    const t = await scene(STEPS + "&cards", { answers: () => {} });
    const { page, side, maestro, window: win } = t;
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    const before = await effects(t);
    const trees = await t.calls("mepro_tree");
    await page.evaluate(() => {
      window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "next", items: [{ key: "PI-5877", fields: true }] });
      window.__answer.mepro_tree = async (_, normal) => {
        const old = await normal();
        return new Promise(resolve => { window.releaseTree = () => resolve(old); });
      };
      window.__answer.mepro_card_page = async (_, normal) => {
        const result = await normal();
        result.card.status = "Code Review";
        result.card.statusCategoria = "in_progress";
        return result;
      };
    });
    await later(t, 121);
    await page.waitForFunction(() => !!window.releaseTree);
    await page.locator(".nav-cards").click();
    await page.locator('article [data-card="PI-6024"]').click();
    await page.locator(".card-head .card-status", { hasText: "Code Review" }).waitFor();
    await t.button("Abrir tarefa").click();
    const summary = page.locator(".stage-card .stage-status");
    if (!await summary.isVisible()) await page.locator(".task-details-btn[aria-label=Resumo]").click();
    assert.equal(await summary.innerText(), "Code Review");
    await maestro.click();
    await side.locator('[data-pdd-story="PI-6024"]').click();
    assert.match(await win.innerText(), /Code Review/);
    await page.evaluate(() => window.releaseTree());
    await page.waitForTimeout(150);
    assert.match(await win.innerText(), /Code Review/);
    assert.equal(await t.calls("mepro_tree"), trees + 1);
    assert.deepEqual(await effects(t), before);
    return t;
  },

  "14-R5 a late page cannot restore the status before a newer tree": async () => {
    const t = await scene(STEPS + "&cards", { answers: () => {} });
    const { page, side, maestro, window: win } = t;
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    const before = await effects(t);
    const trees = await t.calls("mepro_tree");
    await page.evaluate(() => {
      window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "next", items: [{ key: "NEW-1", parent: "PI-5877", fields: true }] });
      window.__answer.mepro_card_page = async (_, normal) => {
        const value = await normal();
        value.card.status = "Code Review";
        return new Promise(resolve => { window.returnPage = () => resolve(value); });
      };
    });
    await later(t, 121);
    await page.locator(".nav-cards").click();
    await page.locator('article [data-card="PI-6024"]').click();
    await page.waitForFunction(() => !!window.returnPage);
    await later(t, 121);
    assert.equal(await t.calls("mepro_tree"), trees + 2);
    await page.evaluate(() => window.returnPage());
    await t.button("Editar o título").waitFor();
    const status = await page.locator(".card-head .card-status").innerText();
    await t.button("Abrir tarefa").click();
    const summary = page.locator(".stage-card .stage-status");
    if (!await summary.isVisible()) await page.locator(".task-details-btn[aria-label=Resumo]").click();
    const task = await summary.innerText();
    await maestro.click();
    await side.locator('[data-pdd-story="PI-6024"]').click();
    assert.match(await win.innerText(), /To Do/);
    assert.deepEqual({ status, task }, { status: "To Do", task: "To Do" });
    assert.deepEqual(await effects(t), before);
    return t;
  },

  "14-R5 a refused card leaves the story and a late Chat recovery": async () => {
    const t = await scene(STEPS + "&cards", { answers: () => {} });
    const { page, side, maestro } = t;
    const story = side.locator('[data-pdd-story="PI-6024"]');
    await story.waitFor();
    const before = await effects(t);
    await page.locator(".nav-cards").click();
    const pane = page.locator(".card-pane");
    await page.locator('article [data-card="PF-94533"]').click();
    await t.button("Analisar com Claude").click();
    await page.locator(".chat-ref").first().waitFor();
    await page.evaluate(async () => {
      const { readDraft } = await import("/src/lib/chatDraft.ts");
      window.sent = readDraft("b2");
    });
    assert.equal(await page.evaluate(() => window.sent.refs.length), 1);
    await page.locator(".nav-cards").click();
    await t.button("Fechar o card").click();
    await page.evaluate(() => { window.__answer.mepro_card_page = () => { throw "Sem acesso ao ME.PRO (403)"; }; });
    await page.locator('article [data-card="PI-6024"]').click();
    await pane.getByText("Sem acesso aos cards.").waitFor();
    await maestro.click();
    await page.locator(".pdd-header").waitFor();
    const hidden = await story.count() === 0;
    await page.locator(".nav-cards").click();
    await page.evaluate(() => { delete window.__answer.mepro_card_page; });
    await t.button("Atualizar").click();
    await pane.locator(".card-head .card-status").waitFor();
    await maestro.click();
    await story.waitFor();
    const recovery = await page.evaluate(async () => {
      const { readDraft, changeDraft } = await import("/src/lib/chatDraft.ts");
      changeDraft("b2", d => ({ ...d, text: "Meu texto", recovery: window.sent }));
      const { text, refs, recovery } = readDraft("b2");
      return { text, refs: refs.length, recovered: recovery.refs.length, kept: recovery.text === window.sent.text };
    });
    assert.deepEqual({ hidden, ...recovery }, { hidden: true, text: "Meu texto", refs: 0, recovered: 0, kept: true });
    assert.deepEqual(await effects(t), before);
    return t;
  },

  ...Object.fromEntries(["cached", "pending", "503"].map(mode => ["14-R5 story to Cards " + mode, async () => {
    const t = await scene(STEPS + "&cards", { answers: () => { localStorage.setItem("cardsScope", "all"); } });
    const { page, side, maestro, window: win } = t;
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    const before = await effects(t);
    await page.locator(".nav-cards").click();
    await page.locator('article [data-card="PI-6024"]').click();
    const pane = page.locator(".card-pane");
    const comments = pane.getByRole("tab", { name: /^Comentários/ });
    await pane.getByRole("button", { name: "Editar o título" }).waitFor();
    await comments.click();
    const field = pane.locator(".card-say textarea");
    await field.fill("Rascunho da história");
    await page.evaluate(mode => {
      window.__answer.mepro_issue = ({ key }, normal) => {
        if (key !== "PI-6024") return normal();
        throw mode === "503" ? "ME.PRO respondeu 503" : "Sem acesso ao ME.PRO (403)";
      };
      if (mode === "pending") window.__answer.mepro_card_page = async (_, normal) => {
        const value = await normal();
        value.card.titulo = "Página antiga";
        return new Promise(resolve => { window.returnPage = () => resolve(value); });
      };
    }, mode);
    if (mode === "pending") {
      await t.button("Atualizar").click();
      await page.waitForFunction(() => !!window.returnPage);
    }
    await maestro.click();
    await side.locator('[data-pdd-story="PI-6024"]').click();
    await win.getByText(mode === "503" ? /Não foi possível ler/ : /Sem acesso a este card/).waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.returnPage?.();
      window.__answer.mepro_card_page = () => { throw "ME.PRO respondeu 503"; };
    });
    await page.waitForTimeout(100);
    const attempts = () => page.evaluate(() => window.__asked.filter(x => x.cmd === "mepro_card_page").length);
    const reads = await attempts();
    await page.locator(".nav-cards").click();
    await pane.waitFor();
    await page.waitForTimeout(150);
    if (mode === "503") {
      assert.equal(await field.inputValue(), "Rascunho da história");
      assert(await t.button("Publicar").isEnabled());
    } else {
      assert.equal(await field.count(), 0);
      assert.doesNotMatch(await pane.innerText(), /Página antiga|Rascunho da história/);
      assert.equal(await t.button("Editar o título").count(), 0);
    }
    assert.equal(await attempts(), reads);
    if (mode !== "503") {
      await page.evaluate(() => { delete window.__answer.mepro_card_page; });
      await t.button("Atualizar").click();
      await pane.getByRole("button", { name: "Editar o título" }).waitFor();
      await comments.click();
      assert.equal(await field.inputValue(), "");
      assert.equal(await attempts(), reads + 1);
    }
    assert.deepEqual(await effects(t), before);
    return t;
  }])),

  "14-R5 a late feed cannot invalidate the newer list connection": async () => {
    const t = await scene(STEPS, { answers: () => {
      for (const cmd of ["mepro_cards", "mepro_my_cards"]) window.__answer[cmd] = async (_, normal) => ({ ...await normal(), connection: 2 });
      window.__answer.mepro_changes = async (_, normal) => {
        const result = await normal();
        if (window.releaseFeed) return { ...result, connection: 2 };
        return new Promise(resolve => { window.releaseFeed = () => resolve({ ...result, connection: 1 }); });
      };
    } });
    const { page, side, box } = t;
    await t.idle();
    await box.fill("Pedido da nova conta");
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    const counts = () => page.evaluate(() => window.__asked.filter(x => ["mepro_my_cards", "mepro_cards", "mepro_tree"].includes(x.cmd)).length);
    const before = await counts();
    await page.evaluate(() => window.releaseFeed());
    await page.waitForTimeout(300);
    assert.equal(await counts(), before);
    assert.equal(await box.inputValue(), "Pedido da nova conta");
    await side.locator('[data-pdd-story="PI-6024"]').click();
    await t.window.getByText("Sem descrição no ME.PRO.").waitFor();
    assert.equal(await page.evaluate(() => window.__asked.filter(x => x.cmd === "mepro_issue" && x.args.key === "PI-6024").at(-1).args.connection), 2);
    return t;
  },

  "header, tabs, notices and folded messages": async () => {
    const t = await scene("?demo");
    const { page, tab, side, maestro } = t;
    const hosts = await page.locator(".terminal-host").count();
    assert.match(await page.locator(".pdd-header").innerText(), /PDD\s+PI-5877/);
    assert.equal(await page.locator(".pdd-header .window-controls").count(), 1);
    assert.deepEqual(await page.locator(".session-strip [role=tab]").evaluateAll(x => x.map(b => b.dataset.tab)), ["agent", "score"]);
    assert.deepEqual(await page.locator(".session-tool-tabs [role=tab]").evaluateAll(x => x.map(b => b.ariaLabel)), ["Resumo", "Arquivos"]);
    assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".podium, .chat-asks").count(), 0);
    assert.equal(await page.locator(".chat-opening").getAttribute("open"), null);
    assert.equal(await page.locator(".chat-news li").count(), 2);
    assert(!(await page.locator(".chat-col").innerText()).includes("Novidades nas abas"));
    // O recado entregue é uma linha; abre com o texto, e a busca na conversa também o abre.
    const sent = page.locator(".chat-sent");
    assert.equal(await sent.innerText(), "Contexto enviado a FRS por nível · PI-6037");
    await page.keyboard.press("Control+f");
    await sent.getByText("A API já expõe o campo nivel").waitFor();
    await page.keyboard.press("Escape");
    await sent.getByText("A API já expõe o campo nivel").waitFor({ state: "detached" });
    await sent.locator(".chat-sent-head").click();
    await sent.locator(".link-btn").click();
    await page.locator(".task-header h1", { hasText: "FRS por nível" }).waitFor();
    await t.button("Voltar ao Maestro do PI-5877").click();
    await page.locator(".pdd-header").waitFor();
    assert.equal(await page.locator(".terminal-host").count(), hosts, "o terminal continua montado");
    await maestro.click();
    await page.keyboard.press("Control+Shift+O");
    await side.waitFor({ state: "detached" });
    await page.locator(".task-details-btn[aria-label=Resumo]").click();
    await side.waitFor();
    return t;
  },

  "summary in queue order and session data": async () => {
    const t = await scene(STEPS);
    const { page, side } = t;
    await side.locator(".pdd-issue[data-pdd-task]").nth(3).waitFor();
    // A mesma ordem de Precisa de você, sem recontar.
    const shown = await side.locator("[data-pdd-task]").evaluateAll(x => x.map(b => b.dataset.pddTask));
    assert.deepEqual([...shown].sort(), ["r1", "r2", "r6", "r7"]);
    assert.match(await side.locator(".pdd-block").nth(1).innerText(), /Preferências do comprador\s+PI-6024 · 1 tarefa sem sessão\s+Abrir\s+Replicar para filiais\s+PI-6025 · Sem tarefas\s+Dividir/);
    assert.equal(await side.locator(".summary").count(), 1);
    assert.match(await side.locator(".pdd-foot").innerText(), /1 em execução no PDD\s*Contexto 38%/);
    const data = side.getByRole("button", { name: "Dados da sessão" });
    assert.equal(await data.getAttribute("aria-expanded"), "false");
    await data.click();
    await side.getByText("Pasta do PDD").waitFor();
    await side.getByText("Coordenando 6 abas do PI-5877").waitFor();
    // O plano e o erro da sessão do maestro.
    await page.evaluate(() => window.preview.activity("m1", "error", "x", "Limite de uso atingido"));
    await data.click();
    await side.getByText("Limite de uso atingido").waitFor();
    await side.getByRole("button", { name: "Ver no andamento" }).click();
    assert.deepEqual(await page.locator('.pdd-filters [aria-pressed="true"]').innerText().then(x => x.replace(/\s+/g, " ")), "Precisa de você 4");
    assert.equal(await page.locator(".pdd-track").count(), 4);
    await t.tab("agent").click();
    await side.locator(".pdd-foot .link-btn").click();
    assert.equal(await page.locator(".pdd-track").count(), 1);
    await page.keyboard.press("Control+Shift+E");
    const queue = await page.locator(".inbox-item[data-row]").evaluateAll(x => x.map(b => b.dataset.row.split(":")[1]));
    assert.deepEqual(queue.filter(id => shown.includes(id)), shown);
    return t;
  },

  "progress: counts, filters, search and folds": async () => {
    const t = await scene(STEPS);
    const { page, tab, row } = t;
    await tab("score").click();
    await page.locator(".pdd-filters", { hasText: "Precisa de você 4" }).waitFor();
    assert.deepEqual(await t.filters(), ["Todas 6", "Precisa de você 4", "Trabalhando 1"]);
    assert.deepEqual(await page.locator(".pdd-columns > :nth-child(2) > span").allInnerTexts(), ["Código", "MR", "CI", "Revisão", "Merge", "QA"]);
    assert.equal(await page.locator(".details:visible").count(), 0);
    assert.match(await row("r6").getAttribute("aria-label"), /^.*FRS por nível, meweb\. QA: Voltou do QA$/);
    const looks = (id) => row(id).locator("[data-look]").evaluateAll(x => x.map(e => e.dataset.look).join(" "));
    assert.equal(await looks("r6"), "done done done done done now");
    assert.match(await looks("r7"), /^done done now wait wait wait$/);
    const list = page.locator(".pdd-list");
    assert.match(await list.innerText(), /PI-6042 · Validar o limite de aprovação\s*prefs\s*sem sessão/);
    assert.match(await list.innerText(), /Ainda sem tarefas/);
    await t.button(/^Precisa de você/, false).last().click();
    assert.equal(await page.locator(".pdd-track").count(), 4);
    assert(!(await list.innerText()).includes("PI-6042"));
    const search = page.getByRole("searchbox", { name: /^Filtrar histórias/ });
    await search.fill("nao existe");
    await page.getByText("Nenhuma tarefa encontrada").waitFor();
    await t.button("Limpar filtros").click();
    assert.equal(await page.locator(".pdd-track").count(), 6);
    await search.fill("pi-6037");
    assert.equal(await page.locator(".pdd-track").count(), 1);
    await search.press("ArrowDown");
    assert.equal(await t.focused(), "r7");
    await search.press("Escape");
    assert.equal(await page.locator(".pdd-track").count(), 6);
    await page.locator(".pdd-toggle").first().click();
    assert.equal(await page.locator(".pdd-track").count(), 4);
    // Dobras continuam ao trocar de aba.
    await tab("agent").click();
    await tab("score").click();
    assert.equal(await page.locator(".pdd-track").count(), 4);
    return t;
  },

  "requests are drafts": async () => {
    const t = await scene(STEPS);
    const { page, tab, box, group } = t;
    await t.idle();
    await box.fill("Meu texto");
    const before = await effects(t);
    const asks = t.button("Pedidos prontos");
    for (const name of ["Resumo de agora", "O que está parado?", "Próxima história", "Preparar para o QA"]) for (const _ of [1, 2]) {
      await asks.click();
      await page.getByRole("menuitem", { name }).click();
      await page.locator(".pdd-asks").waitFor({ state: "detached" });
    }
    const text = await box.inputValue();
    assert.match(text, /^Meu texto\n\nComo está o PDD agora\?/);
    assert.equal(text.split("\n\n").length, 5);
    await asks.click();
    await page.keyboard.press("ArrowDown");
    assert.match(await page.evaluate(() => document.activeElement.textContent), /^O que está parado/);
    await page.keyboard.press("Escape");
    assert(await asks.evaluate((el) => el === document.activeElement));
    await box.fill("");
    await tab("score").click();
    await page.locator(".pdd-act").getByRole("button", { name: "Dividir em tarefas" }).click();
    await page.waitForFunction(() => /^Divida a história PI-6025/.test(document.querySelector(".chat-composer textarea")?.value ?? ""));
    assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
    await box.and(page.locator(":focus")).waitFor();
    // De novo, pela lateral e pela janela da história: o pedido não se repete no campo.
    await group.locator(".tree-more", { hasText: "Dividir" }).click();
    await t.side.locator('[data-pdd-story="PI-6025"]').click();
    await t.window.getByRole("button", { name: "Dividir em tarefas" }).click();
    await t.window.waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    assert.equal((await box.inputValue()).match(/Divida a história/g).length, 1);
    assert.deepEqual(await effects(t), before, "nada foi enviado");
    return t;
  },

  "task window and citing": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, box, window: win } = t;
    await t.idle();
    await box.fill("Rascunho");
    await tab("score").click();
    const before = await effects(t);
    await row("r7").press("Enter");
    await win.waitFor();
    // A pergunta é o título; a tarefa vem logo abaixo.
    assert.match(await win.innerText(), /^Onde aplicar o desconto do cliente\?\s+PI-6037 · FRS por nível · prefs BFF · meweb[\s\S]*MR !422/);
    assert(await win.evaluate((el) => el.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await win.waitFor({ state: "detached" });
    assert.equal(await t.focused(), "r7");
    // Passar da tarefa para a história e fechar devolve o foco à mesma linha.
    await row("r7").click();
    await win.getByRole("button", { name: /Configurar por nível/ }).click();
    await win.getByRole("heading", { name: "Configurar por nível" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await t.focused(), "r7");
    const cite = async () => { await tab("score").click(); await row("r7").click(); await win.getByRole("button", { name: "Citar no Maestro" }).click(); await win.waitFor({ state: "detached" }); };
    await cite();
    await box.and(page.locator(":focus")).waitFor();
    const text = await box.inputValue();
    assert.match(text, /^Rascunho\n\nSobre PI-6037 · meweb\n> Onde aplicar o desconto do cliente\?\n> Quais testes/);
    await cite();
    assert.equal(await box.inputValue(), text, "citar de novo não repete");
    assert.deepEqual(await effects(t), before, "nada foi enviado nem respondido");
    // O Maestro pergunta: o motivo aparece e o rascunho fica.
    await tab("score").click();
    await row("r7").click();
    await page.evaluate(() => window.preview.activity("m1", "input", "Pergunta"));
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    const told = (text) => page.waitForFunction((x) => window.__dialogs?.at(-1)?.includes(x), text);
    await told("esperando uma resposta");
    await t.idle();
    // A pergunta é respondida com a janela aberta: o que está na tela não vale mais.
    await page.evaluate(async () => {
      const { emit } = await import("/node_modules/@tauri-apps/api/event.js");
      for (let id = 1; id <= 5; id++) await emit("chat://permission-closed", { id });
      await window.preview.activity("r7", "working", "Aplicando o desconto");
    });
    await win.getByText("Isto mudou desde que a janela abriu.").waitFor();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await told("O conteúdo mudou desde que apareceu na tela");
    await win.getByRole("button", { name: "Atualizar" }).click();
    await win.getByText("Isto mudou").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await tab("agent").click();
    assert.equal(await box.inputValue(), text);
    return t;
  },

  "MR comment as reference": async () => {
    const t = await scene("?demo");
    const { page, tab, row, window: win } = t;
    await t.idle();
    await page.evaluate(() => window.preview.activity("r6", "finished", "Pronto"));
    await tab("score").click();
    await row("r6").click();
    await win.getByText("O nível pode vir nulo").waitFor();
    await win.getByText("E mais 1 comentário no MR.").waitFor();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    const ref = page.locator(".chat-ref");
    await ref.getByText("Marina Lopes · MR !418").waitFor();
    await ref.getByRole("button", { name: /^Remover referência/ }).click();
    assert.equal(await ref.count(), 0);
    return t;
  },

  "QA return, PDD and story windows": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, window: win } = t;
    await tab("score").click();
    await row("r6").click();
    await win.getByText("O motivo está nos comentários do card.").waitFor();
    await win.getByRole("button", { name: "Abrir PI-6034 no ME.PRO" }).waitFor();
    await page.keyboard.press("Escape");
    // Uma leitura por abertura; passar pela história e voltar não lê o PDD de novo.
    const reads = await t.calls("mepro_issue");
    const pdd = page.locator(".pdd-crumb");
    await pdd.click();
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    assert.equal(await t.calls("mepro_issue"), reads + 1);
    await win.getByRole("button", { name: /Preferências do comprador/ }).click();
    await win.getByText("Sem descrição no ME.PRO.").waitFor();
    assert.match(await win.innerText(), /PI-6042 · Validar o limite de aprovação/);
    await win.getByRole("button", { name: "Preparar pedido de abertura" }).waitFor();
    assert.equal(await t.calls("mepro_issue"), reads + 2);
    await page.keyboard.press("Escape");
    assert(await pdd.evaluate((el) => el === document.activeElement));
    await page.evaluate(() => { window.__failIssue = "ME.PRO: sem resposta"; });
    await pdd.click();
    await win.getByText("Não foi possível ler a descrição").waitFor();
    await page.evaluate(() => { window.__failIssue = null; });
    await win.getByRole("button", { name: "Tentar de novo" }).click();
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    await page.keyboard.press("Escape");
    return t;
  },

  "back to the PDD": async () => {
    const t = await scene(STEPS, { width: 900, height: 600 });
    const { page, tab, row, box, window: win } = t;
    await t.idle();
    await box.fill("Rascunho do maestro");
    await tab("score").click();
    await t.button(/^Precisa de você/, false).last().click();
    await page.setViewportSize({ width: 900, height: 420 });
    const list = page.locator(".pdd-list");
    await list.evaluate((el) => { el.scrollTop = 90; });
    await page.waitForTimeout(100);
    let top = 0;
    const openRow = async () => { await row("r2").click(); await win.waitFor(); top = await list.evaluate((el) => el.scrollTop); assert(top > 20, "a lista rola na janela baixa"); };
    const back = t.button("Voltar ao Maestro do PI-5877");
    const check = async (id) => {
      await back.click();
      await row(id).and(page.locator(":focus")).waitFor();
      assert(Math.abs(await list.evaluate((el) => el.scrollTop) - top) <= 2, "mesma rolagem");
      assert.match(await page.locator('.pdd-filters [aria-pressed="true"]').innerText(), /^Precisa de você/);
    };
    await openRow();
    await win.getByRole("button", { name: "Abrir sessão" }).click();
    await page.locator(".task-header h1", { hasText: "Paginação da API" }).waitFor();
    await check("r2");
    await openRow();
    await win.getByRole("button", { name: "Ver em Precisa de você" }).click();
    await page.locator(".inbox-focus h2", { hasText: "Paginação da API" }).waitFor();
    await check("r2");
    // Outra navegação desfaz o caminho de volta.
    await row("r2").click();
    await win.getByRole("button", { name: "Abrir sessão" }).click();
    await back.waitFor();
    await page.keyboard.press("Control+Shift+E");
    await page.locator(".inbox").waitFor();
    assert.equal(await back.count(), 0);
    await page.keyboard.press("Control+Shift+E");
    await page.locator(".task-header").waitFor();
    assert.equal(await back.count(), 0);
    return t;
  },

  "filter does not stick on a resolved task": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, window: win } = t;
    await tab("score").click();
    await t.button(/^Trabalhando/, false).click();
    await row("r5").click();
    await win.getByRole("button", { name: "Abrir sessão" }).click();
    await page.evaluate(() => window.preview.activity("r5", "finished", "Pronto"));
    await t.button("Voltar ao Maestro do PI-5877").click();
    await row("r5").and(page.locator(":focus")).waitFor();
    assert.match(await page.locator('.pdd-filters [aria-pressed="true"]').innerText(), /^Todas/);
    return t;
  },

  "a task or the maestro goes away": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, group, maestro, window: win } = t;
    const close = (line) => closeSession(t, line);
    await tab("score").click();
    await row("r2").click();
    await win.waitFor();
    await close(group.locator(".session-row", { hasText: "Paginação da API" }));
    await win.waitFor({ state: "detached" });
    assert.equal(await row("r2").count(), 0);
    assert.equal(await page.locator(".pdd-track").count(), 5);
    assert(await page.evaluate(() => !!document.activeElement?.closest(".pdd-list")), "o foco fica na lista");
    await row("r0").click();
    await win.getByRole("button", { name: "Abrir sessão" }).click();
    await t.button("Voltar ao Maestro do PI-5877").waitFor();
    await close(maestro);
    await t.button("Voltar ao Maestro do PI-5877").waitFor({ state: "detached" });
    await page.locator(".task-header h1", { hasText: "Preferências do comprador" }).waitFor();
    return t;
  },

  "permissions make the same calls": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, window: win } = t;
    await t.idle();
    const spawns = () => page.evaluate(() => window.__spawns.map((s) => [s.id, s.grant ? [s.grant.coordinator, s.grant.autoMode.allow.some(rule => rule.includes("git commit"))] : null]));
    const since = async (n, id) => { await page.waitForFunction(([from, want]) => window.__spawns.slice(from).some((s) => s.id === want), [n, id]); return (await spawns()).slice(n).find(([x]) => x === id)[1]; };
    const grants = t.button("Permissões do maestro");
    const calls = () => page.evaluate(() => { const { "set:sessions": _s, ...rest } = window.__calls; return [rest.pty_spawn, rest.pty_write, rest.pty_kill]; });
    const quiet = await calls();
    await grants.press("Enter");
    await win.getByRole("button", { name: "Conceder e aplicar" }).waitFor();
    assert(await win.evaluate((el) => el.contains(document.activeElement)));
    assert.equal(await win.locator("input:checked").count(), 3);
    await page.keyboard.press("Escape");
    await win.waitFor({ state: "detached" });
    assert(await grants.evaluate((el) => el === document.activeElement));
    assert.deepEqual(await calls(), quiet, "abrir e fechar não chama nada");
    await grants.click();
    let n = (await spawns()).length;
    await win.getByRole("button", { name: "Conceder e aplicar" }).click();
    const first = await since(n, "r0");
    assert.equal(first[0], "m1");
    assert.deepEqual(await since(n, "r2"), first);
    await win.locator("li", { hasText: "Preferências do comprador" }).getByText("Em vigor").waitFor();
    await win.locator("li", { hasText: "Revisar a regra" }).getByText("Quando parar").waitFor();
    await win.getByRole("checkbox", { name: /^git add/ }).uncheck();
    await win.getByText("Alterações ainda não aplicadas").waitFor();
    n = (await spawns()).length;
    await win.getByRole("button", { name: "Salvar e aplicar" }).click();
    await win.getByText("Alterações ainda não aplicadas").waitFor({ state: "detached" });
    const saved = await since(n, "r0");
    assert.equal(saved[0], "m1");
    assert.equal(first[1], true);
    assert.equal(saved[1], false);
    assert.deepEqual(await since(n, "r2"), saved);
    for (const name of ["Preferências do comprador", "Paginação da API"]) await win.locator("li", { hasText: name }).getByText("Em vigor").waitFor();
    // A retomada simula idle (120 ms) e a demonstração de r2 publica error (400 ms).
    // Conclua as duas antes de assumir a atividade da aba, inclusive com a CPU ocupada.
    await page.clock.fastForward(1000);
    // Uma aba que já recebeu volta a trabalhar: a revogação dela espera.
    await page.evaluate(() => window.preview.activity("r2", "working", "Paginando"));
    await page.locator('.session-row[data-session="r2"][aria-label*="Trabalhando"]').waitFor();
    n = (await spawns()).length;
    await win.getByRole("button", { name: "Revogar" }).click();
    assert.equal(await since(n, "r0"), null);
    await later(t, 1);
    assert.deepEqual((await spawns()).slice(n).filter(([id]) => id === "r2"), [], "r2 ainda está trabalhando");
    await win.getByText("Revogação pendente nestas abas:").waitFor();
    await win.locator("li", { hasText: "Paginação da API" }).getByText("Quando parar").waitFor();
    assert.equal(await win.getByRole("button", { name: /aplicar/ }).count(), 0);
    await page.evaluate(() => window.preview.activity("r2", "finished", "Pronto"));
    assert.equal(await since(n, "r2"), null);
    await win.locator("li", { hasText: "Paginação da API" }).waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    return t;
  },

  "question from the maestro": async () => {
    const t = await scene("?demo&pdd");
    const { page, tab } = t;
    await page.getByText("Abrir as 2 tarefas de PI-6025?").first().waitFor();
    await tab("score").click();
    await tab("agent").getByLabel("O maestro espera sua resposta").waitFor();
    assert.equal(await page.locator(".pdd-todo").count(), 2);
    await t.button("Abrir 2 tarefas").waitFor();
    await t.button("Responder").click();
    assert.equal(await tab("chat").getAttribute("aria-pressed"), "true");
    return t;
  },

  "loading, failure and empty are different": async () => {
    const pages = await Promise.all([["tree-slow", "Lendo as histórias no ME.PRO…"], ["tree-failed", "Não foi possível ler as histórias no ME.PRO agora."], ["tree-empty", null]].map(async ([flag, said]) => {
      const t = await scene("?demo&" + flag);
      if (said) await t.side.getByText(said).waitFor();
      assert.equal(await t.side.getByText("Nenhuma história no ME.PRO ainda").count(), 0);
      await t.tab("score").click();
      assert(await t.page.locator(".pdd-track").count() > 0, "as sessões abertas continuam na lista");
      assert.equal(await t.page.getByText("Não foi possível ler as histórias").count(), flag === "tree-failed" ? 1 : 0);
      return t;
    }));
    return { page: { close: () => Promise.all(pages.map(t => t.page.close())) }, errors: pages.flatMap(t => t.errors) };
  },

  "minimum window": async () => {
    const t = await scene(STEPS, { width: 900, height: 600 });
    const { page, tab } = t;
    for (const name of ["chat", "score", "agent", "changes", "terminal"]) {
      await tab(name).click();
      const wide = await page.evaluate(() => [".pdd-header", ".task-tabs", ".chat-scroll", ".pdd-list", ".pdd-filters", ".pdd-side-scroll"].filter((q) => { const e = document.querySelector(q); return e && e.scrollWidth > e.clientWidth + 1; }));
      assert.deepEqual(wide, [], name);
    }
    await tab("score").click();
    // As seis etapas e a Situação cabem; o título cortado fica inteiro na dica.
    const edge = (await page.locator(".pdd-list").boundingBox());
    for (const el of await page.locator(".pdd-columns > :nth-child(2) > span, .pdd-columns > :nth-child(3)").all()) {
      const r = await el.boundingBox();
      assert(r.width > 0 && r.x + r.width <= edge.x + edge.width + 1);
    }
    assert.match(await t.row("r5").locator(".pdd-who").getAttribute("title"), /rateio entre centros de custo/);
    // As medidas da Proposta na janela pequena.
    const look = (q) => page.locator(q).first().evaluate((el) => { const s = getComputedStyle(el); return [s.fontSize, s.fontWeight]; });
    assert.deepEqual([await look(".pdd-columns"), await look(".pdd-track .pdd-state")], [["11px", "400"], ["12px", "500"]]);
    assert(Math.abs((await page.locator(".pdd-columns > :nth-child(3)").boundingBox()).x - 720) <= 2, "Situação no mesmo lugar");
    return t;
  },

  // 12-R5-1. A decisão de sair precisa vir antes até da leitura manual e do preparo local.
  ...Object.fromEntries([1440, 900].flatMap(width => ["stay", "discard", "save", "changed", "denied", "failure", "leave", "wait-save", "wait-stay", "wait-type"].map(mode => [
    `12-R5-1 ${width} ${mode}`, async () => {
      const t = await scene(STEPS, { width, height: width === 900 ? 600 : 900, answers: () => {} });
      const { page, box, group } = t;
      await t.idle();
      await box.fill("Rascunho guardado");
      await t.button("Configurações").click();
      await page.locator(".settings-nav").getByRole("button", { name: "Prompts", exact: true }).click();
      const editor = page.locator("#template-text");
      await editor.fill("Antes do pedido");
      if (await page.locator(".sidebar[data-collapsed]").count()) await t.button("Mostrar a barra lateral").click();
      const target = group.locator(".tree-more", { hasText: "Dividir" });
      await target.waitFor();
      const before = await effects(t);
      const trace = () => page.evaluate(() => window.__asked.slice(window.startAt)
        .filter(x => ["mepro_issue", "mepro_tree", "mepro_docs", "template_save", "pdd_prepare", "pty_spawn", "mepro_transition"].includes(x.cmd) && !x.args?.polling)
        .map(x => x.cmd));
      await page.evaluate(mode => {
        window.startAt = window.__asked.length;
        if (mode === "failure") window.__failTemplateSave = "Falha ao salvar";
        window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "novo", items: [{ key: "PI-5877", fields: true }] });
        window.__answer.mepro_tree = async ({ polling }, normal) => {
          const tree = await normal();
          if (!polling) return tree;
          window.checked = true;
          if (mode === "denied") throw "Sem acesso ao ME.PRO (403)";
          return tree.filter(c => c.key !== "PI-6025");
        };
      }, mode);
      if (width === 900) await target.click();
      else await target.press("Enter");
      const guard = page.getByRole("alertdialog", { name: "Alterações não salvas" });
      await guard.waitFor();
      const pending = await trace();
      if (mode === "changed" || mode === "denied") {
        await later(t, 121);
        await page.waitForFunction(() => window.checked);
      }
      const held = mode === "leave" || mode.startsWith("wait-");
      if (held) {
        await page.evaluate(() => {
          window.__answer.template_save = (_, normal) => new Promise(resolve => { window.finishSave = () => resolve(normal()); });
        });
      }
      const saving = held || mode === "save" || mode === "failure";
      const choice = mode === "stay" ? "Continuar editando" : saving ? "Salvar e sair" : "Descartar";
      await guard.getByRole("button", { name: choice, exact: true }).click();
      if (held) {
        await page.waitForFunction(() => !!window.finishSave);
        if (mode !== "wait-save") await guard.getByRole("button", { name: "Continuar editando" }).click();
        if (mode === "wait-type") await editor.fill("Continuei escrevendo");
        if (mode === "leave") {
          await t.button("Tarefas").click();
          await guard.getByRole("button", { name: "Descartar" }).click();
          await page.locator(".tasks:visible").waitFor();
        }
        await page.waitForTimeout(350);
        assert.deepEqual(await trace(), ["template_save"]);
        await page.evaluate(() => window.finishSave());
      }
      await page.waitForTimeout(450);
      const calls = await trace();
      const draft = await page.evaluate(async () => (await import("/src/lib/chatDraft.ts")).readDraft("m1").text);
      if (process.env.PDD_NAV_TRACE) console.log(JSON.stringify({ width, mode, pending, choice, calls, draft }));
      assert.deepEqual(pending, []);
      assert.deepEqual(await effects(t), before);
      const save = saving ? ["template_save"] : [];
      if (mode === "discard" || mode === "save" || mode === "wait-save") {
        assert.deepEqual(calls, [...save, "mepro_issue", "mepro_docs", "mepro_tree", "pdd_prepare"]);
        assert.match(draft, /^Rascunho guardado\n\nDivida a história PI-6025/);
        assert.equal(draft.split("Divida a história").length, 2);
        await box.and(page.locator(":focus")).waitFor();
      } else {
        assert.deepEqual(calls, save);
        assert.equal(draft, "Rascunho guardado");
        if (mode === "leave") assert(await page.locator(".tasks").isVisible());
        else assert(await editor.isVisible());
        if (mode === "wait-stay" || mode === "wait-type") {
          assert.equal(await guard.isVisible(), false);
          assert.equal(await editor.inputValue(), mode === "wait-type" ? "Continuei escrevendo" : "Antes do pedido");
        }
        if (mode === "stay" || mode === "failure") assert.equal(await editor.inputValue(), "Antes do pedido");
      }
      return t;
    },
  ]))),

  "#189 Pedidos: held Enter opens, a new gesture only fills the draft": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, box } = t;
    await t.idle();
    await box.fill("Meu texto");
    const before = await effects(t);
    const asks = t.button("Pedidos prontos");
    const first = page.getByRole("menuitem", { name: /Resumo de agora/ });
    const hold = async () => {
      await page.keyboard.down("Enter");
      await page.waitForTimeout(270);
      for (let i = 0; i < 7; i++) {
        await page.keyboard.down("Enter");
        await page.waitForTimeout(75);
      }
      await page.keyboard.up("Enter");
    };
    await asks.focus();
    await hold();
    assert.equal(await box.inputValue(), "Meu texto");
    assert(await first.evaluate(el => el === document.activeElement));
    await hold();
    await box.and(page.locator(":focus")).waitFor();
    const draft = await box.inputValue();
    assert.match(draft, /^Meu texto\n\nComo está o PDD agora\?/);
    await asks.click();
    await first.click();
    assert.equal(await box.inputValue(), draft);
    assert.deepEqual(await effects(t), before);
    return t;
  },

  // 12-R4-1. O terminal escondido por Tarefas ou Cards não pode receber a próxima tecla.
  ...Object.fromEntries([1440, 900].flatMap(width => [
    ["tasks", "title"], ["tasks", "removed"], ["tasks", "denied"], ["tasks", "success"],
    ["tasks", "duplicate"], ["tasks", "competing"], ["tasks", "error"], ["cards", "title"], ["cards", "error"],
    ["cards", "success"], ["sidebar", "removed"], ["terminal", "error"], ["tasks", "after prepare"],
    ["tasks", "escape"], ["cards", "escape"], ["tasks", "waiting"], ["tasks", "leave"], ["tasks", "settings"], ["cards", "settings"], ["cards", "late error"],
  ].map(([origin, mode], i) => [
    `12-R4-1 ${width} ${origin} ${mode}`, async () => {
      const t = await scene(STEPS, { width, height: width === 900 ? 600 : 900, answers: () => {} });
      const { page, group, box } = t;
      const expand = async () => {
        if (await page.locator(".sidebar[data-collapsed]").count()) await t.button("Mostrar a barra lateral").click();
      };
      await t.idle();
      await box.fill("Meus dados");
      await expand();
      await page.locator('.sidebar [data-session="r6"]').click();
      await t.tab("terminal").click();
      await page.locator(".xterm-helper-textarea:focus").waitFor();
      const board = origin === "tasks" || origin === "sidebar";
      if (board) {
        await t.button("Tarefas").click();
        await page.locator(".tasks:visible button", { hasText: "Agrupar por" }).click();
        await page.getByRole("menuitemradio", { name: "PDD e história" }).click();
      } else if (origin === "cards") {
        await page.locator(".sidebar .nav-cards").click();
        await page.locator(".cards-page:visible").waitFor();
      }
      if (origin !== "tasks") await expand();
      const open = ["error", "success"].includes(mode);
      const action = origin === "tasks"
        ? page.locator(".tasks .task-group button", { hasText: open ? /^Abrir 1 tarefa$/ : "Dividir em tarefas" })
        : group.locator(".tree-more", { hasText: open ? "tarefa para abrir" : "Dividir" });
      await action.waitFor();
      const before = await effects(t);
      await page.evaluate(mode => {
        window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "novo", items: [{ key: "PI-5877", fields: true }] });
        window.__answer.mepro_tree = async ({ polling }, normal) => {
          const tree = await normal();
          if (polling) {
            window.polled = true;
            throw "Sem acesso ao ME.PRO (403)";
          }
          if (mode === "after prepare") return tree;
          return new Promise((resolve, reject) => {
            window.release = () => {
              if (mode === "error" || mode === "late error") return reject("Sem resposta do ME.PRO");
              if (mode === "removed") return resolve(tree.filter(c => c.key !== "PI-6025"));
              if (["title", "escape", "waiting"].includes(mode)) return resolve(tree.map(c => c.key === "PI-6025" ? { ...c, titulo: "Nome revisto" } : c));
              resolve(tree);
            };
          });
        };
        if (mode === "after prepare") window.__answer.pdd_prepare = (_, normal) => new Promise(resolve => {
          window.release = () => resolve(normal());
        });
      }, mode);
      const keyboard = (width === 1440) !== (i % 2 === 1);
      const activate = () => keyboard ? action.press("Enter") : action.click();
      await activate();
      await page.waitForFunction(() => !!window.release);
      if (mode === "duplicate" || mode === "denied") await activate();
      if (mode === "competing") await page.locator(".tasks .task-group button", { hasText: "Abrir 1 tarefa" }).click();
      const state = () => page.evaluate(() => ({
        view: ["#template-text", ".tasks", ".cards-page", ".pdd-header"].find(s => document.querySelector(s)?.getClientRects().length) ?? "session",
        focus: document.activeElement.className, safe: !!document.activeElement.closest(".tasks, .sidebar, .cards-page"),
        warnings: (window.__dialogs ?? []).filter(text => !text.includes("Mover de ")),
        writes: window.__asked.filter(x => x.cmd === "pty_write").map(x => [x.args.id, x.args.data.charCodeAt(0)]),
      }));
      await page.waitForTimeout(150);
      const pending = await state();
      if (mode === "waiting") {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
        await page.keyboard.press("x");
      }
      const editing = mode === "settings" || mode === "late error";
      const editor = page.locator("#template-text");
      if (editing) {
        if (await page.locator(".app[data-sidebar-overlay]").count()) await t.button("Recolher a barra lateral").click();
        await t.button("Configurações").click();
        await page.locator(".settings-nav").getByRole("button", { name: "Prompts", exact: true }).click();
        await editor.fill("Texto meu ainda sem salvar");
      }
      if (mode === "leave") {
        await page.locator(".sidebar .nav-cards").click();
        await page.locator(".cards-page .board-search input").fill("PI");
      }
      if (mode === "denied" || mode === "after prepare") {
        await later(t, 121);
        await page.waitForFunction(() => window.polled);
      }
      await page.evaluate(() => window.release());
      await page.waitForTimeout(660);
      const end = await state();
      const success = ["success", "duplicate", "competing"].includes(mode);
      const left = editing || mode === "leave";
      if (!success && !left) {
        const keys = mode === "escape" ? ["Escape", "x", "Enter"] : ["x", "Enter", "Escape"];
        for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(80); }
        await page.waitForTimeout(150);
      }
      const after = await state();
      if (process.env.PDD_NAV_TRACE) console.log(JSON.stringify({ width, origin, mode, keyboard, pending, end, after }));
      const source = board ? ".tasks" : origin === "cards" ? ".cards-page" : "session";
      assert.equal(pending.view, source);
      assert(pending.safe);
      assert.deepEqual(await effects(t), before);
      assert.equal(await t.calls("pdd_prepare"), success || mode === "after prepare" ? 1 : 0);
      if (left) {
        const field = editing ? editor : page.locator(".cards-page .board-search input");
        assert(await field.isVisible());
        assert.equal(await field.inputValue(), editing ? "Texto meu ainda sem salvar" : "PI");
        assert(await field.evaluate(el => el === document.activeElement));
        assert.equal(end.warnings.length, 0);
      } else if (success) {
        assert.equal(end.view, ".pdd-header");
        assert.equal(end.warnings.length, 0);
        assert(await box.evaluate(el => el === document.activeElement));
        const draft = await box.inputValue();
        assert(draft.startsWith("Meus dados\n\n"));
        assert.equal(draft.split(open ? "PI-6042" : "Divida a história PI-6025").length, 2);
        if (!open) assert(!draft.includes("PI-6042"));
      } else {
        assert.equal(end.view, source);
        assert(end.safe);
        assert.equal(end.warnings.length, 1);
        assert.match(end.warnings[0], mode === "error" ? /Sem resposta/ : /história|PDD/i);
        assert.equal(after.view, source);
        await expand();
        await t.maestro.click();
        assert.equal(await box.inputValue(), "Meus dados");
      }
      return t;
    },
  ]))),

  // ----- Revisão R3 do PR 12 -----
  ...Object.fromEntries(["denied", "removed", "renamed", "added task", "manual changed", "manual status", "after prepare", "temporary", "unchanged"].map(mode => [
    "12-R3-1 sidebar and newer tree: " + mode, async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, group, box, side } = t;
      await t.idle();
      await box.fill("Texto meu");
      await side.locator('[data-pdd-story="PI-6025"]').waitFor();
      const before = await effects(t);
      await page.evaluate(mode => {
        window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "novo", items: [{ key: "PI-5877", fields: true }] });
        window.__answer.mepro_tree = async ({ polling }, normal) => {
          const tree = await normal();
          const remove = () => tree.filter(c => c.key !== "PI-6025");
          if (!polling) {
            if (mode === "after prepare") return tree;
            const manual = mode === "manual status" ? tree.map(c => c.key === "PI-6025" ? { ...c, status: "Em análise" } : c) : tree;
            return new Promise(resolve => { window.release = () => resolve(mode === "manual changed" ? remove() : manual); });
          }
          window.polled = true;
          if (mode === "denied") throw "Sem acesso ao ME.PRO (403)";
          if (mode === "temporary") throw "Sem resposta";
          if (mode === "removed" || mode === "after prepare") return remove();
          if (mode === "renamed") return tree.map(c => c.key === "PI-6025" ? { ...c, titulo: "Outro nome" } : c);
          if (mode === "added task") return [...tree, { ...tree.find(c => c.key === "PI-6042"), key: "PI-7777", paiKey: "PI-6025" }];
          return tree;
        };
        if (mode === "after prepare") window.__answer.pdd_prepare = async (_, normal) => {
          const path = await normal();
          return new Promise(resolve => { window.release = () => resolve(path); });
        };
      }, mode);
      await group.locator(".tree-more", { hasText: "Dividir" }).click();
      await page.waitForFunction(() => !!window.release);
      if (!mode.startsWith("manual")) {
        await later(t, 121);
        await page.waitForFunction(() => window.polled);
      }
      if (["denied", "removed", "after prepare"].includes(mode)) assert.equal(await side.locator('[data-pdd-story="PI-6025"]').count(), 0);
      await page.evaluate(() => window.release());
      await later(t, 1);
      const valid = mode === "temporary" || mode === "unchanged";
      const calls = await page.evaluate(() => window.__asked.filter(x => x.cmd === "pdd_prepare").map(x => x.args.content));
      assert.deepEqual(await effects(t), before);
      const draft = await box.inputValue();
      assert.deepEqual([calls.length, draft.includes("Replicar para filiais")], [valid || mode === "after prepare" ? 1 : 0, valid]);
      if (valid) assert.match(draft, /^Texto meu\n\nDivida a história PI-6025/);
      else assert.equal(draft, "Texto meu");
      return t;
    },
  ])),

  ...Object.fromEntries(["tree denied", "story removed", "root denied", "expired", "temporary", "late tree denial", "late root denial"].map(mode => [
    "12-R3-1 manual result before progress: " + mode, async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, tab, group, box, side, window: win } = t;
      await t.idle();
      await box.fill("Meu pedido");
      await side.locator('[data-pdd-story="PI-6025"]').waitFor();
      const before = await effects(t);
      await page.evaluate(mode => {
        const refusal = "Sem acesso ao ME.PRO (403)";
        const late = () => new Promise((_, reject) => { window.release = () => reject(refusal); });
        window.__answer.mepro_changes = () => ({ connection: 1, done: true, cursor: "novo", items: [{ key: "PI-5877", fields: true }] });
        window.__answer.mepro_tree = async ({ polling }, normal) => {
          const tree = await normal();
          if (polling) { window.polled = true; return tree; }
          window.manual = true;
          if (mode === "tree denied") throw refusal;
          if (mode === "late tree denial") return late();
          if (mode === "temporary") throw "Sem resposta";
          return mode === "story removed" ? tree.filter(c => c.key !== "PI-6025") : tree;
        };
        window.__answer.mepro_issue = ({ key }, normal) => {
          if (key === "PI-5877") {
            if (mode === "root denied") throw refusal;
            if (mode === "expired") throw "Token do ME.PRO inválido ou vencido";
            if (mode === "late root denial") return late();
          }
          return normal();
        };
      }, mode);
      await group.locator(".tree-more", { hasText: "Dividir" }).click();
      await page.waitForFunction(() => window.manual);
      if (mode.startsWith("late")) {
        await page.waitForFunction(() => !!window.release);
        if (mode === "late root denial") {
          await page.evaluate(() => { delete window.__answer.mepro_issue; });
          await page.locator(".pdd-crumb").click();
          await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
          await page.keyboard.press("Escape");
        } else {
          await later(t, 121);
          await page.waitForFunction(() => window.polled);
        }
        await page.evaluate(() => window.release());
      }
      await later(t, 1);
      const keep = mode.startsWith("late") || mode === "temporary";
      const summary = await side.locator('[data-pdd-story="PI-6025"]').count();
      const sidebar = await group.locator(".tree-more", { hasText: "Dividir" }).count();
      await tab("score").click();
      const split = page.locator(".pdd-act > header .btn", { hasText: "Dividir em tarefas" });
      const progress = await split.count();
      if (progress) await split.click();
      else await tab("agent").click();
      assert.deepEqual(await effects(t), before);
      assert.equal(await t.calls("pdd_prepare"), 0);
      const draft = await box.inputValue();
      assert.deepEqual([summary, sidebar, progress, draft.includes("Replicar para filiais")], keep ? [1, 1, 1, true] : [0, 0, 0, false]);
      if (!keep) assert.equal(draft, "Meu pedido");
      if (mode === "tree denied") {
        await page.evaluate(() => { delete window.__answer.mepro_tree; });
        const count = () => page.evaluate(() => window.__asked.filter(x => x.cmd === "mepro_tree" && x.args.key === "PI-5877").length);
        const n = await count();
        await page.locator(".pdd-crumb").click();
        await win.getByText(/Sem acesso/).first().waitFor();
        assert.equal(await count(), n);
        await win.getByRole("button", { name: "Tentar de novo" }).press("Enter");
        await win.getByRole("button", { name: /PI-6025/ }).waitFor();
        assert.equal(await count(), n + 1);
        assert.equal(await box.inputValue(), "Meu pedido");
      }
      if (mode === "root denied" || mode === "expired") {
        await page.evaluate(() => { delete window.__answer.mepro_issue; });
        await page.locator(".pdd-crumb").click();
        await win.getByText(/Sem acesso/).first().waitFor();
        const retry = win.getByRole("button", { name: "Tentar de novo" });
        assert.equal(await retry.count(), mode === "root denied" ? 1 : 0);
        if (mode === "root denied") {
          await retry.press("Enter");
          await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
          await win.getByRole("button", { name: /PI-6025/ }).waitFor();
        }
      }
      return t;
    },
  ])),

  ...Object.fromEntries(["before", "during"].map(when => [
    "12-R3-2 refused sibling " + when + " sidebar request", async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, box, group, side, window: win } = t;
      await t.idle();
      await box.fill("Texto meu");
      const before = await effects(t);
      await side.locator('[data-pdd-story="PI-6025"]').waitFor();
      await page.evaluate(() => {
        window.__answer.mepro_tree = async (_, normal) => {
          const tree = await normal();
          return new Promise(resolve => { window.release = () => resolve(tree); });
        };
        window.__answer.mepro_issue = async ({ key }, normal) => {
          if (key === "PI-6024") throw "Sem acesso ao ME.PRO (403)";
          return { ...await normal(), descricao: "Descrição com Preferências do comprador" };
        };
        window.__answer.mepro_docs = () => "Doc com PI-6042";
      });
      const deny = async () => {
        await side.locator('[data-pdd-story="PI-6024"]').click();
        await win.getByText("Sem acesso a este card.").waitFor();
        await page.keyboard.press("Escape");
      };
      if (when === "before") await deny();
      await group.locator(".tree-more", { hasText: "Dividir" }).click();
      await page.waitForFunction(() => !!window.release);
      if (when === "during") await deny();
      await page.evaluate(() => window.release());
      await later(t, 1);
      const documents = await page.evaluate(() => window.__asked.filter(x => x.cmd === "pdd_prepare").map(x => x.args.content));
      assert.equal(documents.length, 1);
      assert.doesNotMatch(documents[0], /PI-6024|Preferências do comprador|PI-6042|Validar o limite de aprovação/);
      assert.match(documents[0], /PI-6025 · Replicar para filiais/);
      assert.match(await box.inputValue(), /^Texto meu\n\nDivida a história PI-6025/);
      assert.deepEqual(await effects(t), before);
      return t;
    },
  ])),

  ...Object.fromEntries(["PI-5877", "PI-6025"].map(key => [
    "12-R3-3 retry just the refused key after reopening " + key, async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, box, side, window: win } = t;
      await t.idle();
      await box.fill("Texto meu");
      await side.locator('[data-pdd-story="PI-6025"]').waitFor();
      const before = await effects(t);
      const reads = () => page.evaluate(key => window.__asked.filter(x => x.cmd === "mepro_issue" && x.args.key === key).map(x => x.args.connection), key);
      const root = key === "PI-5877";
      const crumb = page.locator(".pdd-crumb");
      await page.evaluate(key => {
        window.__answer.mepro_issue = (args, normal) => {
          if (args.key === key) { window.denied = true; throw "Sem acesso ao ME.PRO (403)"; }
          return normal();
        };
      }, key);
      await (root ? crumb : side.locator('[data-pdd-story="PI-6025"]')).press("Enter");
      await page.waitForFunction(() => window.denied);
      await win.getByText(/Sem acesso/).first().waitFor();
      await page.keyboard.press("Escape");
      await page.evaluate(() => { delete window.__answer.mepro_issue; });
      await later(t, 32 * 60);
      await crumb.press("Enter");
      await win.waitFor();
      if (!root) {
        await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
        const link = win.getByRole("button", { name: /PI-6025/ });
        assert.equal(await link.count(), 1, "a história sem sessão precisa de um caminho de volta");
        await link.press("Enter");
      }
      assert.doesNotMatch(await win.innerText(), /Obrigatoriedade FRS|Replicar para filiais|Dividir em tarefas|Preparar pedido de abertura/);
      const retry = win.getByRole("button", { name: "Tentar de novo" });
      assert.equal(await retry.count(), 1, "a chave recusada deve ter tentativa explícita");
      assert.deepEqual(await reads(), [1]);
      await retry.press("Enter");
      await win.getByRole("heading", { name: root ? "Obrigatoriedade FRS" : "Replicar para filiais" }).waitFor();
      await win.getByText(root ? "Tornar o FRS obrigatório por nível." : "Sem descrição no ME.PRO.").waitFor();
      assert.deepEqual(await reads(), [1, 1]);
      assert.equal(await box.inputValue(), "Texto meu");
      assert.deepEqual(await effects(t), before);
      return t;
    },
  ])),

  "12-R3-3 retries never authorize a different key": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, box, side, window: win } = t;
    await t.idle();
    await box.fill("Texto meu");
    const crumb = page.locator(".pdd-crumb");
    const retry = win.getByRole("button", { name: "Tentar de novo" });
    await page.evaluate(() => {
      window.__answer.mepro_issue = ({ key }, normal) => {
        if (["PI-6025", "PI-5877"].includes(key)) throw "Sem acesso ao ME.PRO (403)";
        return normal();
      };
    });
    await side.locator('[data-pdd-story="PI-6025"]').click();
    await retry.waitFor();
    await page.keyboard.press("Escape");
    await crumb.click();
    await retry.waitFor();
    await page.evaluate(() => {
      window.__answer.mepro_issue = async (_, normal) => ({ ...await normal(), key: "PI-6025", descricao: "Dado de outra chave" });
    });
    await retry.press("Enter");
    await win.getByText("O ME.PRO respondeu com outro card.").waitFor();
    assert.doesNotMatch(await win.innerText(), /Obrigatoriedade FRS|Replicar para filiais|Dado de outra chave/);
    await page.evaluate(() => { delete window.__answer.mepro_issue; });
    await retry.press("Enter");
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    assert.doesNotMatch(await win.innerText(), /Replicar para filiais/);
    assert.equal(await side.locator('[data-pdd-story="PI-6025"]').count(), 0);
    await win.getByRole("button", { name: /PI-6025/ }).press("Enter");
    await retry.press("Enter");
    await win.getByRole("heading", { name: "Replicar para filiais" }).waitFor();
    assert.equal(await box.inputValue(), "Texto meu");
    return t;
  },

  "12-R3-3 previous connection cannot release a new refusal": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, window: win } = t;
    await t.idle();
    await t.side.locator('[data-pdd-story="PI-6025"]').waitFor();
    await page.evaluate(() => {
      window.__answer.mepro_issue = async ({ key, connection }, normal) => {
        if (key !== "PI-5877") return normal();
        if (connection === 2 || !window.firstDenied) { window.firstDenied = true; throw "Sem acesso ao ME.PRO (403)"; }
        const card = await normal();
        return new Promise(resolve => { window.release = () => resolve({ ...card, descricao: "DADO_ANTIGO" }); });
      };
    });
    await page.locator(".pdd-crumb").click();
    const retry = win.getByRole("button", { name: "Tentar de novo" });
    await retry.press("Enter");
    await page.waitForFunction(() => !!window.release);
    await page.evaluate(() => {
      window.__answer.mepro_changes = async (_, normal) => ({ ...await normal(), connection: 2 });
      window.__answer.mepro_cards = async (_, normal) => ({ ...await normal(), connection: 2 });
    });
    await later(t, 121);
    await retry.waitFor();
    await page.evaluate(() => window.release());
    await later(t, 1);
    assert.doesNotMatch(await win.innerText(), /Obrigatoriedade FRS|DADO_ANTIGO/);
    await page.evaluate(() => { delete window.__answer.mepro_issue; });
    await retry.press("Enter");
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.__asked.filter(x => x.cmd === "mepro_issue" && x.args.key === "PI-5877").map(x => x.args.connection)), [1, 1, 2, 2]);
    return t;
  },

  ...Object.fromEntries(["parent", "title", "status", "missing fields"].map(mode => [
    "12-R3-3 story confirmation: " + mode, async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, box, side, window: win } = t;
      await t.idle();
      await box.fill("Meu pedido");
      const retry = win.getByRole("button", { name: "Tentar de novo" });
      await page.evaluate(() => {
        window.__answer.mepro_issue = ({ key }, normal) => {
          if (key === "PI-6025") throw "Sem acesso ao ME.PRO (403)";
          return normal();
        };
      });
      await side.locator('[data-pdd-story="PI-6025"]').click();
      await retry.waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".pdd-crumb").click();
      await win.getByRole("button", { name: /PI-6025/ }).click();
      await page.evaluate(mode => {
        window.__answer.mepro_issue = async ({ key }, normal) => {
          const card = await normal();
          if (mode === "missing fields") return { key, descricao: "Confirmada" };
          const other = mode === "parent" ? { paiKey: "PI-9001", raizKey: "PI-9001" }
            : mode === "title" ? { titulo: "História movida B" } : { status: "Em análise" };
          return { ...card, ...other, descricao: "História de PI-9001" };
        };
      }, mode);
      await retry.press("Enter");
      await later(t, 1);
      if (mode !== "missing fields") {
        assert.doesNotMatch(await win.innerText(), /Replicar para filiais|PI-9001|História movida B|Dividir em tarefas/);
        assert.equal(await side.locator('[data-pdd-story="PI-6025"]').count(), 0);
        assert.equal(await retry.count(), 1);
        await page.evaluate(() => { delete window.__answer.mepro_issue; });
        await retry.press("Enter");
      } else await win.getByText("Confirmada").waitFor();
      await win.getByRole("heading", { name: "Replicar para filiais" }).waitFor();
      await win.getByRole("button", { name: "Dividir em tarefas" }).waitFor();
      assert.equal(await box.inputValue(), "Meu pedido");
      return t;
    },
  ])),

  // ----- Revisão R2 do PR 12 -----
  "12-R2-1 refusal without a profile": async () => {
    const t = await scene("?demo&account-error", { answers: () => {} });
    const { page, tab, row, window: win } = t;
    await t.idle();
    await page.evaluate(() => window.preview.activity("r6", "finished", "Pronto"));
    await tab("score").click();
    await row("r6").click();
    await win.getByText("O nível pode vir nulo").waitFor();
    const reject = (said) => page.evaluate((error) => {
      window.__answer.review_status = ({ branch }, normal) => {
        if (branch === "feature/PI-6034") throw error;
        return normal();
      };
    }, said);
    await reject("GitLab respondeu 502");
    await later(t, 61);
    await win.getByText("Isto mudou desde que a janela abriu.").waitFor();
    assert.match(await win.innerText(), /O nível pode vir nulo/);
    await reject(gitlabOut);
    await later(t, 61);
    assert.doesNotMatch(await win.innerText(), /Marina Lopes|O nível pode vir nulo|:142/);
    await win.getByText("O comentário saiu da janela").waitFor();
    return t;
  },

  "12-R2-2 MR proves the switch without a profile": async () => {
    const t = await scene("?demo&account-error", { answers: () => {} });
    const { page, tab, row, window: win } = t;
    await t.idle();
    await page.evaluate(() => window.preview.activity("r6", "finished", "Pronto"));
    await tab("score").click();
    await row("r6").click();
    await win.getByText("O nível pode vir nulo").waitFor();
    const identity = (account) => page.evaluate((accountId) => {
      window.__answer.review_status = async ({ branch }, normal) => {
        const result = await normal();
        if (branch !== "feature/PI-6034") return result;
        const mr = result.cr;
        return { ...result, cr: { ...mr, gitlab: { ...mr.gitlab, accountId, role: accountId ? "other" : "unknown" },
          threads: [{ ...mr.threads[0], author: "Conta B", body: "Outro comentário" }] } };
      };
    }, account);
    const profile = await t.calls("gitlab_status");
    await identity(0);
    await later(t, 61);
    assert.match(await win.innerText(), /O nível pode vir nulo/);
    assert.equal(await t.calls("gitlab_status"), profile);
    await identity(8);
    await later(t, 61);
    assert.doesNotMatch(await win.innerText(), /Marina Lopes|O nível pode vir nulo|Outro comentário/);
    assert.equal(await t.calls("gitlab_status"), profile + 1);
    return t;
  },

  "12-R2-2 incompatible GitLab identity": async () => {
    const t = await scene("?demo", { answers: () => {} });
    const { page, box, tab, row, window: win } = t;
    await t.idle();
    await page.evaluate(() => window.preview.activity("r6", "finished", "Pronto"));
    await box.fill("Texto meu");
    const open = async () => {
      await tab("score").click();
      await row("r6").click();
      await win.getByText("O nível pode vir nulo").waitFor();
    };
    await open();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await page.locator(".chat-ref").waitFor();
    await open();
    const profile = await t.calls("gitlab_status");
    await page.evaluate(() => {
      window.__answer.review_status = async ({ branch }, normal) => {
        const result = await normal();
        if (branch !== "feature/PI-6034") return result;
        const mr = result.cr;
        return { ...result, cr: { ...mr, gitlab: { ...mr.gitlab, role: "other", accountId: 8 },
          threads: [{ ...mr.threads[0], author: "Conta B", body: "Outro comentário" }] } };
      };
    });
    await later(t, 61);
    const draft = await page.evaluate(async () => {
      const { readDraft, draftMessage } = await import("/src/lib/chatDraft.ts");
      const d = readDraft("m1");
      return [d.refs.length, draftMessage(d)];
    });
    assert.deepEqual(draft, [0, "Texto meu"]);
    assert.doesNotMatch(await win.innerText(), /O nível pode vir nulo|Marina Lopes|Conta B|Outro comentário/);
    assert.equal(await t.calls("gitlab_status"), profile + 1);
    await later(t, 61);
    assert.equal(await t.calls("gitlab_status"), profile + 1, "sem reconferência em ciclo");
    await page.keyboard.press("Escape");
    await tab("agent").click();
    assert.equal(await box.inputValue(), "Texto meu");
    assert.equal(await page.locator(".chat-ref").count(), 0);
    return t;
  },

  "12-R2-3 new feed before a failed batch": async () => {
    const t = await scene(STEPS, { answers: () => {
      window.__answer.mepro_issue = async (args, normal) => ({ ...await normal(), descricao: "DADO_" + args.connection });
    } });
    const { page, side, tab, box, window: win } = t;
    await t.idle();
    await box.fill("Meu pedido");
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    await page.locator(".pdd-crumb").click();
    await win.getByText("DADO_1").waitFor();
    await page.evaluate(() => {
      window.__answer.mepro_changes = () => ({ connection: 2, done: true, cursor: "b", items: [{ key: "PI-5877", fields: true }] });
      window.__answer.mepro_cards = () => { throw "Sem resposta"; };
    });
    await later(t, 121);
    const old = /DADO_1|Preferências do comprador|PI-6042|Replicar para filiais/;
    assert.doesNotMatch(await win.innerText(), old);
    assert.doesNotMatch(await side.innerText(), old);
    await page.keyboard.press("Escape");
    await tab("score").click();
    assert.equal(await page.locator(".pdd-act > header .btn").count(), 0);
    assert(await page.locator(".pdd-track").count() > 0);
    await tab("agent").click();
    assert.equal(await box.inputValue(), "Meu pedido");
    return t;
  },

  ...Object.fromEntries(["Sem acesso ao ME.PRO (403)", "Token do ME.PRO inválido ou vencido", "A conexão com o ME.PRO mudou. Atualize o quadro."].map(error => [
    "12-R2-4 refused story " + error, async () => {
      const t = await scene(STEPS, { answers: () => {} });
      const { page, box, side, tab, window: win } = t;
      await t.idle();
      await box.fill("Meu texto");
      await side.locator('[data-pdd-story="PI-6024"]').waitFor();
      await page.locator(".pdd-crumb").click();
      await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
      await page.evaluate((said) => {
        window.__answer.mepro_issue = ({ key }, normal) => {
          if (key === "PI-6024") { window.__refused = true; throw said; }
          return normal();
        };
      }, error);
      await win.getByRole("button", { name: /Preferências do comprador/ }).click();
      await page.waitForFunction(() => window.__refused);
      const old = /Preferências do comprador|PI-6042|Preparar pedido de abertura/;
      assert.doesNotMatch(await win.innerText(), old);
      assert.doesNotMatch(await side.innerText(), old);
      await page.keyboard.press("Escape");
      await page.locator(".pdd-crumb").click();
      assert.doesNotMatch(await win.innerText(), old);
      if (error.includes("403")) assert.match(await win.innerText(), /PI-6025/);
      else assert.doesNotMatch(await win.innerText(), /Replicar para filiais|Tornar o FRS obrigatório por nível/);
      await page.keyboard.press("Escape");
      await tab("score").click();
      assert.doesNotMatch(await page.locator(".pdd-list").innerText(), old);
      assert.equal(await page.locator(".pdd-act > header .btn", { hasText: "Abrir 1 tarefa" }).count(), 0);
      await tab("agent").click();
      assert.equal(await box.inputValue(), "Meu texto");
      return t;
    },
  ])),

  "12-R2-4 sidebar request in flight when access is lost": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, box, group, side, window: win } = t;
    await t.idle();
    await box.fill("Texto meu");
    await side.locator('[data-pdd-story="PI-6025"]').waitFor();
    await page.evaluate(() => {
      window.__answer.mepro_tree = async (_, normal) => {
        const tree = await normal();
        return new Promise(resolve => { window.__releaseTree = () => resolve(tree); });
      };
      window.__answer.mepro_issue = ({ key }, normal) => {
        if (key === "PI-6025") throw "Sem acesso ao ME.PRO (403)";
        return normal();
      };
    });
    const before = await t.calls("pdd_prepare");
    await group.locator(".tree-more", { hasText: "Dividir" }).click();
    await page.waitForFunction(() => !!window.__releaseTree);
    await side.locator('[data-pdd-story="PI-6025"]').click();
    await win.getByText("Sem acesso a este card.").waitFor();
    await page.evaluate(() => window.__releaseTree());
    await later(t, 1);
    assert.equal(await box.inputValue(), "Texto meu");
    assert.equal(await t.calls("pdd_prepare"), before);
    return t;
  },

  "12-R2-4 saved requests, transient failure and explicit retry": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, tab, side, box, window: win } = t;
    await t.idle();
    await box.fill("Texto meu");
    const before = await effects(t);
    await tab("score").click();
    await page.locator(".pdd-act > header .btn", { hasText: "Abrir 1 tarefa" }).click();
    await box.and(page.locator(":focus")).waitFor();
    await tab("score").click();
    await page.locator(".pdd-act > header .btn", { hasText: "Dividir em tarefas" }).click();
    await box.and(page.locator(":focus")).waitFor();
    const text = await box.inputValue();
    assert.match(text, /Texto meu[^]*PI-6042[^]*Divida a história PI-6025/);
    const fail = (reason) => page.evaluate((error) => {
      window.__answer.mepro_issue = ({ key }, normal) => {
        if (key === "PI-6024" && error) throw error;
        return normal();
      };
    }, reason);
    await fail("Sem resposta");
    await side.locator('[data-pdd-story="PI-6024"]').click();
    await win.getByText("Não foi possível ler a descrição").waitFor();
    await win.getByRole("button", { name: "Preparar pedido de abertura" }).waitFor();
    await fail("Sem acesso ao ME.PRO (403)");
    await win.getByRole("button", { name: "Tentar de novo" }).click();
    await win.getByRole("heading", { name: "História", exact: true }).waitFor();
    assert.doesNotMatch(await win.innerText(), /Preferências do comprador|PI-6042/);
    await page.keyboard.press("Escape");
    assert.equal(await box.inputValue(), text);
    await page.locator(".pdd-crumb").click();
    await win.getByRole("button", { name: /PI-6024/ }).click();
    assert.doesNotMatch(await win.innerText(), /Preferências do comprador|PI-6042/);
    await fail(null);
    const calls = await t.calls("mepro_issue");
    await win.getByRole("button", { name: "Tentar de novo" }).click();
    await win.getByText("Sem descrição no ME.PRO.").waitFor();
    await win.getByRole("button", { name: "Preparar pedido de abertura" }).waitFor();
    assert.equal(await t.calls("mepro_issue"), calls + 1);
    await page.keyboard.press("Escape");
    assert.equal(await box.inputValue(), text);
    assert.deepEqual(await effects(t), before);
    return t;
  },

  "12-R2-3 pending batch, late description and recovery": async () => {
    const t = await scene(STEPS, { answers: () => {
      window.__answer.mepro_issue = async (args, normal) => {
        const card = await normal();
        if (args.connection === 1 && args.key === "PI-5877")
          return new Promise(resolve => { window.__releaseOld = () => resolve({ ...card, descricao: "DADO_A" }); });
        return { ...card, descricao: "DADO_B" };
      };
    } });
    const { page, side, window: win } = t;
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    await page.locator(".pdd-crumb").click();
    await page.waitForFunction(() => !!window.__releaseOld);
    await page.evaluate(() => {
      const rename = (c) => ({ ...c, titulo: "B " + c.key });
      window.__answer.mepro_changes = () => ({ connection: 2, done: true, cursor: "b", items: [] });
      window.__answer.mepro_cards = async (_, normal) => {
        const cards = (await normal()).cards.map(rename);
        return new Promise(resolve => { window.__releaseBatch = () => resolve({ cards, connection: 2 }); });
      };
      window.__answer.mepro_tree = async (_, normal) => (await normal()).map(rename);
    });
    await later(t, 121);
    await page.waitForFunction(() => !!window.__releaseBatch);
    assert.doesNotMatch(await win.innerText(), /Preferências do comprador|Obrigatoriedade FRS|Replicar para filiais/);
    await page.evaluate(() => window.__releaseBatch());
    await win.getByText("DADO_B").waitFor();
    await page.evaluate(() => window.__releaseOld());
    await win.getByText("B PI-6024").waitFor();
    assert.match(await win.innerText(), /DADO_B/);
    assert.doesNotMatch(await win.innerText(), /DADO_A|Preferências do comprador/);
    assert.deepEqual(await page.evaluate(() => window.__asked.filter(x => x.cmd === "mepro_issue" && x.args.key === "PI-5877").map(x => x.args.connection)), [1, 2]);
    return t;
  },

  // ----- Revisão R1 do PR 12 -----
  "12-R1-1 refused GitLab access clears the citation everywhere": async () => {
    // A pasta do PDD não tem repositório: o MR dela nunca é consultado.
    const t = await scene("?demo", { answers: () => { window.__answer.git_branch = ({ path }, normal) => (path.includes("/pdd/") ? null : normal()); } });
    const { page, tab, row, box, window: win } = t;
    const refs = () => page.evaluate(async () => (await import("/src/lib/chatDraft.ts")).readDraft("m1").refs.length);
    await t.idle();
    await page.evaluate(() => window.preview.activity("r6", "finished", "Pronto"));
    await box.fill("Antes");
    await tab("score").click();
    const openTask = async () => { await row("r6").click(); await win.getByText("O nível pode vir nulo").waitFor(); };
    const answer = (said) => page.evaluate((x) => { window.__answer.review_status = ({ branch }, normal) => { if (x && branch === "feature/PI-6034") throw x; return normal(); }; }, said);
    await openTask();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await page.locator(".chat-ref").waitFor();
    assert.equal(await refs(), 1);
    // Falha passageira: nada sai, nem do campo nem da janela.
    await tab("score").click();
    await openTask();
    await answer("GitLab respondeu 502");
    await later(t, 61);
    await win.getByText("Isto mudou desde que a janela abriu.").waitFor();
    assert.equal(await win.getByText("O nível pode vir nulo").count(), 1);
    assert.equal(await refs(), 1);
    // Recusa confirmada: sai do campo do Maestro e da janela aberta.
    await answer(gitlabOut);
    await later(t, 61);
    assert.equal(await win.getByText("O nível pode vir nulo").count(), 0, "a janela ainda mostra o comentário");
    assert.equal(await win.getByText("Marina Lopes").count(), 0);
    await win.getByText("O comentário saiu da janela").waitFor();
    assert.equal(await refs(), 0, "a referência continua no rascunho do Maestro");
    await page.keyboard.press("Escape");
    await tab("agent").click();
    assert.equal(await box.inputValue(), "Antes");
    assert.equal(await page.locator(".chat-ref").count(), 0);
    await page.getByText("O conteúdo citado do GitLab saiu do rascunho").waitFor();
    // Com o acesso de volta, dá para citar de novo.
    await answer(null);
    await later(t, 61);
    await tab("score").click();
    await openTask();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await page.locator(".chat-ref").waitFor();
    return t;
  },

  "12-R1-2 one description read, gone on refusal": async () => {
    const t = await scene(STEPS, { answers: () => {
      window.__answer.mepro_cards = (_, normal) => new Promise((done) => { window.__cards = () => done(normal()); });
      window.__answer.mepro_issue = async (args, normal) => ({ ...(await normal()), descricao: args.connection ? "Confirmada A" : "Antiga A" });
    } });
    const { page, window: win } = t;
    const reads = () => page.evaluate(() => window.__asked.filter((x) => x.cmd === "mepro_issue" && x.args.key === "PI-5877").map((x) => x.args.connection ?? null));
    await page.locator(".pdd-crumb").click();
    await win.waitFor();
    await page.waitForTimeout(300);
    assert.equal(await win.getByText("Antiga A").count(), 0, "leu antes de confirmar a conexão");
    await page.evaluate(() => { window.__answer.mepro_cards = null; window.__cards(); });
    await win.getByText("Confirmada A").waitFor();
    assert.deepEqual(await reads(), [1]);
    await page.evaluate((said) => { for (const cmd of ["mepro_changes", "mepro_cards", "mepro_tree", "mepro_issue"]) window.__answer[cmd] = () => { throw said; }; }, meproOut);
    await later(t, 121);
    assert.equal(await win.getByText(/(Antiga|Confirmada) A/).count(), 0, "a descrição continua na janela");
    await win.getByText("Sem acesso ao ME.PRO").waitFor();
    assert.deepEqual(await reads(), [1]);
    // O acesso volta: lê de novo, em vez de mostrar o que tinha.
    await page.evaluate(() => { window.__answer = { mepro_issue: async (_, normal) => ({ ...(await normal()), descricao: "Nova A" }) }; });
    await later(t, 121);
    await win.getByText("Nova A").waitFor();
    assert.deepEqual(await reads(), [1, 1]);
    return t;
  },

  "12-R1-2 connection not confirmed": async () => {
    const t = await scene(STEPS, { answers: () => { window.__answer.mepro_cards = () => { throw "Sem resposta"; }; } });
    const { page, window: win } = t;
    await page.locator(".pdd-crumb").click();
    await win.getByText("Não foi possível confirmar a conexão com o ME.PRO.").waitFor();
    assert.equal(await page.evaluate(() => window.__asked.some((x) => x.cmd === "mepro_issue" && x.args.key === "PI-5877")), false);
    await page.evaluate(() => { window.__answer = {}; });
    await win.getByRole("button", { name: "Tentar de novo" }).click();
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    return t;
  },

  "12-R1-3 stories belong to one connection": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, tab, side, box, window: win } = t;
    await t.idle();
    await side.locator('[data-pdd-story="PI-6024"]').waitFor();
    await page.locator(".pdd-crumb").click();
    await win.getByText("Tornar o FRS obrigatório por nível.").waitFor();
    await page.evaluate(() => {
      const other = (c) => ({ ...c, titulo: `Título B ${c.key}` });
      Object.assign(window.__answer, {
        mepro_changes: async (_, normal) => ({ ...(await normal()), connection: 2 }),
        mepro_cards: async (_, normal) => ({ connection: 2, cards: (await normal()).cards.map(other) }),
        mepro_issue: async (_, normal) => ({ ...other(await normal()), descricao: "Descrição B" }),
        mepro_tree: () => { throw "Sem resposta"; },
      });
    });
    await later(t, 121);
    await win.getByText("Descrição B").waitFor();
    await win.getByRole("heading", { name: "Título B PI-5877" }).waitFor();
    const old = /Preferências do comprador|PI-6042|PI-6025|Replicar para filiais/;
    assert.doesNotMatch(await win.innerText(), old, "a janela mistura as duas contas");
    await win.getByText("Não foi possível ler as histórias no ME.PRO agora.").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await side.locator("[data-pdd-story]").count(), 0);
    await tab("score").click();
    assert.equal(await page.locator(".pdd-act > header .btn").count(), 0, "não há pedido com a árvore anterior");
    assert(await page.locator(".pdd-track").count() > 0, "as sessões abertas continuam na lista");
    // A árvore da conta nova chega: os pedidos voltam, só com os dados dela.
    await page.evaluate(() => { window.__answer.mepro_tree = async (_, normal) => (await normal()).map((c) => ({ ...c, titulo: `Título B ${c.key}` })); });
    await later(t, 121);
    await page.locator(".pdd-act > header .btn", { hasText: "Abrir 1 tarefa" }).click();
    await page.waitForFunction(() => /PI-6042 Título B PI-6042/.test(document.querySelector(".chat-composer textarea")?.value ?? ""));
    assert.doesNotMatch(await box.inputValue(), /Preferências do comprador/);
    return t;
  },

  "12-R1-4 changed errors need a second look": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, box, window: win } = t;
    await t.idle();
    await box.fill("Antes");
    await tab("score").click();
    await row("r2").click();
    await win.getByText("Rate limit: tente de novo em 2 min").waitFor();
    await page.evaluate(() => window.preview.activity("r2", "error", "Paginando", "Erro B"));
    await win.getByText("Isto mudou desde que a janela abriu.").waitFor();
    assert.equal(await win.getByText("Erro B").count(), 0);
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await page.waitForFunction(() => window.__dialogs?.at(-1)?.includes("O conteúdo mudou desde que apareceu na tela"));
    await win.getByRole("button", { name: "Atualizar" }).click();
    await win.getByText("Erro B").waitFor();
    await win.getByRole("button", { name: "Citar no Maestro" }).click();
    await win.waitFor({ state: "detached" });
    assert.match(await box.inputValue(), /^Antes\n\nSobre service-sheet-api\n> A sessão parou com erro: Erro B$/);
    return t;
  },

  "12-R1-6 the sticky header never covers the focused task": async () => {
    const t = await scene(STEPS, { width: 900, height: 600 });
    const { page, tab } = t;
    await tab("score").click();
    const list = page.locator(".pdd-list");
    const last = list.getByRole("button", { name: "Dividir em tarefas" });
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await last.focus();
    const check = async (way) => {
      await page.waitForTimeout(120);
      const said = await page.evaluate(() => {
        const el = document.activeElement, box = document.querySelector(".pdd-list");
        if (!box.contains(el)) return null;
        const r = el.getBoundingClientRect();
        return { what: el.innerText.slice(0, 40), top: r.top - document.querySelector(".pdd-columns").getBoundingClientRect().bottom, bottom: box.getBoundingClientRect().bottom - r.bottom };
      });
      if (said) assert(said.top >= 0 && said.bottom >= 0, `${way}: ${JSON.stringify(said)}`);
      return !!said;
    };
    let steps = 0;
    while (await check("Shift+Tab")) { await page.keyboard.press("Shift+Tab"); steps++; }
    assert(steps > 8);
    await page.keyboard.press("Tab");
    for (steps = 0; steps < 12 && await check("Tab"); steps++) await page.keyboard.press("Tab");
    assert(steps > 8);
    return t;
  },

  "12-R1-7 coming back keeps the search": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, window: win } = t;
    const search = page.getByRole("searchbox", { name: /^Filtrar histórias/ });
    const pressed = () => page.locator('.pdd-filters [aria-pressed="true"]').innerText();
    await tab("score").click();
    await t.button(/^Trabalhando/, false).click();
    await search.fill("rateio");
    await row("r5").click();
    await win.getByRole("button", { name: "Abrir sessão" }).click();
    await page.evaluate(() => window.preview.activity("r5", "finished", "Pronto"));
    await t.button("Voltar ao Maestro do PI-5877").click();
    await row("r5").and(page.locator(":focus")).waitFor();
    assert.equal(await search.inputValue(), "rateio");
    assert.match(await pressed(), /^Todas/);
    // Uma busca que a pessoa deixou vazia continua como está.
    await t.button(/^Trabalhando/, false).click();
    await search.fill("pagin");
    await page.getByText("Nenhuma tarefa encontrada").waitFor();
    await tab("agent").click();
    await tab("score").click();
    await page.getByText("Nenhuma tarefa encontrada").waitFor();
    assert.equal(await search.inputValue(), "pagin");
    assert.match(await pressed(), /^Trabalhando/);
    return t;
  },

  "12-R1-8 focus after an overlaid confirmation": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, group, window: win } = t;
    await tab("score").click();
    await row("r6").click();
    await win.waitFor();
    await closeSession(t, group.locator(".session-row", { hasText: "Backend" }));
    await win.waitFor({ state: "detached" });
    await page.waitForTimeout(200);
    const at = await page.evaluate(() => { const el = document.activeElement; return { tag: el.tagName, list: !!el.closest(".pdd-list"), outline: getComputedStyle(el).outlineStyle }; });
    assert.deepEqual(at, { tag: "DIV", list: true, outline: "solid" });
    // Dali, o teclado segue para a lista, e um clique na área vazia não deixa contorno.
    await page.keyboard.press("Tab");
    assert(await page.evaluate(() => document.activeElement.matches(".pdd-list button")));
    return t;
  },

  "12-R1-9 the request is named once": async () => {
    const t = await scene(STEPS);
    const { page, tab, row, window: win } = t;
    await tab("score").click();
    // A situação à esquerda e a etapa à direita, como na Proposta.
    await row("r2").click();
    const [left, right, all] = await win.locator(".pdd-meta").evaluate((el) => [el.firstElementChild, el.lastElementChild, el].map((x) => { const r = x.getBoundingClientRect(); return [r.left, r.right]; }));
    assert(left[0] - all[0] < 1 && all[1] - right[1] < 1 && left[1] < right[0]);
    await page.keyboard.press("Escape");
    const meta = async (id) => { await row(id).click(); const said = await win.locator(".pdd-meta").innerText(); await page.keyboard.press("Escape"); await win.waitFor({ state: "detached" }); return said; };
    const mr = await meta("r2");
    assert.match(mr, /^Parou com erro\s+MR !427$/);
    assert.doesNotMatch(mr, /MR · MR/);
    assert.match(await meta("r7"), /CI · MR !422/);
    return t;
  },
};

/** Edição pessoal sem ME.PRO: um Maestro salvo por outra edição abre, e nada do serviço é oferecido ou consultado. */
const personal = {
  "12-R1-5 a restored maestro asks ME.PRO nothing": async () => {
    const t = await scene(STEPS, { answers: () => {} });
    const { page, tab, row, window: win } = t;
    await t.idle();
    const crumb = page.locator(".pdd-header").getByText("PI-5877");
    await crumb.click();
    await page.waitForTimeout(300);
    const asked = () => page.evaluate(() => window.__asked.filter((x) => x.cmd.startsWith("mepro_")).map((x) => x.cmd));
    assert.deepEqual(await asked(), []);
    assert.equal(await win.count(), 0);
    assert(!(await page.locator(".session-area").innerText()).includes("ME.PRO"));
    await tab("score").click();
    await row("r6").click();
    await win.waitFor();
    assert(!(await win.innerText()).includes("ME.PRO"));
    await win.getByRole("button", { name: /^PI-60/ }).click().catch(() => {});
    assert(!(await win.innerText()).includes("ME.PRO"));
    await page.keyboard.press("Escape");
    await later(t, 121);
    assert.deepEqual(await asked(), []);
    assert.equal(await t.maestro.count(), 1, "a sessão salva continua");
    return t;
  },
};

const args = process.argv.slice(2);
const only = args.find((a) => !a.startsWith("--"));
const failed = [];
try {
  const list = Object.entries(args.includes("--personal") ? personal : scenes).filter(([name]) => !only || name.includes(only));
  // Quatro por vez: mais que isso atrasa os quadros e as medidas.
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let next = list.shift(); next; next = list.shift()) {
      const [name, run] = next;
      try {
        const t = await run();
        assert.deepEqual(t.errors, []);
        await t.page.close();
        console.log(`${name} OK`);
      } catch (error) {
        failed.push(name);
        console.error(`${name} FAILED\n${error.stack}`);
      }
    }
  }));
} finally {
  await browser.close();
}
if (failed.length) process.exit(1);
