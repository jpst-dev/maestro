import { useEffect, useRef, useState } from "react";
import type { Settings } from "../lib/storage";
import { shortcutLabel } from "../lib/shortcuts";
import { DEFAULT_MEPRO_URL } from "../lib/source";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { invoke } from "@tauri-apps/api/core";
import { FEEDBACK_MODES, type FeedbackMode } from "../lib/feedback";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_GITHUB_URL, DEFAULT_GITLAB_URL, expiryWarning, type TokenInfo } from "../lib/board";

type Props = {
  settings: Settings;
  /** Tokens guardados (null = não conectado). */
  gitlab: TokenInfo | null;
  onGitlab: (info: TokenInfo | null, url: string) => void;
  jira: TokenInfo | null;
  onJira: (info: TokenInfo | null, url: string) => void;
  github: TokenInfo | null;
  onGithub: (info: TokenInfo | null, url: string) => void;
  onSave: (settings: Settings) => void;
  onCancel: () => void;
};

const SHORTCUTS: [string, string][] = [
  ["T", "Nova tarefa"],
  ["W", "Fechar sessão atual"],
  ["1…9", "Ir para a aba 1 a 9"],
  ["U", "Ir para a próxima sessão que precisa de você"],
  ["E", "Mostrar só o que precisa de você"],
  ["B", "Alternar entre sessões e quadro"],
  ["O", "Mostrar ou esconder o código da sessão"],
  ["P", "Buscar arquivo da sessão pelo nome"],
];

type Section = "general" | "integrations" | "shortcuts";
const SECTIONS: [Section, string][] = [
  ["general", "Geral"],
  ["integrations", "Integrações"],
  ["shortcuts", "Atalhos"],
];

export function SettingsDialog({ settings, gitlab, onGitlab, jira, onJira, github, onGithub, onSave, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<Section>("general");
  const [claudeArgs, setClaudeArgs] = useState(settings.claudeArgs);
  const [meproUrl, setMeproUrl] = useState(settings.meproUrl);
  const [worktreeTemplate, setWorktreeTemplate] = useState(settings.worktreeTemplate);
  const [gitlabUrl, setGitlabUrl] = useState(settings.gitlabUrl);
  const [githubUrl, setGithubUrl] = useState(settings.githubUrl);
  const [jiraUrl, setJiraUrl] = useState(settings.jiraUrl);
  const [keySource, setKeySource] = useState(settings.keySource);
  const [feedbackMode, setFeedbackMode] = useState(settings.feedbackMode);
  const [mcp, setMcp] = useState(settings.mcp);
  const mcpCheck = (kind: keyof Settings["mcp"], label: string, hint: React.ReactNode) => (
    <>
      <label className="check">
        <input type="checkbox" checked={mcp[kind]} onChange={(e) => setMcp({ ...mcp, [kind]: e.target.checked })} />
        <span>{label}</span>
      </label>
      <p className="muted small hint">{hint}</p>
    </>
  );
  const clean = (url: string, fallback: string) => url.trim().replace(/\/+$/, "") || fallback;

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="dialog dialog-settings" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            ...settings,
            claudeArgs: claudeArgs.trim(),
            meproUrl: meproUrl.trim() || DEFAULT_MEPRO_URL,
            worktreeTemplate: worktreeTemplate.trim() || DEFAULT_WORKTREE_TEMPLATE,
            gitlabUrl: clean(gitlabUrl, DEFAULT_GITLAB_URL),
            githubUrl: clean(githubUrl, DEFAULT_GITHUB_URL),
            jiraUrl: jira ? settings.jiraUrl : clean(jiraUrl, ""),
            keySource,
            feedbackMode,
            mcp,
          });
        }}
      >
        <h2>Configurações</h2>
        <div className="segmented dialog-sections" role="tablist" aria-label="Seções">
          {SECTIONS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={section === id} aria-pressed={section === id} onClick={() => setSection(id)}>
              {label}
            </button>
          ))}
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "general"}>
        <label htmlFor="claude-args">Argumentos extras do Claude Code</label>
        <input
          id="claude-args"
          className="mono"
          placeholder="Ex.: --model opus"
          value={claudeArgs}
          onChange={(e) => setClaudeArgs(e.target.value)}
        />
        <p className="muted small hint">Usados em toda sessão nova. As sessões abertas não mudam.</p>

        <label htmlFor="wt-template">Pasta das worktrees novas</label>
        <input
          id="wt-template"
          className="mono"
          placeholder={DEFAULT_WORKTREE_TEMPLATE}
          value={worktreeTemplate}
          onChange={(e) => setWorktreeTemplate(e.target.value)}
        />
        <p className="muted small hint">
          <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome da tarefa) e <span className="mono">{"{repo}"}</span> o nome do
          repositório. Cada projeto pode ter a sua em "…" › Configurações do projeto.
        </p>

        <label htmlFor="feedback-mode">Quando o PR pedir algo (CI falhou, mudanças pedidas, conflito)</label>
        <select id="feedback-mode" value={feedbackMode} onChange={(e) => setFeedbackMode(e.target.value as FeedbackMode)}>
          {FEEDBACK_MODES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <p className="muted small hint">O app escreve no terminal da sessão um pedido de correção com o número do PR. Cada falha é avisada uma vez; um push novo conta como nova.</p>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "integrations"}>
        <h3 className="section-title">ME.PRO</h3>
        <label htmlFor="mepro-url">Endereço</label>
        <input
          id="mepro-url"
          className="mono"
          placeholder={DEFAULT_MEPRO_URL}
          value={meproUrl}
          onChange={(e) => setMeproUrl(e.target.value)}
        />
        <p className="muted small hint">Para reconhecer links de card em "Criar a partir de" e abrir o card pelo cabeçalho da sessão.</p>

        <JiraConnect url={jiraUrl} onUrl={setJiraUrl} savedUrl={settings.jiraUrl} info={jira} onChange={(info) => onJira(info, clean(jiraUrl, ""))} />
        {mcpCheck(
          "jira",
          "Dar ao Claude das sessões o MCP do Jira (Atlassian)",
          <>Para quem ainda não tem o MCP do Jira no Claude Code (só Jira Cloud). Na primeira sessão, digite <span className="mono">/mcp</span>, escolha <span className="mono">atlassian</span> e autorize no navegador. Se você já tem um configurado, o seu continua valendo.</>,
        )}
        <label htmlFor="key-source">Chave solta em "Criar a partir de" (ex.: ABC-123)</label>
        <select id="key-source" value={keySource} onChange={(e) => setKeySource(e.target.value as "mepro" | "jira")}>
          <option value="mepro">É card do ME.PRO</option>
          <option value="jira">É issue do Jira</option>
        </select>
        <p className="muted small hint">Links sempre valem pelo endereço, seja do ME.PRO, do Jira, do GitHub ou do GitLab.</p>

        <ForgeConnect
          kind="github"
          url={githubUrl}
          onUrl={setGithubUrl}
          savedUrl={settings.githubUrl}
          info={github}
          onChange={(info) => onGithub(info, clean(githubUrl, DEFAULT_GITHUB_URL))}
        />
        {mcpCheck(
          "github",
          "Dar ao Claude das sessões o MCP do GitHub",
          <>Para quem ainda não tem o MCP do GitHub no Claude Code. Usa o token acima, sem gravá-lo em arquivo. Se você já tem um MCP do GitHub configurado, o seu continua valendo e este não entra. Para comentar ou abrir PR pelo MCP, o token precisa de escrita.</>,
        )}
        <ForgeConnect
          kind="gitlab"
          url={gitlabUrl}
          onUrl={setGitlabUrl}
          savedUrl={settings.gitlabUrl}
          info={gitlab}
          onChange={(info) => onGitlab(info, clean(gitlabUrl, DEFAULT_GITLAB_URL))}
        />
        {mcpCheck(
          "gitlab",
          "Dar ao Claude das sessões o MCP do GitLab",
          <>Para quem ainda não tem o MCP do GitLab no Claude Code. O GitLab só aceita login OAuth: na primeira sessão, digite <span className="mono">/mcp</span>, escolha <span className="mono">gitlab</span> e autorize no navegador. Se você já tem um configurado, o seu continua valendo.</>,
        )}

        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "shortcuts"}>
        <dl className="shortcuts">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt className="mono">{shortcutLabel(key)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        </div>

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent">
            Salvar
          </button>
        </div>
      </form>
    </dialog>
  );
}

const FORGE = {
  github: {
    name: "GitHub",
    fallback: DEFAULT_GITHUB_URL,
    placeholder: "github_pat_… ou ghp_…",
    tokenUrl: (base: string) =>
      base === DEFAULT_GITHUB_URL
        ? "https://github.com/settings/personal-access-tokens/new?name=claude-workspace&pull_requests=read&checks=read&statuses=read&actions=read"
        : `${base}/settings/tokens/new?description=claude-workspace&scopes=repo`,
    help: (
      <>
        Fine-grained só leitura em <span className="mono">Pull requests</span>, <span className="mono">Checks</span> e{" "}
        <span className="mono">Commit statuses</span> (e <span className="mono">Actions</span>, para mandar o log do CI ao Claude).
      </>
    ),
  },
  gitlab: {
    name: "GitLab",
    fallback: DEFAULT_GITLAB_URL,
    placeholder: "glpat-…",
    tokenUrl: (base: string) => `${base}/-/user_settings/personal_access_tokens?name=claude-workspace&scopes=read_api`,
    help: (
      <>
        Marque só <span className="mono">read_api</span>.
      </>
    ),
  },
} as const;

/** Endereço + token de um provedor de código (GitHub ou GitLab) para o quadro. */
function ForgeConnect(p: {
  kind: "github" | "gitlab";
  url: string;
  onUrl: (url: string) => void;
  savedUrl: string;
  info: TokenInfo | null;
  onChange: (info: TokenInfo | null) => void;
}) {
  const f = FORGE[p.kind];
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = p.url.trim().replace(/\/+$/, "") || f.fallback;

  const connect = async (value = token) => {
    setBusy(true);
    setError(null);
    try {
      const info = await invoke<TokenInfo>(`${p.kind}_connect`, { baseUrl, token: value });
      setToken("");
      p.onChange(info);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const fromCli = async () => {
    setError(null);
    try {
      await connect(await invoke<string>("github_cli_token", { baseUrl }));
    } catch (e) {
      setError(String(e));
    }
  };

  const disconnect = async () => {
    await invoke(`${p.kind}_disconnect`, { baseUrl: p.savedUrl }).catch(() => {});
    p.onChange(null);
  };

  const warning = p.info ? expiryWarning(p.info.expiresAt, Date.now(), f.name) : null;
  const extraScopes = p.kind === "gitlab" && p.info ? p.info.scopes.filter((s) => s !== "read_api") : [];

  return (
    <>
      <h3 className="section-title">{f.name} (quadro)</h3>
      <label htmlFor={`${p.kind}-url`}>Endereço</label>
      <input id={`${p.kind}-url`} className="mono" placeholder={f.fallback} value={p.url} onChange={(e) => p.onUrl(e.target.value)} disabled={p.info !== null} />
      {p.info ? (
        <>
          <div className="forge-status">
            <span className="ok">Conectado{p.info.username ? ` como @${p.info.username}` : ""}</span>
            <span className="muted">
              {p.info.scopes.length > 0 && p.info.scopes.join(", ")}
              {p.info.expiresAt && ` · vence em ${new Date(`${p.info.expiresAt}T12:00:00`).toLocaleDateString("pt-BR")}`}
            </span>
            <span className="spacer" />
            <button type="button" className="link-btn" onClick={disconnect}>
              Desconectar
            </button>
          </div>
          {warning && <p className="warning hint">{warning}. Crie outro e conecte de novo.</p>}
          {extraScopes.length > 0 && (
            <p className="warning hint">Este token tem mais permissões que o necessário ({extraScopes.join(", ")}). O quadro só precisa de read_api.</p>
          )}
        </>
      ) : (
        <>
          <label htmlFor={`${p.kind}-token`}>Token pessoal</label>
          <div className="row">
            <input
              id={`${p.kind}-token`}
              type="password"
              className="mono grow"
              placeholder={f.placeholder}
              value={token}
              autoComplete="off"
              onChange={(e) => setToken(e.target.value)}
            />
            <button type="button" className="btn btn-primary" disabled={!token.trim() || busy} onClick={() => connect()}>
              {busy ? "Conferindo…" : "Conectar"}
            </button>
          </div>
          <p className="muted small hint">
            Crie em{" "}
            <button type="button" className="link-btn" onClick={() => openUrl(f.tokenUrl(baseUrl))}>
              Configurações › Tokens
            </button>
            . {f.help} Fica guardado no cofre do sistema, não em arquivo.
            {p.kind === "github" && (
              <>
                {" "}
                Já usa o GitHub CLI?{" "}
                <button type="button" className="link-btn" onClick={fromCli} disabled={busy}>
                  Usar o login do gh
                </button>
              </>
            )}
          </p>
          {error && <p className="error hint">{error}</p>}
        </>
      )}
    </>
  );
}

/** Endereço + credencial do Jira: e-mail + API token no Cloud, só o token pessoal no Server/Data Center. */
function JiraConnect(p: { url: string; onUrl: (url: string) => void; savedUrl: string; info: TokenInfo | null; onChange: (info: TokenInfo | null) => void }) {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = p.url.trim().replace(/\/+$/, "");
  const cloud = /\.atlassian\.net$/i.test(baseUrl.replace(/^https?:\/\//, ""));

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const info = await invoke<TokenInfo>("jira_connect", { baseUrl, email: email.trim() || null, token });
      setToken("");
      p.onChange(info);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    await invoke("jira_disconnect", { baseUrl: p.savedUrl }).catch(() => {});
    p.onChange(null);
  };

  return (
    <>
      <h3 className="section-title">Jira (origem de tarefa)</h3>
      <label htmlFor="jira-url">Endereço</label>
      <input id="jira-url" className="mono" placeholder="https://sua-empresa.atlassian.net" value={p.url} onChange={(e) => p.onUrl(e.target.value)} disabled={p.info !== null} />
      {p.info ? (
        <div className="forge-status">
          <span className="ok">Conectado{p.info.name ? ` como ${p.info.name}` : p.info.username ? ` como ${p.info.username}` : ""}</span>
          <span className="spacer" />
          <button type="button" className="link-btn" onClick={disconnect}>
            Desconectar
          </button>
        </div>
      ) : (
        baseUrl && (
          <>
            {cloud && (
              <>
                <label htmlFor="jira-email">E-mail da conta Atlassian</label>
                <input id="jira-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
              </>
            )}
            <label htmlFor="jira-token">{cloud ? "API token" : "Token pessoal"}</label>
            <div className="row">
              <input id="jira-token" type="password" className="mono grow" value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
              <button type="button" className="btn btn-primary" disabled={!token.trim() || (cloud && !email.trim()) || busy} onClick={connect}>
                {busy ? "Conferindo…" : "Conectar"}
              </button>
            </div>
            <p className="muted small hint">
              {cloud ? (
                <>
                  Crie em{" "}
                  <button type="button" className="link-btn" onClick={() => openUrl("https://id.atlassian.com/manage-profile/security/api-tokens")}>
                    Atlassian › Tokens de API
                  </button>
                  .
                </>
              ) : (
                <>
                  Crie em{" "}
                  <button type="button" className="link-btn" onClick={() => openUrl(`${baseUrl}/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens`)}>
                    Perfil › Tokens de acesso pessoal
                  </button>
                  .
                </>
              )}{" "}
              Só leitura das issues; fica guardado no cofre do sistema, não em arquivo.
            </p>
            {error && <p className="error hint">{error}</p>}
          </>
        )
      )}
    </>
  );
}
