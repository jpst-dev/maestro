// Prévia local com dados fictícios. Requer Playwright e Chromium, como screenshots.mjs.
// npm run dev:me   e, em outro terminal,   node scripts/review-preview.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadChromium() {
  try {
    return require("playwright").chromium;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return require("playwright-core").chromium;
  }
}

const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const browser = await loadChromium().launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const row = iid => page.locator(".incoming-row").filter({ hasText: "!" + iid });
  const cancellations = () => page.evaluate(() => window.__calls.cancel_review_run ?? 0);

  async function open(mode = "") {
    url.search = "?retomar&comentarios&sibling&diff=" + mode;
    await page.goto(url.href);
    await button("Quadro").click();
    await button("Consultar pedidos").click();
    const dialog = page.getByRole("dialog", { name: "Projetos para revisar" });
    await dialog.getByLabel(/meweb/).check();
    await dialog.getByLabel(/service-sheet-api/).check();
    await dialog.getByText("Consultar pedidos").press("Enter");
    await row(4822).waitFor();
    await row(4821).press("Enter");
  }
  async function analyze() {
    await page.getByLabel("Arquivo do diff").waitFor();
    await button("Analisar").press("Enter");
    await button("Simular análise").press("Enter");
    await button("Cancelar").waitFor();
  }

  for (const mode of ["removed", "ended", "denied", "revoked"]) {
    await open(mode);
    if (mode === "ended" || mode === "revoked") await analyze();
    const denied = mode === "denied" || mode === "revoked";
    await page.locator(".incoming-list").getByText(denied ? /confirmar o acesso/ : /saiu da sua fila/).waitFor();
    assert.equal(await row(4821).count(), 0);
    assert.equal(await row(4822).count(), denied ? 0 : 1);
    assert.equal(await row(4825).count(), 1);
    await page.keyboard.press("Control+Shift+e");
    const decisions = page.locator(".decision-main");
    assert.equal(await decisions.filter({ hasText: "!4822" }).count(), denied ? 0 : 1);
    assert.equal(await decisions.filter({ hasText: "!4825" }).count(), 1);
    if (mode === "ended") {
      // Mesmo pedido reatribuído na mesma versão, sem nova execução automática.
      await button("Consultar pedidos").click();
      await row(4821).press("Enter");
      await page.getByLabel("Arquivo do diff").waitFor();
      await button("Achados").click();
      await page.getByText(/Pedido saiu da fila/).waitFor();
      assert.equal(await page.locator(".review-findings article").count(), 0);
      assert.equal(await page.evaluate(() => window.__calls.analyze_review), 1);
    }
  }

  await open();
  await analyze();
  assert(await button("Cancelar").evaluate(el => document.activeElement === el));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByText(/Análise interrompida/).waitFor();
  assert.equal(await cancellations(), 1);
  assert.equal(await page.locator(".review-findings").count(), 0);

  await page.locator(".review-main:focus").waitFor();
  await page.keyboard.press("Escape");
  await row(4821).and(page.locator(":focus")).waitFor();

  for (const [key, target] of [
    ["b", row(4821)],
    ["1", page.locator(".session-area")],
    ["u", page.getByLabel("Revisão !4822", { exact: true })],
  ]) {
    await open();
    await analyze();
    await page.keyboard.press("Control+Shift+" + key);
    await target.waitFor();
    assert.equal(await cancellations(), 1);
  }

  await open("unsupported");
  const alert = page.locator(".review-session [role=alert]");
  await alert.getByText(/2\.1\.999.*2\.1\.353/).waitFor();
  assert.equal(await button("Analisar").isEnabled(), false);
  await open("newer");
  await alert.getByText(/mais recente/).waitFor();
  assert.equal(await button("Analisar").isEnabled(), false);
  await open("recovered");
  await page.getByText(/recuperou os registros compatíveis/).waitFor();
  assert(await button("Analisar").isEnabled());

  // Fechar a sessão atrás da revisão troca a seleção interna, sem sair da revisão.
  await analyze();
  const original = page.locator(".session-row[data-detail]").filter({ hasText: "Preferências do comprador" });
  await original.click({ button: "right" });
  await page.getByText("Fechar a sessão", { exact: true }).click();
  await original.waitFor({ state: "detached" });
  await page.locator(".review-findings").waitFor();
  assert.equal(await cancellations(), 0);

  // Uma decisão urgente, por outro lado, leva à sessão quando a pessoa a escolhe.
  await page.evaluate(() => window.preview.permission("r1", "bash"));
  await page.keyboard.press("Control+Shift+e");
  await button("Alterações 2").click();
  await analyze();
  await page.locator(".decision-main").filter({ hasText: "Abrir pedido" }).click();
  await page.locator(".session-area").waitFor();
  assert.equal(await cancellations(), 1);
  assert.equal(await page.evaluate(() => window.__calls.permission_respond ?? 0), 0);
  assert.deepEqual(errors, []);
  console.log("Revisão privada em 900 × 600 aprovada.");
} finally {
  await browser.close();
}
