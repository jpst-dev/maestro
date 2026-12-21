import { EDITION } from "../lib/edition";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ChangeRequest, ChangeState } from "../lib/board";
import type { Project, Session } from "../types";
import { Board } from "./Board";

// A renderização estática lê a mesma fila, sem assinar eventos do navegador.
vi.mock("../lib/permissions", async (importOriginal) => {
  const permissions = await importOriginal<typeof import("../lib/permissions")>();
  return { ...permissions, useRequests: permissions.openRequests };
});

const preferences = new Map<string, string>();
beforeEach(() => preferences.clear());
vi.stubGlobal("localStorage", { getItem: (key: string) => preferences.get(key) ?? null });

const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const session = (id: string, extra: Partial<Session> = {}): Session => ({ id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: `feature/${id}`, cwd: "C:/loja", ...extra });
const cr = (extra: Partial<ChangeRequest>): ChangeRequest => ({
  provider: "github", number: 7, title: "PR", state: "open", draft: false, webUrl: "https://example.test/7", targetBranch: "main", headSha: "abc",
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...extra,
});

function render(sessions: Session[], states: Record<string, ChangeState> = {}, extra: Partial<React.ComponentProps<typeof Board>> = {}) {
  const noop = () => {};
  return renderToStaticMarkup(
    <Board projects={[project]} sessions={sessions} states={states} builds={{}} cards={{}} trees={{}} connected={["GitHub"]} checkedAt={{}} refreshing={false}
      onRefresh={noop} onOpen={noop} onConnect={noop} feedbackMode="off" onFeedbackAction={noop} onFeedback={noop} onMoveCard={noop} onBack={noop} onArchive={noop} archivedCount={0} onShowArchived={noop} {...extra} />,
  );
}
/** Texto que a pessoa vê no rodapé: sem o que ficou só para leitor de tela. */
const footers = (html: string) => [...html.matchAll(/<footer[^>]*>(.*?)<\/footer>/g)].map((m) => m[1].replace(/<span class="sr-only">[^<]*<\/span>/g, "").replace(/<[^>]+>/g, ""));

const mixed = [session("idle"), session("waiting", { status: "input" }), session("merged")];
const merged = { merged: { cr: cr({ state: "merged" }) } };

it("recolhe as extremidades e informa os totais sem ocultar a decisão", () => {
  const html = render(mixed, merged);
  expect(html).toContain('aria-label="Mostrar a raia Parada, 1 sessão"');
  expect(html).toContain('aria-label="Mostrar a raia Mergeado, 1 sessão"');
  expect(html).not.toContain("Tarefa idle");
  expect(html).not.toContain("Tarefa merged");
  expect(html).toContain("Tarefa waiting");
});

it("preserva a preferência anterior de Parada e trata Mergeado separadamente", () => {
  preferences.set("boardIdleFolded", "0");
  expect(render(mixed, merged)).toContain("Tarefa idle");
  expect(render(mixed, merged)).not.toContain("Tarefa merged");
  preferences.set("boardIdleFolded", "1");
  preferences.set("boardMergedFolded", "0");
  const html = render(mixed, merged);
  expect(html).not.toContain("Tarefa idle");
  expect(html).toContain("Tarefa merged");
  expect(html).toContain('aria-label="Recolher a raia Mergeado"');
});

it("mantém visíveis as sessões quando só há trabalho nas extremidades e não há preferência", () => {
  const html = render([session("idle"), session("merged")], merged);
  expect(html).toContain("Tarefa idle");
  expect(html).toContain("Tarefa merged");
  expect(html).not.toContain("Nada aqui");
});

it("um pedido em uma sessão mergeada fica à vista mesmo com a raia recolhida", () => {
  preferences.set("boardMergedFolded", "1");
  const html = render([session("work", { status: "working" }), session("merged", { status: "input" })], merged);
  expect(html).toContain("Tarefa merged");
  expect(html).not.toContain('aria-label="Recolher a raia Mergeado"');
  expect(preferences.get("boardMergedFolded")).toBe("1");
});

it("reserva o destaque para quem espera uma resposta e mantém os sinais de CI e de conclusão", () => {
  const html = render([session("ask", { status: "input" }), session("ci"), session("done", { status: "finished", unseen: true })],
    { ci: { cr: cr({ ci: "failed" }) } });
  expect(html.match(/data-attention="true"/g)).toHaveLength(1);
  expect(html).toContain("CI falhou");
  expect(html).toContain("Terminou");
});

it("mostra o tempo no topo do pedido sem esconder o link do PR nem repetir a idade", () => {
  const html = render([session("ask", { status: "input", attentionAt: Date.now() - 125000 })], { ask: { cr: cr({}) } });
  expect(html.split('class="board-card-title"')[0]).toContain("2 min");
  expect(html.match(/2 min/g)).toHaveLength(1);
  expect(footers(html)[0]).toContain("#7");
});

it("não repete no rodapé do cartão o nome da raia nem escreve 'sem MR'", () => {
  preferences.set("boardIdleFolded", "0");
  preferences.set("boardMergedFolded", "0");
  const html = render(
    [session("parada"), session("trabalhando", { status: "working" }), session("mergeada"), session("pronta")],
    { mergeada: { cr: cr({ state: "merged" }) }, pronta: { cr: cr({ review: "approved", approvedBy: ["ana"] }) } },
  );
  const text = footers(html).join("|");
  for (const repeated of ["Parada", "Trabalhando", "Mergeado", "Pronto", "sem MR", "sem git"]) expect(text).not.toContain(repeated);
  // O estado continua no cartão para leitor de tela.
  expect(html).toContain('<span class="sr-only">Parada</span>');
});

it("mantém no rodapé o estado que a raia não diz", () => {
  const text = footers(render([session("rascunho"), session("revisao")], { rascunho: { cr: cr({ draft: true }) }, revisao: { cr: cr({}) } })).join("|");
  expect(text).toContain("Rascunho");
  expect(text).toContain("Esperando review");
});

it("mostra o projeto numa etiqueta no topo de todo cartão, sem faixa lateral", () => {
  const html = render([session("a", { status: "working" }), session("b", { status: "input" })]);
  expect(html.match(/class="board-proj"/g)).toHaveLength(2);
  expect(html.match(/class="board-proj-name">loja-web</g)).toHaveLength(2);
});

it("em Precisa de você, a faixa do topo diz o motivo e o tempo, sem repetir o nome da raia", () => {
  const html = render([
    session("ask", { status: "input", attentionAt: Date.now() - 180000 }),
    session("ci", { statusAt: Date.now() - 60000 }),
  ], { ci: { cr: cr({ ci: "failed" }) } });
  const reasons = [...html.matchAll(/class="board-reason-text">([^<]*)</g)].map((m) => m[1]);
  expect(reasons).toEqual(["Esperando você", "CI falhou"]);
  expect(html).toContain('data-reason="danger"');
  expect(html.match(/3 min/g)).toHaveLength(1);
});

it("oferece Revisar alterações no cartão Terminou quando há para onde levar", () => {
  const done = [session("done", { status: "finished", unseen: true })];
  expect(render(done)).not.toContain("Revisar alterações");
  expect(render(done, {}, { onReview: () => {} })).toContain("Revisar alterações");
});

it("PR sem review há mais de um dia fica âmbar e o rodapé diz Sem review", () => {
  const text = footers(render([session("velha", { statusAt: Date.now() - 2 * 86400000 })], { velha: { cr: cr({}) } })).join("|");
  expect(text).toContain("Sem review");
  expect(text).not.toContain("Esperando review");
});

it("mostra a chave do card junto da atividade, embaixo do título", () => {
  const html = render([session("k", { status: "working", summary: "Editando", card: { key: "LOJA-9", url: "https://example.test/9" } })]);
  const after = html.split('class="board-card-title"')[1];
  expect(after).toContain("LOJA-9");
  expect(after.indexOf("LOJA-9")).toBeLessThan(after.indexOf("Editando"));
});

it("raia do meio vazia vira trilho estreito, sem 'Nada aqui'", () => {
  const html = render([session("waiting", { status: "input" })]);
  expect(html).toContain('aria-label="Trabalhando, nenhuma sessão"');
  expect(html).toContain('aria-label="Em revisão, nenhuma sessão"');
  expect(html).not.toContain("Nada aqui");
  // A raia com cartão continua aberta.
  expect(html).not.toContain('aria-label="Precisa de você, nenhuma sessão"');
});

it("cabeçalho em uma linha resume as raias que têm sessão", () => {
  const html = render([session("a", { status: "input" }), session("b", { status: "input" }), session("c", { status: "working" })]);
  const summary = html.match(/<div class="board-summary"[^>]*>(.*?)<\/div>/)?.[1].replace(/(<[^>]+>)+/g, "|") ?? "";
  expect(summary).toContain("2|precisam de você");
  expect(summary).toContain("1|trabalhando");
  expect(summary).not.toContain("em revisão");
  expect(html).toContain('aria-label="Atualizar"');
});

it("com nada andando, as paradas viram uma grade por projeto e ocupam a largura", () => {
  preferences.set("boardIdleFolded", "1");
  const html = render([session("a"), session("b"), session("merged")], merged);
  expect(html).toContain('class="board-parked"');
  expect(html).not.toContain('class="board-columns"');
  expect(html).toContain('aria-label="Paradas"');
  expect(html).toContain('aria-label="Mergeado"');
  expect(html).toContain("Tarefa a");
  expect(html).toContain("Tarefa b");
  expect(html).toContain('<div class="board-parked-project">');
  // O projeto está no título do grupo: o cartão não repete a etiqueta.
  expect(html).not.toContain("board-proj-name");
  expect(html).toMatch(/<b>2<\/b><span class="board-summary-label">paradas · nada rodando<\/span>/);
});

it("basta uma sessão andando para voltar às raias", () => {
  const html = render([session("a"), session("w", { status: "working" })]);
  expect(html).not.toContain('class="board-parked"');
  expect(html).toContain('class="board-columns"');
});

it("na grade de paradas, as abas de um PDD ficam juntas e mantêm o projeto no cartão", () => {
  const pdd = { key: "PI-1", kind: "pdd" as const };
  const html = render([session("a", { work: pdd, parent: "PI-2" }), session("b")]);
  const work = html.indexOf("PI-1");
  const loose = html.indexOf('<div class="board-parked-project"><span');
  expect(work).toBeGreaterThan(-1);
  expect(html).toContain('data-kind="pdd"');
  // Cartão do PDD mostra o projeto; o solto, agrupado no projeto, não.
  expect(html.match(/board-proj-name/g)?.length).toBe(1);
  expect(loose).toBeGreaterThan(work);
});

const project2: Project = { id: "q", name: "api-pagamentos", path: "C:/api", color: "#f96", mono: "AP" };
function renderTwo(sessions: Session[]) {
  const noop = () => {};
  return renderToStaticMarkup(
    <Board projects={[project, project2]} sessions={sessions} states={{}} builds={{}} cards={{}} trees={{}} connected={["GitHub"]} checkedAt={{}} refreshing={false}
      onRefresh={noop} onOpen={noop} onConnect={noop} feedbackMode="off" onFeedbackAction={noop} onFeedback={noop} onMoveCard={noop} onBack={noop} onArchive={noop} archivedCount={0} onShowArchived={noop} />,
  );
}

it("Agrupar: oferece Raias e Por projeto, com Raias por padrão", () => {
  const html = renderTwo([session("a", { status: "working" }), session("b", { projectId: "q", status: "input" })]);
  expect(html).toContain('aria-label="Agrupar"');
  expect(html).toMatch(/<button type="button" aria-pressed="true"[^>]*>.*?Raias<\/button>/);
  expect(html).toContain('class="board-columns"');
});

it("Por projeto: uma linha por projeto, quem pede você primeiro, sem repetir o projeto no cartão", () => {
  preferences.set("boardByProject", "1");
  const html = renderTwo([session("a", { status: "working" }), session("idle"), session("b", { projectId: "q", status: "input" })]);
  expect(html).toContain("board-groups");
  expect(html.indexOf('aria-label="api-pagamentos"')).toBeLessThan(html.indexOf('aria-label="loja-web"'));
  expect(html).toContain("2 sessões · 1 parada");
  expect(html).toContain("1 precisa de você");
  // Parada vira só contagem na linha: nenhuma coluna Parada no cabeçalho.
  expect(html).not.toMatch(/data-lane="idle"[^>]*><span class="board-dot"/);
  expect(html).not.toContain("Tarefa idle");
  expect(html).not.toContain("board-proj-name");
});

it("mostra o campo Filtrar com o atalho /", () => {
  const html = render([session("a", { status: "working" })]);
  expect(html).toContain('aria-label="Filtrar sessões por título, chave, branch ou projeto"');
  expect(html).toContain('placeholder="Filtrar"');
  expect(html).toContain('<kbd aria-hidden="true">/</kbd>');
});

it("shows an inconclusive deploy only after checking this exact task and owned merge", () => {
  const gitlab = { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl",
    iid: 7, branch: "feature/PF-1", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: "c".repeat(40) };
  const card = { key: "PF-1", macro: "PF", profundidade: "tarefa", status: "Waiting for Build", statusCategoria: "in_progress",
    paiKey: null, raizKey: null, titulo: null, responsavelNome: null, tipo: "Tarefa" };
  const show = (role: "self" | "unknown" | "other", checked?: string) => {
    const mr = cr({ provider: "gitlab", state: "merged", gitlab: { ...gitlab, role } });
    return render([session(card.key)], { [card.key]: { cr: mr } }, {
      cards: { [card.key]: card }, unconfirmedDeployments: checked ? { [card.key]: checked } : {},
    }).includes("Deploy não confirmado");
  };
  const current = JSON.stringify([card.key, gitlab]);
  expect(show("self")).toBe(false);
  expect(show("self", current)).toBe(true);
  expect(show("self", "previous")).toBe(false);
  for (const role of ["other", "unknown"] as const) {
    expect(show(role, JSON.stringify([card.key, { ...gitlab, role }]))).toBe(false);
  }
});

it("board_without_sessions can consult incoming GitLab reviews", () => {
  const html = render([], {}, { incoming: { items: [], selected: [], batches: [], loading: false,
    consult: async () => {}, open: () => {} } });
  expect(html).toContain("Para revisar");
  expect(html).toContain("Consultar pedidos");
});

it("keeps task counts distinct from incoming requests when no session is open", () => {
  const mr = { id: "one", iid: 42, title: "Test", projectName: "Loja", author: "ana", localProjectIds: ["p"],
    cardMatch: { state: "none", keys: [] }, revision: "v1", done: false } as unknown as import("../lib/reviewInbox").ReviewItem;
  const html = render([], {}, { incoming: { items: [mr], selected: ["p"], batches: [], loading: false,
    consult: async () => {}, open: () => {} } });
  expect(html).toContain("!42");
  expect(html).not.toContain("Buscando no");
  expect(html).not.toContain("Nenhuma sessão aberta");
});

it("shows one history warning and keeps unconfirmed completions visible outside both counts", () => {
  const mr = { id: "one", iid: 42, title: "Test", projectName: "Loja", author: "ana", localProjectIds: ["p"],
    cardMatch: { state: "none", keys: [] }, revision: "v1", done: false, historyUnavailable: true,
    completionUnconfirmed: true } as unknown as import("../lib/reviewInbox").ReviewItem;
  const batches = ["p", "q"].map(id => ({ localProjectIds: [id], scope: null, rows: [], checkedAt: 120,
    state: "complete" as const, historyUnavailable: true, historyWarning: "Histórico indisponível",
    message: id === "p" ? "Pedido de fork" : null }));
  const html = render([], {}, { incoming: { items: [mr], selected: ["p", "q"], batches, loading: false,
    consult: async () => {}, open: () => {} } });
  expect(html.match(/Histórico indisponível/g)).toHaveLength(1);
  expect(html).toContain("Pedido de fork");
  expect(html).toContain("!42");
  expect(html).toContain("Conclusão não confirmada");
  expect(html).not.toContain("Para revisar<b>1");
  expect(html).not.toContain("Concluídos (1)");
});

it("exposes manual reports only in ME without introducing decisions", () => {
  const html = render([], {}, { meproAccount: 0, meproConnected: true });
  expect(html.includes("Relatórios do ME.PRO")).toBe(EDITION.mepro);
  expect(html).not.toContain("Gerar relatório");
  expect(html).not.toContain("precisa de você");
});
