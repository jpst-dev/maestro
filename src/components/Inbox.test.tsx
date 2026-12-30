import { renderToStaticMarkup } from "react-dom/server";
import { sameModes } from "../lib/feedback";
import { afterEach, expect, it } from "vitest";
import { decisionQueue } from "../lib/decisionQueue";
import { deliverySteps } from "../lib/deliverySteps";
import { addRequest, closeRequest } from "../lib/permissions";
import { composeInbox, type ReviewItem } from "../lib/reviewInbox";
import type { Project, Session } from "../types";
import type { ChangeState } from "../lib/board";
import { Inbox } from "./Inbox";
import { ConsultationBook, opinionSignals, type Consultation, type OpinionEntry } from "../lib/consultations";

const project = { id: "p", name: "loja-web", mono: "LW", color: "#7ab", path: "x" } as Project;
const tab = (id: string, over: Partial<Session>): Session => ({ id, projectId: "p", title: id, status: "idle", cwd: "x", branch: "feature/" + id, ...over });
const mr = { id: "r", iid: 42, title: "Cobrança", author: "ana", projectName: "loja-web", localProjectIds: ["p"], url: "https://x/42", cardMatch: { state: "none", keys: [] }, works: [] } as unknown as ReviewItem;

function render(sessions: Session[], over: Partial<Parameters<typeof Inbox>[0]> = {}, states: Record<string, ChangeState> = {}) {
  const items = composeInbox(decisionQueue({ sessions, mrs: states }), over.items ? [] : [mr]);
  return renderToStaticMarkup(
    <Inbox items={items} selected={null} onSelect={() => {}} projects={[project]} states={states} builds={{}} cards={{}} trees={{}}
      feedbackModes={sameModes("button")} overrides={new Map()} stepsOf={(session) => deliverySteps({ session, state: states[session.id], qa: false })}
      working={2} request="PR" hour={9} railOnly={false} onOpen={() => {}} onTerminal={() => {}} onTask={() => {}} onChanges={() => {}} onDelivery={() => {}} onRetry={() => {}} onSeen={() => {}}
      onReview={() => {}} onFeedback={() => {}} onFeedbackAction={() => {}} onBoard={() => {}} {...over} />,
  );
}
const bash = { id: 1, session: "Frete", toolName: "Bash", toolInput: { command: "npm test" }, suggestions: [{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] };
afterEach(() => { closeRequest(1); closeRequest(2); });

it("shows the shared decision only in the focused pane and leaves kept text out of results", () => {
  const item: Consultation = { id: "opaque", stage: "proposed", left: 200, running: false, waiting: false, reason: null, delivery: null, from: "Codex", agent: "Claude", tab: null, read: false, tabs: null,
    content: { goal: "Objetivo", question: "Pergunta privada", files: [], folder: "x", branch: "b", roles: ["a", "b"],
      seconds: 600, rounds: 1, model: "", effort: "", current: true, returns: true, answer: null, cause: null, gaps: [] } };
  const entries = new Map<string, OpinionEntry>([["A", { readAt: performance.now(), page: { requests: [item], history: [], used: 1, limit: 10, record: null } }]]);
  const sessions = [tab("A", {})];
  const show = () => {
    const rows = decisionQueue({ sessions, opinions: opinionSignals(entries) });
    expect(JSON.stringify(rows)).not.toContain("privada");
    return render(sessions, { items: composeInbox(rows, []), opinions: { entries, book: new ConsultationBook(async () => {}) } });
  };
  const html = show();
  expect(html.match(/Pergunta privada/g)).toHaveLength(1);
  expect([...html.matchAll(/data-act[^>]*>([^<]+)</g)].map(m => m[1].trim())).toEqual(["Autorizar uma consulta", "Recusar"]);
  item.stage = { closed: "done" };
  item.delivery = { kept: "paused" };
  item.content!.answer = "Resposta privada";
  expect(show()).toContain("Ver parecer");
  expect(show()).not.toContain("privada");
});

it("lista cada pendência uma vez, com filtros e contagem, e abre a primeira", () => {
  const html = render([tab("Frete", { status: "input" }), tab("Cotação", { status: "finished", unseen: true })]);
  expect(html).toContain("Precisa de você");
  expect(html).toContain("1 para decidir, 1 para revisar, 1 resultado");
  expect(html.match(/class="inbox-item"/g)).toHaveLength(3);
  expect(html.match(/aria-current="true"/g)).toHaveLength(1);
  expect(html).toMatch(/Tudo <span[^>]*>3</);
  expect(html).toMatch(/Decidir <span[^>]*>1</);
  expect(html.indexOf("Frete")).toBeLessThan(html.indexOf("Cobrança"));
  expect(html.indexOf("Cobrança")).toBeLessThan(html.indexOf("Cotação"));
});

it("responde o pedido ali mesmo, com as três escolhas em ordem", () => {
  addRequest(bash);
  const html = render([tab("Frete", { status: "input" })]);
  expect(html).toContain("Permitir que o Claude rode este comando?");
  expect(html).toContain("npm test");
  expect([...html.matchAll(/data-act[^>]*>([^<]+)</g)].map((m) => m[1].trim())).toEqual(["Permitir uma vez", "Permitir sempre nesta tarefa", "Recusar…"]);
});

it("single choice requires confirmation after selection", () => {
  addRequest({ id: 2, session: "Frete", toolName: "AskUserQuestion", toolInput: { questions: [{ question: "Qual banco?", options: [{ label: "Postgres" }, { label: "SQLite" }] }] }, suggestions: null });
  const html = render([tab("Frete", { status: "input" })]);
  expect(html).toContain("Qual banco?");
  expect(html.match(/data-act/g)).toHaveLength(2);
  expect(html.match(/role="radio"/g)).toHaveLength(2);
  expect(html).toMatch(/data-enter[^>]*disabled[^>]*>Responder/);
});

it("shows all command lines and the effective session scope before deciding", () => {
  addRequest({ ...bash, toolInput: { command: "one\ntwo\nthree\nfour" } });
  const html = render([tab("Frete", { status: "input", branch: "fix/freight" })]);
  expect(html).toContain("one\ntwo\nthree\nfour");
  expect(html).toContain("Nesta sessão: Bash(npm test)");
  expect(html).toMatch(/>fix\/freight</);
});

it("shows only a verified return and never attributes it to the card owner", () => {
  const session = tab("PF-7", { card: { key: "PF-7", url: "https://x/pf" }, mepro: { key: "PF-7", status: "Return QA", returns: 1, back: "qa", category: "in_progress" } });
  const cards = { "PF-7": { key: "PF-7", status: "Return QA", responsavelNome: "Owner", descricao: "Not the reason" } } as unknown as Parameters<typeof Inbox>[0]["cards"];
  const detail = (verifiedCards = {}) => render([session], { cards, verifiedCards }).split('class="inbox-focus"')[1];
  expect(detail()).not.toMatch(/Return QA|Analisar retorno|Abrir card/);
  const withOtherReason = render([{ ...session, status: "input" }], { cards, verifiedCards: {} });
  expect(withOtherReason).toContain("Retorno não confirmado");
  expect(withOtherReason).not.toContain("Voltou do QA");
  expect(detail(cards)).toContain("Motivo não disponível na fila");
  expect(detail(cards)).toContain("Abrir card");
  expect(detail(cards)).not.toMatch(/Owner|Not the reason/);
});

it("navigates within the visible group with a single selected item", () => {
  const html = render([tab("Frete", { status: "input" })]);
  expect(html).toContain("1 de 2");
  expect(html).toMatch(/aria-label="Pendência anterior"[^>]*disabled/);
  expect(html).toContain('aria-label="Próxima pendência"');
});

it("pedido que o app não reconhece volta para o terminal, sem botão de decisão", () => {
  addRequest({ id: 1, session: "Frete", toolName: "Desconhecida", toolInput: {}, suggestions: null });
  const html = render([tab("Frete", { status: "input" })]);
  expect(html).toContain("Abrir o terminal");
  expect(html).not.toContain("Permitir");
});

it("comentários do MR aparecem com quem falou, e o pedido de ajuste sai dali", () => {
  const cr = { provider: "gitlab", number: 7, title: "Frete", state: "open", webUrl: "https://x/7", targetBranch: "main", draft: false, conflict: false, blocker: null, approvedBy: [], comments: 1, ci: "passed", review: "pending", headSha: "a", gitlab: { role: "self" },
    threads: [{ id: "t", author: "Marina", body: "Falta o arredondamento", path: "a/Frete.cs", line: 3, replies: 0, lastNote: 1, webUrl: "https://x/7#1" }] };
  const html = render([tab("Frete", { status: "finished" })], {}, { Frete: { cr } as unknown as ChangeState });
  expect(html).toContain("Marina");
  expect(html).toContain("Falta o arredondamento");
  expect(html).toContain("Pedir ajustes e push");
});

it("resultado dá para marcar como visto sem abrir a tarefa", () => {
  const html = render([tab("Cotação", { status: "finished", unseen: true })], { items: composeInbox(decisionQueue({ sessions: [tab("Cotação", { status: "finished", unseen: true })] }), []) });
  expect(html).toContain("Claude terminou");
  expect(html).toContain("Marcar como vista");
});

it("fila vazia diz o que está andando", () => {
  const html = render([], { items: [] });
  expect(html).toContain("Tudo em dia");
  expect(html).toContain("2 tarefas trabalhando");
  expect(html).not.toContain("inbox-item");
});

it("o que falta em segundo plano continua à vista", () => {
  const html = render([tab("Frete", { status: "input", deliveryIssue: "uncertain" })]);
  expect(html).toContain("Também nesta tarefa");
  expect(html).toContain("Envio incerto");
});

const reviewed = { provider: "gitlab", number: 7, title: "Frete", state: "open", webUrl: "https://x/7", targetBranch: "main", draft: false, conflict: false, blocker: null, approvedBy: [], comments: 1, ci: "failed", review: "pending", headSha: "a", gitlab: { role: "self" },
  threads: [{ id: "t", author: "Marina", body: "Falta o arredondamento", path: "a/Frete.cs", line: 3, replies: 0, lastNote: 1, webUrl: "https://x/7#1" }] };
const failing = { Frete: { cr: reviewed } as unknown as ChangeState };

it("expõe os dois motivos na mesma linha e oferece uma decisão durante o trabalho", () => {
  const html = render([tab("Frete", { status: "working", summary: "Corrigindo os testes" }), tab("Outro", { status: "input" })], { selected: "task:Frete" }, failing);
  const line = html.match(/<button[^>]*class="inbox-item"[^>]*aria-current="true".*?<\/button>/)?.[0];
  expect(line).toContain("1 comentário");
  expect(line).toContain("CI falhou");
  expect(html).toContain("Corrigindo os testes");
  expect(html).toContain("Próxima decisão");
  expect(html).toContain("Aguarde o Claude terminar para pedir ajustes e push");
  expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Pedir ajustes e push/);
  expect(html).not.toMatch(/data-act[^>]*>Próxima decisão/);
});

it("não oferece avançar para um resultado ou revisão sem outra decisão", () => {
  const html = render([tab("Frete", { status: "working" }), tab("Fim", { status: "finished", unseen: true })], {}, failing);
  expect(html).not.toContain("Próxima decisão");
});

it("com três motivos, mantém o pedido na frente e o acesso ao terceiro nos detalhes", () => {
  const html = render([tab("Frete", { status: "input" })], {}, failing);
  const line = html.match(/class="inbox-item-why">.*?<\/button>/)?.[0] ?? "";
  expect(line.replace(/<[^>]+>/g, "")).toContain("Claude aguarda resposta · 1 comentário · +1");
  expect(line).toContain('title="CI falhou"');
  expect(html).toContain("Ver build");
  expect(html).not.toContain("Pedir ajustes e push");
});

it("com o CI quebrado, os comentários continuam com o pedido deles", () => {
  const html = render([tab("Frete", { status: "finished" })], {}, failing);
  expect(html).toContain("1 comentário em aberto");
  expect(html).toContain("Pedir ajustes e push");
  expect(html).not.toContain("Pedir correção do CI");
});

it("repetir um pedido exige o clique: o número não repete", () => {
  const key = decisionQueue({ sessions: [tab("Frete", { status: "finished" })], mrs: failing })[0].reasons[0].key;
  const html = render([tab("Frete", { status: "finished", feedback: { key, at: 1 } })], {}, failing);
  expect(html).toContain("Repetir pedido");
  expect(html).not.toMatch(/data-act[^>]*>Repetir pedido/);
});

it("quando o Claude não pode receber, o pedido fica apagado e diz por quê", () => {
  const html = render([tab("Frete", { status: "idle" })], {}, failing);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Pedir ajustes e push/);
  expect(html).toContain("O Claude ainda não respondeu nesta conversa");
  expect(html).not.toMatch(/data-act[^>]*>Pedir ajustes/);
});

it("cada linha diz o card e o projeto por extenso", () => {
  const html = render([tab("Frete", { status: "input", card: { key: "PF-7", url: "u" } }), tab("Cotação", { status: "input" })]);
  expect(html).toContain("<code>PF-7</code>");
  expect(html).toContain("PF-7 · loja-web");
  expect(html).toContain('class="sr-only">loja-web<');
  expect(html).toContain("!42 · loja-web");
});

it("fila vazia fala de tarefa", () => {
  expect(render([], { items: [] })).toContain("Quando alguma tarefa precisar de uma decisão, ela aparece aqui.");
});
