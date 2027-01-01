import { readProfiles } from "../lib/agentProfiles";
import { AgentProfiles } from "./AgentProfiles";
import { PromptTemplates, type LeaveGuard } from "./PromptTemplates";
import { Brand, MeMark } from "./Brand";
import { SettingsSheet } from "./SettingsSheet";
import { CommitExample, WorktreeExample } from "./SettingsExamples";
import { findSettings, settingsIndex, type SettingTarget } from "../lib/settingsSearch";
import type { PromptKind } from "../lib/promptTemplates";
import { Bot, Workflow, ShieldCheck, ChevronRight, X, Search, PanelsTopLeft, SquareTerminal, Bell, Monitor, GitBranch } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState } from "react";
import { RESUME_MODES, type ResumeMode } from "../lib/restore";
import type { Settings } from "../lib/storage";
import type { Project } from "../types";
import { shortcutLabel } from "../lib/shortcuts";
import { DEFAULT_MEPRO_URL } from "../lib/source";
import { CODEX_EFFORTS } from "../lib/codex";
import { EDITION } from "../lib/edition";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { invoke } from "../lib/diagnostics";
import { ClaudeVersion, SupportCenter } from "./SupportCenter";
import { Group, Row } from "./SettingRow";
import { Monogram } from "./Monogram";
import { PageHeader } from "./PageHeader";
import { ThemePicker } from "./ThemePicker";
import { applyTheme } from "../lib/theme";
import { EFFORTS, LAUNCH_MODES, MODELS } from "../lib/model";
import { BYPASS_WARNING, MODE_LABEL } from "../lib/chat";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getVersion } from "@tauri-apps/api/app";
import { UPDATE_CHANNELS, checkUpdate, effectiveChannel, useUpdate, type UpdateChannel } from "../lib/update";
import { AgentsIcon, BackIcon, FolderIcon, IntegrationsIcon, KeyboardIcon, PlusIcon, PromptsIcon, SupportIcon, ThemeIcon } from "./Icons";
import { ReviewPrivacySettings } from "./ReviewContext";
import { CODE_REVIEW, IN_DEV, IN_REVIEW, READY_TESTING, WAITING_BUILD } from "../lib/mepro";
import { DEFAULT_GITHUB_URL, DEFAULT_GITLAB_URL, expiryWarning, type TokenInfo } from "../lib/board";

type Props = {
  /** Onde registrar a pergunta de saída, para quem fecha as Configurações por fora. */
  leaveRef?: React.MutableRefObject<LeaveGuard | null>;
  /** Seção em que as Configurações abrem. */
  start?: Section;
  requestKey?: number;
  onMrs?: () => void;
  settings: Settings;
  /** Barra lateral recolhida (cabeçalho da página). */
  railOnly: boolean;
  projects: Project[];
  onEditProject: (id: string) => void;
  onAddProject: () => void;
  /** Abre Automações, onde ficam os modos de correção e de status do card. */
  onAutomations: () => void;
  /** Tokens guardados (null = não conectado). */
  gitlab: TokenInfo | null;
  onGitlab: (info: TokenInfo | null, url: string) => void;
  jira: TokenInfo | null;
  onJira: (info: TokenInfo | null, url: string) => void;
  github: TokenInfo | null;
  onGithub: (info: TokenInfo | null, url: string) => void;
  teamcity: TokenInfo | null;
  onTeamcity: (info: TokenInfo | null, url: string) => void;
  jenkins: TokenInfo | null;
  onJenkins: (info: TokenInfo | null, url: string) => void;
  /** Token do ME.PRO guardado. */
  mepro: boolean;
  onMepro: (connected: boolean) => void;
  /** Cada mudança é salva na hora (como numa página de configurações). */
  onSave: (settings: Settings) => void;
  /** "Voltar": sai da página. */
  onCancel: () => void;
  /** Abre de novo a tela de configuração inicial. */
  onOnboarding: () => void;
};

const SHORTCUTS: [string, string][] = [
  ["T", "Nova tarefa"],
  ["K", "Buscar tarefa, MR, card ou ação (no terminal, Ctrl+Shift+K)"],
  ["W", "Fechar arquivo, terminal extra, painel ampliado ou sessão"],
  ["1…9", "Ir para a sessão 1 a 9"],
  ["M", "Alternar entre Chat e Terminal do agente"],
  ["U", "Ir para a próxima sessão que precisa de você"],
  ["E", "Mostrar só o que precisa de você"],
  ["B", "Alternar entre a tarefa e a página Tarefas"],
  ["O", "Mostrar ou recolher o painel direito"],
  ["P", "Buscar arquivo da sessão pelo nome"],
  ["F", "Buscar na saída do terminal"],
  ["L", "Recolher ou mostrar a barra lateral"],
];

/** Atalhos que não seguem o padrão Ctrl+Shift / Cmd. */
const FIXED_SHORTCUTS: [string, string][] = [
  ["Ctrl+Tab", "Próxima aba da sessão"],
  ["Ctrl+Shift+Tab", "Aba anterior da sessão"],
  ["Ctrl+Shift+`", "Novo terminal na pasta da sessão"],
];

export type Section = "general" | "agents" | "prompts" | "projects" | "connections" | "shortcuts" | "support";
export const SECTIONS: [Section, string, () => React.ReactElement][] = [
  ["general", "Geral", ThemeIcon],
  ["agents", "Agentes e perfis", AgentsIcon],
  ["prompts", "Prompts", PromptsIcon],
  ["projects", "Projetos e worktrees", FolderIcon],
  ["connections", "Conexões", IntegrationsIcon],
  ["shortcuts", "Atalhos", KeyboardIcon],
  ["support", "Suporte", SupportIcon],
];

const ConnectionSheets = createContext(false);
const targetId = (hit: SettingTarget) => [hit.section, hit.item, hit.service, hit.id].join(":");
const shortcutGroups = [
  ["Tarefas e busca", [0, 1, 5, 6, 7]],
  ["Sessões e terminal", [4, 3, 9, 10, 14, 2]],
  ["Navegação", [8, 11, 12, 13]],
] as const;
const shortcuts = [...SHORTCUTS.map(([key, label]) => [shortcutLabel(key), label]), ...FIXED_SHORTCUTS]
  .map(([keys, title], index) => ({ keys, title, id: "shortcut-" + index }));

export function SettingsDialog({ requestKey, onMrs, settings, gitlab, onGitlab, jira, onJira, github, onGithub, teamcity, onTeamcity, jenkins, onJenkins, mepro, onMepro, onSave, onCancel, onOnboarding, leaveRef, start = "general", railOnly, projects, onEditProject, onAddProject, onAutomations }: Props) {
  const hasMepro = EDITION.mepro || !!settings.meproUrl;
  const [section, setSection] = useState<Section>(start);
  const [agentProfiles, setAgentProfiles] = useState(settings.agentProfiles);
  const [theme, setTheme] = useState(settings.theme);
  // O tema também muda pelo Ctrl+K, com as Configurações abertas.
  useEffect(() => setTheme(settings.theme), [settings.theme]);
  const [claudeArgs, setClaudeArgs] = useState(settings.claudeArgs);
  const [codexArgs, setCodexArgs] = useState(settings.codexArgs);
  const [codexModel, setCodexModel] = useState(settings.codexModel);
  const [codexEffort, setCodexEffort] = useState(settings.codexEffort);
  const [codexHookTrust, setCodexHookTrust] = useState(settings.codexHookTrust);
  const [model, setModel] = useState(settings.model);
  const [effort, setEffort] = useState(settings.effort);
  const [permissionMode, setPermissionMode] = useState(settings.permissionMode);
  const [maestroModel, setMaestroModel] = useState(settings.maestroModel);
  const [maestroEffort, setMaestroEffort] = useState(settings.maestroEffort);
  const [meproUrl, setMeproUrl] = useState(settings.meproUrl);
  const [teamTag, setTeamTag] = useState(settings.teamTag);
  const [worktreeTemplate, setWorktreeTemplate] = useState(settings.worktreeTemplate);
  const [gitlabUrl, setGitlabUrl] = useState(settings.gitlabUrl);
  const [githubUrl, setGithubUrl] = useState(settings.githubUrl);
  const [jiraUrl, setJiraUrl] = useState(settings.jiraUrl);
  const [keySource, setKeySource] = useState(settings.keySource);
  const [resumeMode, setResumeMode] = useState(settings.resumeMode);
  const [mcp, setMcp] = useState(settings.mcp);
  const [notify, setNotify] = useState(settings.notify);
  const [updateChannel, setUpdateChannel] = useState(settings.updateChannel);
  const update = useUpdate();
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion, () => {});
  }, []);
  const [defaultView, setDefaultView] = useState(settings.defaultView);
  const mcpCheck = (kind: keyof Settings["mcp"], label: string, hint: React.ReactNode) => (
    <>
      <label className="check">
        <input type="checkbox" checked={mcp[kind]} onChange={(e) => setMcp({ ...mcp, [kind]: e.target.checked })} />
        <span>{label}</span>
      </label>
      <p className="muted small hint">{hint}</p>
    </>
  );
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string) => setOpen((cur) => (cur === id ? null : id));
  const keySourceField = (
    <>
      <label htmlFor="key-source">Uma chave solta (ex.: ABC-123) em Nova tarefa é</label>
      <select id="key-source" disabled={!hasMepro} value={hasMepro ? keySource : "jira"} onChange={(e) => setKeySource(e.target.value as "mepro" | "jira")}>
        {hasMepro && <option value="mepro">Card do ME.PRO</option>}
        <option value="jira">Issue do Jira</option>
      </select>
    </>
  );
  const clean = (url: string, fallback: string) => url.trim().replace(/\/+$/, "") || fallback;

  const build = (): Settings => ({
            ...settings,
            agentProfiles: readProfiles(agentProfiles.map(p => p.name.trim() ? p : settings.agentProfiles.find(saved => saved.id === p.id))),
            theme,
            claudeArgs: claudeArgs.trim(),
            codexArgs: codexArgs.trim(),
            codexModel: codexModel.trim(),
            codexEffort,
            codexHookTrust,
            model,
            effort,
            permissionMode,
            maestroModel,
            maestroEffort,
            meproUrl: meproUrl.trim() || DEFAULT_MEPRO_URL,
            teamTag: teamTag.trim().replace(/^\[|\]$/g, ""),
            worktreeTemplate: worktreeTemplate.trim() || DEFAULT_WORKTREE_TEMPLATE,
            gitlabUrl: clean(gitlabUrl, DEFAULT_GITLAB_URL),
            githubUrl: clean(githubUrl, DEFAULT_GITHUB_URL),
            jiraUrl: jira ? settings.jiraUrl : clean(jiraUrl, ""),
            keySource,
            mcp,
            resumeMode,
            notify,
            defaultView,
            updateChannel,
  });
  // Salva cada mudança (texto espera o fim da digitação).
  const buildRef = useRef(build);
  buildRef.current = build;
  const first = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      onSave(buildRef.current());
    }, 400);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, agentProfiles, claudeArgs, codexArgs, codexModel, codexEffort, codexHookTrust, model, effort, permissionMode, maestroModel, maestroEffort, meproUrl, teamTag, worktreeTemplate, gitlabUrl, githubUrl, jiraUrl, keySource, mcp, resumeMode, notify, defaultView, updateChannel]);
  // Prompts tem Salvar explícito: sair de lá com alterações pede a decisão antes.
  const promptGuard = useRef<LeaveGuard | null>(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<SettingTarget | null>(null);
  const [promptRequest, setPromptRequest] = useState<{ origin: PromptKind }>();
  const [reportPending, setReportPending] = useState(false);
  const [exitReport, setExitReport] = useState<{ proceed: () => void }>();
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLFormElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const searching = !!query.trim();
  const entries = settingsIndex({
    edition: EDITION, hasMeproUrl: !!settings.meproUrl, jiraConnected: !!jira,
    projects, profiles: agentProfiles, shortcuts,
  });
  const results = findSettings(entries, query);
  const focusTab = (id: Section) => tabs.current?.querySelector<HTMLButtonElement>("#pref-" + id)?.focus();
  const clearSearch = () => {
    setQuery("");
    search.current?.focus();
  };
  const leave = (proceed: () => void) => {
    setQuery("");
    if (section === "prompts" && promptGuard.current) return promptGuard.current(proceed);
    proceed();
    return true;
  };
  const flushChanges = () => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    onSave(buildRef.current());
  };
  const exit = (proceed: () => void) => {
    const finish = () => leave(() => { flushChanges(); proceed(); });
    if (!reportPending) return finish();
    setExitReport({ proceed: finish });
    return false;
  };
  const back = () => exit(onCancel);
  useLayoutEffect(() => {
    if (!leaveRef) return;
    leaveRef.current = exit;
    return () => { leaveRef.current = null; };
  });
  const choose = (id: Section, hit?: SettingTarget) => {
    const go = () => {
      const panel = hit?.id === "claude-args" || hit?.id === "codex-args" ? "arguments" : hit?.service;
      // O resultado clicado desaparece. O diálogo deve devolver o foco à busca.
      if (panel) search.current?.focus();
      setQuery("");
      setSection(id);
      setOpen(panel ?? null);
      setTarget(hit ?? null);
      setPromptRequest(hit?.origin ? { origin: hit.origin } : undefined);
      if (!hit) focusTab(id);
      if (content.current) content.current.scrollTop = 0;
    };
    if (section === id) go();
    else leave(go);
  };
  useLayoutEffect(() => { focusTab(start); }, []);
  const lastStart = useRef(requestKey);
  useLayoutEffect(() => {
    if (lastStart.current === requestKey) return;
    lastStart.current = requestKey;
    choose(start);
  }, [requestKey]);
  useLayoutEffect(() => {
    if (!target || target.origin || section !== target.section) return;
    const hit = entries.find(e => targetId(e) === targetId(target));
    setTarget(null);
    if (!hit) { focusTab(section); return; }
    const id = hit.item ? hit.item + "-" + hit.id : hit.service === hit.id ? "int-" + hit.id : hit.id;
    const root = content.current!;
    const el = id === "theme" ? root.querySelector<HTMLElement>('input[name="theme"]:checked')
      : id === "default-view" ? root.querySelector<HTMLElement>(".segmented [aria-pressed=true]")
      : document.getElementById(id);
    if (!el || !root.contains(el)) { focusTab(section); return; }
    const details = id === "privacy" ? el.querySelector("details") : el.closest("details");
    if (details) details.open = true;
    const field = hit.service === hit.id ? document.getElementById(id + "-body")
      : el instanceof HTMLSelectElement && el.disabled ? el.closest("details")?.querySelector("summary") : el;
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "nearest" });
    const row = field?.closest<HTMLElement>(".set-row, .pref-line, .theme-option, .integration-body, .shortcut-row, details") ?? field;
    if (row && field) {
      row.dataset.found = "";
      field.addEventListener("blur", () => delete row.dataset.found, { once: true });
    }
  }, [target, section]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open], .popover, .app[data-sidebar-overlay]")) return;
      const editing = e.target instanceof HTMLElement && e.target.closest("input, select, textarea, [contenteditable=true]");
      const question = content.current?.querySelector<HTMLElement>('[role="alertdialog"]');
      if (e.key === "/" && !editing && !question && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        search.current?.focus();
      }
      if (e.key !== "Escape" || e.repeat) return;
      if (searching) { e.preventDefault(); clearSearch(); return; }
      if (question) {
        e.preventDefault();
        question.querySelector<HTMLButtonElement>("[data-resume], .set-confirm .btn-ghost")?.click();
        return;
      }
      if (editing && e.target !== search.current) return;
      e.preventDefault();
      back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const connections = {
    github: (
            <ForgeConnect
              kind="github"
              open={open === "github"}
              onToggle={() => toggle("github")}
              url={githubUrl}
              onUrl={setGithubUrl}
              savedUrl={settings.githubUrl}
              info={github}
              onChange={(info) => onGithub(info, clean(githubUrl, DEFAULT_GITHUB_URL))}
              mcp={mcpCheck(
                "github",
                "Dar o MCP do GitHub ao Claude das sessões",
                <>Só se você ainda não tem um no Claude Code (o seu sempre vale mais). Usa este token; para comentar ou abrir PR, ele precisa de escrita.</>,
              )}
            />
    ),
    gitlab: (
            <ForgeConnect
              kind="gitlab"
              open={open === "gitlab"}
              onToggle={() => toggle("gitlab")}
              url={gitlabUrl}
              onUrl={setGitlabUrl}
              savedUrl={settings.gitlabUrl}
              info={gitlab}
              onChange={(info) => onGitlab(info, clean(gitlabUrl, DEFAULT_GITLAB_URL))}
              links={<div className="set-buttons">{onMrs && <button type="button" className="link-btn" onClick={onMrs}>Ver MRs</button>}<button type="button" className="link-btn" onClick={onAutomations}>Ver Automações</button></div>}
              mcp={mcpCheck(
                "gitlab",
                "Dar o MCP do GitLab ao Claude das sessões",
                <>Só se você ainda não tem um no Claude Code. Na primeira sessão, digite <span className="mono">/mcp</span>, escolha <span className="mono">gitlab</span> e autorize no navegador.</>,
              )}
            />
    ),
    builds: (
      <>
            <BuildServerConnect kind="teamcity" open={open === "teamcity"} onToggle={() => toggle("teamcity")} savedUrl={settings.teamcityUrl} info={teamcity} onChange={onTeamcity} />
            <BuildServerConnect kind="jenkins" open={open === "jenkins"} onToggle={() => toggle("jenkins")} savedUrl={settings.jenkinsUrl} info={jenkins} onChange={onJenkins} />
      </>
    ),
    jira: (
            <JiraConnect
              open={open === "jira"}
              onToggle={() => toggle("jira")}
              url={jiraUrl}
              onUrl={setJiraUrl}
              savedUrl={settings.jiraUrl}
              info={jira}
              onChange={(info) => onJira(info, clean(jiraUrl, ""))}
              advanced={
                <>
                  {mcpCheck(
                    "jira",
                    "Dar o MCP do Jira ao Claude das sessões",
                    <>Só Jira Cloud, e só se você ainda não tem um. Na primeira sessão, digite <span className="mono">/mcp</span>, escolha <span className="mono">atlassian</span> e autorize no navegador.</>,
                  )}
                  {(!hasMepro || jira) && keySourceField}
                </>
              }
            />
    ),
    // ME.PRO é o tracker da ME: no Maestro pessoal só aparece se já tiver endereço salvo.
    mepro: (EDITION.mepro || settings.meproUrl) && (
            <Integration
              id="mepro"
              name="ME.PRO"
              purpose="Cards, status na página Tarefas e commits"
              status={mepro ? { ok: true, text: "Conectado" } : { ok: false, text: "Sem token" }}
              action="Editar"
              open={open === "mepro"}
              onToggle={() => toggle("mepro")}
            >
              <MeproToken connected={mepro} onChange={onMepro} />
              {EDITION.mepro && <div id="privacy" tabIndex={-1}><ReviewPrivacySettings /></div>}
              {mepro && <>
              <p className="muted small hint">
                Mover o card sozinho ou perguntar antes é escolha sua, em{" "}
                <button type="button" className="link-btn" onClick={onAutomations}>
                  Automações
                </button>
                . No GitLab, só MRs de sua autoria movem o card, e o app pede confirmação quando não encontra o MR da branch reutilizada ou o encontra já mergeado.
              </p>
              <details className="hint-more">
                <summary>Ver os status de cada passo</summary>
                <p className="muted small hint">
                  Abrir a aba leva o card de um status "a fazer" (To Do, Tarefas pendentes, Ready for Development…) para {IN_DEV}; abrir o MR (fora de rascunho), para {CODE_REVIEW} no PD e no PF ou {IN_REVIEW} nas tarefas; mergear, para {WAITING_BUILD}; e, quando o ME.PRO mostra um deploy no trunk depois do merge, o app pergunta se move para {READY_TESTING}, mesmo no "Mover sozinho". Quando todas as tarefas de um Bug ou de uma tarefa do PD chegam ao mesmo status, o app pergunta se move o pai também. Card com o QA ou o suporte (Return QA, Devolvido Solicitante, STG, Preparation For Production) não é mexido. O tempo continua só no commit.
                </p>
              </details>
              </>}
              <label htmlFor="mepro-url">Endereço</label>
              <input id="mepro-url" className="mono" placeholder={DEFAULT_MEPRO_URL} value={meproUrl} onChange={(e) => setMeproUrl(e.target.value)} />
              <p className="muted small hint">O Claude lê o card pelo conector ME.PRO da conta dele; o token acima é só do app.</p>
              <label htmlFor="team-tag">Sigla do time nos commits</label>
              <input id="team-tag" className="mono" placeholder="Ex.: APIA" value={teamTag} onChange={(e) => setTeamTag(e.target.value)} />
              <CommitExample tag={teamTag} />
              {!jira && keySourceField}
            </Integration>
            ),
  };
  const c = connections;
  const services = [gitlab, github, jira, ...(hasMepro ? [mepro] : [])];
  const total = (items: unknown[]) => <small>{items.filter(Boolean).length} de {items.length} conectados</small>;

  return (
    <div className="dialog settings-page pref-hub">
      <PageHeader title="Configurações" railOnly={railOnly} mark={
        <button type="button" className="icon-btn" aria-label="Voltar" data-tip="Voltar (Esc)" data-tip-side="below-start" onClick={back}>
          <BackIcon />
        </button>
      } />
      <div className="workspace-frame">
        <div className="pref-toolbar">
          <nav ref={tabs} className="settings-nav" role="tablist" aria-label="Seções das configurações">
            {SECTIONS.map(([id, label], index) => (
              <button key={id} id={"pref-" + id} type="button" role="tab" aria-selected={section === id}
                aria-controls="pref-content" tabIndex={section === id ? 0 : -1}
                onKeyDown={e => {
                  const n = SECTIONS.length;
                  const next = e.key === "ArrowRight" ? (index + 1) % n : e.key === "ArrowLeft" ? (index + n - 1) % n :
                    e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
                  if (next !== null) { e.preventDefault(); choose(SECTIONS[next][0]); }
                }}
                onClick={() => choose(id)}>{id === "projects" ? "Projetos" : label}</button>
            ))}
          </nav>
          <div className="pref-search">
            <Search size={15} />
            <input type="search" ref={search} placeholder="Buscar ajuste" aria-label="Buscar ajuste"
              value={query} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape" && query) { e.preventDefault(); clearSearch(); }
                if (e.key !== "Enter" && e.key !== "ArrowDown") return;
                e.preventDefault();
                if (e.repeat) return;
                const first = content.current?.querySelector<HTMLButtonElement>(".pref-results .pref-line");
                if (e.key === "Enter") first?.click();
                else first?.focus();
              }} />
            {query ? <button type="button" aria-label="Limpar busca" onClick={clearSearch}><X size={15} /></button> : <kbd>/</kbd>}
          </div>
        </div>
        <form className="settings-content" ref={content} onSubmit={e => e.preventDefault()}>
          {searching && <section className="pref-results" aria-label="Resultados da busca">
            <h3 className="set-group-title" role="status">{results.length ? "Resultados da busca" : "Nenhum ajuste encontrado."}</h3>
            {results.map(hit => (
              <button type="button" className="pref-line" key={targetId(hit)}
                onClick={() => choose(hit.section, hit)}>
                <span><b>{hit.title}</b><small>{SECTIONS.find(([id]) => id === hit.section)?.[1]}{hit.service && hit.service !== hit.id ? " · " + (hit.service === "mepro" ? "ME.PRO" : "Jira") : ""}</small></span>
                <ChevronRight size={16} />
              </button>
            ))}
          </section>}
          <div role="tabpanel" className="pref-content" data-tab={section} id="pref-content" aria-labelledby={"pref-" + section} hidden={searching}>


        {section === "general" && <>
          <ThemePicker
            value={theme}
            onChange={(next) => {
              setTheme(next);
              applyTheme(next);
            }}
          />
          <Group title="Abertura e sessões">
            <Row icon={<PanelsTopLeft />} label="Ao abrir o Maestro" hint="Escolha quando retomar as sessões da última vez." htmlFor="resume-mode" tip="As conversas continuam de onde pararam, com o mesmo modelo e modo. Retomar só ao abrir a aba deixa o app leve.">
              <select id="resume-mode" value={resumeMode} onChange={(e) => setResumeMode(e.target.value as ResumeMode)}>
                {RESUME_MODES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Row>

            <Row icon={<SquareTerminal />} label="Abrir tarefa nova em" hint={`Alterne a qualquer momento com ${shortcutLabel("M")}.`} labelId="default-view-label" tip={`O mesmo Claude nos dois. Troque em cada aba com ${shortcutLabel("M")}.`}>
              <div className="segmented" role="group" aria-labelledby="default-view-label">
                {(
                  [
                    ["chat", "Conversa"],
                    ["terminal", "Terminal"],
                  ] as const
                ).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={defaultView === id} onClick={() => setDefaultView(id)}>
                    {label}
                  </button>
                ))}
              </div>
            </Row>
            <Row icon={<Bell />} label="Notificações" htmlFor="notify" hint="Quando uma sessão fora da tela terminar ou precisar de você.">
              <input id="notify" type="checkbox" className="switch" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            </Row>
          </Group>
        </>}

        {section === "agents" && <>
          <Group title={<>Padrões dos agentes <small>Para novas tarefas</small></>}>
            <div className="pref-agent pref-labels"><span>Agente</span><span>Modelo</span><span>Esforço</span></div>
            <div className="pref-agent">
              <div><Bot /><span>Claude<small>Sessões de tarefa</small></span></div>
              <select aria-label="Modelo do Claude" id="default-model" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">O da sua conta</option>
                {MODELS.map((m) => (
                  <option key={m.alias} value={m.alias}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select aria-label="Esforço do Claude" id="default-effort" value={effort} onChange={(e) => setEffort(e.target.value)}>
                <option value="">Padrão do modelo</option>
                {EFFORTS.map((e) => (
                  <option key={e.level} value={e.level}>
                    {e.label}
                  </option>
                ))}
              </select>
            </div>
            {hasMepro && <div className="pref-agent">
              <div><Workflow /><span>Maestro de PDD<small>Coordenação das histórias</small></span></div>
              <select aria-label="Modelo do Maestro de PDD" id="maestro-model" value={maestroModel} onChange={(e) => setMaestroModel(e.target.value)}>
                <option value="">O das sessões</option>
                {MODELS.map((m) => (
                  <option key={m.alias} value={m.alias}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select aria-label="Esforço do Maestro de PDD" id="maestro-effort" value={maestroEffort} onChange={(e) => setMaestroEffort(e.target.value)}>
                <option value="">O das sessões</option>
                {EFFORTS.map((e) => (
                  <option key={e.level} value={e.level}>
                    {e.label}
                  </option>
                ))}
              </select>
            </div>}
            <Row icon={<ShieldCheck />} label="Permissões do Claude" htmlFor="default-mode" hint="O que o Claude faz sem perguntar." tip="A Nova tarefa troca por tarefa; numa aba aberta, troque pelo cabeçalho.">
              <select id="default-mode" value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
                {LAUNCH_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </Row>
            {permissionMode === "bypassPermissions" && <p className="small hint warning-text">{BYPASS_WARNING}</p>}
          </Group>

          {EDITION.codex && (
            <Group title="Codex">
              <Row label="Modelo" htmlFor="codex-model" hint="Das abas novas do Codex. Vazio = o do config.toml dele.">
                <input id="codex-model" className="mono" placeholder="Do config.toml" value={codexModel} onChange={(e) => setCodexModel(e.target.value)} />
              </Row>
              <Row label="Esforço" htmlFor="codex-effort">
                <select id="codex-effort" value={codexEffort} onChange={(e) => setCodexEffort(e.target.value)}>
                  <option value="">Do config.toml</option>
                  {CODEX_EFFORTS.map((e) => (
                    <option key={e.level} value={e.level}>
                      {e.label}
                    </option>
                  ))}
                </select>
              </Row>
              <Row
                label="Status pelos hooks"
                htmlFor="codex-hooks"
                hint="O Codex só roda hooks revisados no /hooks. Ligado, as abas abrem com --dangerously-bypass-hook-trust para os hooks de status do Maestro rodarem; isso também roda hooks seus ainda não revisados. Desligado, a aba funciona, mas sem status na página Tarefas."
              >
                <input id="codex-hooks" type="checkbox" className="switch" checked={codexHookTrust} onChange={(e) => setCodexHookTrust(e.target.checked)} />
              </Row>
            </Group>
          )}


          <AgentProfiles profiles={agentProfiles} onChange={setAgentProfiles} />
          <section className="set-group"><h3 className="set-group-title">Outros ajustes</h3>
            <Row icon={<Workflow />} label="Correção automática" hint={`Comentários, CI${EDITION.mepro ? ", QA" : ""} e conflitos seguem as regras de Automações.`}>
              <button id="automations" type="button" className="btn btn-small btn-ghost" onClick={onAutomations}>Ver Automações</button>
            </Row>
            <button type="button" id="advanced-args" className="pref-line" aria-haspopup="dialog" onClick={() => setOpen("arguments")}>
              <SquareTerminal size={18} />
              <span><b>Argumentos extras do Claude Code{EDITION.codex && " e do Codex"}</b><small>Incluídos nas novas sessões.</small></span>
              <ChevronRight size={16} />
            </button>
            <SettingsSheet title="Argumentos extras" icon={<SquareTerminal size={18} />} open={open === "arguments"} onClose={() => setOpen(null)}>
              <Row label="Claude Code" htmlFor="claude-args" stack>
                <input id="claude-args" className="mono" placeholder="Ex.: --verbose" value={claudeArgs} onChange={e => setClaudeArgs(e.target.value)} />
              </Row>
              {EDITION.codex && (
                <Row label="Codex" htmlFor="codex-args" stack>
                  <input id="codex-args" className="mono" placeholder="Ex.: --search" value={codexArgs} onChange={e => setCodexArgs(e.target.value)} />
                </Row>
              )}
              <p className="set-hint">Salvamento automático. Os argumentos valem apenas para novas sessões.</p>
              <footer><button type="button" className="btn btn-small btn-ghost" onClick={() => setOpen(null)}>Fechar</button></footer>
            </SettingsSheet>
          </section>
        </>}

        {section === "prompts" && <PromptTemplates request={promptRequest} guard={promptGuard} mepro={hasMepro} />}

        {section === "projects" && <>
          <section className="set-group">
            <div className="pref-heading"><h3 className="set-group-title">Projetos</h3>
              <button id="add-project" type="button" className="link-btn" onClick={onAddProject}><PlusIcon /> Adicionar projetos…</button>
            </div>
            <div className="set-rows">
              {projects.map((p) => (
                <Row key={p.id} label={<span className="set-project"><Monogram project={p} size={20} /> {p.name}</span>} hint={<span className="mono set-clip" title={p.path}>{p.path}</span>}>
                  <button id={"project-" + p.id} type="button" className="btn btn-small btn-ghost" aria-label={`Editar o projeto ${p.name}`} onClick={() => onEditProject(p.id)}>Editar</button>
                </Row>
              ))}
              {projects.length === 0 && <p className="set-empty">Nenhum projeto ainda. Adicione a pasta de um repositório, ou uma pasta com vários.</p>}
            </div>

          </section>
          <Group title={<>Pasta das worktrees <small>Para novas worktrees</small></>}>
            <Row
              label="Caminho padrão"
              htmlFor="wt-template"
              hint={
                <>
                  <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome) e <span className="mono">{"{repo}"}</span> o repositório. A receita do projeto pode escolher outra pasta.
                </>
              }
              tip="Cada projeto pode ter a sua, em Editar."
              stack
            >
              <input id="wt-template" className="mono" placeholder={DEFAULT_WORKTREE_TEMPLATE} value={worktreeTemplate} onChange={(e) => setWorktreeTemplate(e.target.value)} />
            </Row>
            <WorktreeExample template={worktreeTemplate} mepro={hasMepro} />
          </Group>
        </>}

        {/* Conexões e Suporte continuam montadas: um token ou um relato começado não se perde ao olhar outra seção. */}
        <div hidden={section !== "connections"}>
          <ConnectionSheets.Provider value>
            <div className="integrations">
              <h3 className="set-group-title">Tarefas e código {total(services)}</h3>
              {c.mepro}{c.gitlab}{c.github}{c.jira}
              <h3 className="set-group-title">Builds {total([teamcity, jenkins])}</h3>
              {c.builds}
              <p className="pref-note">Os tokens ficam no cofre do sistema. Conecte só o que você usa.</p>
            </div>
          </ConnectionSheets.Provider>
        </div>

        {section === "shortcuts" && shortcutGroups.map(([title, positions]) => (
          <section className="set-group" key={title}>
            <h3 className="set-group-title">{title}</h3>
            <dl className="shortcuts">
              {positions.map(i => {
                const { id, title, keys } = shortcuts[i];
                return <div className="shortcut-row" key={id} id={id} tabIndex={-1}>
                  <dt>{title}</dt>
                  <dd>{keys.split("+").map(key => <kbd key={key}>{key}</kbd>)}</dd>
                </div>;
              })}
            </dl>
          </section>
        ))}
        <div hidden={section !== "support"} className="pref-support">

          <Group title="Versões e atualizações">
            <Row
              icon={<Monitor />} label={`${EDITION.name} ${version}`}
              hint={
                <span className={update.kind === "error" ? "error" : undefined}>
                  {update.kind === "latest"
                    ? "Você já está na versão mais recente."
                    : update.kind === "available"
                      ? `A versão ${update.info.version} está disponível. Instale pela faixa de status, embaixo.`
                      : update.kind === "installing"
                        ? `Baixando a versão ${update.info.version}. O app reinicia quando terminar.`
                        : update.kind === "error"
                          ? update.message
                          : "Procura sozinho a cada 6 horas e só instala quando você confirma."}
                </span>
              }
            >
              <button type="button" className="btn btn-small btn-ghost" id="version" disabled={update.kind === "checking" || update.kind === "installing"} onClick={() => void checkUpdate()}>
                {update.kind === "checking" ? "Procurando…" : "Procurar atualização"}
              </button>
            </Row>
            <Row
              icon={<GitBranch />} label="Canal de atualização"
              htmlFor="update-channel"
              hint="No Beta você recebe as novidades antes, para testar. Voltar ao Estável vale a partir da próxima versão estável."
              tip="As versões beta podem ter defeitos. Quando sai a versão estável, ela chega nos dois canais."
            >
              <select id="update-channel" value={effectiveChannel(updateChannel, version)} onChange={(e) => setUpdateChannel(e.target.value as UpdateChannel)}>
                {UPDATE_CHANNELS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Row>
            <ClaudeVersion active={section === "support"} />
          </Group>
          <SupportCenter onPending={setReportPending}
            version={version}
            integrations={{
              github: !!github, gitlab: !!gitlab, jira: !!jira, teamcity: !!teamcity, jenkins: !!jenkins,
              mepro: EDITION.mepro || settings.meproUrl || mepro ? mepro : undefined,
            }}
          >
            <Row label="Configuração inicial" hint="Ambiente, conexões, projetos e preferências.">
              <button type="button" className="btn btn-small btn-ghost" id="onboarding" onClick={() => exit(onOnboarding)}>Abrir de novo</button>
            </Row>
          </SupportCenter>
        </div>
          </div>
        </form>
      </div>
      {exitReport && <SettingsSheet title="Descartar o relato?" open onClose={() => setExitReport(undefined)}>
        <p>O texto de Suporte fica só nesta página. Se sair agora, o rascunho será descartado.</p>
        <div className="set-buttons">
          <button type="button" className="btn" data-initial-focus onClick={() => setExitReport(undefined)}>Continuar editando</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setExitReport(undefined); exitReport.proceed(); }}>Descartar e sair</button>
        </div>
      </SettingsSheet>}
    </div>
  );
}

/** Uma linha da lista de integrações: nome, para que serve, estado e um botão que abre os detalhes logo abaixo. */
export function Integration(p: {
  id: string;
  name: string;
  purpose: string;
  status: { ok: boolean; text: string };
  action?: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const sheet = useContext(ConnectionSheets);
  const logo = (
    <span className="pref-logo" data-service={p.id} aria-hidden="true">
      {p.id === "gitlab" ? <Brand of="gitlab" size={22} /> : p.id === "mepro" ? <MeMark size={21} /> :
        ({ github: "GH", jira: "JR", teamcity: "TC", jenkins: "JK" } as Record<string, string>)[p.id]}
    </span>
  );
  const action = p.open ? "Fechar" : (p.action ?? (p.status.ok ? "Gerenciar" : "Conectar"));
  return (
    <section className={`integration${p.open ? " open" : ""}`} aria-labelledby={`int-${p.id}`}>
      <div className="integration-head">
        {sheet && logo}
        <div className="integration-text">
          <span id={`int-${p.id}`} className="integration-name">
            {p.name}
          </span>
          <span className="muted small">{p.purpose}</span>
        </div>
        <span className={`integration-status ${p.status.ok ? "ok" : "off"}`} title={p.status.text}>
          <span className="dot" aria-hidden="true" />
          {p.status.text}
        </span>
        <button
          type="button"
          className="btn btn-small btn-ghost"
          aria-label={sheet ? action + " " + p.name : undefined}
          aria-expanded={p.open}
          aria-controls={`int-${p.id}-body`}
          onClick={p.onToggle}
        >
          {sheet ? <ChevronRight size={16} /> : action}
        </button>
      </div>
      {sheet ? (
        <SettingsSheet title={p.name} icon={logo} open={p.open} onClose={p.onToggle}>
          <div tabIndex={-1} id={`int-${p.id}-body`} className="integration-body">
            <div className="pref-account">
              <span><b>Conta</b><small>{p.purpose}</small></span>
              <span data-connected={p.status.ok || undefined}>{p.status.text}</span>
            </div>
            {p.children}
          </div>
          <footer><button type="button" className="btn btn-small btn-ghost" onClick={p.onToggle}>Fechar</button></footer>
        </SettingsSheet>
      ) : p.open && (
        <div id={`int-${p.id}-body`} className="integration-body">
          {p.children}
        </div>
      )}
    </section>
  );
}

/** Opções que quase ninguém mexe ficam recolhidas. */
function Advanced(p: { children: React.ReactNode }) {
  return (
    <details className="advanced">
      <summary>Avançado</summary>
      <div className="advanced-body">{p.children}</div>
    </details>
  );
}

const FORGE = {
  github: {
    name: "GitHub",
    purpose: "PRs, checks e reviews na página Tarefas",
    server: "GitHub Enterprise",
    fallback: DEFAULT_GITHUB_URL,
    placeholder: "github_pat_… ou ghp_…",
    tokenUrl: (base: string) =>
      base === DEFAULT_GITHUB_URL
        ? "https://github.com/settings/personal-access-tokens/new?name=maestro&pull_requests=read&checks=read&statuses=read&actions=read"
        : `${base}/settings/tokens/new?description=maestro&scopes=repo`,
    help: "O link já abre com as permissões de leitura certas.",
  },
  gitlab: {
    name: "GitLab",
    purpose: "MRs, pipelines e reviews na página Tarefas",
    server: "GitLab da empresa",
    fallback: DEFAULT_GITLAB_URL,
    placeholder: "glpat-…",
    tokenUrl: (base: string) => `${base}/-/user_settings/personal_access_tokens?name=maestro&scopes=api`,
    help: "O link já abre com api marcado: além de ler os MRs, deixa o Claude responder e resolver os comentários, sempre com a sua confirmação. Só read_api também funciona, sem responder.",
  },
} as const;

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** GitHub ou GitLab: token primeiro; servidor próprio e MCP em Avançado. */
export function ForgeConnect(p: {
  kind: "github" | "gitlab";
  open: boolean;
  onToggle: () => void;
  url: string;
  onUrl: (url: string) => void;
  savedUrl: string;
  info: TokenInfo | null;
  onChange: (info: TokenInfo | null) => void;
  mcp: React.ReactNode;
  links?: React.ReactNode;
}) {
  const f = FORGE[p.kind];
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = p.url.trim().replace(/\/+$/, "") || f.fallback;
  const custom = baseUrl !== f.fallback;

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
  // api é o que deixa responder os fios do MR; além disso, o token pode mais do que o app usa.
  const extraScopes = p.kind === "gitlab" && p.info ? p.info.scopes.filter((s) => s !== "read_api" && s !== "api") : [];
  const readOnly = p.kind === "gitlab" && !!p.info && p.info.scopes.length > 0 && !p.info.scopes.includes("api");
  const who = p.info?.username ? `@${p.info.username}` : "Conectado";
  const status = p.info
    ? { ok: true, text: custom ? `${who} · ${host(baseUrl)}` : who }
    : { ok: false, text: "Não conectado" };

  return (
    <Integration id={p.kind} name={f.name} purpose={f.purpose} status={status} open={p.open} onToggle={p.onToggle}>
      {p.info ? (
        <>
          <div className="forge-status">
            <span className="muted">
              {p.info.scopes.length > 0 ? `Permissões: ${p.info.scopes.join(", ")}` : "Token fine-grained"}
              {p.info.expiresAt && ` · vence em ${new Date(`${p.info.expiresAt}T12:00:00`).toLocaleDateString("pt-BR")}`}
            </span>
            <span className="spacer" />
            <button type="button" className="link-btn" onClick={disconnect}>
              Desconectar
            </button>
          </div>
          {warning && <p className="warning hint">{warning}. Crie outro e conecte de novo.</p>}
          {extraScopes.length > 0 && (
            <p className="warning hint">Este token pode mais do que precisa ({extraScopes.join(", ")}). O app usa só api (ou read_api).</p>
          )}
          {readOnly && (
            <p className="muted small hint">
              Só leitura: o Claude não responde os comentários do MR.{" "}
              <button type="button" className="link-btn" onClick={() => openUrl(f.tokenUrl(baseUrl))}>
                Criar um token com api
              </button>{" "}
              e conectar de novo deixa ele responder, sempre com a sua confirmação.
            </p>
          )}
        </>
      ) : (
        <>
          {p.kind === "github" && (
            <>
              <button type="button" className="btn btn-primary integration-cta" onClick={fromCli} disabled={busy}>
                Usar o login do GitHub CLI (gh)
              </button>
              <p className="muted small hint">Se você já rodou <span className="mono">gh auth login</span>, é só clicar. Ou cole um token:</p>
            </>
          )}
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
            <button type="button" className={`btn ${p.kind === "github" ? "" : "btn-primary"}`} disabled={!token.trim() || busy} onClick={() => connect()}>
              {busy ? "Conferindo…" : "Conectar"}
            </button>
          </div>
          <p className="muted small hint">
            <button type="button" className="link-btn" onClick={() => openUrl(f.tokenUrl(baseUrl))}>
              Criar um token{custom ? ` em ${host(baseUrl)}` : ""}
            </button>
            . {f.help}
          </p>
          {error && <p className="error hint">{error}</p>}
        </>
      )}
      <Advanced>
        <label htmlFor={`${p.kind}-url`}>Endereço ({f.server})</label>
        <input id={`${p.kind}-url`} className="mono" placeholder={f.fallback} value={p.url} onChange={(e) => p.onUrl(e.target.value)} disabled={p.info !== null} />
        <p className="muted small hint">{p.info ? "Para trocar, desconecte antes." : `Deixe vazio para ${host(f.fallback)}.`}</p>
        {p.mcp}
      </Advanced>
      {p.links}
    </Integration>
  );
}

/** ME.PRO: token pessoal (mepro_pat_…), guardado no cofre do sistema. */
export function MeproToken(p: { connected: boolean; onChange: (connected: boolean) => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("mepro_connect", { token });
      setToken("");
      p.onChange(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    await invoke("mepro_disconnect").catch(() => {});
    p.onChange(false);
  };
  if (p.connected)
    return (
      <div className="forge-status">
        <span className="muted">Token guardado no cofre do sistema</span>
        <span className="spacer" />
        <button type="button" className="link-btn" onClick={disconnect}>
          Desconectar
        </button>
      </div>
    );
  return (
    <>
      <label htmlFor="mepro-token">Token pessoal</label>
      <div className="row">
        <input id="mepro-token" type="password" className="mono grow" placeholder="mepro_pat_…" value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
        <button type="button" className="btn btn-primary" disabled={!token.trim() || busy} onClick={connect}>
          {busy ? "Conferindo…" : "Conectar"}
        </button>
      </div>
      <p className="muted small hint">
        <button type="button" className="link-btn" onClick={() => openUrl("https://me.pro.mercadoe.rocks/tokens-de-api")}>
          Criar um token
        </button>
      </p>
      {error && <p className="error hint">{error}</p>}
    </>
  );
}

/** Jira: endereço + e-mail e API token no Cloud, só o token pessoal no Server/Data Center. */
export function JiraConnect(p: {
  open: boolean;
  onToggle: () => void;
  url: string;
  onUrl: (url: string) => void;
  savedUrl: string;
  info: TokenInfo | null;
  onChange: (info: TokenInfo | null) => void;
  advanced: React.ReactNode;
}) {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = p.url.trim().replace(/\/+$/, "");
  const cloud = /\.atlassian\.net$/i.test(host(baseUrl));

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

  const who = p.info?.name || p.info?.username;
  const status = p.info ? { ok: true, text: who ? `${who} · ${host(p.savedUrl)}` : host(p.savedUrl) } : { ok: false, text: "Não conectado" };

  return (
    <Integration id="jira" name="Jira" purpose="Comece uma tarefa a partir de uma issue" status={status} open={p.open} onToggle={p.onToggle}>
      {p.info ? (
        <div className="forge-status">
          <span className="muted">{p.savedUrl}</span>
          <span className="spacer" />
          <button type="button" className="link-btn" onClick={disconnect}>
            Desconectar
          </button>
        </div>
      ) : (
        <>
          <label htmlFor="jira-url">Endereço do Jira</label>
          <input id="jira-url" className="mono" placeholder="https://sua-empresa.atlassian.net" value={p.url} onChange={(e) => p.onUrl(e.target.value)} />
          {baseUrl && (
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
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    openUrl(
                      cloud
                        ? "https://id.atlassian.com/manage-profile/security/api-tokens"
                        : `${baseUrl}/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens`,
                    )
                  }
                >
                  Criar um token
                </button>
                . O app só lê as issues.
              </p>
              {error && <p className="error hint">{error}</p>}
            </>
          )}
        </>
      )}
      <Advanced>{p.advanced}</Advanced>
    </Integration>
  );
}

const BUILD_SERVER = {
  teamcity: {
    name: "TeamCity",
    placeholder: "https://teamcity.sua-empresa.com",
    tokenLabel: "Token de acesso",
    tokenUrl: (base: string) => `${base}/profile.html?item=accessTokens`,
    tokenHelp: "Em Perfil › Access Tokens. O app só lê os builds.",
  },
  jenkins: {
    name: "Jenkins",
    placeholder: "https://jenkins.sua-empresa.com",
    tokenLabel: "API token",
    tokenUrl: (base: string) => `${base}/me/configure`,
    tokenHelp: "Em seu usuário › Configurar (ou Segurança) › API Token. O app só lê os builds.",
  },
} as const;

/**
 * TeamCity ou Jenkins: endereço + token (no Jenkins, também o usuário). Os
 * jobs de cada projeto ficam nas configurações do projeto.
 */
function BuildServerConnect(p: {
  kind: "teamcity" | "jenkins";
  open: boolean;
  onToggle: () => void;
  savedUrl: string;
  info: TokenInfo | null;
  onChange: (info: TokenInfo | null, url: string) => void;
}) {
  const f = BUILD_SERVER[p.kind];
  const [url, setUrl] = useState(p.savedUrl);
  const [user, setUser] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = url.trim().replace(/\/+$/, "");
  const jenkins = p.kind === "jenkins";

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const info = await invoke<TokenInfo>(`${p.kind}_connect`, jenkins ? { baseUrl, user: user.trim(), token } : { baseUrl, token });
      setToken("");
      p.onChange(info, baseUrl);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    await invoke(`${p.kind}_disconnect`, { baseUrl: p.savedUrl }).catch(() => {});
    p.onChange(null, p.savedUrl);
  };

  const who = p.info?.username || p.info?.name;
  const status = p.info ? { ok: true, text: who ? `${who} · ${host(p.savedUrl)}` : host(p.savedUrl) } : { ok: false, text: "Não conectado" };

  return (
    <Integration id={p.kind} name={f.name} purpose="Builds da branch na página Tarefas" status={status} open={p.open} onToggle={p.onToggle}>
      {p.info ? (
        <>
          <div className="forge-status">
            <span className="muted">{p.savedUrl}</span>
            <span className="spacer" />
            <button type="button" className="link-btn" onClick={disconnect}>
              Desconectar
            </button>
          </div>
          <p className="muted small hint">Diga quais {jenkins ? "jobs" : "configurações de build"} acompanhar em cada projeto, em Projetos e worktrees › Editar.</p>
        </>
      ) : (
        <>
          <label htmlFor={`${p.kind}-url`}>Endereço do {f.name}</label>
          <input id={`${p.kind}-url`} className="mono" placeholder={f.placeholder} value={url} onChange={(e) => setUrl(e.target.value)} />
          {baseUrl && (
            <>
              {jenkins && (
                <>
                  <label htmlFor="jenkins-user">Usuário</label>
                  <input id="jenkins-user" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
                </>
              )}
              <label htmlFor={`${p.kind}-token`}>{f.tokenLabel}</label>
              <div className="row">
                <input id={`${p.kind}-token`} type="password" className="mono grow" value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
                <button type="button" className="btn btn-primary" disabled={!token.trim() || (jenkins && !user.trim()) || busy} onClick={connect}>
                  {busy ? "Conferindo…" : "Conectar"}
                </button>
              </div>
              <p className="muted small hint">
                <button type="button" className="link-btn" onClick={() => openUrl(f.tokenUrl(baseUrl))}>
                  Criar um token
                </button>
                . {f.tokenHelp}
              </p>
              {error && <p className="error hint">{error}</p>}
            </>
          )}
        </>
      )}
    </Integration>
  );
}
