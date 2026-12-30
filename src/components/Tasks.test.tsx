import type { ComponentProps } from "react";
import { sameModes } from "../lib/feedback";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ArchivedSession } from "../lib/archive";
import { feedbackKey, type ChangeRequest, type ChangeState } from "../lib/board";
import { decisionQueue } from "../lib/decisionQueue";
import { deliverySteps } from "../lib/deliverySteps";
import { EDITION } from "../lib/edition";
import type { MeproCard } from "../lib/mepro";
import { addRequest, closeRequest } from "../lib/permissions";
import type { CardRow } from "../lib/cardList";
import { composeInbox, type ReviewItem } from "../lib/reviewInbox";
import { taskState } from "../lib/taskState";
import type { Project, Session } from "../types";
import { taskItems } from "../lib/taskList";
import { TaskCard } from "./TaskCard";
import { Tasks } from "./Tasks";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
beforeEach(() => saved.clear());
afterEach(() => { closeRequest(1); closeRequest(2); });

const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const other: Project = { id: "q", name: "api-pagamentos", path: "C:/api", color: "#f96", mono: "AP" };
const session = (id: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: `feature/${id}`, cwd: "C:/loja", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github", number: 7, title: "PR", state: "open", draft: false, webUrl: "https://example.test/7", targetBranch: "main", headSha: "abc",
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...over,
});

function render(sessions: Session[], states: Record<string, ChangeState> = {}, over: Partial<ComponentProps<typeof Tasks>> = {}, requests?: ReadonlyMap<string, "card" | "terminal">, builds: ComponentProps<typeof Tasks>["ask"]["builds"] = {}) {
  const noop = () => {};
  const decisions = decisionQueue({ sessions, mrs: states, requests });
  const cardOf = (s: Session) => over.cards?.[s.card?.key ?? s.id];
  const stepsOf = (s: Session) => (s.kind === "maestro" ? [] : deliverySteps({ session: s, state: states[s.id], card: cardOf(s), qa: !!cardOf(s) }));
  return renderToStaticMarkup(
    <Tasks hidden={false} projects={[project, other]} sessions={sessions} cards={{}} trees={{}} decisions={decisions} inbox={composeInbox(decisions, over.reviews ?? [])} reviews={[]} cardRows={[]} titles={{ mrs: "MRs no GitLab", cards: "Cards no ME.PRO" }}
      onInbox={noop} onReview={noop} onMrs={noop} onCards={noop} onStartCard={noop} stepsOf={stepsOf}
      stateOf={(s) => taskState({ session: s, steps: stepsOf(s), decision: decisions.find((d) => d.sessionId === s.id) })}
      ask={{ states, builds, feedbackModes: sameModes("button"), overrides: new Map(), request: "MR", onOpen: noop, onTerminal: noop, onRetry: noop, onChanges: noop, onSeen: noop, onFeedback: noop, onFeedbackAction: noop }}
      connected checkedAt={null} refreshing={false} onRefresh={noop} onConnect={noop} onOpen={noop} onArchive={noop} onNewTask={noop} onOpenMaestro={noop} menuFor={() => []} railOnly={false} archivedSignal={0}
      archived={[]} onForget={noop} onHistory={() => undefined} {...over} />,
  );
}
/** Uma parte da página, pelo nome: coluna do quadro ou bloco ao lado. */
const part = (html: string, name: string) => html.match(new RegExp(`<section[^>]*aria-label="${name}[^"]*".*?</section>`))?.[0] ?? "";
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
const plain = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const cardOf = (html: string, id: string) => html.match(new RegExp(`<article[^>]*data-task="${id}".*?</article>`))?.[0] ?? "";
const review = (id: string, over: Partial<ReviewItem> = {}): ReviewItem => ({ id, projectId: "p", projectName: "loja-web", iid: 40, title: `Revisão ${id}`, author: "Paula", url: "u", revision: "r", cardMatch: { keys: [] }, works: [], stale: false, done: false, ...over } as unknown as ReviewItem);
const mine = (key: string, status: string, group: CardRow["group"], over: Partial<CardRow> = {}): CardRow => ({ key, group, card: { key, titulo: `Card ${key}`, status, statusCategoria: "todo", tipo: "Bug" } as MeproCard, session: null, back: null, late: null, movable: true, here: null, cr: null, ...over });

it("cada tarefa fica na coluna da etapa dela, e a coluna vazia diz que está vazia", () => {
  const html = render([session("a", { status: "working" }), session("b")], { b: { cr: cr() } });
  expect(part(html, "Desenvolvendo")).toContain("Tarefa a");
  expect(part(html, "Em revisão")).toContain("Tarefa b");
  expect(html).toContain('aria-label="Prontas para merge, nenhuma tarefa"');
  expect(plain(part(html, "Prontas para merge"))).toContain("Nenhum MR aprovado");
});

it("depois do merge a tarefa sai das colunas e vai para a faixa, com o que falta", () => {
  const card = { key: "PF-1", status: "Waiting for Build", statusCategoria: "in_progress", titulo: null } as MeproCard;
  const html = render([session("a", { card: { key: "PF-1", url: "u" } }), session("b"), session("c", { status: "input" })],
    { a: { cr: cr({ state: "merged" }) }, b: { cr: cr({ state: "merged" }) }, c: { cr: cr({ state: "merged" }) } }, { cards: { "PF-1": card } });
  const after = part(html, "Depois do merge");
  expect(plain(after)).toMatch(/Tarefa a .*Falta chegar ao trunk/);
  expect(plain(after)).toMatch(/Tarefa b .*Mergeada .*Arquivar/);
  // O que pede a pessoa continua à vista e contado.
  expect(plain(after)).toMatch(/Tarefa c .*Resolver/);
  expect(html).toMatch(/Precisam de você <span>1</);
  expect(html).not.toContain('class="task-card"');
});

it("keeps the merged status and actions without a project, key or timestamp", () => {
  const s = session("orphan", { projectId: "removed" });
  const states = { orphan: { cr: cr({ state: "merged" }) } };
  const [task] = taskItems({
    sessions: [s], projects: [], cards: {}, states, decisions: [], stepsOf: () => [],
    stateOf: session => taskState({ session, steps: [] }),
  });
  const noop = () => {};
  const html = renderToStaticMarkup(
    <TaskCard task={task} by="stage" now={0} cards={{}} menuFor={() => []}
      ask={{ states, builds: {}, feedbackModes: sameModes("button"), overrides: new Map(), request: "PR", onOpen: noop, onTerminal: noop, onRetry: noop, onChanges: noop, onSeen: noop, onFeedback: noop, onFeedbackAction: noop }}
      onArchive={noop} onMerge={noop} onResolve={noop} onOpen={noop} />,
  );
  expect(html).toContain('data-anchor="item:orphan"');
  expect(html).not.toMatch(/task-project|task-when|cr-track|undefined/);
  expect(plain(html)).toMatch(/Sem card.*#7.*Tarefa orphan.*Mergeada.*Arquivar/);
  expect(buttons(html).filter(x => x === "Arquivar")).toHaveLength(1);
});

it("o cartão diz o projeto por extenso e leva ao card pelo número dele", () => {
  const html = render([session("a", { card: { key: "LOJA-1", url: "u" } })]);
  expect(cardOf(html, "a")).toMatch(/class="task-project"[^>]*>loja-web</);
  expect(cardOf(html, "a")).toMatch(/<button[^>]*aria-label="Abrir o card LOJA-1"[^>]*>.*?LOJA-1/);
});

it("os filtros são só os que as colunas não dizem", () => {
  const html = render([session("a", { status: "input" }), session("b", { status: "working" }), session("c"), session("d")], { d: { cr: cr({ state: "merged" }) } });
  expect(html).toMatch(/Todas <span>4</);
  expect(html).toMatch(/Precisam de você <span>1</);
  // Entregue não conta como parada.
  expect(html).toMatch(/Paradas <span>1</);
  for (const gone of ["Trabalhando <span", "Falta o merge", "Concluídas", "Arquivadas", "Quadro"]) expect(html).not.toContain(gone);
});

it("o cartão mostra o motivo e manda resolver em Precisa de você, sem responder ali", () => {
  addRequest({ id: 1, session: "a", toolName: "Bash", toolInput: { command: "npm test" }, suggestions: null });
  const html = render([session("a", { status: "input" })], {}, {}, new Map([["a", "card"]]));
  expect(plain(cardOf(html, "a"))).toContain("Pede autorização");
  expect(cardOf(html, "a")).toContain("Quer rodar um comando");
  expect(buttons(cardOf(html, "a"))).toContain("Ver pedido");
  expect(html).not.toContain('aria-haspopup="dialog"');
  expect(html).not.toContain("Permitir");
});

it("uses the specific queue action only for a single actionable question", () => {
  addRequest({ id: 1, session: "a", toolName: "AskUserQuestion", toolInput: { questions: [
    { question: "Which?", options: [{ label: "One" }, { label: "Two" }] },
  ] }, suggestions: null });
  const sessions = [session("a", { status: "input" })];
  const card = new Map([["a", "card" as const]]);
  const single = cardOf(render(sessions, {}, {}, card), "a");
  expect(plain(single)).toContain("Aguarda resposta");
  expect(buttons(single)).toContain("Responder");
  expect(buttons(cardOf(render(sessions, { a: { cr: cr({ ci: "failed" }) } }, {}, card), "a"))).toContain("Resolver");
  expect(buttons(cardOf(render(sessions, {}, {}, new Map([["a", "terminal"]])), "a"))).toContain("Resolver");
});

it("keeps the queue for multiple reasons, missing requests and unsupported input", () => {
  const sessions = [session("a", { status: "input" })];
  expect(buttons(cardOf(render(sessions), "a"))).toContain("Resolver");
  addRequest({ id: 1, session: "a", toolName: "AskUserQuestion", toolInput: {}, suggestions: null });
  expect(buttons(cardOf(render(sessions, {}, {}, new Map([["a", "card"]])), "a"))).toContain("Resolver");
  closeRequest(1);
  addRequest({ id: 1, session: "a", toolName: "Bash", toolInput: { command: "npm test" }, suggestions: null });
  const card = cardOf(render(sessions, { a: { cr: cr({ review: "changes" }) } }, {}, new Map([["a", "card"]])), "a");
  expect(plain(card)).toContain("Pede autorização");
  expect(buttons(card)).toContain("Resolver");
  expect(buttons(card)).not.toContain("Ver pedido");
  addRequest({ id: 2, session: "a", toolName: "Bash", toolInput: { command: "npm run build" }, suggestions: null });
  const two = cardOf(render(sessions, {}, {}, new Map([["a", "card"]])), "a");
  expect(buttons(two)).toContain("Resolver");
});

it("offers the error through the same queue only when it stands alone", () => {
  const sessions = [session("a", { status: "error" })];
  expect(buttons(cardOf(render(sessions), "a"))).toContain("Ver erro");
  expect(buttons(cardOf(render(sessions, { a: { cr: cr({ ci: "failed" }) } }), "a"))).toContain("Resolver");
});

it("pairs live CI work with the remaining review and keeps unrelated or stale work separate", () => {
  const request = cr({ ci: "failed", review: "changes" });
  const active = { key: feedbackKey("ci", request), at: 1 };
  const card = (key: string, summary?: string) => cardOf(render([session("a", {
    status: "working", feedback: { ...active, key }, summary,
  })], { a: { cr: request } }), "a");
  const working = card(active.key, "Repairing the checkout suite");
  expect(plain(working)).toContain("Repairing the checkout suite");
  expect(buttons(working)).toContain("Ver revisão");
  expect(plain(card(active.key))).toContain("Corrigindo CI");
  const stale = card("old", "Unrelated work");
  expect(plain(stale)).toContain("Mudanças pedidas");
  expect(buttons(stale)).toContain("Resolver");
});

it("uses one view selector and a single task tree", () => {
  const html = render([session("a")]);
  expect(html).toContain('data-view="board"');
  const group = html.match(/<div role="group" aria-label="Visualização de tarefas".*?<\/div>/)?.[0] ?? "";
  expect(group).toContain('aria-label="Cartões"');
  expect(group).toContain('aria-label="Lista"');
  expect(group.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html.match(/data-task="a"/g)).toHaveLength(1);
});

it("counts the composed inbox, including reminders and unique reviews, separately from task filters", () => {
  const sessions = [session("a", { status: "input" })];
  const decisions = decisionQueue({ sessions, mrs: { a: { cr: cr({ ci: "failed" }) } } });
  expect(decisions[0].reasons.length).toBeGreaterThan(1);
  const reviews = [review("r"), review("r"), review("x", { completionUnconfirmed: true })];
  const inbox = composeInbox(decisions, reviews, [{ id: "daily", at: 1, title: "Daily", detail: "Reminder", dismiss: () => {} }]);
  const html = render(sessions, {}, { inbox, decisions, reviews: [review("r")] });
  expect(plain(html)).toContain("3 na fila");
  expect(plain(html)).toContain("1 para decidir · 1 para revisar · 1 resultado");
  expect(html).toMatch(/Precisam de você <span>1</);
  expect(html.match(/aria-controls="tasks-(now|pending|after)"/g)).toHaveLength(3);
});

it("shows the QA warning when collapsed without duplicating the task", () => {
  const s = session("qa", { card: { key: "PI-6034", url: "u" }, mepro: { key: "PI-6034", back: "qa", status: "Return QA", returns: 1, category: null } });
  const html = render([s], { qa: { cr: cr({ state: "merged" }) } }, { cards: { "PI-6034": { key: "PI-6034" } as MeproCard } });
  expect(plain(html)).toContain("1 retorno do QA");
  expect(html.match(/data-task="qa"/g)).toHaveLength(1);
  expect(part(html, "Depois do merge")).toContain("Resolver");
  expect(html).toMatch(/Precisam de você <span>1</);
});

it("Agora: o que o Claude faz, com os passos só quando ele tem uma lista", () => {
  const html = render([session("a", { status: "working", summary: "Editando frete.ts", todos: { done: 3, total: 5 }, usage: { linesAdded: 12, linesRemoved: 4 } as never }), session("b", { status: "working" }),
    session("m", { kind: "maestro", status: "working", work: { key: "PI-1", kind: "pdd" } })], {}, { cards: { "PI-1": { key: "PI-1", titulo: "Alçada" } as MeproCard } });
  const now = part(html, "Agora");
  expect(plain(now)).toMatch(/Tarefa a .*Trabalhando .*Editando frete.ts .*3 de 5 passos .*\+12 −4/);
  expect(now.match(/role="progressbar"/g)).toHaveLength(1);
  expect(plain(now)).toContain("Maestro de Alçada");
  // Com a faixa fechada o cartão mantém o andamento.
  expect(cardOf(html, "a")).toContain("Editando frete.ts");
  expect(plain(cardOf(html, "a"))).toContain("Trabalhando");
});

it("Agora diz o que o Claude foi corrigir, e não só que trabalha", () => {
  const conflict = cr({ conflict: true });
  const html = render([session("a", { status: "working", summary: "Lendo frete.ts", feedback: { key: feedbackKey("conflict", conflict), at: 1 } })], { a: { cr: conflict } });
  expect(plain(part(html, "Agora"))).toMatch(/Resolvendo conflito .*Lendo frete.ts/);
});

it("empty segments have no toggleable content", () => {
  expect(plain(render([session("a")]))).toContain("0 trabalhando");
});

it("uses the same branch key in the overview and the card", () => {
  const html = render([session("a", { status: "working", branch: "feature/PI-6024" })]);
  expect(cardOf(html, "a")).toContain("PI-6024");
  expect(part(html, "Agora")).toContain("PI-6024");
});

it("includes all working sessions in the disclosure", () => {
  const html = render([1, 2, 3, 4, 5].map((n) => session(`w${n}`, { status: "working", workingSince: n })));
  expect(part(html, "Agora").match(/class="now-tile"/g)).toHaveLength(5);
  expect(part(html, "Agora").match(/class="task-when"/g)).toHaveLength(5);
});

it("código pronto sem MR oferece abrir", () => {
  const html = render([session("a", { status: "finished", unseen: true, usage: { linesAdded: 9, linesRemoved: 0 } as never })], { a: { cr: null } });
  expect(buttons(cardOf(html, "a"))).toContain("Revisar e abrir MR");
});

it("blocos complementares com os MRs de colegas e os cards da sprint sem tarefa", () => {
  const html = render([session("a")], {}, { reviews: [review("r1")], cardRows: [mine("PF-1", "To Do", "ready"), mine("PF-2", "In Development", "dev"), mine("PF-3", "Ready for Testing", "qa")] });
  expect(plain(part(html, "Para você revisar"))).toMatch(/1 .*Revisão r1 .*!40 .*de Paula .*Revisar/);
  const next = plain(part(html, "Para começar"));
  expect(next).toMatch(/2 .*Card PF-1 .*Começar .*Card PF-2 .*Criar tarefa/);
  expect(next).not.toContain("PF-3");
  // O link leva o nome da página de destino.
  expect(part(html, "Para começar")).toContain('aria-label="Abrir Cards no ME.PRO"');
  expect(part(render([session("a")], {}, { cardRows: [mine("LOJA-1", "To Do", "ready")], titles: { mrs: "PRs no GitHub", cards: "Issues no Jira" } }), "Para começar")).toContain(">Issues<");
});

it("bloco complementar vazio não aparece", () => {
  const html = render([session("a")]);
  for (const name of ["Para você revisar", "Para começar"]) expect(part(html, name)).toBe("");
});

it("parada fica no fim da coluna, sem cor", () => {
  const html = part(render([session("parada"), session("a", { status: "working" })]), "Desenvolvendo");
  expect(html.indexOf("Tarefa a")).toBeLessThan(html.indexOf("Tarefa parada"));
  expect(cardOf(html, "parada")).toContain('data-calm="true"');
  // "Pronta", a palavra da lateral, aqui se leria como tarefa acabada.
  expect(plain(cardOf(html, "parada"))).toMatch(/Sem card .*Parada/);
  expect(cardOf(html, "parada")).not.toContain("Pronta");
});

it("a base atrasada continua à mão quando outro motivo vem antes", () => {
  const states: Record<string, ChangeState> = { a: { cr: cr(), baseNotice: { key: "base:1", label: "2 commits atrás de main" } } };
  expect(plain(cardOf(render([session("a")], states), "a"))).toContain("2 commits atrás de main");
  expect(render([session("a", { status: "error", unseen: true, error: "Caiu" })], states)).toContain('aria-label="Abrir Detalhes · 2 commits atrás de main"');
});

it("MR que não deu para ler não vira 'sem MR' em silêncio", () => {
  const html = render([session("a")], { a: { error: "401 Unauthorized" } });
  expect(html).toContain("Não consegui ler o MR de 1 tarefa");
  expect(part(html, "Desenvolvendo")).toContain("MR não lido");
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

it("o cartão acompanha o MR: CI, comentários, aprovação e merge, sempre com nome", () => {
  const html = render([session("a", { status: "working" }), session("b", { status: "working" }), session("c")],
    { a: { cr: cr({ ci: "passed", review: "approved", approvedBy: ["marina"], comments: 3 }) }, b: { cr: null }, c: { cr: cr({ ci: "failed", review: "changes" }) } }, { onMr: () => {} });
  for (const text of ["#7", "CI", "Comentários", "3", "Aprovação", "Merge"]) expect(cardOf(html, "a")).toContain(`>${text}<`);
  expect(cardOf(html, "a")).toContain('aria-label="Aprovação: Aprovado por marina"');
  expect(cardOf(html, "b")).not.toMatch(/cr-chip|cr-track/);
  // A linha do tempo já diz que o CI falhou e que pediram mudanças: o cartão não repete.
  expect(cardOf(html, "c")).toContain('aria-label="CI: CI falhou"');
  expect(cardOf(html, "c").match(/<button[^>]*aria-label="(?:CI|Comentários|Aprovação|Merge):/g)).toHaveLength(4);
  expect(buttons(cardOf(html, "c"))).toContain("Resolver");
  // Nada de símbolo sem nome.
  expect(html).not.toMatch(/task-dots|<i data-tone/);
});

it("describes the new summary destinations only with delivery navigation connected", () => {
  const html = render([session("a")], { a: { cr: cr() } }, { onDelivery: vi.fn(), onMr: vi.fn() });
  const card = cardOf(html, "a");
  expect(card).toMatch(/aria-label="CI:[^"]+" aria-description="Ver CI no Resumo"/);
  expect(card).toMatch(/aria-label="Comentários:[^"]+" aria-description="Ver comentários no Resumo"/);
  expect(card).toMatch(/aria-label="Aprovação:[^"]+" aria-description="Abrir o PR"/);
  expect(card).toMatch(/aria-label="Merge:[^"]+" aria-description="Abrir o PR #7 no GitHub"/);
});

it("only links directly to a build for the current head", () => {
  const headSha = "a".repeat(40);
  const point = (revision: string) => render([session("a")], { a: { cr: cr({ headSha }) } }, { onMr: () => {} }, undefined, {
    a: { builds: [{ provider: "jenkins", config: "j", name: "Core", id: "1", number: "984", ci: "failed", webUrl: "https://example.test/984", revision, statusText: "2 testes" }], error: null },
  });
  expect(point(headSha)).toMatch(/aria-label="CI:[^"]+" aria-description="Abrir o build"/);
  expect(point("b".repeat(40))).toMatch(/aria-label="CI:[^"]+" aria-description="Abrir o PR"/);
});

it("o que a linha do tempo não diz continua escrito", () => {
  const said = (over: Partial<ChangeRequest>, s: Partial<Session> = {}) => plain(cardOf(render([session("a", s)], { a: { cr: cr(over) } }), "a"));
  expect(said({ conflict: true })).toContain("Conflito");
  expect(said({ draft: true })).toContain("Rascunho");
  expect(said({ ci: "failed" }, { status: "error" })).toContain("Erro na sessão");
  expect(said({})).toContain("Esperando revisão");
});

it("counts only project cards in the column and includes merged tasks in the accessible summary", () => {
  saved.set("tasksGroup", "project");
  const html = render([session("a", { status: "input" }), session("b"), session("d"), session("c", { projectId: "q" })], { d: { cr: cr({ state: "merged" }) } });
  expect(html).toContain('aria-label="Recolher loja-web" aria-description="3 tarefas · 1 precisa de você · 1 depois do merge"');
  expect(html).toContain('aria-label="Recolher api-pagamentos" aria-description="1 tarefa"');
  expect(html).toMatch(/<h2[^>]*>loja-web<\/h2><span class="task-count">2<\/span>/);
});

it("keeps a project with only merged tasks in the overview without an empty card column", () => {
  saved.set("tasksGroup", "project");
  const html = render([session("a"), session("b", { projectId: "q" })], { b: { cr: cr({ state: "merged" }) } });
  expect(html).not.toContain('aria-label="Recolher api-pagamentos"');
  expect(plain(part(html, "Depois do merge"))).toContain("Tarefa b");
  expect(html.match(/data-task="b"/g)).toHaveLength(1);
});

it("no grupo do projeto, o cartão não repete o projeto", () => {
  saved.set("tasksGroup", "project");
  expect(cardOf(render([session("a")]), "a")).not.toContain("task-project");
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
