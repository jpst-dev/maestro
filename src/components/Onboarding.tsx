import { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke, type EnvReport } from "../lib/diagnostics";
import { canContinue, CLAUDE_INSTALL, envChecks, envDoneRow, envSummary, listPt, type Check, type CheckAction } from "../lib/onboarding";
import type { Settings } from "../lib/storage";
import type { Project } from "../types";
import type { TokenInfo } from "../lib/board";
import { EDITION } from "../lib/edition";
import { EFFORTS, LAUNCH_MODES, MODELS } from "../lib/model";
import { BYPASS_WARNING, MODE_LABEL } from "../lib/chat";
import { InlineConfirm } from "./AutomationRow";
import { FEEDBACK_HINT, FEEDBACK_MODES, sameModes, type FeedbackMode } from "../lib/feedback";
import { RESUME_MODES, type ResumeMode } from "../lib/restore";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { DEFAULT_GITHUB_URL, DEFAULT_GITLAB_URL } from "../lib/board";
import { folderName, monogram, PROJECT_COLORS, samePath } from "../lib/projects";
import { PageHeader } from "./PageHeader";
import { ForgeConnect, Integration, JiraConnect, MeproToken } from "./SettingsDialog";
import { CheckIcon, CopyIcon, FolderIcon, ForwardIcon, LinkIcon, MissingIcon, NewTaskIcon, OkIcon, OptionalIcon, RefreshIcon, TerminalIcon, WarnIcon } from "./Icons";

type FoundRepo = { path: string; name: string; relative: string };
type RepoScan = { isRepo: boolean; repos: FoundRepo[]; truncated: boolean };

type Props = {
  settings: Settings;
  onSettings: (next: Settings) => void;
  projects: Project[];
  onAddProjects: (paths: string[]) => void;
  gitlab: TokenInfo | null;
  onGitlab: (info: TokenInfo | null, url: string) => void;
  github: TokenInfo | null;
  onGithub: (info: TokenInfo | null, url: string) => void;
  jira: TokenInfo | null;
  onJira: (info: TokenInfo | null, url: string) => void;
  mepro: boolean;
  onMepro: (connected: boolean) => void;
  /** Fecha a tela (concluída ou pulada); daí em diante ela só volta pelas Configurações. */
  onDone: (newTask: boolean) => void;
  railOnly: boolean;
};

const STEPS = [
  ["Ambiente", "Claude Code e Git"],
  ["Projetos", "Seus repositórios e worktrees"],
  ["Conexões", EDITION.mepro ? "ME.PRO, GitLab e Jira" : "GitHub, GitLab e Jira"],
  ["Preferências", "Modelo, aprovações e avisos"],
  ["Pronto", "Abrir a primeira tarefa"],
] as const;

const STATE_ICON = { ok: OkIcon, warn: WarnIcon, missing: MissingIcon, optional: OptionalIcon, pending: OptionalIcon };

/**
 * Configuração inicial, na primeira abertura: confere o computador, adiciona
 * os projetos, conecta os serviços e escolhe os padrões. Tudo é salvo na
 * hora; dá para pular e voltar em Configurações › Suporte.
 */
export function Onboarding(p: Props) {
  const [step, setStep] = useState(0);
  const [env, setEnv] = useState<EnvReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);
  const checkId = useRef(0);

  const check = useCallback(() => {
    // O foco pode disparar uma nova leitura antes de a anterior terminar.
    const id = ++checkId.current;
    setEnv(null);
    setEnvError(null);
    setChecking(true);
    invoke<EnvReport>("env_check")
      .then((r) => {
        if (checkId.current === id) setEnv(r);
      })
      .catch((e) => {
        if (checkId.current === id) setEnvError(String(e) || "Não foi possível conferir o ambiente.");
      })
      .finally(() => {
        if (checkId.current === id) setChecking(false);
      });
  }, []);
  useEffect(check, [check]);
  // Quem volta do terminal (instalou ou fez login) não precisa clicar em "Verificar de novo".
  useEffect(() => {
    if (step !== 0) return;
    const onFocus = () => check();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [step, check]);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [scan, setScan] = useState<{ root: string; result: RepoScan | null; error: string | null } | null>(null);

  const integrationsDone = p.mepro || !!p.gitlab || !!p.github || !!p.jira;
  const stepState = (i: number): "ok" | "warn" | null => {
    if (i === 0) return envError && !env ? "warn" : envSummary(env);
    if (i === step) return null;
    if (i === 1) return p.projects.length > 0 ? "ok" : null;
    if (i === 2) return integrationsDone ? "ok" : null;
    if (i === 3) return step > 3 ? "ok" : null;
    return null;
  };

  const next = () => {
    if (step === 1 && picked.size > 0) {
      p.onAddProjects([...picked]);
      setPicked(new Set());
      setScan(null);
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  return (
    <div className="dialog settings-page onboarding">
      <PageHeader title="Configuração inicial" railOnly={p.railOnly} />
      <div className="settings-body">
      <nav className="settings-nav onb-steps" aria-label="Etapas da configuração inicial">
        {STEPS.map(([title, sub], i) => {
          const st = stepState(i);
          return (
            <button key={title} type="button" className={`onb-step${st ? ` ${st}` : ""}`} aria-current={i === step ? "step" : undefined} onClick={() => setStep(i)}>
              <span className="onb-n">{i !== step && st === "ok" ? <OkIcon /> : i !== step && st === "warn" ? <WarnIcon /> : i + 1}</span>
              <span>
                <b>{title}</b>
                <small>{sub}</small>
              </span>
            </button>
          );
        })}
        <p className="onb-foot muted small">Dá para pular e voltar depois em Configurações › Suporte › Configuração inicial.</p>
      </nav>
      <div className="onb-main">
        <div className="onb-content">
          {step === 0 && <EnvStep env={env} error={envError} checking={checking} onRecheck={check} />}
          {step === 1 && (
            <ProjectsStep
              projects={p.projects}
              scan={scan}
              setScan={setScan}
              picked={picked}
              setPicked={setPicked}
              settings={p.settings}
              onSettings={p.onSettings}
            />
          )}
          {step === 2 && <IntegrationsStep {...p} />}
          {step === 3 && <PrefsStep settings={p.settings} onSettings={p.onSettings} />}
          {step === 4 && <DoneStep {...p} env={env} envError={envError} checking={checking} onRecheck={check} />}
        </div>
        <div className="onb-actions">
          <button type="button" className="btn btn-ghost" onClick={() => p.onDone(false)}>
            {step < 4 ? "Pular" : "Concluir"}
          </button>
          <span className="spacer" />
          {step === 0 && !canContinue(env) && env && <span className="muted small">Instale o Claude Code e o Git para continuar</span>}
          {step > 0 && (
            <button type="button" className="btn btn-ghost" onClick={() => setStep(step - 1)}>
              Voltar
            </button>
          )}
          {step < 4 ? (
            <button type="button" className="btn btn-accent" disabled={step === 0 && !canContinue(env)} onClick={next}>
              {step === 1 && picked.size > 0 ? `Adicionar ${picked.size} ${picked.size === 1 ? "projeto" : "projetos"}` : "Continuar"} <ForwardIcon />
            </button>
          ) : (
            <button type="button" className="btn btn-accent" disabled={p.projects.length === 0} onClick={() => p.onDone(true)}>
              <NewTaskIcon /> Nova tarefa
            </button>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

function StepHead(p: { title: string; lead: React.ReactNode }) {
  return (
    <header className="onb-head">
      <h2>{p.title}</h2>
      <p>{p.lead}</p>
    </header>
  );
}

function CheckRow(p: { check: Check; children?: React.ReactNode; action?: React.ReactNode }) {
  const Icon = STATE_ICON[p.check.state];
  return (
    <div className="onb-row">
      <span className={`onb-ico ${p.check.state}`}>
        <Icon />
      </span>
      <div className="onb-txt">
        <b>{p.check.title}</b>
        <span className={p.check.state === "warn" ? "warn" : p.check.state === "missing" ? "missing" : undefined}>{p.check.detail}</span>
      </div>
      {p.check.optional && p.check.state !== "ok" && <span className="onb-tag">Opcional</span>}
      {p.action}
    </div>
  );
}

export function EnvStep(p: { env: EnvReport | null; error: string | null; checking: boolean; onRecheck: () => void }) {
  const [busy, setBusy] = useState<CheckAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const win = p.env?.os.startsWith("windows") ?? true;
  const installCmd = win ? CLAUDE_INSTALL.windows : CLAUDE_INSTALL.unix;

  const run = async (action: CheckAction) => {
    setActionError(null);
    setBusy(action);
    try {
      if (action === "install-claude" || action === "login") await invoke("env_open_terminal", { action });
      else if (action === "longpaths") {
        await invoke("env_enable_longpaths");
        p.onRecheck();
      } else if (action === "download-git") await openUrl(win ? "https://git-scm.com/downloads/win" : "https://git-scm.com/downloads");
      else if (action === "download-gh") await openUrl("https://cli.github.com");
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const button = (c: Check) => {
    switch (c.action) {
      case "login":
        return (
          <button type="button" className="btn-small" disabled={busy !== null} onClick={() => void run("login")}>
            Fazer login
          </button>
        );
      case "longpaths":
        return (
          <button type="button" className="btn-small" disabled={busy !== null} onClick={() => void run("longpaths")}>
            Ligar
          </button>
        );
      case "download-git":
        return (
          <button type="button" className="btn-small" onClick={() => void run("download-git")}>
            <LinkIcon /> Baixar o Git
          </button>
        );
      case "install-claude":
        return (
          <button type="button" className="btn-small" onClick={() => void openUrl("https://code.claude.com/docs/en/setup")}>
            <LinkIcon /> Guia
          </button>
        );
      default:
        return undefined;
    }
  };

  const actions = p.env ? envChecks(p.env).map((c) => c.action) : [];
  return (
    <>
      <StepHead
        title="Vamos conferir o seu computador"
        lead={`O ${EDITION.name} roda o Claude Code de verdade, num terminal por tarefa. Antes de começar, ele confere o que precisa estar instalado.`}
      />
      {p.error && <p className="error hint">{p.error}</p>}
      {!p.env && !p.error && <p className="muted">Conferindo…</p>}
      {p.env && (
        <div className="onb-group">
          {envChecks(p.env).map((c) => (
            <div key={c.id}>
              <CheckRow check={c} action={button(c)} />
              {c.action === "install-claude" && (
                <div className="onb-detail">
                  <p>Instale pelo {win ? "PowerShell (não precisa ser administrador)" : "terminal"} e clique em Verificar de novo:</p>
                  <div className="onb-cmd">
                    <code>{installCmd}</code>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Copiar o comando"
                      data-tip={copied ? "Copiado" : "Copiar"}
                      onClick={() => void navigator.clipboard.writeText(installCmd).then(() => setCopied(true))}
                    >
                      {copied ? <CheckIcon /> : <CopyIcon />}
                    </button>
                    <button type="button" className="btn-small" disabled={busy !== null} onClick={() => void run("install-claude")}>
                      <TerminalIcon /> Rodar num terminal
                    </button>
                  </div>
                  <p className="muted small">Instalou e ainda não aparece? Feche e abra o app para ele ler o PATH novo.</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {actionError && <p className="error hint">{actionError}</p>}
      {actions.includes("login") && <p className="onb-callout muted small">"Fazer login" abre um terminal com <span className="mono">claude auth login</span>: termine no navegador e volte, a lista se atualiza sozinha.</p>}
      {actions.includes("longpaths") && <p className="onb-callout muted small">"Ligar" roda <span className="mono">git config --global core.longpaths true</span>.</p>}
      <button type="button" className="btn btn-ghost btn-small onb-recheck" disabled={p.checking} onClick={p.onRecheck}>
        <RefreshIcon /> {p.checking ? "Conferindo…" : "Verificar de novo"}
      </button>
    </>
  );
}

function ProjectsStep(p: {
  projects: Project[];
  scan: { root: string; result: RepoScan | null; error: string | null } | null;
  setScan: (s: { root: string; result: RepoScan | null; error: string | null } | null) => void;
  picked: Set<string>;
  setPicked: (s: Set<string>) => void;
  settings: Settings;
  onSettings: (next: Settings) => void;
}) {
  const [template, setTemplate] = useState(p.settings.worktreeTemplate);
  const choose = async () => {
    const root = await openDialog({ directory: true, multiple: false, title: "Escolha a pasta onde ficam os seus repositórios" });
    if (typeof root !== "string") return;
    p.setScan({ root, result: null, error: null });
    try {
      const r = await invoke<RepoScan>("repos_scan", { path: root });
      const repos = r.isRepo ? [{ path: root, name: folderName(root), relative: folderName(root) }] : r.repos;
      p.setScan({ root, result: { ...r, repos }, error: null });
      p.setPicked(new Set(repos.filter((x) => !added(x.path)).map((x) => x.path)));
    } catch (e) {
      p.setScan({ root, result: null, error: String(e) });
    }
  };
  const added = (path: string) => p.projects.some((x) => samePath(x.path, path));
  const repos = p.scan?.result?.repos ?? [];
  const fresh = repos.filter((r) => !added(r.path));
  const toggle = (path: string) => {
    const next = new Set(p.picked);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    p.setPicked(next);
  };
  const saveTemplate = () => {
    const value = template.trim() || DEFAULT_WORKTREE_TEMPLATE;
    if (value !== p.settings.worktreeTemplate) p.onSettings({ ...p.settings, worktreeTemplate: value });
  };

  return (
    <>
      <StepHead
        title="Seus projetos"
        lead="Escolha a pasta onde ficam os repositórios (ou um repositório só). O app procura até 3 níveis abaixo e cada projeto ganha uma cor e uma sigla."
      />
      <div className="row">
        <div className="onb-path mono">
          <FolderIcon /> {p.scan?.root ?? <span className="muted">Nenhuma pasta escolhida</span>}
        </div>
        <button type="button" className="btn btn-primary" onClick={() => void choose()}>
          Escolher pasta
        </button>
      </div>
      {p.scan && !p.scan.result && !p.scan.error && <p className="muted small hint">Procurando repositórios…</p>}
      {p.scan?.error && <p className="error hint">{p.scan.error}</p>}
      {p.scan?.result && (
        <>
          <div className="onb-list-head">
            <b>
              {repos.length === 0 ? "Nenhum repositório encontrado" : `${repos.length} ${repos.length === 1 ? "repositório encontrado" : "repositórios encontrados"}`}
            </b>
            {fresh.length > 1 && (
              <span className="muted small">
                {p.picked.size} escolhidos ·{" "}
                <button type="button" className="link-btn" onClick={() => p.setPicked(p.picked.size === fresh.length ? new Set() : new Set(fresh.map((r) => r.path)))}>
                  {p.picked.size === fresh.length ? "desmarcar todos" : "marcar todos"}
                </button>
              </span>
            )}
          </div>
          {repos.length > 0 && (
            <div className="onb-group onb-repos">
              {repos.map((r, i) => {
                const isAdded = added(r.path);
                return (
                  <label key={r.path} className={`onb-row compact${isAdded ? " added" : ""}`}>
                    <input type="checkbox" disabled={isAdded} checked={isAdded || p.picked.has(r.path)} onChange={() => toggle(r.path)} />
                    <span className="onb-mono" style={{ background: PROJECT_COLORS[(p.projects.length + i) % PROJECT_COLORS.length] }}>
                      {monogram(r.name)}
                    </span>
                    <span className="onb-txt">
                      <b>{r.relative}</b>
                      <span className="mono">{r.path}</span>
                    </span>
                    {isAdded ? <span className="onb-tag">Já adicionado</span> : EDITION.mewebRecipe && r.name.toLowerCase() === "meweb" && <span className="onb-tag">Receita no lápis do projeto</span>}
                  </label>
                );
              })}
            </div>
          )}
          {p.scan.result.truncated && <p className="muted small hint">A lista foi cortada. Escolha uma pasta mais específica para ver o resto.</p>}
        </>
      )}
      {p.projects.length > 0 && !p.scan && <p className="muted small hint">Você já tem {p.projects.length} {p.projects.length === 1 ? "projeto" : "projetos"}. Escolha outra pasta para adicionar mais.</p>}
      <label htmlFor="onb-wt">Pasta das worktrees novas</label>
      <input id="onb-wt" className="mono" value={template} placeholder={DEFAULT_WORKTREE_TEMPLATE} onChange={(e) => setTemplate(e.target.value)} onBlur={saveTemplate} />
      <p className="muted small hint">
        <span className="mono">{"{tarefa}"}</span> vira a chave do card e <span className="mono">{"{repo}"}</span> o nome do repositório. Curta de propósito, por causa do limite de caminho do Windows.
      </p>
    </>
  );
}

function IntegrationsStep(p: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string) => setOpen((o) => (o === id ? null : id));
  const [gitlabUrl, setGitlabUrl] = useState(p.settings.gitlabUrl);
  const [githubUrl, setGithubUrl] = useState(p.settings.githubUrl);
  const [jiraUrl, setJiraUrl] = useState(p.settings.jiraUrl);
  const clean = (url: string, fallback: string) => url.trim().replace(/\/+$/, "") || fallback;
  const mepro = (EDITION.mepro || !!p.settings.meproUrl) && (
    <Integration
      key="mepro"
      id="mepro"
      name="ME.PRO"
      purpose="Cards, status na página Tarefas e commits"
      status={p.mepro ? { ok: true, text: "Conectado" } : { ok: false, text: "Sem token" }}
      open={open === "mepro"}
      onToggle={() => toggle("mepro")}
    >
      <MeproToken connected={p.mepro} onChange={p.onMepro} />
    </Integration>
  );
  const gitlab = (
    <ForgeConnect
      key="gitlab"
      kind="gitlab"
      open={open === "gitlab"}
      onToggle={() => toggle("gitlab")}
      url={gitlabUrl}
      onUrl={setGitlabUrl}
      savedUrl={p.settings.gitlabUrl}
      info={p.gitlab}
      onChange={(info) => p.onGitlab(info, clean(gitlabUrl, DEFAULT_GITLAB_URL))}
      mcp={null}
    />
  );
  const github = (
    <ForgeConnect
      key="github"
      kind="github"
      open={open === "github"}
      onToggle={() => toggle("github")}
      url={githubUrl}
      onUrl={setGithubUrl}
      savedUrl={p.settings.githubUrl}
      info={p.github}
      onChange={(info) => p.onGithub(info, clean(githubUrl, DEFAULT_GITHUB_URL))}
      mcp={null}
    />
  );
  const jira = (
    <JiraConnect
      key="jira"
      open={open === "jira"}
      onToggle={() => toggle("jira")}
      url={jiraUrl}
      onUrl={setJiraUrl}
      savedUrl={p.settings.jiraUrl}
      info={p.jira}
      onChange={(info) => p.onJira(info, clean(jiraUrl, ""))}
      advanced={null}
    />
  );
  return (
    <>
      <StepHead
        title="Conexões"
        lead="Conecte só o que você usa. Os tokens ficam no cofre do sistema, nunca em arquivo. Tudo aqui também está em Configurações › Conexões, junto com Jenkins e TeamCity."
      />
      <div className="integrations">{EDITION.mepro ? [mepro, gitlab, github, jira] : [github, gitlab, jira, mepro]}</div>
      {EDITION.mepro && (
        <p className="onb-callout muted small">
          Para o Claude ler os cards, ele usa o conector <b>ME_PRO</b> da sua conta claude.ai (claude.ai › Configurações › Conectores). Numa sessão, <span className="mono">/mcp</span> mostra se
          ele está ativo.
        </p>
      )}
    </>
  );
}

export function PrefsStep(p: { settings: Settings; onSettings: (next: Settings) => void }) {
  const s = p.settings;
  const set = (patch: Partial<Settings>) => p.onSettings({ ...s, ...patch });
  const [confirming, confirm] = useState(false);
  const modes = Object.values(s.feedbackModes);
  const feedback = modes.every((mode) => mode === modes[0]) ? modes[0] : "";
  const setFeedback = (mode: FeedbackMode) => {
    confirm(false);
    set({ feedbackModes: sameModes(mode) });
  };
  return (
    <>
      <StepHead title="Como você prefere trabalhar" lead="Padrões das tarefas novas. Cada tarefa pode escolher outro na hora de criar, e cada aba troca pelo cabeçalho." />
      <div className="field-row">
        <div className="field">
          <label htmlFor="onb-model">Modelo</label>
          <select id="onb-model" value={s.model} onChange={(e) => set({ model: e.target.value })}>
            <option value="">O da sua conta</option>
            {MODELS.map((m) => (
              <option key={m.alias} value={m.alias}>
                {m.label} · {m.description.toLowerCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="onb-effort">Esforço</label>
          <select id="onb-effort" value={s.effort} onChange={(e) => set({ effort: e.target.value })}>
            <option value="">Padrão do modelo</option>
            {EFFORTS.map((x) => (
              <option key={x.level} value={x.level}>
                {x.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <label htmlFor="onb-mode">Aprovações</label>
      <select id="onb-mode" value={s.permissionMode} onChange={(e) => set({ permissionMode: e.target.value })}>
        {LAUNCH_MODES.map((m) => (
          <option key={m} value={m}>
            {MODE_LABEL[m]}
            {m === "default" ? " (recomendado)" : ""}
          </option>
        ))}
      </select>
      {s.permissionMode === "bypassPermissions" ? (
        <p className="small hint warning-text">{BYPASS_WARNING}</p>
      ) : (
        <p className="muted small hint">Se o Claude pede sua aprovação antes de editar arquivos e rodar comandos. Dá para trocar em cada aba pelo cabeçalho.</p>
      )}
      <label id="onb-view">Sessões novas abrem em</label>
      <div className="segmented" role="group" aria-labelledby="onb-view">
        {(
          [
            ["terminal", "Terminal"],
            ["chat", "Conversa"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={s.defaultView === id} onClick={() => set({ defaultView: id })}>
            {label}
          </button>
        ))}
      </div>
      <p className="muted small hint">É o mesmo Claude nos dois; dá para alternar em cada aba.</p>
      <label className="check">
        <input type="checkbox" checked={s.notify} onChange={(e) => set({ notify: e.target.checked })} />
        <span>Notificar quando uma sessão terminar ou precisar de você</span>
      </label>
      <p className="muted small hint">Notificação do sistema, só para sessões que não estão na tela. Clicar nela abre a sessão.</p>
      <label htmlFor="onb-feedback">Quando o PR ou MR pedir algo (CI falhou, mudanças pedidas, conflito)</label>
      <select id="onb-feedback" value={confirming ? "auto" : feedback}
        onChange={(e) => (e.target.value === "auto" ? confirm(true) : setFeedback(e.target.value as FeedbackMode))}>
        {!feedback && <option value="" disabled>Um modo para cada assunto</option>}
        {FEEDBACK_MODES.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      {confirming ? (
        <InlineConfirm label="Ligar a correção automática" action="Ligar no automático" onYes={() => setFeedback("auto")} onNo={() => confirm(false)}>
          <p className="small">{FEEDBACK_HINT}</p>
        </InlineConfirm>
      ) : (
        <p className="muted small hint">Vale para todos os assuntos. Em Automações, cada um pode ter o próprio modo.</p>
      )}
      <label htmlFor="onb-resume">Ao abrir o app</label>
      <select id="onb-resume" value={s.resumeMode} onChange={(e) => set({ resumeMode: e.target.value as ResumeMode })}>
        {RESUME_MODES.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </>
  );
}

function DoneStep(p: Props & { env: EnvReport | null; envError: string | null; checking: boolean; onRecheck: () => void }) {
  const envRow = envDoneRow(p.env, p.envError);
  const connected = [p.mepro && "ME.PRO", p.gitlab && "GitLab", p.github && "GitHub", p.jira && "Jira"].filter(Boolean) as string[];
  const model = MODELS.find((m) => m.alias === p.settings.model)?.label ?? "Modelo da conta";
  const effort = EFFORTS.find((e) => e.level === p.settings.effort)?.label.toLowerCase() ?? "esforço padrão";
  const rows: Check[] = [
    envRow,
    p.projects.length > 0
      ? { id: "git", state: "ok", title: `${p.projects.length} ${p.projects.length === 1 ? "projeto" : "projetos"}`, detail: p.projects.map((x) => x.name).join(", ") }
      : { id: "git", state: "warn", title: "Nenhum projeto", detail: "Adicione na etapa Projetos para abrir uma tarefa." },
    connected.length > 0
      ? { id: "gh", state: "ok", title: listPt(connected), detail: "Conectados. O resto fica em Configurações › Conexões." }
      : { id: "gh", state: "optional", title: "Nenhuma conexão", detail: "Dá para conectar depois em Configurações › Conexões." },
    {
      id: "login",
      state: "ok",
      title: `${model} · ${effort} · ${p.settings.defaultView === "chat" ? "chat" : "terminal"}`,
      detail: `${MODE_LABEL[p.settings.permissionMode] ?? MODE_LABEL.default} · ${p.settings.notify ? "notificações ligadas" : "notificações desligadas"}`,
    },
  ];
  const envOk = envRow.state === "ok";
  const ready = envOk && p.projects.length > 0;
  const recheck = !envOk && (
    <button type="button" className="btn btn-ghost btn-small" disabled={p.checking} onClick={p.onRecheck}>
      {p.checking ? "Conferindo…" : "Verificar de novo"}
    </button>
  );
  return (
    <>
      <div className="onb-done">
        <span className="onb-done-ico" data-warn={!ready || undefined}>
          {ready ? <CheckIcon /> : <WarnIcon />}
        </span>
        <div>
          <h2>{ready ? "Tudo pronto. Pode abrir a primeira tarefa" : !envOk ? "Falta conferir o ambiente" : "Falta só um projeto"}</h2>
        </div>
      </div>
      <div className="onb-group">
        {rows.map((c) => (
          <CheckRow key={c.title} check={c} action={c === envRow ? recheck : undefined} />
        ))}
      </div>
      <p className="onb-callout muted small">
        Em <b>Configurações › Suporte</b>, você pode relatar um problema e incluir um diagnóstico local. Revise a prévia antes de copiar e compartilhar.
      </p>
    </>
  );
}
