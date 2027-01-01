import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../lib/storage";
import { EDITION } from "../lib/edition";
import type { Project } from "../types";
import { SECTIONS, SettingsDialog, type Section } from "./SettingsDialog";

const noop = () => {};
const project: Project = { id: "p1", name: "loja-web", path: "C:\\dev\\loja-web", mono: "LW", color: "#8FA8FF" };
const show = (start?: Section, props: Partial<Parameters<typeof SettingsDialog>[0]> = {}) => renderToStaticMarkup(
  <SettingsDialog start={start} settings={DEFAULT_SETTINGS} railOnly={false}
    projects={[project]} onEditProject={noop} onAddProject={noop} onAutomations={noop}
    gitlab={null} onGitlab={noop} github={null} onGithub={noop} jira={null} onJira={noop}
    teamcity={null} onTeamcity={noop} jenkins={null} onJenkins={noop} mepro={false} onMepro={noop}
    onSave={noop} onCancel={noop} onOnboarding={noop} {...props} />,
);
const nav = (html: string) => html.slice(html.indexOf("<nav"), html.indexOf("</nav>"));

it("tem o cabeçalho das páginas, com Voltar, e as sete seções do guia", () => {
  const html = show();
  expect(html).toContain("page-header");
  expect(html).toMatch(/<h1[^>]*>Configurações<\/h1>/);
  expect(html).toContain('aria-label="Voltar"');
  expect(SECTIONS.map(([, label]) => label)).toEqual(["Geral", "Agentes e perfis", "Prompts", "Projetos e worktrees", "Conexões", "Atalhos", "Suporte"]);
  for (const [id, label] of SECTIONS) expect(nav(html)).toContain(id === "projects" ? "Projetos" : label);
  expect(nav(html)).toContain('role="tablist"');
  expect(nav(html).match(/role="tab"/g)).toHaveLength(7);
  expect(nav(html).match(/aria-selected="true"/g)).toHaveLength(1);
  expect(html).toContain('role="tabpanel"');
  expect(html).toContain('aria-label="Buscar ajuste"');
  expect(html).toContain('Abertura e sessões');
});

it("Geral junta tema, avisos e onde a tarefa nova abre", () => {
  const html = show("general");
  expect(html).toContain("Grafite");
  expect(html).toContain('id="notify"');
  expect(html).toContain('id="resume-mode"');
  expect(html).toContain("Abrir tarefa nova em");
});

it("os modos de correção e de status do card ficam só em Automações, com o caminho à vista", () => {
  for (const [id] of SECTIONS) {
    const html = show(id, { mepro: true });
    expect(html).not.toContain("feedback-mode");
    expect(html).not.toContain("mepro-flow");
  }
  const html = show("agents");
  expect(html).toContain("Correção automática");
  expect(html).toContain("Ver Automações");
});

it("Agentes e perfis mostra os padrões e uma linha por perfil", () => {
  const html = show("agents");
  expect(html).toContain('id="default-model"');
  expect(html.includes('id="maestro-model"')).toBe(EDITION.mepro || !!DEFAULT_SETTINGS.meproUrl);
  expect(show("agents", { settings: { ...DEFAULT_SETTINGS, meproUrl: "https://example.test" } })).toContain('id="maestro-model"');
  expect(html.includes('id="codex-model"')).toBe(!!EDITION.codex);
  for (const p of DEFAULT_SETTINGS.agentProfiles) expect(html).toContain(`aria-label="Editar o perfil ${p.name}"`);
  expect(html).toContain("Novo perfil");
  expect(html).toContain('id="advanced-args"');
  expect(html).toContain('aria-label="Argumentos extras"');
  expect(html.includes('id="codex-args"')).toBe(EDITION.codex);
  // Fechados: o texto do perfil só aparece ao editar.
  expect(html).not.toContain('id="profile-instructions"');
});

it("Projetos e worktrees lista os projetos, com caminho e Editar, e a pasta das worktrees", () => {
  const html = show("projects");
  expect(html).toContain("loja-web");
  expect(html).toContain("C:\\dev\\loja-web");
  expect(html).toContain('aria-label="Editar o projeto loja-web"');
  expect(html).toContain("Adicionar projetos");
  expect(html).toContain('id="wt-template"');
  expect(html).toContain('worktree-example');
  expect(show("projects", { projects: [] })).toContain("Nenhum projeto ainda");
});

it("Conexões diz o estado de cada serviço", () => {
  const html = show("connections", { gitlab: { username: "ana", name: "Ana", scopes: ["api"], expiresAt: null } });
  expect(html).toContain("@ana");
  expect(html).toMatch(/id="int-gitlab-body"[^>]*>[\s\S]*@ana[\s\S]*Desconectar/);
  expect(html).toContain("Não conectado");
  expect(html.includes('id="int-mepro"')).toBe(EDITION.mepro || !!DEFAULT_SETTINGS.meproUrl);
});

it("Atalhos mostra cada tecla", () => {
  const html = show("shortcuts");
  expect(html).toContain("<kbd>");
  expect(html).toContain("Nova tarefa");
});

it("Suporte junta relato, registros, configuração inicial e versão", () => {
  const html = show("support");
  for (const text of ["Relatar um problema", "Sugerir uma melhoria", "Gerar um diagnóstico", "Registros do app", "Configuração inicial", "Canal de atualização", "Procurar atualização", "Claude Code"])
    expect(html).toContain(text);
  // O formulário só abre quando a pessoa escolhe.
  expect(html).not.toContain('id="support-description"');
});
