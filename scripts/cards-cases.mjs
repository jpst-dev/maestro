// Casos da página de Cards em que a conta, o acesso ou a ordem das respostas muda no meio. Dados fictícios e IPC simulado.
// `cards-preview.mjs` confere todos. Sozinho, mostra as medidas e falha quando divergem:
//   npx vite --mode me --port 1420 e node scripts/cards-cases.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const KEY = "PF-94533";
const REFUSED = "Sem acesso ao ME.PRO (403)";
const tick = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** `window.__answer[comando] = (valor, args) => …` troca ou atrasa a resposta do simulador. */
function hookAnswers() {
  let inner;
  window.__answer = {};
  window.__before = {};
  window.__attempts = {};
  window.__TAURI_INTERNALS__ = {
    get invoke() {
      return async (cmd, args, options) => {
        window.__attempts[cmd] = (window.__attempts[cmd] ?? 0) + 1;
        // A recusa precisa vir antes de o simulador mudar o card.
        const before = window.__before[cmd];
        const value = before ? await before(args, () => inner(cmd, args, options)) : await inner(cmd, args, options);
        const change = window.__answer[cmd];
        return change ? change(structuredClone(value), args) : value;
      };
    },
    set invoke(next) { inner = next; },
  };
  localStorage.getItem("cardsSeen") ?? localStorage.setItem("cardsSeen", JSON.stringify({ from: "2020-01-01T00:00:00Z", cards: {} }));
}

/** Os erros de página do caso em andamento. */
let watch = [];

async function start(browser, url, { size = [1440, 900], clock = false, flow = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => watch.push(error.message));
  await page.addInitScript(hookAnswers);
  if (flow) await page.addInitScript(() => {
    window.__before["plugin:store|get"] = async (args, read) => {
      const result = await read();
      return args.key === "settings" ? [{ ...result[0], meproFlow: "ask" }, true] : result;
    };
    window.__before.mepro_transition = async (args, run) => {
      const result = await run();
      if (args.key === "PF-1234") window.__moved = result;
      return result;
    };
    window.__before.mepro_children = (args, read) => {
      if (args.key === "PI-6024") window.__parentRead = true;
      return read();
    };
  });
  if (clock) await page.clock.install();
  await page.goto(url);
  await page.locator(".nav-cards").click();
  await page.locator(`article [data-card="${KEY}"]`).waitFor();
  const pane = page.locator(".card-pane");
  const t = {
    page, pane,
    button: (name) => page.getByRole("button", { name, exact: true }),
    card: (key) => page.locator(`article [data-card="${key}"]`),
    part: (name) => pane.getByRole("tab", { name: new RegExp("^" + name) }),
    calls: (name) => page.evaluate((k) => window.__calls[k] ?? 0, name),
    attempts: (name) => page.evaluate((k) => window.__attempts[k] ?? 0, name),
    history: () => t.calls("mepro_card_history"),
    /** Cada leitura do histórico diz qual ela é. */
    number: () => page.evaluate(() => { let n = 0; window.__answer.mepro_card_history = (v) => { n++; v.list[0].author = `Leitura ${n}`; return v; }; }),
    shown: async () => (await pane.locator(".card-changes li b").count()) ? pane.locator(".card-changes li b").first().innerText() : null,
    focus: () => page.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? "nada" : (e.getAttribute("aria-label") || e.textContent).trim(); }),
    status: () => pane.locator(".card-head .card-status").innerText(),
    chat: () => page.locator(".chat-composer textarea:visible"),
    said: () => t.calls("plugin:dialog|message"),
    cycle: async () => { await page.clock.fastForward(120_000); await tick(80); },
    /** O status que as fontes devolvem; sem `from`, todas. */
    now: (status, category = "in_progress", from = ["list", "page"]) => page.evaluate(([key, status, category, from]) => {
      const put = (c) => (c.key === key ? Object.assign(c, { status, statusCategoria: category }) : c);
      if (from.includes("list")) window.__answer.mepro_cards = window.__answer.mepro_my_cards = (v) => { v.cards.forEach(put); return v; };
      if (from.includes("page")) window.__answer.mepro_card_page = (v) => { put(v.card); return v; };
    }, [KEY, status, category, from]),
    refresh: async () => {
      const [pages, lists] = [await t.calls("mepro_card_page"), await t.calls("mepro_my_cards")];
      const open = await pane.count();
      await t.button("Atualizar").click();
      await page.waitForFunction(([p, l]) => window.__calls.mepro_card_page >= p && window.__calls.mepro_my_cards > l, [pages + (open ? 1 : 0), lists]);
      await tick(120);
    },
  };
  await t.card(KEY).click();
  await pane.locator(".card-back .card-said, .card-said").first().waitFor();
  return t;
}

const write = async (t) => {
  await t.part("Comentários").click();
  await t.pane.locator(".card-say textarea").fill("Comentário A");
  await t.button("Editar o título").click();
  await t.pane.getByLabel("Título do card").fill("Título A");
};
/** O que continua à mostra do que foi escrito, e o que ainda dá para gravar. */
const left = async (t) => ({
  title: await t.pane.getByLabel("Título do card").count(),
  comment: await t.pane.locator(".card-say textarea").evaluateAll((all) => all.filter((x) => x.value).length),
  writes: await t.pane.locator(':is(button):is(:text-is("Salvar"), :text-is("Publicar")):enabled').count(),
});
const gone = { title: 0, comment: 0, writes: 0 };

/** Cada caso mede; `expect` é o que a página tem de fazer. */
export const cases = [
  {
    id: "14-R1-1", name: "recusa na leitura do card, e nova tentativa em andamento",
    expect: { refused: gone, oldHistory: 0, after: { title: 0, comment: 0, writes: 0 } },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.part("Histórico").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      await write(t);
      await t.page.evaluate((why) => { window.__failCard = why; }, REFUSED);
      await t.button("Atualizar").click();
      await t.pane.getByText("Sem acesso aos cards.").waitFor();
      const refused = await left(t);
      await t.part("Histórico").click();
      await t.page.evaluate(() => { window.__failCard = null; window.__slow = 900; });
      await t.pane.getByRole("button", { name: "Tentar de novo" }).first().click();
      await tick(150);
      const oldHistory = await t.pane.locator(".card-changes li").count();
      await t.pane.locator(".card-changes li").first().waitFor();
      await t.part("Comentários").click();
      return { t, facts: { refused, oldHistory, after: await left(t) } };
    },
  },
  {
    id: "14-R1-1", name: "recusa na lista, com o card já lido",
    expect: { refused: gone },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate((why) => { window.__answer.mepro_cards = () => { throw why; }; }, REFUSED);
      await t.button("Atualizar").click();
      await tick(250);
      return { t, facts: { refused: await left(t) } };
    },
  },
  {
    id: "14-R1-1", name: "a conexão passa de 1 para 2 nos lotes, sem aviso da tela de Conexões",
    expect: { left: gone, title: "Card da conta B" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate((key) => {
        const b = (v) => { v.connection = 2; v.cards?.forEach((c) => { if (c.key === key) c.titulo = "Card da conta B"; }); return v; };
        Object.assign(window.__answer, { mepro_cards: b, mepro_my_cards: b, mepro_changes: b, mepro_card_page: (v) => { v.card.titulo = "Card da conta B"; return v; } });
      }, KEY);
      await t.button("Atualizar").click();
      await t.card(KEY).filter({ hasText: "Card da conta B" }).waitFor();
      await tick(150);
      if (!(await t.pane.count())) await t.card(KEY).click();
      await t.part("Comentários").click();
      const facts = { left: await left(t) };
      facts.title = facts.left.title ? "Título A, em edição" : (await t.pane.locator("h2").innerText()).trim();
      return { t, facts };
    },
  },
  {
    id: "14-R1-1", name: "recusa com a escolha do anexo aberta",
    expect: { sent: 0 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate(() => { window.__answer["plugin:dialog|open"] = (v) => new Promise((ok) => { window.__choose = () => ok(v); }); });
      await t.button("Anexar").click();
      await t.page.waitForFunction(() => window.__choose);
      await t.page.evaluate((why) => { window.__failCard = why; }, REFUSED);
      await t.button("Atualizar").click();
      await t.pane.getByText("Sem acesso aos cards.").waitFor();
      await t.page.evaluate(() => window.__choose());
      await tick(150);
      return { t, facts: { sent: await t.calls("mepro_attach") } };
    },
  },
  {
    id: "14-R1-1", name: "só este card é recusado: outro abre e aceita comentário, e este continua fechado",
    expect: { other: 1, back: 0 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate(([key, why]) => { window.__answer.mepro_card_page = (v) => { if (v.card.key === key) throw why; return v; }; }, [KEY, REFUSED]);
      await t.button("Atualizar").click();
      await t.pane.getByText("Sem acesso aos cards.").waitFor();
      const say = async () => { await t.part("Comentários").click(); await tick(200); return t.pane.locator(".card-say").count(); };
      await t.button("Fechar o card").click();
      await t.card("PF-8811").click();
      const other = await say();
      await t.button("Fechar o card").click();
      await t.card(KEY).click();
      return { t, facts: { other, back: await say() } };
    },
  },
  {
    id: "14-R1-1", name: "a recusa vem do histórico",
    expect: { left: gone, told: 1 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate((why) => { window.__answer.mepro_card_history = () => { throw why; }; }, REFUSED);
      await t.part("Histórico").click();
      await tick(200);
      await t.part("Comentários").click();
      return { t, facts: { left: await left(t), told: await t.pane.getByText("Sem acesso aos cards.").count() } };
    },
  },
  {
    id: "14-R1-1", name: "a publicação é recusada, e a leitura seguinte confirma",
    expect: { left: gone, told: 1 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate((why) => { window.__failCard = why; window.__before.mepro_comment = () => { throw why; }; }, REFUSED);
      await t.button("Publicar").click();
      await tick(300);
      return { t, facts: { left: await left(t), told: await t.pane.getByText("Sem acesso aos cards.").count() } };
    },
  },
  {
    id: "14-R1-1", name: "a citação que estava no rascunho do Chat sai com a recusa",
    expect: { before: 1, after: 0, text: true },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      const cited = () => t.page.getByText(`${KEY} · comentário de Paula Nunes`).count();
      await t.button("Analisar com Claude").click();
      await t.chat().waitFor();
      const before = await cited();
      await t.page.locator(".nav-cards").click();
      await t.pane.waitFor();
      await t.page.evaluate((why) => { window.__failCard = why; }, REFUSED);
      await t.button("Atualizar").click();
      await t.pane.getByText("Sem acesso aos cards.").waitFor();
      await t.button("Abrir tarefa").click();
      if (!(await t.chat().isVisible().catch(() => false))) await t.page.getByRole("tab", { name: /^Chat/ }).first().click();
      return { t, facts: { before, after: await cited(), text: /QA/.test(await t.chat().inputValue()) } };
    },
  },
  {
    id: "14-R1-1", name: "o acesso volta: o card é lido de novo sozinho, vazio do que foi escrito",
    expect: { refused: 0, listed: 0, again: 1, back: 1, draft: "" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate((why) => { window.__answer.mepro_cards = window.__answer.mepro_my_cards = () => { throw why; }; }, REFUSED);
      await t.button("Atualizar").click();
      await tick(300);
      const refused = await t.pane.locator(".card-say").count();
      // Um card sem tarefa aqui só existe na lista lida do ME.PRO.
      const listed = await t.page.locator('article [data-card="PF-8902"]').count();
      await t.page.evaluate(() => { window.__answer = {}; });
      await t.button("Atualizar").click();
      await t.pane.locator(".card-say").waitFor();
      return { t, facts: { refused, listed, again: await t.page.locator('article [data-card="PF-8902"]').count(), back: await t.pane.locator(".card-say").count(), draft: await t.pane.locator(".card-say textarea").inputValue() } };
    },
  },
  {
    id: "14-R1-1", name: "falha passageira não apaga o que foi escrito",
    expect: { left: { title: 1, comment: 1, writes: 2 } },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await write(t);
      await t.page.evaluate(() => { window.__failCard = "O ME.PRO respondeu 503"; });
      await t.button("Atualizar").click();
      await t.pane.getByText("Leitura incompleta do ME.PRO.").waitFor();
      return { t, facts: { left: await left(t) } };
    },
  },
  {
    id: "14-R1-2", name: "card reatribuído a B, com o último comentário meu",
    expect: { shown: "Paula Nunes", summary: 0 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate((key) => {
        const mine = { author: "João Teixeira", at: new Date().toISOString(), body: "Já estou olhando." };
        window.__answer.mepro_cards = (v) => { v.cards.forEach((c) => { if (c.key === key) c.responsavelNome = "Bruna Reis"; }); return v; };
        window.__answer.mepro_card_page = (v) => { if (v.card.key === key) { v.card.responsavelNome = "Bruna Reis"; v.comments.list.unshift(mine); } return v; };
        window.__answer.mepro_card_news = (v) => v.map((n) => (n.key === key ? { ...n, ...mine } : n));
      }, KEY);
      await t.refresh();
      const shown = await t.pane.locator(".card-back .card-said b").innerText();
      await t.button("Abrir tarefa").click();
      const back = t.page.locator(".stage-return");
      await tick(200);
      if (!(await back.isVisible())) await t.page.getByRole("button", { name: /^Resumo/ }).or(t.page.getByRole("tab", { name: /^Resumo/ })).first().click();
      await back.waitFor();
      return { t, facts: { shown, summary: await back.locator(".stage-said").count() } };
    },
  },
  {
    id: "14-R1-3", name: "Analisar enquanto o card é relido, com a novidade já lida",
    expect: { cited: 0, warned: 1 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate((key) => {
        const body = "Corpo novo do comentário.";
        window.__answer.mepro_card_page = async (v) => { await new Promise((ok) => setTimeout(ok, 1500)); v.comments.list[0].body = body; return v; };
        window.__answer.mepro_card_news = (v) => v.map((n) => (n.key === key ? { ...n, body } : n));
      }, KEY);
      const said = await t.said();
      await t.button("Atualizar").click();
      await tick(310);
      await t.button("Analisar com Claude").click();
      await tick(250);
      return { t, facts: { cited: await t.page.getByText(`${KEY} · comentário de Paula Nunes`).count(), warned: await t.said() - said } };
    },
  },
  {
    id: "14-R1-3", name: "Analisar quando só o ciclo do feed trouxe a versão nova",
    expect: { cited: 0, warned: 1, pages: 0 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size, clock: true });
      await t.cycle();
      await t.cycle();
      await t.page.evaluate((key) => {
        window.__answer.mepro_card_news = (v) => v.map((n) => (n.key === key ? { ...n, body: "Corpo novo do comentário." } : n));
        window.__changes = [{ key, fields: false }];
      }, KEY);
      await t.cycle();
      const said = await t.said(), pages = await t.calls("mepro_card_page");
      await t.button("Analisar com Claude").click();
      await tick(250);
      return { t, facts: { cited: await t.page.getByText(`${KEY} · comentário de Paula Nunes`).count(), warned: await t.said() - said, pages: await t.calls("mepro_card_page") - pages } };
    },
  },
  {
    id: "14-R1-4", name: "card reaberto, sem passar pelo QA",
    expect: { title: "Card reaberto", qa: false, cited: true },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.now("Concluído", "done");
      await t.refresh();
      await t.now("In Development");
      await t.refresh();
      const title = await t.pane.locator(".card-back h3").innerText();
      await t.button("Analisar com Claude").click();
      await t.chat().waitFor();
      return { t, facts: { title, qa: /QA/.test(await t.chat().inputValue()), cited: (await t.page.getByText(`${KEY} · comentário de Paula Nunes`).count()) > 0 } };
    },
  },
  {
    id: "14-R1-5", name: "Histórico, MRs e de volta, com o mesmo status",
    expect: { from: 1, to: 1, list: true },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.part("Histórico").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      const from = await t.history();
      await t.page.locator(".nav-mrs").click();
      await t.pane.waitFor({ state: "detached" });
      await t.page.locator(".nav-cards").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      await tick(150);
      return { t, facts: { from, to: await t.history(), list: (await t.pane.locator(".card-changes li").count()) > 0 } };
    },
  },
  {
    id: "14-R1-5", name: "Histórico, Abrir tarefa e Ver retorno no card",
    expect: { from: 1, to: 1, tab: "Resumo" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.part("Histórico").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      const from = await t.history();
      await t.button("Abrir tarefa").click();
      const back = t.page.locator(".stage-return");
      await tick(200);
      if (!(await back.isVisible())) await t.page.getByRole("button", { name: /^Resumo/ }).or(t.page.getByRole("tab", { name: /^Resumo/ })).first().click();
      await back.getByRole("button", { name: "Ver retorno no card" }).click();
      await t.pane.locator(".card-back").waitFor();
      await tick(150);
      return { t, facts: { from, to: await t.history(), tab: await t.pane.locator('[role="tab"][aria-selected="true"]').innerText() } };
    },
  },
  {
    id: "14-R1-5", name: "Configurações por cima, com o status mudando no ciclo; e a volta",
    expect: { covered: 0, back: 1 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size, clock: true });
      await t.part("Histórico").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      await t.cycle();
      await t.cycle();
      await t.page.getByRole("button", { name: /^Configurações/ }).first().click();
      await t.page.locator(".cards-page").waitFor({ state: "hidden" });
      const from = await t.history();
      await t.now("In Development");
      await t.page.evaluate((key) => { window.__changes = [{ key }]; }, KEY);
      await t.cycle();
      const covered = await t.history() - from;
      await t.page.keyboard.press("Escape");
      await t.pane.locator(".card-changes li").first().waitFor();
      await tick(150);
      return { t, facts: { covered, back: await t.history() - from } };
    },
  },
  {
    id: "14-R1-5", name: "Histórico à vista e uma mudança de status",
    expect: { more: 1, shown: "Leitura 2" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.number();
      await t.part("Histórico").click();
      await t.pane.getByText("Leitura 1").waitFor();
      await t.pane.getByRole("button", { name: /^Mudar o status/ }).first().click();
      await t.page.locator(".menu-status").getByText("In Development", { exact: true }).click();
      await t.page.locator(".card-toast").waitFor();
      await tick(300);
      return { t, facts: { more: await t.history() - 1, shown: await t.shown() } };
    },
  },
  {
    id: "14-R1-6", name: "só a leitura do card traz o status novo",
    expect: { status: "Code Review", shown: "Leitura 2", reads: 2 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.number();
      await t.now("In Development");
      await t.refresh();
      await t.part("Histórico").click();
      await t.pane.getByText("Leitura 1").waitFor();
      await t.now("Code Review", "in_progress", ["page"]);
      await t.refresh();
      await tick(200);
      return { t, facts: { status: await t.status(), shown: await t.shown(), reads: await t.history() } };
    },
  },
  {
    id: "14-R1-6", name: "o status vai e volta com a aba fechada",
    expect: { closed: 1, shown: "Leitura 2" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.number();
      await t.now("In Development");
      await t.refresh();
      await t.part("Histórico").click();
      await t.pane.getByText("Leitura 1").waitFor();
      await t.part("Detalhes").click();
      await t.now("Code Review");
      await t.refresh();
      await t.now("In Development");
      await t.refresh();
      const closed = await t.history();
      await t.part("Histórico").click();
      await tick(250);
      return { t, facts: { closed, shown: await t.shown() } };
    },
  },
  {
    id: "14-R1-6", name: "o status vai e volta com a página fechada",
    expect: { closed: 1, shown: "Leitura 2" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size, clock: true });
      await t.number();
      await t.now("In Development");
      await t.refresh();
      await t.part("Histórico").click();
      await t.pane.getByText("Leitura 1").waitFor();
      await t.page.locator(".nav-mrs").click();
      await t.pane.waitFor({ state: "detached" });
      await t.cycle();
      await t.cycle();
      for (const to of ["Code Review", "In Development"]) {
        await t.now(to);
        await t.page.evaluate((key) => { window.__changes = [{ key }]; }, KEY);
        await t.cycle();
      }
      const closed = await t.history();
      await t.page.locator(".nav-cards").click();
      await t.pane.locator(".card-changes li").first().waitFor();
      await tick(250);
      return { t, facts: { closed, shown: await t.shown() } };
    },
  },
  {
    id: "14-R1-6", name: "a lista antiga nunca aparece sob o status novo, mesmo com as respostas trocadas",
    expect: { mixed: 0, shown: "Leitura 3" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      // A segunda leitura responde depois da terceira.
      await t.page.evaluate(() => {
        let n = 0;
        window.__mixed = 0;
        window.__answer.mepro_card_history = async (v) => { const mine = ++n; await new Promise((ok) => setTimeout(ok, mine === 2 ? 900 : 20)); v.list[0].author = `Leitura ${mine}`; return v; };
        new MutationObserver(() => {
          const status = document.querySelector(".card-head .card-status")?.textContent ?? "", shown = document.querySelector(".card-changes li b")?.textContent;
          if (shown && ((/In Development/.test(status) && shown !== "Leitura 2") || (/Code Review/.test(status) && shown !== "Leitura 3"))) window.__mixed++;
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await t.part("Histórico").click();
      await t.pane.getByText("Leitura 1").waitFor();
      for (const to of ["In Development", "Code Review"]) {
        await t.pane.getByRole("button", { name: /^Mudar o status/ }).first().click();
        await t.page.locator(".menu-status").getByText(to, { exact: true }).click();
        await t.page.locator(".card-toast").getByText(to).waitFor();
      }
      await tick(1200);
      return { t, facts: { mixed: await t.page.evaluate(() => window.__mixed), shown: await t.shown() } };
    },
  },
  {
    id: "14-R1-7", name: "foco depois de Ver retorno",
    expect: { focus: "Retorno do QA" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.part("Comentários").click();
      await t.button("Ver retorno").press("Enter");
      await t.pane.locator(".card-back").waitFor();
      await tick(80);
      return { t, facts: { focus: await t.focus() } };
    },
  },
  {
    id: "14-R1-7", name: "foco ao fechar o card sem nenhuma linha na lista",
    expect: { focus: "Limpar os filtros" },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      // O card cobre a lista na janela estreita, mas a busca continua à vista.
      await t.page.locator(".cards-page .board-search input").fill("nada parecido");
      await t.button("Fechar o card").click();
      await t.pane.waitFor({ state: "detached" });
      await tick(80);
      return { t, facts: { focus: await t.focus() } };
    },
  },
  {
    id: "14-R1-8", name: "trocar de aba enquanto o arquivo sobe",
    expect: { told: 1 },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate(() => { window.__slow = 510; });
      await t.button("Anexar").click();
      await t.part("Detalhes").click();
      await t.page.waitForFunction(() => window.__calls.mepro_attach === 1);
      await tick(1300);
      return { t, facts: { told: await t.pane.getByText("Veja no Resumo").count() } };
    },
  },
  {
    id: "14-R1-9", name: "medidas da janela de 900 × 600", size: [900, 600],
    expect: { title: "20px", tabs: 37, starts: 251, cut: [], alert: true, filled: 0, story: true },
    async run(browser, url) {
      const t = await start(browser, url, { size: [900, 600] });
      const facts = await t.pane.evaluate((el) => ({
        title: getComputedStyle(el.querySelector("h2")).fontSize,
        tabs: Math.round(el.querySelector(".card-tabs").getBoundingClientRect().height),
        starts: Math.round(el.querySelector(".mr-main").getBoundingClientRect().top),
      }));
      await t.button("Fechar o card").click();
      facts.cut = await t.page.locator(".card-row button.card-status > span").evaluateAll((all) => all.filter((x) => x.scrollWidth > x.clientWidth).map((x) => x.textContent));
      await t.card("PF-1234").click();
      const late = t.pane.locator(".card-late");
      await late.waitFor();
      facts.alert = await late.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth) > 0);
      facts.filled = await late.locator(".btn-accent").count();
      facts.story = (await t.pane.locator(".card-story").count()) > 0;
      return { t, facts };
    },
  },
];

for (const size of [[1440, 900], [900, 600]]) {
  cases.push({
    id: "14-R1-9", name: "textos longos", size,
    expect: { wide: [], path: true, story: 1, move: true },
    async run(browser, url, size) {
      const t = await start(browser, url, { size });
      await t.page.evaluate(() => {
        const long = (c) => { if (["PI-6024", "PF-1234", "PI-5877"].includes(c.key)) c.titulo = "Preferências do comprador com filial, matriz e centro de custo " + "na mesma cotação ".repeat(8) + "Semespaço".repeat(12); return c; };
        for (const cmd of ["mepro_cards", "mepro_my_cards"]) window.__answer[cmd] = (v) => { v.cards.forEach(long); return v; };
        for (const cmd of ["mepro_tree", "mepro_ancestors"]) window.__answer[cmd] = (v) => v.map(long);
        window.__answer.mepro_card_page = (v) => { long(v.card); return v; };
      });
      await t.refresh();
      await t.button("Fechar o card").click();
      const wide = () => t.page.locator(".list-page, .card-list, .card-row, .card-pane, .card-pane .mr-bar, .mr-scroll, .mr-top, .card-tabs, .mr-main, .card-late").evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className));
      const facts = { wide: await wide() };
      await t.card("PF-1234").press("Enter");
      await t.pane.locator(".card-late").waitFor();
      facts.path = await t.pane.locator(".card-crumb").evaluateAll((all) => all.every((el) => el.getBoundingClientRect().height < 24));
      facts.wide.push(...await wide());
      facts.story = await t.pane.locator(".card-story").count();
      facts.move = await t.pane.getByRole("button", { name: "Mover para Code Review" }).isVisible();
      return { t, facts };
    },
  });
}

/** Segura uma resposta até a página já estar em outro estado. */
async function hold(t, cmd) {
  await t.page.evaluate((command) => {
    window.__answer[command] = (value) => new Promise((resolve) => {
      delete window.__answer[command];
      window.__release = () => resolve(value);
    });
  }, cmd);
  return async () => {
    await t.page.waitForFunction(() => !!window.__release);
    await t.page.evaluate(() => window.__release());
    await tick(180);
  };
}

async function deny(t, ...cmds) {
  await t.page.evaluate(([commands, why]) => {
    for (const command of commands) window.__before[command] = () => { throw why; };
  }, [cmds, REFUSED]);
}

for (const settings of [true, false]) cases.push({
  id: "14-R2-1", name: "edição de A termina depois de abrir B por " + (settings ? "Conexões" : "Atualizar"),
  expect: { open: true, draft: "Texto da B", ready: true, extra: 0 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    const release = await hold(t, "mepro_edit_card");
    await write(t);
    await t.button("Salvar").click();
    await t.page.waitForFunction(() => !!window.__release);
    if (settings) {
      await t.page.evaluate(() => {
        window.__before.mepro_disconnect = () => { window.__before.mepro_status = () => false; };
        window.__before.mepro_connect = () => { window.__before.mepro_status = () => true; };
      });
      await t.page.getByRole("button", { name: /^Configurações/ }).first().click();
      await t.page.getByText("Conexões", { exact: true }).first().click();
      await t.page.locator('[aria-controls="int-mepro-body"]').click();
      await t.page.locator("#int-mepro-body").getByText("Desconectar").click();
      await t.page.locator("#mepro-token").fill("conta-ficticia-b");
    }
    await t.page.evaluate((key) => {
      const b = (v) => { v.connection = 2; v.cards?.forEach((c) => { if (c.key === key) c.titulo = "Card da conta B"; }); return v; };
      Object.assign(window.__answer, { mepro_cards: b, mepro_my_cards: b, mepro_changes: b, mepro_card_page: (v) => { v.card.titulo = "Card da conta B"; return v; } });
    }, KEY);
    if (settings) {
      await t.page.locator("#int-mepro-body").getByText("Conectar", { exact: true }).click();
      await t.page.locator("#int-mepro-body").getByText("Desconectar").waitFor();
      await t.page.keyboard.press("Escape");
    } else await t.button("Atualizar").click();
    await t.card(KEY).filter({ hasText: "Card da conta B" }).click();
    await t.part("Comentários").click();
    const field = t.pane.locator(".card-say textarea");
    await field.fill("Texto da B");
    const before = await t.calls("mepro_my_cards");
    await release();
    const open = await t.pane.isVisible();
    if (!open) { await t.card(KEY).click(); await t.part("Comentários").click(); }
    const ready = await t.button("Atualizar").isVisible();
    return { t, facts: { open, draft: await field.inputValue(), ready, extra: await t.calls("mepro_my_cards") - before } };
  },
});

for (const status of [false, true]) cases.push({
  id: "14-R2-2", name: (status ? "status" : "comentário") + " recusado, conferência pendente e depois 503",
  expect: { pending: gone, transient: gone, comments: status ? 0 : 1, edits: 0, moves: status ? 1 : 0, recovered: "" },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await write(t);
    await deny(t, status ? "mepro_transition" : "mepro_comment");
    await t.page.evaluate((cmd) => {
      window.__before[cmd] = () => new Promise((_, reject) => {
        window.__release = () => reject("O ME.PRO respondeu 503");
      });
    }, status ? "mepro_cards" : "mepro_card_page");
    if (status) {
      await t.pane.locator("button.card-status").click();
      await t.page.locator(".menu-status").getByText("In Development", { exact: true }).click();
    } else await t.button("Publicar").click();
    await t.page.waitForFunction(() => !!window.__release);
    const pending = await left(t);
    const attempt = async (name) => {
      const button = t.button(name);
      if (await button.isVisible() && await button.isEnabled()) await button.click();
    };
    await attempt("Publicar");
    await t.page.evaluate(() => window.__release());
    await tick(120);
    const transient = await left(t);
    await attempt("Salvar");
    await t.page.evaluate(() => { window.__before = {}; });
    await t.button("Atualizar").click();
    await t.pane.locator(".card-say textarea").waitFor();
    return { t, facts: { pending, transient, comments: await t.attempts("mepro_comment"), edits: await t.attempts("mepro_edit_card"), moves: await t.attempts("mepro_transition"), recovered: await t.pane.locator(".card-say textarea").inputValue() } };
  },
});

for (const list of ["mepro_my_cards", "mepro_cards"]) cases.push({
  id: "14-R2-3", name: list + " recusada continuamente, apesar do detalhe bem-sucedido",
  expect: { editor: 0, commands: 0, reopened: 0 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await deny(t, list);
    await t.button("Atualizar").click();
    await t.pane.getByRole("button", { name: "Tentar de novo" }).click();
    await tick(180);
    const editor = await t.button("Editar o título").count();
    if (editor) {
      await t.button("Editar o título").click();
      await t.pane.getByLabel("Título do card").fill("Não gravar");
      await t.button("Salvar").click();
    }
    await t.button("Fechar o card").click();
    await t.card(KEY).click();
    await tick(180);
    return { t, facts: { editor, commands: await t.attempts("mepro_edit_card"), reopened: await t.button("Editar o título").count() } };
  },
});

cases.push({
  id: "14-R2-3", name: "o sucesso de outro card não libera o status na linha recusada",
  expect: { other: true, refused: 0 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await deny(t, "mepro_card_page");
    await t.button("Atualizar").click();
    await t.pane.getByText("Sem acesso aos cards.").waitFor();
    await t.page.evaluate(() => { window.__before = {}; });
    await t.button("Fechar o card").click();
    await t.card("PF-8811").click();
    await t.button("Editar o título").waitFor();
    await t.button("Fechar o card").click();
    const menu = (key) => t.page.locator('.card-row:has([data-card="' + key + '"]) button.card-status');
    return { t, facts: { other: await menu("PF-8811").isVisible(), refused: await menu(KEY).count() } };
  },
});

for (const source of ["mepro_card_page", "mepro_card_history", "mepro_card_news"]) cases.push({
  id: "14-R2-4", name: "Resumo sem notícia anterior à recusa de " + source,
  expect: { comments: 0, pages: 0, news: 0 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    const direct = source === "mepro_card_news";
    const release = direct ? null : await hold(t, "mepro_card_news");
    // Só recusa depois de ter começado uma leitura de notícias.
    await t.page.evaluate(([cmd, why]) => {
      window.__before[cmd] = async () => {
        if (cmd !== "mepro_card_news") while (!window.__release) await new Promise((ok) => setTimeout(ok, 10));
        throw why;
      };
    }, [source, REFUSED]);
    await t.button("Atualizar").click();
    if (source === "mepro_card_history") await t.part("Histórico").click();
    if (!direct) await t.pane.getByText("Sem acesso aos cards.").waitFor();
    else await t.page.waitForFunction(() => window.__attempts.mepro_card_news > 1);
    const pages = await t.calls("mepro_card_page"), news = await t.attempts("mepro_card_news");
    await t.button("Abrir tarefa").click();
    if (release) await release();
    const back = t.page.locator(".stage-return");
    if (!(await back.isVisible())) await t.page.getByRole("button", { name: /^Resumo/ }).or(t.page.getByRole("tab", { name: /^Resumo/ })).first().click();
    await back.waitFor();
    return { t, facts: { comments: await back.locator(".stage-said").count(), pages: await t.calls("mepro_card_page") - pages, news: await t.attempts("mepro_card_news") - news } };
  },
});

for (const edit of [false, true]) cases.push({
  id: "14-R2-5", name: "fechar e voltar com " + (edit ? "título" : "comentário") + " em andamento",
  expect: { pending: true, sent: 1, draft: "Texto B", enabled: true },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    const command = edit ? "mepro_edit_card" : "mepro_comment";
    const release = await hold(t, command);
    await write(t);
    const button = t.button(edit ? "Salvar" : "Publicar");
    await button.click();
    await t.page.waitForFunction(() => !!window.__release);
    await t.button("Fechar o card").click();
    await t.card(KEY).click();
    if (!edit) await t.part("Comentários").click();
    const field = edit ? t.pane.getByLabel("Título do card") : t.pane.locator(".card-say textarea");
    const pending = !(await button.isVisible() && await button.isEnabled());
    await field.fill("Texto B");
    await release();
    const draft = await field.isVisible() ? await field.inputValue() : null;
    return { t, facts: { pending, sent: await t.attempts(command), draft, enabled: await button.isVisible() && await button.isEnabled() } };
  },
});

cases.push({
  id: "14-R2-5", name: "o mesmo comentário só pode ser publicado de novo por nova ação após a resposta",
  expect: { pending: 1, total: 2 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    const release = await hold(t, "mepro_comment");
    await t.part("Comentários").click();
    const field = t.pane.locator(".card-say textarea"), publish = t.button("Publicar");
    await field.fill("Mesmo texto");
    await publish.click();
    await t.page.waitForFunction(() => !!window.__release);
    await t.button("Fechar o card").click();
    await t.card(KEY).click();
    await t.part("Comentários").click();
    if (await publish.isVisible() && await publish.isEnabled()) await publish.click();
    const pending = await t.attempts("mepro_comment");
    await release();
    await field.fill("Mesmo texto");
    await publish.click();
    return { t, facts: { pending, total: await t.attempts("mepro_comment") } };
  },
});

for (const change of ["recusa", "zero", "autor", "ausente"]) cases.push({
  id: change === "recusa" ? "14-R2-4" : "14-R2-6", name: "só a notícia muda antes de citar (" + change + ")",
  expect: { cited: 0, warned: 1, pages: 0, news: 1 },
  async run(browser, url, size) {
    const t = await start(browser, url, { size, clock: true });
    await t.cycle();
    await t.cycle();
    const pages = await t.calls("mepro_card_page"), news = await t.attempts("mepro_card_news");
    if (change === "recusa") await deny(t, "mepro_card_news");
    await t.page.evaluate(([key, how]) => {
      window.__answer.mepro_card_news = (list) => list.flatMap((n) => {
        if (n.key !== key) return [n];
        if (how === "ausente") return [];
        if (how === "autor") return [{ ...n, author: "Bruna Reis" }];
        return [{ ...n, author: "", body: "", at: "", comments: { n: 0, more: false } }];
      });
      window.__changes = [{ key, fields: false }];
    }, [KEY, change]);
    await t.cycle();
    const said = await t.said();
    await t.button("Analisar com Claude").click();
    await tick(200);
    return { t, facts: { cited: await t.page.getByText(KEY + " · comentário de Paula Nunes").count(), warned: await t.said() - said, pages: await t.calls("mepro_card_page") - pages, news: await t.attempts("mepro_card_news") - news } };
  },
});

cases.push({
  id: "14-R2-2", name: "com acesso, o avanço do filho ainda confere as tarefas do pai",
  expect: { child: "Code Review", checked: true },
  async run(browser, url, size) {
    const t = await start(browser, url, { size, flow: true });
    await t.page.waitForFunction(() => window.__moved);
    return { t, facts: await t.page.evaluate(() => ({ child: window.__moved, checked: !!window.__parentRead })) };
  },
});

// O comentário chegou ao simulador, mas a resposta se perdeu. O título falha antes de gravar.
async function loseReply(t, edit) {
  await t.page.evaluate((edit) => {
    const command = edit ? "mepro_edit_card" : "mepro_comment";
    window.__before[command] = async (_, run) => {
      delete window.__before[command];
      if (!edit) await run();
      return new Promise((_, fail) => { window.__lose = () => fail("Resposta não recebida"); });
    };
  }, edit);
  await t.button(edit ? "Salvar" : "Publicar").click();
  await t.page.waitForFunction(() => !!window.__lose);
}

for (const edit of [false, true]) for (const away of [false, true]) cases.push({
  id: "14-R3-1", name: (edit ? "título" : "comentário") + (away ? " com texto novo e falha fora da página" : " com falha após reabrir"),
  expect: { locked: true, kept: true, warned: true, previous: away, other: 0, sent: 1, again: 2, cleared: true },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await write(t);
    await loseReply(t, edit);
    const command = edit ? "mepro_edit_card" : "mepro_comment";
    const form = t.pane.locator(edit ? ".card-edit" : ".card-say");
    const field = form.locator(edit ? "input" : "textarea");
    const text = away ? "Texto B" : await field.inputValue();
    const submit = form.locator('button[type="submit"]');
    const pending = await submit.isDisabled();
    const lose = () => t.page.evaluate(() => window.__lose());
    const open = async () => { await t.card(KEY).click(); await t.part("Comentários").click(); };
    if (away) {
      await field.fill(text);
      await t.page.locator(".nav-mrs").click();
      await t.pane.waitFor({ state: "detached" });
      await lose();
      await t.page.locator(".nav-cards").click();
    } else {
      await t.button("Fechar o card").click();
      await open();
    }
    const locked = pending && (away || await submit.isDisabled());
    if (!away) await lose();
    const button = t.button(edit ? "Salvar" : "Publicar");
    await button.waitFor();
    const warning = (await form.locator('[role="alert"]').allTextContents()).join(" ");
    const warned = warning.includes("Resposta não recebida") && (edit || warning.includes("Confira no ME.PRO"));
    const kept = await field.inputValue() === text;
    const sent = await t.attempts(command);
    await t.button("Fechar o card").click();
    await t.card("PF-8811").click();
    await t.part("Comentários").click();
    const other = await t.pane.getByText(/Resposta não recebida/).count();
    await t.button("Fechar o card").click();
    await open();
    await button.click();
    await t.page.waitForFunction((cmd) => window.__attempts[cmd] === 2, command);
    const cleared = !(await t.pane.getByText(/Resposta não recebida/).count());
    return { t, facts: { locked, kept, warned, previous: warning.includes("anterior"), other, sent, again: await t.attempts(command), cleared } };
  },
});

for (const account of [false, true]) cases.push({
  id: "14-R3-1", name: "falha antiga durante outra publicação após " + (account ? "troca de conta" : "recusa e recuperação"),
  expect: { old: 0, locked: true, draft: "Texto B", sent: 2, empty: true },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await write(t);
    await loseReply(t, false);
    if (account) {
      await t.page.evaluate(() => {
        const b = (v) => { v.connection = 2; return v; };
        Object.assign(window.__answer, { mepro_cards: b, mepro_my_cards: b, mepro_changes: b });
      });
      await t.button("Atualizar").click();
      await t.pane.waitFor({ state: "detached" });
      await t.card(KEY).click();
      await t.part("Comentários").click();
    } else {
      await deny(t, "mepro_card_page");
      await t.button("Atualizar").click();
      await t.pane.getByText("Sem acesso aos cards.").waitFor();
      await t.page.evaluate(() => { window.__before = {}; });
      await t.button("Atualizar").click();
    }
    const field = t.pane.locator(".card-say textarea");
    await field.fill("Texto B");
    const release = await hold(t, "mepro_comment");
    await t.button("Publicar").click();
    await t.page.waitForFunction(() => !!window.__release);
    await t.page.evaluate(() => window.__lose());
    await tick(120);
    const old = await t.pane.getByText(/Resposta não recebida/).count();
    const locked = await t.pane.locator(".card-say button").isDisabled();
    const draft = await field.inputValue();
    await release();
    return { t, facts: { old, locked, draft, sent: await t.attempts("mepro_comment"), empty: await field.inputValue() === "" } };
  },
});

cases.push({
  id: "14-R3-1", name: "avisos independentes na mesma chave somem com a recusa",
  expect: { title: 1, comment: 1, after: 0, empty: true },
  async run(browser, url, size) {
    const t = await start(browser, url, { size });
    await write(t);
    await t.page.evaluate(() => {
      window.__before.mepro_edit_card = () => { throw "Erro no título"; };
      window.__before.mepro_comment = () => { throw "Erro no comentário"; };
    });
    await t.button("Salvar").click();
    await t.button("Publicar").click();
    await t.pane.locator(".card-say [role=alert]").waitFor();
    await t.button("Fechar o card").click();
    await t.card(KEY).click();
    await t.part("Comentários").click();
    const title = await t.pane.locator(".card-edit [role=alert]").filter({ hasText: "Erro no título" }).count();
    const comment = await t.pane.locator(".card-say [role=alert]").filter({ hasText: "Erro no comentário" }).count();
    await deny(t, "mepro_card_page");
    await t.button("Atualizar").click();
    await t.pane.getByText("Sem acesso aos cards.").waitFor();
    await t.page.evaluate(() => { window.__before = {}; });
    await t.button("Atualizar").click();
    const empty = await t.pane.locator(".card-say textarea").inputValue() === "";
    await t.button("Editar o título").click();
    return { t, facts: { title, comment, after: await t.pane.getByText(/Erro no/).count(), empty } };
  },
});

/** Roda cada caso e devolve o que mediu. */
export async function measure(browser, url, sizes = [[1440, 900]]) {
  const out = [];
  for (const c of cases) {
    for (const size of sizes.length === 1 && sizes[0][0] === 900 ? sizes : c.size ? [c.size] : sizes) {
      const errors = [];
      let facts;
      const open = browser.contexts().length;
      watch = errors;
      try {
        const done = await c.run(browser, url, size);
        facts = done.facts;
      } catch (error) {
        facts = { failed: String(error).split("\n").slice(0, 4).join(" ") };
      }
      for (const context of browser.contexts().slice(open)) await context.close();
      let ok = true;
      try { assert.deepEqual(facts, c.expect); assert.deepEqual(errors, []); } catch { ok = false; }
      out.push({ id: c.id, name: c.name, size: size.join("x"), ok, facts, expect: c.expect, errors });
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const require = createRequire(import.meta.url);
  let chromium;
  try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require("playwright-core")); }
  const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
  assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
  url.search = "?demo&cards";
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const r of await measure(browser, url.href, process.argv.includes("--narrow") ? [[900, 600]] : undefined)) {
      if (!r.ok) process.exitCode = 1;
      console.log(`${r.ok ? "ok  " : "FORA"} ${r.id} · ${r.name} · ${r.size}\n     ${JSON.stringify(r.facts)}${r.errors.length ? ` erros ${r.errors.join("; ")}` : ""}${r.ok ? "" : `\n     esperado ${JSON.stringify(r.expect)}`}`);
    }
  } finally {
    await browser.close();
  }
}
