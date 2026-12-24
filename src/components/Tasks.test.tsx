import type { ComponentProps } from "react";
import { sameModes } from "../lib/feedback";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ArchivedSession } from "../lib/archive";
import type { ChangeRequest, ChangeState } from "../lib/board";
import { decisionQueue } from "../lib/decisionQueue";
import { deliverySteps } from "../lib/deliverySteps";
import { EDITION } from "../lib/edition";
import type { MeproCard } from "../lib/mepro";
import { addRequest, closeRequest } from "../lib/permissions";
import { taskState } from "../lib/taskState";
import type { Project, Session } from "../types";
import { Tasks } from "./Tasks";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
beforeEach(() => saved.clear());
afterEach(() => closeRequest(1));

const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const other: Project = { id: "q", name: "api-pagamentos", path: "C:/api", color: "#f96", mono: "AP" };
const session = (id: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: `feature/${id}`, cwd: "C:/loja", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github", number: 7, title: "PR", state: "open", draft: false, webUrl: "https://example.test/7", targetBranch: "main", headSha: "abc",
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...over,
});

function render(sessions: Session[], states: Record<string, ChangeState> = {}, over: Partial<ComponentProps<typeof Tasks>> = {}, requests?: ReadonlyMap<string, "card" | "terminal">) {
  const noop = () => {};
  const decisions = decisionQueue({ sessions, mrs: states, requests });
  const stepsOf = (s: Session) => deliverySteps({ session: s, state: states[s.id], card: over.cards?.[s.id], qa: false });
  return renderToStaticMarkup(
    <Tasks hidden={false} projects={[project, other]} sessions={sessions} cards={{}} trees={{}} decisions={decisions} stepsOf={stepsOf}
      stateOf={(s) => taskState({ session: s, steps: stepsOf(s), decision: decisions.find((d) => d.sessionId === s.id) })}
      ask={{ states, builds: {}, feedbackModes: sameModes("button"), overrides: new Map(), request: "MR", onOpen: noop, onTerminal: noop, onRetry: noop, onChanges: noop, onSeen: noop, onFeedback: noop, onFeedbackAction: noop }}
      connected checkedAt={null} refreshing={false} onRefresh={noop} onConnect={noop} onOpen={noop} onArchive={noop} onNewTask={noop} onOpenMaestro={noop} menuFor={() => []} railOnly={false} archivedSignal={0}
      archived={[]} onForget={noop} onHistory={() => undefined} {...over} />,
  );
}
/** Texto de cada coluna do quadro, pela etapa. */
const column = (html: string, name: string) => html.match(new RegExp(`<section[^>]*aria-label="${name}[^"]*".*?</section>`))?.[0] ?? "";
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

it("cada tarefa fica na etapa da entrega; etapa vazia vira uma tira", () => {
  const html = render([session("a", { status: "working" }), session("b"), session("c")], { b: { cr: cr() }, c: { cr: cr({ review: "approved" }) } });
  expect(column(html, "Desenvolvendo")).toContain("Tarefa a");
  expect(column(html, "Em revisão")).toContain("Tarefa b");
  expect(column(html, "Pronta para merge")).toContain("Tarefa c");
  expect(html).toContain('aria-label="Concluída, nenhuma tarefa"');
  expect(html.includes("Com o QA")).toBe(EDITION.mepro);
});

it("o cartão diz o projeto por extenso, com o número do card embaixo do título", () => {
  const html = render([session("a", { status: "working", card: { key: "LOJA-1", url: "u" } }), session("parada", { card: { key: "LOJA-2", url: "u" } })]);
  const cards = html.match(/<article.*?<\/article>/g)!;
  for (const [i, key] of ["LOJA-1", "LOJA-2"].entries()) {
    expect(cards[i]).toMatch(/class="task-project"[^>]*>loja-web</);
    expect(cards[i].indexOf(`mono">${key}<`)).toBeGreaterThan(cards[i].indexOf('class="task-open"'));
  }
});

it("os filtros contam cada tarefa uma vez e escondem a situação vazia", () => {
  const html = render([session("a", { status: "input" }), session("b", { status: "working" }), session("c")]);
  expect(html).toMatch(/Todas <span>3</);
  expect(html).toMatch(/Precisam de você <span>1</);
  expect(html).toMatch(/Trabalhando <span>1</);
  expect(html).toMatch(/Paradas <span>1</);
  expect(html).not.toContain("Falta o merge");
  expect(html).not.toContain("Arquivadas");
});

it("o pedido aparece no cartão, com o comando e um botão para responder ali", () => {
  addRequest({ id: 1, session: "a", toolName: "Bash", toolInput: { command: "npm test\nnpm run build" }, suggestions: null });
  const html = render([session("a", { status: "input" })], {}, {}, new Map([["a", "card"]]));
  expect(html).toContain("Quer rodar um comando");
  expect(html).toContain("<code>npm test npm run build</code>");
  expect(buttons(html)).toContain("Autorizar");
  // A decisão só existe dentro da caixa: nada no cartão aprova com um clique.
  expect(html).not.toContain("Permitir");
});

it("pedido só do terminal não ganha caixa de resposta", () => {
  const html = render([session("a", { status: "input", tool: "Bash" })]);
  expect(buttons(html)).toContain("Responder");
  expect(html).not.toContain('aria-haspopup="dialog"');
});

it("tarefa mergeada que pede algo continua à vista, na etapa dela", () => {
  const html = render([session("a", { status: "input" })], { a: { cr: cr({ state: "merged" }) } });
  expect(column(html, "Concluída")).toContain("Tarefa a");
  expect(html).toMatch(/Precisam de você <span>1</);
});

it("paradas ficam no fim da coluna, em cartão menor", () => {
  const html = column(render([session("parada"), session("a", { status: "working", summary: "Editando frete.ts" })]), "Desenvolvendo");
  expect(html.indexOf("Tarefa a")).toBeLessThan(html.indexOf("Tarefa parada"));
  expect(html).toMatch(/Paradas <span>1</);
  expect(html).toContain("Editando frete.ts");
});

it("a base atrasada continua à mão quando outro motivo vem antes", () => {
  const states: Record<string, ChangeState> = { a: { cr: cr(), baseNotice: { key: "base:1", label: "2 commits atrás de main" } } };
  expect(render([session("a")], states)).toContain('aria-label="Abrir Detalhes · 2 commits atrás de main"');
  const both = render([session("a", { status: "error", unseen: true, error: "Caiu" })], states);
  expect(buttons(both)).toContain("Ver o erro");
  expect(both).toContain('aria-label="Abrir Detalhes · 2 commits atrás de main"');
});

it("MR que não deu para ler não vira 'sem MR' em silêncio", () => {
  const html = render([session("a")], { a: { error: "401 Unauthorized" } });
  expect(html).toContain("Não consegui ler o MR de 1 tarefa");
  expect(column(html, "Desenvolvendo")).toContain("MR não lido");
});

it("deploy não confirmado só depois de conferir esta tarefa e este merge", () => {
  const gitlab = { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 7, branch: "feature/PF-1", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: "c".repeat(40) };
  const card = { key: "PF-1", macro: "PF", profundidade: "tarefa", status: "Waiting for Build", statusCategoria: "in_progress", paiKey: null, raizKey: null, titulo: null, responsavelNome: null, tipo: "Tarefa" } as MeproCard;
  const show = (role: "self" | "unknown" | "other", checked?: string) =>
    render([session("PF-1")], { "PF-1": { cr: cr({ provider: "gitlab", state: "merged", gitlab: { ...gitlab, role } }) } }, { cards: { "PF-1": card }, unconfirmedDeployments: checked ? { "PF-1": checked } : {} }).includes("Deploy não confirmado");
  expect(show("self")).toBe(false);
  expect(show("self", JSON.stringify(["PF-1", gitlab]))).toBe(true);
  expect(show("self", "previous")).toBe(false);
  for (const role of ["other", "unknown"] as const) expect(show(role, JSON.stringify(["PF-1", { ...gitlab, role }]))).toBe(false);
});

it("relatórios do ME.PRO só na edição ME, sem gerar nada sozinho", () => {
  const html = render([], {}, { onReports: () => {} });
  expect(html.includes("Relatórios do ME.PRO")).toBe(EDITION.mepro);
  expect(html).not.toContain("Gerar relatório");
});

it("sem tarefa, convida a abrir uma", () => {
  const html = render([]);
  expect(html).toContain("Nenhuma tarefa aqui");
  expect(buttons(html)).toContain("Nova tarefa");
});

it("em lista, uma linha por tarefa, com a etapa no título do grupo", () => {
  saved.set("tasksLayout", "list");
  const html = render([session("a", { status: "working" }), session("b")], { b: { cr: cr() } });
  expect(html).toContain('aria-pressed="true">');
  expect(html).toMatch(/<h2>Em revisão <span>1<\/span><\/h2>/);
  expect(html).not.toContain("Pronta para merge");
  expect(html).toContain("#7");
});

it("a Lista diz o MR por extenso e só mostra a etapa quando o grupo não a diz", () => {
  saved.set("tasksLayout", "list");
  const side = { a: { cr: cr({ ci: "failed", review: "changes" }) }, b: { cr: cr({ number: 8, ci: "running" }) } };
  const heads = (html: string) => [...html.match(/task-head.*?<section/)![0].matchAll(/<span[^>]*>([^<]+)</g)].map((m) => m[1]);
  const html = render([session("a"), session("b", { status: "working" })], side);
  expect(heads(html)).toEqual(["Tarefa", "Agora", "MR", "Há"]);
  expect(html).toMatch(/task-now.*?Mudanças pedidas.*?CI falhou/);
  expect(html).toMatch(/#8<.*?class="cr-said"[^>]*>CI rodando</);
  saved.set("tasksGroup", "project");
  const grouped = render([session("a"), session("b")], side);
  expect(heads(grouped)).toEqual(["Tarefa", "Agora", "Etapa", "MR", "Há"]);
  expect(grouped).toMatch(/class="task-stage"[^>]*>Em revisão</);
});

it("o cartão diz o MR em palavras, sem repetir o que o estado já contou", () => {
  const html = render([session("a", { status: "working" }), session("b", { status: "working" }), session("c")],
    { a: { cr: cr({ ci: "failed" }) }, b: { cr: null }, c: { cr: cr({ number: 9, ci: "running" }) } });
  const card = (id: string) => html.match(new RegExp(`<article[^>]*data-task="${id}".*?</article>`))![0];
  expect(card("a")).toContain("#7<");
  expect(card("a").replace(/<[^>]+>/g, "").match(/CI falhou/g)).toHaveLength(1);
  expect(card("b")).not.toContain("cr-chip");
  expect(card("c").replace(/<[^>]+>/g, "").match(/CI rodando/g)).toHaveLength(1);
  // "Em revisão" já diz que espera revisão: fica só o número. Sem MR nem ação, sem rodapé vazio.
  const waiting = render([session("d", { status: "working" })], { d: { cr: cr() } });
  expect(waiting).toContain("#7<");
  expect(waiting.replace(/<[^>]+>/g, "")).not.toContain("Esperando revisão");
  expect(card("b")).not.toContain("task-foot");
  // Nada de símbolo sem nome.
  expect(html).not.toMatch(/task-dots|<i data-tone/);
});

it("na Lista, a etapa recolhe e um filtro mostra o que achou", () => {
  saved.set("tasksLayout", "list");
  saved.set("tasksFolded", '["review"]');
  const html = render([session("a"), session("b")], { b: { cr: cr() } });
  expect(html).toMatch(/aria-expanded="false" aria-label="Mostrar Em revisão"/);
  expect(html).toContain("Tarefa a");
  expect(html).not.toContain("Tarefa b");
});

it("o título do grupo conta as tarefas em palavras", () => {
  saved.set("tasksGroup", "project");
  const html = render([session("a", { status: "input" }), session("b"), session("c", { projectId: "q" })]);
  const said = [...html.matchAll(/<span class="task-said">(.*?)<\/span><span class="spacer"/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  expect(said).toEqual(["2 tarefas · 1 precisa de você", "1 tarefa"]);
});

it("por PDD e história no ME; por projeto nas duas edições", () => {
  saved.set("tasksGroup", "work");
  const tree = [["PI-2", "PI-1", "Níveis"], ["PI-3", "PI-2", "Tela"], ["PI-4", "PI-2", "API"]].map(([key, paiKey, titulo]) => ({ key, paiKey, titulo, status: "To Do", statusCategoria: "todo" }) as MeproCard);
  const list = [session("a", { work: { key: "PI-1", kind: "pdd" }, parent: "PI-2", card: { key: "PI-3", url: "u" } }), session("b", { projectId: "q" })];
  const html = render(list, {}, { cards: { "PI-1": { key: "PI-1", titulo: "Alçada" } as MeproCard }, trees: { "PI-1": tree } });
  expect(html.includes("Abrir 1 tarefa")).toBe(EDITION.mepro);
  expect(html.includes("Sem PDD ou Bug")).toBe(EDITION.mepro);
  if (EDITION.mepro) expect(html).toMatch(/História.*PI-2.*Níveis/);
  saved.set("tasksGroup", "project");
  const projects = render(list);
  expect(projects.indexOf("loja-web")).toBeGreaterThan(-1);
  expect(projects).toMatch(/<h2[^>]*>api-pagamentos</);
});

it("as arquivadas entram como situação, com a conta delas", () => {
  const archived = [{ id: "x", projectId: "p", projectName: "loja-web", title: "Entregue", branch: null, card: null, pr: null, summary: null, workedMs: null, claudeSession: null, archivedAt: 1, worktree: "removed", branchState: "deleted", note: null } satisfies ArchivedSession];
  expect(render([session("a")], {}, { archived })).toMatch(/Arquivadas <span>1</);
});

it("o campo Filtrar diz o que procura e mostra o atalho", () => {
  const html = render([session("a")]);
  expect(html).toContain('aria-label="Filtrar tarefas por título, card, branch ou projeto"');
  expect(html).toContain('<kbd aria-hidden="true">/</kbd>');
});

it("concluída não conta como parada", () => {
  const html = render([session("a"), session("b")], { b: { cr: cr({ state: "merged" }) } });
  const filter = (name: string) => html.replace(/<svg.*?<\/svg>/g, "").match(new RegExp(`>${name} <span>(\\d+)<`))?.[1];
  expect(filter("Paradas")).toBe("1");
  expect(filter("Concluídas")).toBe("1");
});
