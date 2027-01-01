// Fictitious session, installed between the preview IPC mocks and the app entry.
export function prepareSession(moment, me, theme, folded) {
  const id = me ? "r6" : "v1";
  const key = "PI-6034";
  const development = moment === "card";
  const returned = moment === "qa";
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  localStorage.setItem("selectedSession", id);
  localStorage.setItem("sidebarCollapsed", String(folded));
  localStorage.setItem("detailsOpen", "true");
  window.effects = [];
  window.opened = [];
  api.invoke = async (cmd, args, ...rest) => {
    if (cmd === "plugin:opener|open_url") return void window.opened.push(args.url);
    if (/^(pty_write|permission_respond|mepro_transition|mepro_comment|git_commit|git_push|consultation_approve)$/.test(cmd)) window.effects.push([cmd, args.id, args.data]);
    const result = await invoke(cmd, args, ...rest);
    if (cmd === "plugin:store|get" && args.key === "settings") return [{ ...result[0], theme }, true];
    if (!me) return result;
    if (cmd === "plugin:store|get" && args.key === "history") {
      const now = Date.now();
      return [{ version: 1, seq: 2, sessions: { r6: {
        projectId: "p1", since: now - 3600000, read: development ? 2 : 0,
        events: returned ? [{ seq: 2, at: now - 60000, type: "qa", origin: "mepro", back: "qa" }] : [
          { seq: 1, at: now - 600000, type: "build", origin: "teamcity", ci: "failed" },
          { seq: 2, at: now - 300000, type: "claude", origin: "claude", state: "finished" },
        ],
      } } }, true];
    }
    const status = returned ? "Return QA" : development ? "Em andamento" : "Revisão de Código";
    const update = card => card.key === key ? { ...card, status, statusCategoria: "in_progress" } : card;
    if (cmd === "mepro_tree") return result.map(update);
    if (returned) {
      if (window.qaLoss === "account" && ["mepro_changes", "mepro_my_cards", "mepro_cards"].includes(cmd)) return { ...result, connection: 2 };
      if (cmd === "mepro_cards" && window.qaLoss === "503") throw "Erro momentâneo (503)";
      if (cmd === "mepro_cards" && window.qaLoss === "403") throw "Sem acesso ao ME.PRO (403)";
      const comment = {
        author: "Paula Nunes", at: new Date("2026-12-30T14:32:00").toISOString(),
        body: "Na filial Centro, consegui aprovar o pedido de nível 3 sem anexar a FRS. A filial herda a regra da matriz e deveria bloquear a aprovação.",
      };
      if (cmd === "mepro_my_cards") return { ...result, cards: [...result.cards.filter(c => c.key !== key), {
        key, status, statusCategoria: "in_progress", titulo: "[meweb] [Backend] FRS por nível", responsavelNome: "João Teixeira", paiKey: "PI-6023",
      }] };
      if (cmd === "mepro_card_news" && args.keys.includes(key)) return window.qaComment === null ? result : [...result, {
        key, ...comment, ...window.qaComment, comments: { n: 1, more: false }, files: { n: 0, more: false },
      }];
      if (cmd === "mepro_card_page" && args.key === key) return {
        ...result, card: update(result.card), comments: { more: false, list: [...result.comments.list, comment] },
      };
    }
    if (cmd === "mepro_cards") {
      return { ...result, cards: result.cards.map(card => card.key !== key ? card : {
        ...card, responsavelNome: "Lívia Rocha",
        status, statusCategoria: "in_progress",
        ...(development ? { descricao: "Quando a filial não tiver uma regra própria, usar a configuração da matriz. Exigir a FRS no nível 3 antes de liberar a aprovação." } : {}),
      }) };
    }
    if (args?.branch !== "feature/PI-6034") return result;
    if (cmd === "review_status" && result?.cr) {
      const {cr, originId} = result;
      return {originId, cr: development ? null : {
        ...cr, targetBranch: "develop", gitlab: { ...cr.gitlab, targetBranch: "develop" },
        state: returned ? "merged" : "open", blocker: returned ? null : cr.blocker,
        threads: returned ? [] : cr.threads.map((t, i) => ({ ...t, replies: i ? 0 : 1, webUrl: cr.webUrl + "#note_" + t.lastNote })),
      }};
    }
    if (cmd === "build_status" && (development || returned)) return { builds: [], error: null };
    return result;
  };
}

export function conversation(moment, me) {
  const entries = [], dev = moment === "card", qa = moment === "qa";
  const card = me ? "PI-6034" : "DS-31", request = me ? "MR !418" : "PR #18";
  const line = (type, content, time) => entries.push({
    type, uuid: "sample-" + entries.length, message: { content },
    timestamp: new Date("2026-12-30T" + time + ":00").toISOString(),
  });
  const reference = text => "[" + text + "](https://example.test/" + encodeURIComponent(text) + ")";
  const user = (time, text) => line("user", text, time);
  const reply = (time, text) => line("assistant", [{ type: "text", text }], time);
  const tool = (name, input, content, is_error = false) => {
    const id = "tool-" + entries.length;
    line("assistant", [{ type: "tool_use", id, name, input }], "10:19");
    if (content !== undefined) line("user", [{ type: "tool_result", tool_use_id: id, content, is_error }], "10:20");
  };
  const files = ["src/Frs/FrsService.cs", "tests/Frs/FrsServiceTests.cs"];
  user("09:35", "Implementa a FRS por nível do card " + card + ". Confere como fica a regra das filiais.");
  reply("09:38", "Vou comparar a regra da filial com a da matriz e conferir os testes de aprovação.");
  for (const file_path of files) tool("Read", { file_path }, "IsRequired");
  tool("Grep", { pattern: "IsRequired" }, "FRS");
  reply("09:39", "A filial pode definir seus próprios níveis. Quando ela não tem uma regra, o card " + reference(card) + " pede que a matriz defina se a FRS é obrigatória.");
  user("09:47", "E se nenhuma das duas tiver configuração?");
  reply("09:49", "Nesse caso, a lista de níveis fica vazia. Vou testar as duas filiais, com e sem configuração própria.");
  if (!dev) {
    user("09:56", "Pode abrir o " + request.split(" ")[0] + " para develop.");
    reply("10:01", "Abri o " + reference(request) + " para `develop`. O TeamCity iniciou o build.");
    user("10:16", "Confere os comentários do " + request + " e os dois testes que falharam no TeamCity.");
    reply("10:18", "Reproduzi as duas falhas em `FrsServiceTests`. Quando a filial herda a regra da matriz, a lista de níveis pode vir nula.");
    tool("Bash", { command: "dotnet test --filter FrsServiceTests" }, "Failed! Failed: 2, Passed: 9", true);
    reply("10:19", "Tratei o caso nulo antes de chamar `ToList()` em " + reference("FrsService.cs") + ". Também incluí o teste de nível 3 que o Rafael pediu.");
  }
  const plan = dev ? ["Conferir a regra da matriz", "Aplicar a regra na filial", "Validar o nível 3 nos testes"]
    : qa ? ["Aplicar a regra na filial", "Validar a FRS no nível 3", "Integrar o " + request]
    : ["Reproduzir a falha do build", "Tratar nível nulo na filial", "Testar a regra do nível 3"];
  tool("TodoWrite", { todos: plan.map((content, i) => ({ content, status: qa || moment === "done" || i < 2 ? "completed" : "in_progress" })) }, "OK");
  for (const file_path of files) tool("Edit", { file_path, old_string: "levels.ToList()", new_string: "levels?.ToList() ?? []" }, "OK");
  if (moment === "done" || qa) {
    tool("Bash", { command: "dotnet test" }, "Passed! Failed: 0, Passed: 12, Skipped: 0");
    reply("10:24", "A filial Centro agora exige a FRS no nível 3. O teste também confirma que uma regra própria da filial continua tendo prioridade.");
  } else if (moment !== "permission") tool("Bash", { command: "dotnet test --filter FrsServiceTests" });
  if (moment === "queue") entries.push({ type: "queue", operation: "enqueue", text: "Confere também a filial que tem configuração própria." });
  return entries;
}

export async function showSession(page, url, moment, me, theme = "grafite", folded = false) {
  const id = me ? "r6" : "v1";
  const options = JSON.stringify([moment, me, theme, folded]);
  await page.route("**/dev/preview.html?html-proxy*", route => route.fulfill({
    contentType: "text/javascript",
    body: 'import "/dev/mock.ts"; (' + prepareSession.toString() + ')(...' + options + '); await import("/src/main.tsx");',
  }));
  await page.goto(url + (me ? "?demo&cards" : "?vitrine"));
  await page.locator(".task-header h1").waitFor();
  if (me && !(await page.locator(".task-header").innerText()).includes("FRS")) {
    await page.keyboard.press("Control+Shift+B");
    await page.locator('[data-task="r6"] .task-open').click();
  }
  await page.locator('.session-area [data-tab="chat"]').click();
  await page.locator('.session-side [data-tab="summary"]').click();
  await page.waitForFunction(id => window.__spawns?.some(s => s.id === id), id);
  await page.evaluate(async ({ id, entries, moment }) => {
    const status = moment === "qa" || moment === "done" ? "finished" : moment === "permission" ? "input" : "working";
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    const { launch } = window.__spawns.find(s => s.id === id);
    const context = { launch, instance: "fixture-" + id };
    await emit("pty://activity", { ...context, id, status, tool: status === "working" ? "Bash" : null, subagents: 0 });
    // applyActivity records the start of the work period in a React update.
    // Publish the command only after the mock activity is visible in the tab.
    if (status === "working") {
      await new Promise((resolve, reject) => {
        const deadline = performance.now() + 4000;
        const ready = () => {
          if (document.querySelector('.session-area [data-tab="agent"] .session-busy')) resolve();
          else if (performance.now() > deadline) reject(new Error("Agent did not start"));
          else requestAnimationFrame(ready);
        };
        ready();
      });
      entries.findLast(e => e.type === "assistant").timestamp = new Date().toISOString();
    }
    await window.preview.transcript(id, entries, true);
    if (moment === "permission") await emit("chat://permission", {
      ...context, session: id, id: 6034, toolName: "Bash", toolInput: { command: "dotnet test --filter FrsServiceTests" }, suggestions: null,
    });
  }, { id, entries: conversation(moment, me), moment });
  await page.locator(".chat-history-mark").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}
