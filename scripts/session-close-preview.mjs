// Local preview only. Run once per edition with a Vite dev server.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = (() => {
  try { return require("playwright"); } catch { return require("playwright-core"); }
})();
const url = new URL(process.env.PREVIEW_URL ?? "http://127.0.0.1:1420/dev/preview.html");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/dev/preview.html");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  for (const mode of ["cancel", "expired", "replaced", "approval", "stop-fails", "remove"]) {
    url.search = "?retomar&close-test&" + mode;
    await page.goto(url.href);
    await page.waitForFunction(() => ["r6", "r7"].every(id => window.__spawns?.some(x => x.id === id)));
    const close = () => page.evaluate(() => window.preview.tool("r6", "close_task", { session_id: "r7" }));
    await close();
    const dialog = page.getByRole("dialog").filter({ hasText: "Pedido da aba" });
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => window.__mcpReplies?.length ?? 0), 0);
    await close();
    await page.waitForFunction(() => window.__mcpReplies?.length === 1);
    assert.equal(await page.evaluate(() => window.__mcpReplies[0].ok), false);
    if (mode === "cancel") await page.keyboard.press("Escape");
    else {
      if (mode === "expired") await page.evaluate(() => { window.__expiredCall = true; });
      await page.evaluate(async mode => {
        const { getTerminal } = await import("/src/lib/terminals.ts");
        const target = getTerminal("r7");
        if (!target.spawned) throw Error("expected a live terminal");
        if (mode === "replaced") target.launch = crypto.randomUUID();
        const api = window.__TAURI_INTERNALS__;
        const invoke = api.invoke.bind(api);
        window.closeSteps = [];
        api.invoke = async (cmd, args, ...rest) => {
          if (["worktree_reserve", "worktree_archive", "pty_kill", "worktree_wait", "worktree_remove", "worktree_release"].includes(cmd))
            window.closeSteps.push(cmd);
          if (cmd === "worktree_safety" && window.closeSteps.includes("pty_kill")) window.closeSteps.push("safety");
          const result = await invoke(cmd, args, ...rest);
          if (mode === "approval" && cmd.startsWith("plugin:dialog|") && String(args?.message).includes("docker compose down")) {
            target.launch = crypto.randomUUID();
            window.closeSteps.push("replaced");
          }
          return result;
        };
      }, mode);
      const action = dialog.getByRole("button", { name: "Remover mesmo assim" });
      await action.focus();
      await page.keyboard.press("Enter");
    }
    await page.waitForFunction(() => window.__mcpReplies?.length === 2);
    const calls = await page.evaluate(() => window.__calls);
    assert.equal(await page.evaluate(() => window.__mcpReplies[1].ok), ["cancel", "remove"].includes(mode));
    const expected = {
      approval: ["worktree_reserve", "replaced", "worktree_release"],
      "stop-fails": ["worktree_reserve", "worktree_archive", "pty_kill", "worktree_release"],
      remove: ["worktree_reserve", "worktree_archive", "pty_kill", "worktree_wait", "safety", "worktree_remove"],
    };
    assert.deepEqual(await page.evaluate(() => window.closeSteps ?? []), expected[mode] ?? []);
    assert.equal(calls.worktree_remove ?? 0, mode === "remove" ? 1 : 0);
    assert.equal(calls.pty_kill ?? 0, ["remove", "stop-fails"].includes(mode) ? 1 : 0);
    if (process.argv.includes("--personal")) assert.deepEqual(Object.keys(calls).filter(k => k.startsWith("mepro_")), []);
    console.log(mode, "OK");
  }
  await page.addInitScript(() => localStorage.setItem("collapsedProjects", JSON.stringify(["open:parked", "open:projects"])));
  // An archive can fail after killing the PTY. A second click needs fresh proof.
  for (const mode of ["retry", "script-error", "skip-failed", "manual-error", "manual-change", "manual-risks", "timeout", "missing", "unknown"]) {
    url.search = "?vitrine&" + mode;
    await page.goto(url.href);
    await page.waitForFunction(() => window.__spawns?.some(x => x.id === "v6"));
    await page.evaluate(mode => {
      const api = window.__TAURI_INTERNALS__;
      const invoke = api.invoke.bind(api);
      window.reservations = [];
      api.invoke = async (cmd, args, ...rest) => {
        if (cmd === "pty_kill" && args.id === "v6")
          window.keptOnStop = args.keepWorktree;
        if (cmd === "orca_config_read" && !["missing","unknown"].includes(mode))
          return {found:true, archive: window.changedScript ? "echo changed" : "echo sample", sharedDirectories:[]};
        if (cmd === "worktree_reserve") {
          window.reservations.push(args.terminals);
          if (mode === "timeout" && window.reservations.length > 1) throw "O scripts.archive ainda está em execução.";
          if (["missing", "unknown"].includes(mode)) throw mode === "missing" ? "Sem registro nesta execução." : "Processos sem prova de saída.";
        }
        if (mode === "manual-risks" && cmd === "worktree_safety" && window.__calls.worktree_archive) {
          const safety = await invoke(cmd, args, ...rest);
          return { ...safety, changeCount: 1, changes: [{status: "??", path: "fixture-backup.txt"}] };
        }
        if (["timeout", "script-error", "skip-failed", "manual-error", "manual-change", "manual-risks"].includes(mode) && cmd === "worktree_archive") {
          await invoke(cmd, args, ...rest);
          if (mode === "timeout") throw "ARCHIVE_TIMEOUT:A espera pelo scripts.archive acabou.";
          if (window.__calls.worktree_archive === 1) throw "scripts.archive terminou com código 1.";
          return;
        }
        if (cmd === "worktree_remove" && window.reservations.length === 1)
          return new Promise((_, reject) => { window.failRemove = () => reject("Falha simulada"); });
        if (cmd === "plugin:store|set" && args.key === "archived") window.savedArchive = args.value;
        return invoke(cmd, args, ...rest);
      };
    }, mode);
    const expand = page.getByRole("button", {name:"Mostrar a barra lateral"});
    if (await expand.isVisible()) await expand.click();
    const row = page.locator('.session-row[title*="DS-31"]').first();
    await row.click({button: "right"});
    if (mode.startsWith("manual-")) {
      await page.getByText("Fechar a sessão", {exact:true}).first().click();
      const dialog = page.getByRole("dialog").filter({hasText:"Remover também a pasta"});
      await dialog.getByRole("button", {name:/Fechar e remover|Remover mesmo assim/}).click();
      await dialog.getByRole("alert").waitFor();
      assert.equal(await dialog.getByRole("button", {name:"Remover sem o script"}).count(), 1);
      if (mode === "manual-risks") {
        const skip = dialog.getByRole("button", {name:"Remover sem o script"});
        await skip.click();
        await dialog.getByRole("alert").filter({hasText:"A worktree mudou"}).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.worktree_remove ?? 0), 0);
        await dialog.locator(".removal-risks").getByText(/fixture-backup.txt/).waitFor({state:"attached"});
        await skip.click();
        await dialog.waitFor({state:"detached"});
        assert.equal(await page.evaluate(() => window.__calls.worktree_archive), 1);
        assert.equal(await page.evaluate(() => window.__calls.worktree_remove), 1);
        console.log(mode, "OK");
        continue;
      }
      if (mode === "manual-change") await page.evaluate(() => { window.changedScript = true; });
      await dialog.getByRole("button", {name:"Rodar de novo"}).click();
      if (mode === "manual-change") {
        await page.waitForFunction(() => window.__calls.worktree_archive === 2 || document.querySelector("dialog [role=alert]")?.textContent.includes("mudou"));
        assert.equal(await page.evaluate(() => window.__calls.worktree_archive), 1, "changed script must invalidate retry");
        assert.equal(await page.evaluate(() => window.__calls.worktree_remove ?? 0), 0);
        await page.keyboard.press("Escape");
      } else {
        await dialog.waitFor({state:"detached"});
        assert.equal(await page.evaluate(() => window.__calls.worktree_archive), 2);
        assert.equal(await page.evaluate(() => window.__calls.worktree_remove), 1);
      }
      console.log(mode, "OK");
      continue;
    }
    await page.getByText(/Arquivar e limpar/).first().click();
    const dialog = page.locator("dialog.archive-dialog");
    const clean = dialog.getByRole("button", {name: "Arquivar e limpar"});
    await clean.click();
    if (["script-error", "skip-failed"].includes(mode)) {
      await dialog.getByRole("alert").waitFor();
      if (await clean.count()) {
        await clean.click();
        await page.waitForFunction(() => window.__calls.worktree_remove || window.__calls.worktree_archive === 2);
      }
      assert.equal(await clean.count(), 0, "ordinary archive action must not bypass a failed script");
      assert.equal(await page.evaluate(() => window.__calls.worktree_remove ?? 0), 0);
      const name = mode === "script-error" ? "Rodar de novo" : "Remover sem o script";
      await dialog.getByRole("button", { name, exact: true }).click();
    } else if (mode === "retry") {
      await page.waitForFunction(() => !!window.failRemove);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.failRemove());
      await dialog.getByRole("alert").waitFor();
      await clean.click();
    } else {
      await dialog.getByRole("alert").waitFor();
      if (mode === "timeout") {
        await dialog.getByText(/A limpeza aguarda/).waitFor();
        assert.equal(await dialog.getByRole("button", {name: "Rodar de novo"}).count(), 0);
        await dialog.getByRole("button", {name: "Remover sem o script", exact:true}).click();
        await dialog.getByText(/ainda está em execução/).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.worktree_archive), 1);
      }
      await dialog.getByRole("button", {name:"Arquivar e manter a worktree"}).click();
    }
    await page.waitForFunction(() => window.savedArchive?.some(s => s.id === "v6"));
    assert.equal(await page.evaluate(() => window.keptOnStop), ["timeout", "missing", "unknown"].includes(mode));
    const {entry, calls, reservations} = await page.evaluate(() => ({
      entry: window.savedArchive.find(s => s.id === "v6"), calls: window.__calls, reservations: window.reservations,
    }));
    if (["script-error", "skip-failed"].includes(mode)) {
      assert.equal(calls.worktree_archive, mode === "script-error" ? 2 : 1);
      assert.equal(calls.worktree_remove, 1);
      assert.equal(entry.worktree, "removed");
    } else if (mode === "retry") {
      assert.equal(reservations[0].length, 1);
      assert.deepEqual(reservations[1], []);
      assert.equal(calls.pty_kill, 1);
      assert.equal(calls.worktree_archive, 1, "the same close must not repeat the script");
      assert.equal(calls.worktree_remove, 1);
      assert.equal(entry.worktree, "removed");
    } else {
      assert.equal(calls.worktree_remove ?? 0, 0);
      assert.equal(calls.branch_delete_merged ?? 0, 0);
      assert.equal(entry.worktree, "kept");
      assert.equal(entry.branchState, "kept");
    }
    console.log(mode, "OK");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
