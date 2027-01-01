import { NEW_CENTER } from "../lib/centerTabs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { keptStore } from "../lib/kept";
import type { PddPage, PddStory } from "../lib/pddPage";
import type { Step } from "../lib/deliverySteps";
import type { TaskItem } from "../lib/taskList";
import { taskState } from "../lib/taskState";
import type { Project, Session } from "../types";
import { PddHeader, PddProgress, PddSide } from "./PddPage";
import { TaskTabs } from "./TaskTabs";

const noop = () => {};
const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const item = (id: string, over: Partial<Session> = {}, steps: Step[] = []): TaskItem => {
  const session: Session = { id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: "b", cwd: "x", ...over };
  return { id, session, project, state: taskState({ session, steps }), stage: "code", steps, title: `Tarefa ${id}`, key: `LOJA-${id}`, origin: null, action: null };
};
const story = (over: Partial<PddStory> = {}): PddStory => ({ key: "LOJA-90", title: "Configurar os níveis", items: [], todo: [], split: false, done: 0, total: 0, ...over });
const page = (stories: PddStory[], over: Partial<PddPage> = {}): PddPage => ({ stories, tasks: 0, open: 0, you: 0, work: 0, qa: 0, asks: [], ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

it("o cabeçalho mostra o título antes da chave do PDD e do status do card", () => {
  const html = renderToStaticMarkup(<PddHeader pdd="LOJA-9" title="Aprovação por nível" status="Em desenvolvimento" railOnly={false} onOpen={noop} />);
  expect(text(html)).toContain("Aprovação por nível PDD LOJA-9 Em desenvolvimento");
});

const kept = (filter = "all", query = "") => { const store = keptStore(); store.first("filter", () => filter); store.first("query", () => query); return store; };
const asks = (t: TaskItem, label: string): TaskItem => ({ ...t, state: { situation: "you", tone: "attention", icon: "question", label, brief: label }, row: { reasons: [{ kind: "input", label }] } as unknown as TaskItem["row"] });
const progress = (stories: PddStory[], over: Partial<Parameters<typeof PddProgress>[0]> = {}, counts: Partial<PddPage> = {}) =>
  renderToStaticMarkup(<PddProgress page={page(stories, counts)} kept={kept()} reading={null} qa={false} request="MR" onTask={noop} onStory={noop} {...over} />);

const steps: Step[] = [{ id: "code", label: "Código", state: "done" }, { id: "mr", label: "MR !1", state: "done" }, { id: "ci", label: "CI", state: "run", hint: "CI rodando" }, { id: "review", label: "Revisão", state: "todo" }, { id: "merge", label: "Merge", state: "todo" }];

it("o andamento conta as tarefas nos filtros e mostra cada etapa com a situação", () => {
  const html = progress([
    story({ items: [item("1", {}, steps), item("4")], done: 1, total: 3 }), story({ key: "LOJA-91", title: "Filiais", todo: [{ key: "LOJA-2", title: "Um" }] }), story({ key: "LOJA-92", title: "Relatório", split: true }),
  ], {}, { tasks: 6, you: 3, work: 2 });
  const said = text(html);
  expect(said).toMatch(/^Todas 6 Precisa de você 3 Trabalhando 2/);
  expect(said).toContain("Histórias e tarefas Código MR CI Revisão Merge Situação");
  // Chave, projeto e MR embaixo do nome; a etapa atual e a situação também em texto para o leitor de tela.
  expect(said).toContain("LOJA-1 · loja-web · MR !1");
  expect(html).toContain('aria-label="Tarefa 1, loja-web. CI: CI rodando"');
  expect(html.match(/data-look="(\w+)"/g)!.slice(0, 5)).toEqual(["done", "done", "now", "wait", "wait"].map((x) => `data-look="${x}"`));
  // Dev concluído é outra conta, separada das sessões abertas.
  expect(said).toContain("2 sessões · 1 com dev concluído");
  expect(said).toMatch(/LOJA-2 · Um sem sessão/);
  expect(said).toContain("Abrir 1 tarefa");
  expect(said).toContain("Dividir em tarefas");
  expect(said).toContain("Ainda sem tarefas");
});

it("com filtro, só o que combina, sem o que falta abrir; sem resultado, oferece limpar", () => {
  const stories = [story({ items: [asks(item("1"), "Pede resposta"), item("4")], todo: [{ key: "LOJA-2", title: "Um" }] })];
  const you = text(progress(stories, { kept: kept("you") }, { you: 1 }));
  expect(you).toContain("Tarefa 1");
  expect(you).not.toContain("Tarefa 4");
  expect(you).not.toContain("LOJA-2");
  expect(you).not.toContain("Abrir 1 tarefa");
  const none = text(progress(stories, { kept: kept("all", "nada disso") }));
  expect(none).toContain("Nenhuma tarefa encontrada");
  expect(none).toContain("Limpar filtros");
});

it("lendo, sem conseguir ler, sem histórias e sem resultado são mensagens diferentes", () => {
  const said = (reading: "loading" | "failed" | null) => text(progress([], { reading }));
  expect(said("loading")).toContain("Lendo as histórias no ME.PRO");
  expect(said("failed")).toContain("Não foi possível ler as histórias");
  expect(said("failed")).not.toContain("Nenhuma história");
  expect(said(null)).toContain("Nenhuma história no ME.PRO ainda");
  // Com tarefas abertas, a falha avisa sem esconder o que o app já sabe.
  const partial = text(progress([story({ items: [item("1")] })], { reading: "failed" }));
  expect(partial).toContain("Tarefa 1");
  expect(partial).toContain("Não foi possível ler as histórias");
});

const side = (over: Partial<PddPage>, context?: number) => renderToStaticMarkup(
  <PddSide page={page([], over)} reading={null} context={context} onTask={noop} onStory={noop} onFilter={noop}><p>Dados daqui</p></PddSide>);

it("o resumo mostra o que precisa da pessoa na ordem da fila, depois os próximos passos", () => {
  const stories = [story({ key: "LOJA-91", title: "Filiais", todo: [{ key: "LOJA-2", title: "Um" }] }), story({ key: "LOJA-92", title: "Relatório", split: true })];
  const html = side({ stories, tasks: 3, you: 2, work: 2, asks: [asks(item("7"), "Parou com erro"), asks(item("3"), "Voltou do QA")] }, 38.4);
  const said = text(html);
  expect(said).toMatch(/^Precisa de você 2 Ver no andamento/);
  expect(said.indexOf("LOJA-7 · loja-web")).toBeGreaterThan(-1);
  expect(said.indexOf("LOJA-7 · loja-web")).toBeLessThan(said.indexOf("LOJA-3 · loja-web"));
  expect(said).toMatch(/Próximos passos Filiais LOJA-91 · 1 tarefa sem sessão Abrir Relatório LOJA-92 · Sem tarefas Dividir/);
  expect(said).toMatch(/Dados daqui 2 em execução no PDD Contexto 38%$/);
  expect(html.match(/Dados daqui/g)).toHaveLength(1);
});

it("sem nada esperando, o resumo não mostra a seção vazia", () => {
  const said = text(side({ stories: [story()] }));
  expect(said).not.toContain("Precisa de você");
  expect(said).not.toContain("Próximos passos");
  expect(said).toContain("Nada em execução");
  expect(said).not.toContain("Contexto");
});

it("numa tarefa, o resumo é só o dela", () => {
  expect(renderToStaticMarkup(<PddSide page={null} reading={null} onTask={noop} onStory={noop} onFilter={noop}><p>Dados daqui</p></PddSide>)).toBe("<p>Dados daqui</p>");
});

it("as abas do PDD mostram o Andamento e avisam quando o maestro espera resposta em outra aba", () => {
  const tabs = (active: "agent" | "score", asking: boolean) => renderToStaticMarkup(
    <TaskTabs center={NEW_CENTER} onRename={() => {}} session={item("pdd", { kind: "maestro" }).session} tabs={["agent", "score"]} active={active} files={[]} pdd={{ tasks: 5, asking }}
      onClose={noop} onPin={noop} onNew={noop} onMode={noop} onSelect={noop} action={null} onAction={noop} detailsOpen onDetails={noop} menu={[]} />);
  expect(text(tabs("agent", true))).toMatch(/^Maestro Andamento 5/);
  expect(tabs("agent", true)).not.toContain("O maestro espera sua resposta");
  expect(tabs("score", true)).toContain("O maestro espera sua resposta");
  // O Andamento não tem painel ao lado.
  expect(tabs("agent", false)).toContain('aria-label="Resumo"');
  expect(tabs("score", false)).not.toContain('aria-label="Resumo"');
});
