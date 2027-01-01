import { showSession } from "./chat-summary.mjs";

// Complete synthetic files. No filesystem or remote calls from the comparison.
export function installFiles(clean) {
  const prefix = Array.from({length:135}, (_,i) => "// " + (i+1)).join("\n") + "\n";
  const service = "src/Frs/FrsService.cs", tests = "tests/Frs/FrsServiceTests.cs";
  const head = prefix + `public bool IsRequired(Branch branch, int level)
{
    var settings = LoadSettings(branch.Id);
    var required = settings.Levels.ToList();
    return required.Contains(level);
}`;
  const after = head.replace("    var required = settings.Levels.ToList();", `    var levels = settings?.Levels
        ?? LoadSettings(branch.ParentId)?.Levels
        ?? Enumerable.Empty<int>();
    var required = levels.ToList();`);
  const settings = "src/Frs/FrsSettings.cs", rules = "src/Frs/FrsRules.cs";
  const branch = {
    [service]: [prefix + "public bool IsRequired(Branch branch, int level)\n{\n}",head],
    [tests]: ["", "[Fact]\npublic void HonorsBranchRule()\n{\n    var service = CreateService();\n    var child = CreateBranch(requiredLevel: 3);\n    Assert.True(service.IsRequired(child, 3));\n}"],
    [settings]: ["public bool Required { get; set; }","public List<int> Levels { get; set; }"],
    [rules]: ["return order.HasFrs;", "var required = IsRequired(order.Branch, order.Level);\nreturn !required || order.HasFrs;"],
  };
  const files = {
    [service]:clean ? head : after,
    [tests]:branch[tests][1] + (clean ? "" : `
[Fact]
public void LevelThreeInheritsParentRule()
{
    var parent = CreateBranch(requiredLevel: 3);
    var child = CreateBranch(parent: parent);

    var service = new FrsService();
    var result = service.IsRequired(child, level: 3);

    Assert.True(result);
}
`),
    [settings]:branch[settings][1], [rules]:branch[rules][1],
    "src/Program.cs":"using System;\n\nvar app = CreateApp();\napp.Run();",
    "README.md":"# meweb\n\n## Testes\n\ndotnet test --filter FrsServiceTests",
    "artifacts/coverage.xml":"<coverage />",
  };
  const changed = clean ? [] : [service, tests];
  const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
  const entries = ignored => Object.keys(files).filter(k => ignored || !k.startsWith("artifacts/"));
  window.codeCalls = [];
  window.files = files;
  const times = {};
  api.invoke = async (cmd, args, ...rest) => {
    const path = args?.path;
    if (/^(git_commit_all|git_push|pty_write|permission_respond|fs_write_file|git_committed_file|mepro_)/.test(cmd))
      window.codeCalls.push({cmd, ...args});
    switch (cmd) {
      case "git_changes": return changed.map(path => ({path,status:"M"}));
      case "git_local_stats": return {prefix:"",files:changed.map(path => ({path,status:"M",added:path === service ? 4 : 12,removed:path === service ? 1 : 0}))};
      case "git_committed_changes": return {
        revision:{branch:args.branch,base:args.base ?? "develop",baseRef:"refs/heads/develop",headSha:"a".repeat(40),baseSha:"b".repeat(40),mergeBaseSha:"c".repeat(40)},
        files:Object.keys(branch).map((path,i) => ({path,status:i===1?"A":"M",added:[3,7,1,2][i],removed:[0,0,1,1][i]})),
      };
      case "git_committed_file": return {kind:"text",before:branch[path][0],after:branch[path][1]};
      case "git_head_file": return branch[path]?.[1] ?? null;
      case "fs_read_file": return {text:files[path],encoding:"utf-8",mtime:times[path] ?? 1,size:files[path].length,binary:false,tooLarge:false};
      case "fs_mtime": return times[path] ?? 1;
      case "fs_write_file":
        files[path] = args.text;
        if (!changed.includes(path)) changed.push(path);
        return times[path] = (times[path] ?? 1) + 1;
      case "fs_find": return entries(args.showIgnored).filter(key => key.toLowerCase().includes(args.query.toLowerCase()));
      case "fs_list_dir": {
        const start = args.dir ? args.dir + "/" : "";
        const names = new Set(entries(args.showIgnored).filter(k => k.startsWith(start)).map(k => k.slice(start.length).split("/")[0]));
        return Array.from(names, name => ({name,path:start+name,dir:!(start+name in files),ignored:start.startsWith("artifacts")}))
          .sort((a,b) => Number(b.dir)-Number(a.dir) || a.name.localeCompare(b.name));
      }
      default: return invoke(cmd,args,...rest);
    }
  };
}

/** Sessão do Codex (edição pessoal), parada e sem Chat: os comentários vão direto a ela. */
async function showCodex(page, url, folded) {
  await page.addInitScript(folded => {
    localStorage.setItem("selectedSession","v2");
    localStorage.setItem("sidebarCollapsed",String(folded));
    localStorage.setItem("detailsOpen","true");
  },folded);
  await page.goto(url + "?vitrine&codex");
  await page.locator('.workspace-frame[data-session-id="v2"]').waitFor();
  await page.waitForFunction(() => window.__spawns?.some(s => s.id === "v2"));
  await page.evaluate(async () => {
    const { emit } = await import("/node_modules/.vite/deps/@tauri-apps_api_event.js");
    await emit("pty://activity",{launch:window.__spawns.find(s => s.id === "v2").launch,instance:"fixture-v2",id:"v2",status:"finished",tool:null,subagents:0});
  });
}

export async function showChanges(page, url, scene, me, theme, folded, codex = false) {
  if (codex) await showCodex(page,url,folded);
  else await showSession(page,url,scene === "running" ? "review" : "done",me,theme,folded);
  await page.evaluate(installFiles, scene === "clean");
  await page.locator('.session-area [data-tab="changes"]').click();
  await page.getByRole("button",{name:"Atualizar árvore e alterações"}).click();
  await page.locator('.diff-card[data-path="src/Frs/FrsService.cs"] .cm-content').first().waitFor();
  if (["wide","note","editor"].includes(scene)) {
    await page.getByRole("button",{name:"Ampliar painel"}).click();
    await page.locator('.diff-card[data-place=wide] .cm-content').first().waitFor();
  }
  if (scene === "note") {
    const split = page.getByRole("button",{name:"Lado a lado"});
    if (await split.getAttribute("aria-pressed") === "true") await split.click();
    await page.locator(".diff-card .cm-review-gutter .cm-gutterElement:visible").nth(6).click();
    await page.locator(".diff-card .cm-review-input").fill("Também cobrimos a filial que tem níveis próprios?");
  }
  if (scene === "editor") {
    await page.getByRole("button",{name:"Todos",exact:true}).click();
    for (const name of ["src","src/Frs","tests","tests/Frs"]) await page.locator('.code-row[title="'+name+'"]').click();
    await page.locator('.code-row[title="src/Frs/FrsService.cs"]').click();
    const editor = page.locator(".code-wide-host .cm-content");
    await editor.click();
    await editor.press("Control+End");
  }
  await page.evaluate(() => document.fonts.ready);
}
