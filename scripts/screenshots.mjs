// Prints do README a partir da prévia no navegador (dev/mock.ts, modo ?vitrine,
// com dados de exemplo neutros). Uso:
//   npm run dev                      # em outro terminal
//   node scripts/screenshots.mjs     # grava em docs/screenshots/
// Usa o Playwright instalado na máquina (npm i -g playwright, ou npx playwright).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = process.env.PREVIEW_URL ?? "http://localhost:1420/dev/preview.html";
const OUT = process.env.OUT_DIR ?? "docs/screenshots";
const SCALE = Number(process.env.SCALE ?? 2);
const only = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });

// Sem WebGL: no Chromium sem tela o xterm desenha as letras em dobro com a GPU emulada.
const browser = await chromium.launch({ args: ["--disable-webgl", "--disable-webgl2"] });

async function open(query = "vitrine") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SCALE, colorScheme: "dark" });
  page.on("pageerror", (e) => console.warn("erro na página:", e.message));
  await page.goto(`${BASE}?${query}`);
  await page.waitForTimeout(1500);
  return page;
}

/** Estados, uso e conversa de exemplo nas sessões da vitrine. */
async function populate(page) {
  await page.evaluate(async () => {
    const P = window.preview;
    const now = Math.floor(Date.now() / 1000);
    const limits = { fiveHour: { usedPercentage: 42, resetsAt: now + 2 * 3600 + 900 }, sevenDay: { usedPercentage: 63, resetsAt: now + 3 * 86400 } };
    const use = (id, model, effort, ctx, extra = {}) =>
      P.usage(id, { model, effort, contextPercent: ctx, contextTokens: ctx * 2000, contextSize: 200000, ...limits, ...extra });
    for (const id of ["v5"]) await P.activity(id, "working", null);
    await P.activity("v5", "finished", "Trocar cores fixas por tokens do tema");
    await P.activity("v2", "working", "Juntar endereço, frete e pagamento numa tela");
    await P.activity("v7", "working", "Subir o React Native e corrigir as quebras");
    await use("v2", "Sonnet 5.5", "high", 31, { costUsd: 0.92, durationMs: 21 * 60000, apiDurationMs: 9 * 60000 });
    await use("v7", "Fable 5.2", "high", 18);
    await use("v1", "Opus 5.5", "medium", 43, { costUsd: 1.84, durationMs: 52 * 60000, apiDurationMs: 38 * 60000, linesAdded: 128, linesRemoved: 37 });
    await P.chat("v1", true);
    // Terminal da sessão do checkout, como o Claude Code desenha.
    const dim = (t) => `\x1b[2m${t}\x1b[0m`;
    const dot = (c, t) => `\x1b[38;5;${c}m⏺\x1b[0m ${t}`;
    const lines = [
      "\x1b[2J\x1b[H",
      `\x1b[38;5;174m✻\x1b[0m \x1b[1mClaude Code\x1b[0m ${dim("v2.1 · Sonnet 5.5 · C:\\wt\\LOJA-138\\loja-web")}`,
      "",
      `\x1b[48;5;236m > Junta endereço, frete e pagamento numa tela só, mantendo a validação de cada etapa. \x1b[0m`,
      "",
      dot(255, "Vou olhar como o checkout está dividido hoje."),
      "",
      dot(114, "\x1b[1mRead\x1b[0m(src/checkout/CheckoutSteps.tsx)"),
      `  ${dim("⎿  Read 184 lines")}`,
      dot(114, "\x1b[1mSearch\x1b[0m(pattern: \"useCheckoutStep\", path: \"src\")"),
      `  ${dim("⎿  Found 6 files")}`,
      "",
      dot(255, "São três rotas com estado próprio. Vou juntar num formulário com seções"),
      "  e manter os validadores de cada etapa.",
      "",
      dot(114, "\x1b[1mUpdate\x1b[0m(src/checkout/CheckoutPage.tsx)"),
      `  ${dim("⎿  Updated src/checkout/CheckoutPage.tsx with 42 additions and 8 removals")}`,
      `     ${dim("31")}   \x1b[48;2;24;58;38m+  <Section title="Entrega"><AddressForm form={form} /></Section>\x1b[0m`,
      `     ${dim("32")}   \x1b[48;2;24;58;38m+  <Section title="Frete"><ShippingOptions cep={form.cep} /></Section>\x1b[0m`,
      `     ${dim("33")}   \x1b[48;2;24;58;38m+  <Section title="Pagamento"><PaymentForm total={total} /></Section>\x1b[0m`,
      `     ${dim("34")}   \x1b[48;2;74;30;36m-  <Route path="/checkout/entrega" element={<StepAddress />} />\x1b[0m`,
      "",
      dot(114, "\x1b[1mBash\x1b[0m(npm test -- checkout)"),
      `  ${dim("⎿  Test Files  4 passed (4)")}`,
      `     ${dim("     Tests  37 passed (37)")}`,
      "",
      `\x1b[38;5;174m✶\x1b[0m \x1b[38;5;174mJuntando as etapas do checkout…\x1b[0m ${dim("(esc to interrupt · 2m 14s · ↓ 3.1k tokens)")}`,
      "",
      dim("────────────────────────────────────────────────────────────────────────────────"),
      "> ",
      dim("────────────────────────────────────────────────────────────────────────────────"),
      `  ${dim("⏵⏵ accept edits on (shift+tab to cycle)")}`,
    ];
    await P.output("v2", lines.join("\r\n"));
  });
  await page.waitForTimeout(600);
}

/** Esconde o bloco do chat que fica cortado no alto da tela (o chat abre rolado até o fim). */
async function alignChat(page) {
  await page.evaluate(() => {
    const s = document.querySelector(".chat-scroll");
    if (!s) return;
    const edge = s.getBoundingClientRect().top + (parseFloat(getComputedStyle(s).paddingTop) || 0) / 2;
    for (const k of s.querySelectorAll("*")) {
      const r = k.getBoundingClientRect();
      if (r.top < edge && r.bottom > s.getBoundingClientRect().top && r.height < 60) k.style.visibility = "hidden";
    }
  });
  await page.waitForTimeout(200);
}

/** Recorte de um pedaço da tela, com folga em volta (px da página). */
async function around(locator, pad = 24, extra = {}) {
  const b = await locator.boundingBox();
  const x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
  return { x, y, width: (extra.width ?? b.width) + pad * 2, height: (extra.height ?? b.height) + pad * 2 };
}

const shots = {
  // Chat com pedido de aprovação, resumo da sessão e faixa de uso.
  async "01-chat"() {
    const page = await open();
    await populate(page);
    await page.getByRole("button", { name: "Chat" }).first().click();
    await page.mouse.move(700, 450);
    await page.waitForTimeout(600);
    await alignChat(page);
    return page;
  },
  // Terminal de verdade rodando o Claude Code.
  async "02-terminal"() {
    const page = await open();
    await populate(page);
    await page.getByText("Checkout em uma página").first().click();
    await page.waitForTimeout(800);
    await page.evaluate(() => window.preview.output("v2", ""));
    await page.mouse.move(700, 450);
    await page.waitForTimeout(400);
    return page;
  },
  // Quadro: sessões por raia, juntando o estado do Claude com o do PR.
  async "03-quadro"() {
    const page = await open();
    await populate(page);
    await page.evaluate(() => window.preview.permission("v1", "bash"));
    await page.keyboard.press("Control+Shift+L"); // barra lateral em trilho
    await page.getByRole("button", { name: /Quadro/ }).first().click();
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Recolher a raia Parada" }).click();
    await page.waitForTimeout(400);
    await page.mouse.move(1430, 890);
    await page.waitForTimeout(300);
    return page;
  },
  // Nova tarefa a partir de uma issue, com pedido, modo, modelo e esforço.
  async "04-nova-tarefa"() {
    const page = await open();
    await populate(page);
    await page.getByRole("button", { name: "Chat" }).first().click();
    await page.keyboard.press("Control+Shift+T");
    await page.waitForTimeout(600);
    await page.locator("#task-from").fill("https://github.com/exemplo/loja-web/issues/151");
    await page.waitForTimeout(800);
    await page.locator("#task-title").fill("Exportar faturas em CSV");
    await page.locator("#task-request").fill("Adiciona o botão Exportar na lista de faturas, respeitando os filtros da tela. Roda os testes antes de commitar.");
    await page.waitForTimeout(400);
    return page;
  },
  // Coluna de código: alterações da branch e diferença no editor.
  async "05-codigo"() {
    const page = await open();
    await populate(page);
    await page.getByRole("button", { name: "Chat" }).first().click();
    await page.getByRole("tab", { name: "Arquivos" }).click();
    await page.waitForTimeout(400);
    await page.getByText(/^Alterações/).first().click();
    await page.waitForTimeout(400);
    await page.locator(".code-result").first().click();
    await page.waitForTimeout(1500);
    await page.mouse.move(700, 450);
    return page;
  },
  // Recortes para o site: lateral com a cor de cada projeto.
  async "07-lateral"() {
    const page = await open();
    await populate(page);
    await page.getByRole("button", { name: "Chat" }).first().click();
    await page.mouse.move(1430, 890);
    await page.waitForTimeout(400);
    const box = await around(page.locator(".project-list"), 0);
    const last = await page.locator(".project-list").evaluate((l) => Math.max(...[...l.querySelectorAll("*")].map((k) => k.getBoundingClientRect().bottom)));
    return { page, clip: { ...box, height: last - box.y + 16 } };
  },
  // Cartão de aprovação no chat.
  async "08-aprovacao"() {
    const page = await open();
    await populate(page);
    await page.getByRole("button", { name: "Chat" }).first().click();
    await page.mouse.move(1430, 890);
    await page.waitForTimeout(600);
    return { page, clip: await around(page.locator(".chat-card").last(), 14) };
  },
  // Quadro: as duas primeiras raias, com a aprovação no cartão.
  async "09-quadro-raias"() {
    const page = await (shots["03-quadro"])();
    const cols = page.locator(".board-column");
    const a = await cols.nth(1).boundingBox();
    const b = await cols.nth(2).boundingBox();
    const cards = await cols.nth(2).evaluate((c) => Math.max(...[...c.children].map((k) => k.getBoundingClientRect().bottom)));
    return { page, clip: { x: a.x, y: a.y, width: b.x + b.width - a.x, height: cards - a.y + 16 } };
  },
  // Nova tarefa: só o diálogo.
  async "10-nova-tarefa-dialogo"() {
    const page = await (shots["04-nova-tarefa"])();
    return { page, clip: await around(page.locator("dialog[open], .dialog").first(), 0) };
  },
  // Configuração inicial, para quem acabou de instalar.
  async "06-primeiro-uso"() {
    const page = await open("vitrine&primeiro-uso");
    return page;
  },
};

for (const [name, run] of Object.entries(shots)) {
  if (only.length && !only.includes(name)) continue;
  const got = await run();
  const page = got.page ?? got;
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: got.clip });
  console.log(`${OUT}/${name}.png`);
  await page.close();
}
await browser.close();
