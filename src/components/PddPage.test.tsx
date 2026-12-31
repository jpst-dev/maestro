import { NEW_CENTER } from "../lib/centerTabs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { PddPage, PddStory } from "../lib/pddPage";
import type { Step } from "../lib/deliverySteps";
import type { TaskItem } from "../lib/taskList";
import { taskState } from "../lib/taskState";
import type { Project, Session } from "../types";
import { PddHeader, PddPodium, PddProgress, PddStories } from "./PddPage";
import { TaskTabs } from "./TaskTabs";

const noop = () => {};
const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const item = (id: string, over: Partial<Session> = {}, steps: Step[] = []): TaskItem => {
  const session: Session = { id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: "b", cwd: "x", ...over };
  return { id, session, project, state: taskState({ session, steps }), stage: "code", steps, title: `Tarefa ${id}`, key: `LOJA-${id}`, origin: null, action: null };
};
const story = (over: Partial<PddStory> = {}): PddStory => ({ key: "LOJA-90", title: "Configurar os níveis", items: [], todo: [], split: false, done: 0, total: 0, ...over });
const page = (stories: PddStory[], over: Partial<PddPage> = {}): PddPage => ({ stories, tasks: 0, open: 0, you: 0, work: 0, qa: 0, ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

it("o cabeçalho mostra o título antes da chave do PDD e do status do card", () => {
  const html = renderToStaticMarkup(<PddHeader pdd="LOJA-9" title="Aprovação por nível" status="Em desenvolvimento" railOnly={false} />);
  expect(text(html)).toContain("Aprovação por nível PDD LOJA-9 Em desenvolvimento");
});

it("o topo da conversa conta as tarefas, sem mostrar o que é zero", () => {
  expect(text(renderToStaticMarkup(<PddPodium page={page([], { tasks: 5, you: 2, work: 1 })} asking={false} />))).toMatch(/5 tarefas 2 esperam você 1 trabalhando$/);
  expect(text(renderToStaticMarkup(<PddPodium page={page([], { tasks: 1, you: 1, qa: 1 })} asking />))).toMatch(/1 tarefa 1 espera você 1 com o QA$/);
});

it("as histórias mostram cada tarefa com o projeto e o que falta abrir", () => {
  const html = renderToStaticMarkup(<PddStories loading={false} page={page([
    story({ items: [item("1", { status: "working" })], todo: [{ key: "LOJA-2", title: "Cadastro" }], done: 1, total: 3 }),
    story({ key: "LOJA-91", title: "Filiais", split: true }),
    story({ key: "LOJA-92", title: "Relatório", done: 2, total: 2 }),
  ])} onOpen={noop} />);
  const said = text(html);
  expect(said).toContain("LOJA-90 Configurar os níveis dev 1/3");
  expect(said).toMatch(/Tarefa 1 .*Trabalhando/);
  expect(html).toContain('title="loja-web"');
  expect(said).toContain("LOJA-2 Cadastro");
  expect(said).toContain("Ainda sem tarefas");
  expect(said).toContain("Nenhuma tarefa aberta aqui");
});

it("sem histórias, diferencia a leitura do ME.PRO de um PDD vazio", () => {
  expect(renderToStaticMarkup(<PddStories loading page={page([])} onOpen={noop} />)).toContain("Lendo as histórias no ME.PRO");
  expect(renderToStaticMarkup(<PddStories loading={false} page={page([])} onOpen={noop} />)).toContain("Nenhuma história no ME.PRO ainda");
});

it("no andamento, a nota de cada tarefa fica na coluna da etapa, e a história oferece abrir o que falta", () => {
  const steps: Step[] = [{ id: "code", label: "Código", state: "done" }, { id: "mr", label: "MR !1", state: "done" }, { id: "ci", label: "CI", state: "run", hint: "CI rodando" }, { id: "review", label: "Revisão", state: "todo" }, { id: "merge", label: "Merge", state: "todo" }];
  const html = renderToStaticMarkup(<PddProgress loading={false} qa={false} request="MR" onOpen={noop} onStory={noop} page={page([
    story({ items: [item("1", {}, steps)] }), story({ key: "LOJA-91", title: "Filiais", todo: [{ key: "LOJA-2", title: "Um" }, { key: "LOJA-3", title: "Dois" }] }), story({ key: "LOJA-92", split: true }),
  ], { tasks: 1, open: 1 })} />);
  expect(text(html)).toContain("1 tarefa em 1 história aberta Código MR CI Revisão Merge");
  expect(html).toContain("--at:50%");
  expect(html).toContain('aria-label="Tarefa 1, loja-web: CI rodando"');
  expect(text(html)).toContain("Abrir 2 tarefas");
  expect(text(html)).toContain("Dividir em tarefas");
});

it("as abas do PDD mostram o Andamento e avisam quando o maestro espera resposta em outra aba", () => {
  const tabs = (active: "agent" | "score", asking: boolean) => renderToStaticMarkup(
    <TaskTabs center={NEW_CENTER} onRename={() => {}} session={item("pdd", { kind: "maestro" }).session} tabs={["agent", "score"]} active={active} files={[]} pdd={{ tasks: 5, asking }}
      onClose={noop} onPin={noop} onNew={noop} onMode={noop} onSelect={noop} action={null} onAction={noop} detailsOpen onDetails={noop} menu={[]} />);
  expect(text(tabs("agent", true))).toMatch(/^Maestro Andamento 5/);
  expect(tabs("agent", true)).not.toContain("O maestro espera sua resposta");
  expect(tabs("score", true)).toContain("O maestro espera sua resposta");
  // No Andamento as histórias já estão na tela.
  expect(tabs("agent", false)).toContain("Histórias");
  expect(tabs("score", false)).not.toContain("Histórias");
});
