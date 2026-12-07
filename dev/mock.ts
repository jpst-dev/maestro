// Prévia da interface no navegador, sem o Tauri: simula o backend com dados
// de exemplo. Uso: `npm run dev` e abrir http://localhost:1420/dev/preview.html
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

const projects = [
  { id: "p1", name: "meweb", path: "C:/repos/meweb", mono: "ME", color: "#8fa8ff" },
  { id: "p2", name: "service-sheet-api", path: "C:/repos/service-sheet-api", mono: "SS", color: "#f29b6b" },
  { id: "p3", name: "claude-workspace", path: "C:/repos/claude-workspace", mono: "CW", color: "#5fd3a0" },
];
const store: Record<string, unknown> = { projects, settings: {} };
// ?builds na URL: TeamCity e Jenkins conectados e o meweb acompanhando builds.
if (new URLSearchParams(location.search).has("builds")) {
  (projects[0] as any).builds = { teamcity: ["MeWeb_Build"], jenkins: [] };
  (projects[1] as any).builds = { teamcity: [], jenkins: ["grpc/core-deploy"] };
  store.settings = { teamcityUrl: "https://teamcity.miisy.me", jenkinsUrl: "https://jenkins.miisy.me" };
}
// ?retomar na URL: o app reabre com abas da última vez (pausadas).
if (new URLSearchParams(location.search).has("retomar")) {
  const u = (modelId: string, model: string, effort: string) => ({ model, modelId, effort, contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 });
  store.sessions = [
    { id: "r1", projectId: "p1", title: "PF-1234 Corrigir cálculo de frete", branch: "feature/PF-1234-frete", cwd: "C:/wt/PF-1234/meweb", worktreePath: "C:/wt/PF-1234/meweb", summary: "Ajusta o arredondamento do frete", claudeSession: "c-1", usage: u("claude-opus-5-5", "Opus 5.5", "high") },
    { id: "r2", projectId: "p2", title: "Paginação da API", branch: "feature/paginacao", cwd: "C:/repos/service-sheet-api", summary: "Adiciona cursor na listagem", claudeSession: "c-2", interrupted: true, permissionMode: "plan", usage: u("claude-sonnet-5-5", "Sonnet 5.5", "medium") },
    { id: "r3", projectId: "p3", title: "Retomar conversas", branch: "main", cwd: "C:/repos/claude-workspace", claudeSession: "c-3" },
  ];
}
let mcpRequest = 0;
const usageById: Record<string, Record<string, unknown>> = {};
// Ids previsíveis (s1, s2…) para simular eventos de cada sessão.
let nextId = 0;
crypto.randomUUID = () => `s${++nextId}` as ReturnType<Crypto["randomUUID"]>;

const banner = (cwd: string) =>
  "\x1b[38;5;174m╭───────────────────────────────────────────╮\r\n" +
  "│\x1b[0m ✻ Welcome to \x1b[1mClaude Code\x1b[0m!                    \x1b[38;5;174m│\r\n" +
  `│\x1b[0m   cwd: ${cwd.padEnd(36)}\x1b[38;5;174m│\r\n` +
  "╰───────────────────────────────────────────╯\x1b[0m\r\n\r\n> ";

mockWindows("main");
mockIPC(
  (cmd, args) => {
    const a = (args ?? {}) as Record<string, any>;
    switch (cmd) {
      case "plugin:store|load":
        return 1;
      case "plugin:store|get":
        return [store[a.key], a.key in store];
      case "plugin:store|set":
        store[a.key] = a.value;
        return null;
      case "gitlab_status":
        return { username: "joao", name: "João", scopes: ["read_api"], expiresAt: null };
      case "github_status":
        return { username: "jpst-dev", name: null, scopes: [], expiresAt: null };
      case "jira_connect":
      case "jira_status":
        return { username: "joao@exemplo.com", name: "João", scopes: [], expiresAt: null };
      case "jira_issue":
        return { key: a.key, title: "Login com SSO quebra no Safari", body: "Passos para reproduzir…", url: `https://acme.atlassian.net/browse/${a.key}`, kind: "Bug", status: "To Do" };
      case "repo_issue":
        return { key: `#${a.number}`, title: "Exportar faturas em CSV", body: "Detalhes", url: "https://github.com/x/y/issues/1", kind: "enhancement", status: "open" };
      case "review_status":
        return ((r: any) => r && { headSha: "abc123", ...r })((window as any).__review?.(a.branch) ?? null);
      case "teamcity_status":
        return { username: "joao", name: "João Teixeira", scopes: [], expiresAt: null };
      case "jenkins_status":
        return { username: "joao", name: "joao", scopes: [], expiresAt: null };
      case "build_status":
        return { builds: (window as any).__builds?.(a.branch) ?? [], error: null };
      case "build_details":
        return "## TeamCity \"MeWeb Build\" falhou\nhttps://tc/981";
      case "git_branches":
        return ["main", "develop"];
      case "git_branch":
        return "develop";
      case "repo_config_read":
        return null;
      case "orca_config_read":
        // O meweb de exemplo tem orca.yaml e .worktreeinclude.
        return a.repo.includes("meweb")
          ? { found: true, setup: "dotnet restore", archive: "docker compose down", waitForSetup: false, sharedDirectories: ["dotNET/packages"], include: [".env", ".vscode/settings.json"], warnings: [] }
          : { found: false, setup: null, archive: null, waitForSetup: false, sharedDirectories: [], include: [], warnings: [] };
      case "worktree_safety":
        return {
          changeCount: 2,
          changes: [{ status: " M", path: "dotNET/Web/Login.aspx.cs" }, { status: "??", path: "docs/notas.md" }],
          unpushed: { count: 3, upstream: null, commits: ["a1b2c3d Corrige login com SSO", "d4e5f6a Ajusta testes", "0f9e8d7 Renomeia serviço"] },
          orphanCommits: 0,
          localFiles: [".env"],
          localFilesComplete: true,
          errors: [],
        };
      case "worktree_create":
        return { path: `C:/wt/${a.task}/${a.repo.split("/").pop()}`, branch: a.branch, main: false };
      case "pty_spawn": {
        const r = a.resume;
        const text = r
          ? `\x1b[2m$ claude --resume ${r.sessionId}${r.model ? ` --model ${r.model}` : ""}${r.effort ? ` --effort ${r.effort}` : ""}${r.permissionMode ? ` --permission-mode ${r.permissionMode}` : ""}\x1b[0m\r\n\r\n` + banner(a.cwd)
          : banner(a.cwd);
        setTimeout(() => emit("pty://output", { id: a.id, data: text }), 50);
        if (r) setTimeout(() => emit("pty://activity", { id: a.id, status: "idle", summary: null, tool: null, subagents: 0, error: null, claudeSession: r.sessionId }), 120);
        return null;
      }
      case "__unused_pty_spawn":
        return null;
      case "pty_write": {
        // "/model x" e "/effort x" mudam o que a statusLine simulada informa.
        const [cmd, value] = String(a.data).split(" ");
        const names: Record<string, string> = { fable: "Fable 5.2", opus: "Opus 5.5", sonnet: "Sonnet 5.5", haiku: "Haiku 5.5" };
        const u = (usageById[a.id] ??= { model: "Opus 5.5", effort: "medium" });
        if (cmd === "/model") u.model = names[value] ?? "Opus 5.5";
        else if (cmd === "/effort") u.effort = value === "auto" ? "medium" : value;
        else return null;
        emit("pty://output", { id: a.id, data: `${a.data}\r\n` });
        setTimeout(() => emit("pty://usage", { id: a.id, ...u }), 50);
        return null;
      }
      case "worktree_list":
        return [{ path: a.repo, branch: "develop", main: true }];
      case "fs_list_dir":
        return a.dir
          ? [{ name: "App.tsx", path: `${a.dir}/App.tsx`, dir: false, ignored: false }, { name: "styles.css", path: `${a.dir}/styles.css`, dir: false, ignored: false }]
          : [
              { name: "src", path: "src", dir: true, ignored: false },
              { name: "node_modules", path: "node_modules", dir: true, ignored: true },
              { name: "package.json", path: "package.json", dir: false, ignored: false },
              { name: "README.md", path: "README.md", dir: false, ignored: false },
            ];
      case "git_changes":
        return [{ path: "src/App.tsx", status: "M" }, { path: "src/novo.ts", status: "?" }];
      case "plugin:dialog|ask":
        return true;
      case "plugin:dialog|open":
        return "C:/www";
      case "repos_scan":
        return {
          isRepo: false,
          truncated: false,
          repos: ["admin-panel", "loja-web", "meweb", "service-sheet-api", "clientes/acme-site", "clientes/acme-api", "estudos/rust-cli"].map(
            (rel) => ({ path: `C:/${rel.startsWith("clientes") || rel.startsWith("estudos") ? "www" : rel === "meweb" || rel === "service-sheet-api" ? "repos" : "www"}/${rel}`, name: rel.split("/").pop(), relative: rel }),
          ),
        };
      case "fs_read_file":
        return { text: `// ${a.path}\nexport function exemplo() {\n  return "olá";\n}\n`, encoding: "utf-8", mtime: 1, size: 60, binary: false, tooLarge: false };
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);

declare global {
  interface Window {
    preview: {
      task: (project: string, name: string, from?: string) => Promise<void>;
      activity: (id: string, status: string, summary?: string, error?: string) => Promise<void>;
      usage: (id: string, usage: Record<string, unknown>) => Promise<void>;
    };
  }
}

window.preview = {
  task: (project, name, from = "") =>
    emit("mcp://call", { requestId: ++mcpRequest, sessionId: "", tool: "create_task", args: { project, name, from } }),
  activity: (id, status, summary, error) =>
    emit("pty://activity", { id, status, summary: summary ?? null, tool: null, subagents: 0, error: error ?? null }),
  usage: (id, usage) => emit("pty://usage", { id, ...usage }),
};
