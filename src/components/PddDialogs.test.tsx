import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChangeRequest } from "../lib/board";
import type { Step } from "../lib/deliverySteps";
import type { MeproCard } from "../lib/mepro";
import { pddReads } from "../lib/pddAccess";
import { columnsFor, type PddPage, type PddStory } from "../lib/pddPage";
import type { TaskItem } from "../lib/taskList";
import { taskState } from "../lib/taskState";
import type { Session } from "../types";
import { PddDialogs, type PddAccess, type PddOpen } from "./PddDialogs";
import type { Reading } from "./PddPage";

const noop = () => {};
const ids = ["code", "mr", "ci", "review", "merge", "qa"] as const;
const steps = (at: number, label = "MR"): Step[] => ids.map((id, i) => ({ id, label: id === "mr" ? label : id, state: i < at ? "done" : i === at ? "you" : "todo" }));
const item = (id: string, kind: string | null, label: string, list: Step[] = [], over: Partial<Session> = {}): TaskItem => {
  const session: Session = { id, projectId: "p", title: id, status: "idle", branch: "b", cwd: "x", card: { key: `LOJA-${id}`, url: `https://me.pro/loja-${id}` }, ...over };
  return {
    id, session, project: { id: "p", name: "loja-web", path: "", color: "#888", mono: "LW" }, stage: "code", steps: list, title: `[Tela] Tarefa ${id}`, key: `LOJA-${id}`, origin: null, action: null,
    state: kind ? { situation: "you", tone: "attention", icon: "question", label, brief: label } : taskState({ session, steps: list }),
    row: kind ? { reasons: [{ kind, label }] } as unknown as TaskItem["row"] : undefined,
  };
};
const story = (over: Partial<PddStory> = {}): PddStory => ({ key: "LOJA-90", title: "Níveis", items: [], todo: [], split: false, done: 0, total: 0, ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const render = (open: PddOpen, stories: PddStory[], cr: ChangeRequest | null = null, over: { access?: PddAccess; reading?: Reading } = {}) => renderToStaticMarkup(
  <PddDialogs open={open} onShow={noop} page={{ stories } as PddPage} pdd={{ key: "LOJA-9", title: "Aprovação", status: "Em desenvolvimento" }} storyOf={() => ({ status: "To Do" } as MeproCard)} access={1} reading={null} onRetry={noop} gitlab={null} refusals={0} descriptions={pddReads()} {...over} changeOf={() => cr}
    columns={columnsFor(true, "MR")} cardUrl={(k) => k} onCite={() => false} onSession={noop} onInbox={noop} onStory={noop} onProgress={noop} />);

it("a janela da tarefa diz o que ela pede, a etapa e a história", () => {
  const html = render({ kind: "task", id: "1" }, [story({ items: [item("1", "input", "Claude aguarda resposta", steps(2, "MR !8"))] })]);
  const said = text(html);
  expect(html).toContain('aria-label="Tarefa 1"');
  expect(said).toContain("LOJA-1 · Tela · loja-web");
  expect(said).toContain("Claude aguarda resposta CI · MR !8");
  expect(said).toContain("Ver em Precisa de você");
  expect(said).toContain("LOJA-90 · Níveis");
  expect(said).toMatch(/Citar no Maestro Abrir sessão$/);
  // Sem nada pendente, não há o que ver na fila.
  expect(text(render({ kind: "task", id: "1" }, [story({ items: [item("1", null, "")] })]))).not.toContain("Ver em Precisa de você");
});

it("a devolução do QA leva ao card, sem inventar motivo ou autor", () => {
  const said = text(render({ kind: "task", id: "1" }, [story({ items: [item("1", "qa", "Voltou do QA", steps(5))] })]));
  expect(said).toContain("Voltou do QA");
  expect(said).toContain("O motivo está nos comentários do card");
  expect(said).toContain("Abrir LOJA-1 no ME.PRO");
});

it("o comentário do MR aparece com autor e lugar", () => {
  const thread = { id: "t", author: "Marina", path: "src/a.cs", line: 4, body: "Falta o caso da matriz", replies: 0, lastNote: 1, webUrl: "" };
  const cr = { state: "open", threads: [thread, { ...thread, id: "u" }] } as unknown as ChangeRequest;
  const said = text(render({ kind: "task", id: "1" }, [story({ items: [item("1", "review", "2 comentários a resolver", steps(3))] })], cr));
  expect(said).toContain("Marina · src/a.cs:4 Falta o caso da matriz");
  expect(said).toContain("E mais 1 comentário no MR");
});

it("a história mostra as tarefas, o que falta abrir e o pedido", () => {
  const list = [story({ items: [item("1", null, "")], todo: [{ key: "LOJA-2", title: "Cadastro" }] }), story({ key: "LOJA-91", title: "Filiais", split: true }), story({ key: "LOJA-92", title: "Pronta", items: [item("3", null, "")] })];
  const first = text(render({ kind: "story", key: "LOJA-90" }, list));
  expect(first).toContain("História LOJA-90 · PDD LOJA-9 · To Do");
  expect(first).toContain("Lendo a descrição");
  expect(first).toMatch(/Tarefa 1 .*LOJA-2 · Cadastro Card no ME\.PRO, sem sessão aberta/);
  expect(first).toMatch(/Abrir no ME.PRO Preparar pedido de abertura$/);
  expect(text(render({ kind: "story", key: "LOJA-91" }, list))).toMatch(/Ainda sem tarefas.*Dividir em tarefas$/);
  expect(text(render({ kind: "story", key: "LOJA-92" }, list))).toMatch(/Ver andamento$/);
});

it("o PDD mostra a situação e as histórias", () => {
  const said = text(render({ kind: "pdd" }, [story(), story({ key: null, title: "Fora das histórias" })]));
  expect(said).toContain("PDD LOJA-9 · Em desenvolvimento");
  expect(said).toContain("Níveis LOJA-90");
  expect(said).not.toContain("Fora das histórias");
  expect(said).toMatch(/Abrir no ME.PRO Ver andamento$/);
});

it("quando a etapa é o próprio MR, a sigla aparece uma vez", () => {
  const said = text(render({ kind: "task", id: "1" }, [story({ items: [item("1", null, "", steps(1, "MR !8"))] })]));
  expect(said).toContain("MR !8");
  expect(said).not.toContain("MR · MR");
});

it("sem conexão confirmada não há descrição, e cada motivo se explica", () => {
  const said = (access: PddAccess, reading: Reading = null) => text(render({ kind: "pdd" }, [story()], null, { access, reading }));
  expect(said("waiting")).toContain("Confirmando a conexão com o ME.PRO");
  expect(said("failed")).toContain("Não foi possível confirmar a conexão com o ME.PRO. Tentar de novo");
  expect(said("denied")).toContain("Sem acesso ao ME.PRO");
  expect(said(2, "failed")).toContain("Não foi possível ler as histórias no ME.PRO agora");
  // Edição sem ME.PRO: nada do serviço aparece.
  expect(said("off", "off")).not.toContain("ME.PRO");
});

it("o que saiu do PDD não desenha nada", () => {
  expect(render({ kind: "task", id: "x" }, [story()])).toBe("");
});
