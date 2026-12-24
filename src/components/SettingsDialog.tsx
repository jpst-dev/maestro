import { readProfiles } from "../lib/agentProfiles";
import { AgentProfiles } from "./AgentProfiles";
import { PromptTemplates, type LeaveGuard } from "./PromptTemplates";
import { useEffect, useRef, useState } from "react";
import { RESUME_MODES, type ResumeMode } from "../lib/restore";
import type { Settings } from "../lib/storage";
import { shortcutLabel } from "../lib/shortcuts";
import { DEFAULT_MEPRO_URL } from "../lib/source";
import { CODEX_EFFORTS } from "../lib/codex";
import { EDITION } from "../lib/edition";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { invoke } from "../lib/diagnostics";
import { SupportCenter } from "./SupportCenter";
import { ThemePicker } from "./ThemePicker";
import { applyTheme } from "../lib/theme";
import { EFFORTS, LAUNCH_MODES, MODELS } from "../lib/model";
import { BYPASS_WARNING, MODE_LABEL } from "../lib/chat";
import { FEEDBACK_HINT, FEEDBACK_MODES, type FeedbackMode } from "../lib/feedback";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getVersion } from "@tauri-apps/api/app";
import { UPDATE_CHANNELS, checkUpdate, effectiveChannel, useUpdate, type UpdateChannel } from "../lib/update";
import { AgentIcon, AttentionIcon, BackIcon, ClaudeIcon, FileIcon, InfoIcon, IntegrationsIcon, KeyboardIcon, NewTaskIcon, ThemeIcon } from "./Icons";
import { ReviewPrivacySettings } from "./ReviewContext";
import { CODE_REVIEW, IN_DEV, IN_REVIEW, MEPRO_FLOWS, READY_TESTING, WAITING_BUILD, type MeproFlow } from "../lib/mepro";
import { DEFAULT_GITHUB_URL, DEFAULT_GITLAB_URL, expiryWarning, type TokenInfo } from "../lib/board";

type Props = {
  /** Onde registrar a pergunta de saída, para quem fecha as Configurações por fora. */
  leaveRef?: React.MutableRefObject<LeaveGuard | null>;
  /** Seção em que as Configurações abrem. */
  start?: Section;
  settings: Settings;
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
  ["W", "Fechar a aba (na do Claude, a sessão)"],
  ["1…9", "Ir para a sessão 1 a 9"],
  ["M", "Alternar entre Conversa e Terminal"],
  ["U", "Ir para a próxima sessão que precisa de você"],
  ["E", "Mostrar só o que precisa de você"],
  ["B", "Alternar entre a tarefa e a página Tarefas"],
  ["O", "Mostrar ou esconder os Detalhes da tarefa"],
  ["P", "Buscar arquivo da sessão pelo nome"],
  ["L", "Recolher ou mostrar a barra lateral"],
];

/** Atalhos que não seguem o padrão Ctrl+Shift / Cmd. */
const FIXED_SHORTCUTS: [string, string][] = [
  ["Ctrl+Tab", "Próxima aba da sessão"],
  ["Ctrl+Shift+Tab", "Aba anterior da sessão"],
  ["Ctrl+Shift+`", "Novo terminal na pasta da sessão"],
];

export type Section = "general" | "profiles" | "prompts" | "sessions" | "tasks" | "integrations" | "shortcuts" | "support" | "about";
export const SECTIONS: [Section, string, () => React.ReactElement][] = [
  ["general", "Geral", ThemeIcon],
  ["sessions", "Sessões", ClaudeIcon],
  ["tasks", "Tarefas", NewTaskIcon],
  ["prompts", "Prompts", FileIcon],
  ["profiles", "Perfis de agentes", AgentIcon],
  ["integrations", "Integrações", IntegrationsIcon],
  ["shortcuts", "Atalhos", KeyboardIcon],
  ["support", "Suporte", AttentionIcon],
  ["about", "Sobre", InfoIcon],
];

/** Uma linha sob o título de cada seção: para que serve e quando a mudança vale. É o único lugar que diz isso. */
const SECTION_NOTE: Partial<Record<Section, string>> = {
  general: "Vale na hora, no app inteiro.",
  sessions: "Salvas na hora. Valem para as próximas sessões; as abertas não mudam.",
  tasks: "Salvas na hora. Valem para as próximas tarefas.",
  prompts: "O texto que abre cada tarefa, por origem. Só muda ao clicar em Salvar e vale para as próximas aberturas.",
  profiles: "Escolha um perfil na Nova tarefa para orientar o primeiro pedido. As mudanças são salvas na hora.",
  integrations: "Conecte só o que você usa. Os tokens ficam no cofre do sistema, nunca em arquivo.",
};

export function SettingsDialog({ settings, gitlab, onGitlab, jira, onJira, github, onGithub, teamcity, onTeamcity, jenkins, onJenkins, mepro, onMepro, onSave, onCancel, onOnboarding, leaveRef, start = "general" }: Props) {
  const ref = useRef<HTMLDivElement>(null);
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
  const [meproFlow, setMeproFlow] = useState(settings.meproFlow);
  const [worktreeTemplate, setWorktreeTemplate] = useState(settings.worktreeTemplate);
  const [gitlabUrl, setGitlabUrl] = useState(settings.gitlabUrl);
  const [githubUrl, setGithubUrl] = useState(settings.githubUrl);
  const [jiraUrl, setJiraUrl] = useState(settings.jiraUrl);
  const [keySource, setKeySource] = useState(settings.keySource);
  const [feedbackMode, setFeedbackMode] = useState(settings.feedbackMode);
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
      <select id="key-source" value={keySource} onChange={(e) => setKeySource(e.target.value as "mepro" | "jira")}>
        <option value="mepro">Card do ME.PRO</option>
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
            meproFlow,
            worktreeTemplate: worktreeTemplate.trim() || DEFAULT_WORKTREE_TEMPLATE,
            gitlabUrl: clean(gitlabUrl, DEFAULT_GITLAB_URL),
            githubUrl: clean(githubUrl, DEFAULT_GITHUB_URL),
            jiraUrl: jira ? settings.jiraUrl : clean(jiraUrl, ""),
            keySource,
            feedbackMode,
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
  }, [theme, agentProfiles, claudeArgs, codexArgs, codexModel, codexEffort, codexHookTrust, model, effort, permissionMode, maestroModel, maestroEffort, meproUrl, teamTag, meproFlow, worktreeTemplate, gitlabUrl, githubUrl, jiraUrl, keySource, feedbackMode, mcp, resumeMode, notify, defaultView, updateChannel]);
  // Prompts tem Salvar explícito: sair de lá com alterações pede a decisão antes.
  const promptGuard = useRef<LeaveGuard | null>(null);
  const leave = (proceed: () => void) => {
    if (section === "prompts" && promptGuard.current) return promptGuard.current(proceed);
    proceed();
    return true;
  };
  // Quem fecha as Configurações por fora (ex.: o botão "precisam de você") passa pela mesma pergunta.
  useEffect(() => {
    if (!leaveRef) return;
    leaveRef.current = proceed => leave(() => { flushChanges(); proceed(); });
    return () => {
      leaveRef.current = null;
    };
  });
  const flushChanges = () => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    onSave(buildRef.current());
  };
  const back = () => leave(() => {
    flushChanges();
    onCancel();
  });
  // Esc volta, como fechava o diálogo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement).closest("input, select, textarea")) back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div ref={ref} className="dialog settings-page">
      <nav className="settings-nav" aria-label="Seções das configurações">
        <button type="button" className="settings-nav-item settings-back" onClick={back}>
          <BackIcon /> Voltar
        </button>
        {SECTIONS.map(([id, label, Icon]) => (
          <button key={id} type="button" className="settings-nav-item" aria-current={section === id || undefined} onClick={() => id !== section && leave(() => setSection(id))}>
            <Icon /> {label}
          </button>
        ))}
      </nav>
      <form className="settings-content" onSubmit={(e) => e.preventDefault()}>
        <h1>{SECTIONS.find(([id]) => id === section)?.[1]}</h1>
        {SECTION_NOTE[section] && <p className="muted small settings-note">{SECTION_NOTE[section]}</p>}

        {section === "profiles" && <AgentProfiles profiles={agentProfiles} onChange={setAgentProfiles} />}
        {section === "prompts" && <PromptTemplates guard={promptGuard} mepro={EDITION.mepro || !!settings.meproUrl} />}

        <div className="dialog-section" role="tabpanel" hidden={section !== "general"}>
          <ThemePicker
            value={theme}
            onChange={(next) => {
              setTheme(next);
              applyTheme(next);
            }}
          />
          <Group title="Avisos e abertura">
            <Row label="Abas ao abrir o app" htmlFor="resume-mode" tip="As conversas continuam de onde pararam, com o mesmo modelo e modo. Retomar só ao abrir a aba deixa o app leve.">
              <select id="resume-mode" value={resumeMode} onChange={(e) => setResumeMode(e.target.value as ResumeMode)}>
                {RESUME_MODES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Notificações" htmlFor="notify" hint="Quando uma sessão fora da tela terminar ou precisar de você.">
              <input id="notify" type="checkbox" className="switch" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            </Row>
          </Group>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "sessions"}>
          <Group title="Claude">
            <Row label="Modelo" htmlFor="default-model" tip="Numa sessão aberta, troque pelo cabeçalho.">
              <select id="default-model" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">O da sua conta</option>
                {MODELS.map((m) => (
                  <option key={m.alias} value={m.alias}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Esforço" htmlFor="default-effort" tip="Quanto o Claude pensa antes de responder.">
              <select id="default-effort" value={effort} onChange={(e) => setEffort(e.target.value)}>
                <option value="">Padrão do modelo</option>
                {EFFORTS.map((e) => (
                  <option key={e.level} value={e.level}>
                    {e.label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Modo" htmlFor="default-mode" tip="A Nova tarefa troca por tarefa; numa aba aberta, troque pelo cabeçalho.">
              <select id="default-mode" value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
                {LAUNCH_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </Row>
            {permissionMode === "bypassPermissions" && <p className="small hint warning-text">{BYPASS_WARNING}</p>}
            <Row label="Abrir em" labelId="default-view-label" tip={`O mesmo Claude nos dois. Troque em cada aba com ${shortcutLabel("M")}.`}>
              <div className="segmented" role="group" aria-labelledby="default-view-label">
                {(
                  [
                    ["terminal", "Terminal"],
                    ["chat", "Conversa"],
                  ] as const
                ).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={defaultView === id} onClick={() => setDefaultView(id)}>
                    {label}
                  </button>
                ))}
              </div>
            </Row>
          </Group>

          {/* O grupo diz de quem são estes dois: dispensa a frase em cada linha. */}
          <Group title="Maestro de PDD">
            <Row label="Modelo" htmlFor="maestro-model" tip="Da aba maestro, que lê e divide o PDD inteiro. Dá para trocar ao abrir o PDD na Nova tarefa.">
              <select id="maestro-model" value={maestroModel} onChange={(e) => setMaestroModel(e.target.value)}>
                <option value="">O das sessões</option>
                {MODELS.map((m) => (
                  <option key={m.alias} value={m.alias}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Esforço" htmlFor="maestro-effort">
              <select id="maestro-effort" value={maestroEffort} onChange={(e) => setMaestroEffort(e.target.value)}>
                <option value="">O das sessões</option>
                {EFFORTS.map((e) => (
                  <option key={e.level} value={e.level}>
                    {e.label}
                  </option>
                ))}
              </select>
            </Row>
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

          <Advanced>
            <div className="set-rows">
              <Row label="Argumentos extras do Claude Code" htmlFor="claude-args" hint="Entram em toda sessão nova." stack>
                <input id="claude-args" className="mono" placeholder="Ex.: --verbose" value={claudeArgs} onChange={(e) => setClaudeArgs(e.target.value)} />
              </Row>
              {EDITION.codex && (
                <Row label="Argumentos extras do Codex" htmlFor="codex-args" hint="Entram em toda aba nova do Codex (ex.: --search, -s workspace-write)." stack>
                  <input id="codex-args" className="mono" placeholder="Ex.: --search" value={codexArgs} onChange={(e) => setCodexArgs(e.target.value)} />
                </Row>
              )}
            </div>
          </Advanced>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "tasks"}>
          <Group>
            <Row
              label="Pasta das worktrees"
              htmlFor="wt-template"
              hint={
                <>
                  <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome) e <span className="mono">{"{repo}"}</span> o repositório.
                </>
              }
              tip={'Cada projeto pode ter a sua em "…" › Configurações do projeto.'}
              stack
            >
              <input id="wt-template" className="mono" placeholder={DEFAULT_WORKTREE_TEMPLATE} value={worktreeTemplate} onChange={(e) => setWorktreeTemplate(e.target.value)} />
            </Row>
            <Row label="Quando o PR pedir algo" htmlFor="feedback-mode" hint={EDITION.mepro ? "Mesmo modo de Automações para revisão, CI, conflitos, QA e coordenador do PDD. No automático, o Claude pode corrigir e fazer push." : "Mesmo modo de Automações para revisão, CI e conflitos. No automático, o Claude pode corrigir e fazer push."} tip={FEEDBACK_HINT}>
              <select id="feedback-mode" value={feedbackMode} onChange={(e) => setFeedbackMode(e.target.value as FeedbackMode)}>
                {FEEDBACK_MODES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Row>
          </Group>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "about"}>
          <Group>
            <Row
              label={`${EDITION.name} ${version}`}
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
              <button type="button" className="btn-small" disabled={update.kind === "checking" || update.kind === "installing"} onClick={() => void checkUpdate()}>
                {update.kind === "checking" ? "Procurando…" : "Procurar atualização"}
              </button>
            </Row>
            <Row
              label="Canal de atualização"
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
            <Row label="Configuração inicial" hint="Refaz o passo a passo do primeiro uso." tip="Confere o Claude Code e o Git, adiciona projetos e conecta as integrações.">
              <button type="button" className="btn-small" onClick={onOnboarding}>
                Abrir
              </button>
            </Row>
          </Group>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "support"}>
          <SupportCenter
            version={version}
            integrations={{
              github: !!github, gitlab: !!gitlab, jira: !!jira, teamcity: !!teamcity, jenkins: !!jenkins,
              mepro: EDITION.mepro || settings.meproUrl || mepro ? mepro : undefined,
            }}
          />
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "integrations"}>
          <div className="integrations">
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
            <ForgeConnect
              kind="gitlab"
              open={open === "gitlab"}
              onToggle={() => toggle("gitlab")}
              url={gitlabUrl}
              onUrl={setGitlabUrl}
              savedUrl={settings.gitlabUrl}
              info={gitlab}
              onChange={(info) => onGitlab(info, clean(gitlabUrl, DEFAULT_GITLAB_URL))}
              mcp={mcpCheck(
                "gitlab",
                "Dar o MCP do GitLab ao Claude das sessões",
                <>Só se você ainda não tem um no Claude Code. Na primeira sessão, digite <span className="mono">/mcp</span>, escolha <span className="mono">gitlab</span> e autorize no navegador.</>,
              )}
            />
            <BuildServerConnect kind="teamcity" open={open === "teamcity"} onToggle={() => toggle("teamcity")} savedUrl={settings.teamcityUrl} info={teamcity} onChange={onTeamcity} />
            <BuildServerConnect kind="jenkins" open={open === "jenkins"} onToggle={() => toggle("jenkins")} savedUrl={settings.jenkinsUrl} info={jenkins} onChange={onJenkins} />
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
                  {keySourceField}
                </>
              }
            />
            {/* ME.PRO é o tracker da ME: no Maestro pessoal só aparece se já tiver endereço salvo. */}
            {(EDITION.mepro || settings.meproUrl) && (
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
              {EDITION.mepro && <ReviewPrivacySettings />}
              {mepro && (
                <>
                  <label htmlFor="mepro-flow">Quando a aba abre e o MR anda</label>
                  <select id="mepro-flow" value={meproFlow} onChange={(e) => setMeproFlow(e.target.value as MeproFlow)}>
                    {MEPRO_FLOWS.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {meproFlow !== "off" && (
                    <>
                      <p className="muted small hint">No GitLab, só MRs de sua autoria movem o card. Mesmo no automático, o Maestro pede confirmação se a consulta não encontrar MR na branch reutilizada ou se encontrar o MR já mergeado.</p>
                      <details className="hint-more">
                        <summary>Ver os status de cada passo</summary>
                        <p className="muted small hint">
                          Abrir a aba leva o card de um status "a fazer" (To Do, Tarefas pendentes, Ready for Development…) para {IN_DEV}; abrir o MR (fora de rascunho), para {CODE_REVIEW} no PD e no PF ou {IN_REVIEW} nas tarefas; mergear, para {WAITING_BUILD}; e, quando o ME.PRO comprova que o trunk recebeu a versão integrada do MR da tarefa, para {READY_TESTING}. Quando todas as tarefas de um Bug ou de uma tarefa do PD chegam ao mesmo status, o app pergunta se move o pai também. Card com o QA ou o suporte (Return QA, Devolvido Solicitante, STG, Preparation For Production) não é mexido. O tempo continua só no commit.
                        </p>
                      </details>
                    </>
                  )}
                </>
              )}
              <label htmlFor="mepro-url">Endereço</label>
              <input id="mepro-url" className="mono" placeholder={DEFAULT_MEPRO_URL} value={meproUrl} onChange={(e) => setMeproUrl(e.target.value)} />
              <p className="muted small hint">O Claude lê o card pelo conector ME.PRO da conta dele; o token acima é só do app.</p>
              <label htmlFor="team-tag">Sigla do time nos commits</label>
              <input id="team-tag" className="mono" placeholder="Ex.: APIA" value={teamTag} onChange={(e) => setTeamTag(e.target.value)} />
              <p className="muted small hint">
                Os commits de card saem como <span className="mono">[{teamTag.trim().replace(/^\[|\]$/g, "") || "SIGLA"}] ME.PRO PI-123 - Tempo 02h00 - descrição</span>, com o tempo que o Claude da aba trabalhou.
              </p>
              {!jira && keySourceField}
            </Integration>
            )}
          </div>
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "shortcuts"}>
        <dl className="shortcuts">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt className="mono">{shortcutLabel(key)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
          {FIXED_SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt className="mono">{key}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        </div>
      </form>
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
  const action = p.open ? "Fechar" : (p.action ?? (p.status.ok ? "Gerenciar" : "Conectar"));
  return (
    <section className={`integration${p.open ? " open" : ""}`} aria-labelledby={`int-${p.id}`}>
      <div className="integration-head">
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
          aria-expanded={p.open}
          aria-controls={`int-${p.id}-body`}
          onClick={p.onToggle}
        >
          {action}
        </button>
      </div>
      {p.open && (
        <div id={`int-${p.id}-body`} className="integration-body">
          {p.children}
        </div>
      )}
    </section>
  );
}

/** Opções que quase ninguém mexe ficam recolhidas. */
/** Grupo de configurações num cartão, com título opcional. */
function Group(p: { title?: string; children: React.ReactNode }) {
  return (
    <section className="set-group">
      {p.title && <h2 className="set-group-title">{p.title}</h2>}
      <div className="set-rows">{p.children}</div>
    </section>
  );
}

/**
 * Uma configuração: nome à esquerda, o controle à direita (ou embaixo, com `stack`).
 * `hint` fica à vista e é só para o que muda a escolha; o resto vai em `tip`, a dica de mouse do nome.
 */
function Row(p: { label: string; hint?: React.ReactNode; tip?: string; htmlFor?: string; labelId?: string; stack?: boolean; children: React.ReactNode }) {
  const tip = p.tip ? { "data-tip": p.tip, "data-tip-side": "below-start" } : {};
  return (
    <div className={`set-row${p.stack ? " stack" : ""}`}>
      <div className="set-text">
        {p.htmlFor ? (
          <label className="set-label" htmlFor={p.htmlFor} {...tip}>
            {p.label}
          </label>
        ) : (
          <span className="set-label" id={p.labelId} {...tip}>
            {p.label}
          </span>
        )}
        {p.hint && <p className="set-hint">{p.hint}</p>}
      </div>
      <div className="set-control">{p.children}</div>
    </div>
  );
}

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
          <p className="muted small hint">Diga quais {jenkins ? "jobs" : "configurações de build"} acompanhar em cada projeto: "…" do projeto › Configurações do projeto.</p>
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
