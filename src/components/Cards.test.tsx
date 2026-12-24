import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { cardRows } from "../lib/cardList";
import { decisionQueue } from "../lib/decisionQueue";
import { taskState } from "../lib/taskState";
import type { ChangeState } from "../lib/board";
import { deliverySteps } from "../lib/deliverySteps";
import type { MeproCard } from "../lib/mepro";
import type { Project, Session } from "../types";
import { CardPane, type CardPaneProps } from "./CardPane";
import { Cards, type CardsProps } from "./Cards";

const project = { id: "p", name: "loja-web", mono: "LW", color: "#7ab", path: "x" } as Project;
const card = (key: string, status: string, over: Partial<MeproCard> = {}): MeproCard => ({
  key, titulo: `Título ${key}`, tipo: "Tarefa", status, statusCategoria: status === "To Do" ? "todo" : "in_progress", responsavelNome: "Ana", paiKey: null, macro: key.split("-")[0], profundidade: "tarefa", raizKey: null, ...over,
});
const tab = (id: string, key: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: id, status: "idle", cwd: "x", branch: "feature/" + id, card: { key, url: "u" }, ...over });
const open = { cr: { provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } } } as unknown as ChangeState;
const noop = () => {};
const actions = { onOpen: noop, onAgent: noop, onStart: noop, onMove: noop, onStatus: noop, onParent: noop, onMaestro: noop, onEvidence: noop, readStatuses: async () => null };
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

type Extra = Partial<CardsProps> & { mine?: MeproCard[]; states?: Record<string, ChangeState> };
function render(sessions: Session[], list: MeproCard[], { mine = [], states = {}, trees = {}, ...over }: Extra = {}) {
  const cards = Object.fromEntries(list.map((c) => [c.key, c]));
  const rows = cardRows({ sessions, cards, mine, trees, states, stateOf: (s) => taskState({ session: s, steps: deliverySteps({ session: s, state: states[s.id], card: cards[s.card!.key], qa: true }), decision: decisionQueue({ sessions: [s], mrs: states })[0] }) });
  return renderToStaticMarkup(<Cards hidden={false} rows={rows} sessions={sessions} cards={cards} trees={trees} projects={[project]} title="Cards no ME.PRO" tracker="ME.PRO" cardUrl={(k) => "u/" + k} connected loading={false} error={null}
    checkedAt={null} onRefresh={noop} onConnect={noop} railOnly={false} read={async () => ({})} publish={async () => {}} {...actions} {...over} />);
}

describe("Cards", () => {
  it("agrupa por situação, com contagem, status e o próximo passo de cada card", () => {
    const back = tab("Exportar", "PF-1", { mepro: { key: "PF-1", status: "Return QA", category: "in_progress", returns: 1, back: "qa" } });
    const html = render([tab("Frete", "PF-2"), back], [card("PF-1", "Return QA"), card("PF-2", "In Development")], { mine: [card("PF-3", "To Do"), card("PF-4", "In Development")], states: { Frete: open } });
    expect(text(html)).toContain("Todos 4 Voltaram do QA 1 Prontos 1 Em desenvolvimento 2 Atrasados 1");
    const at = ["Título PF-3", "Título PF-4", "Frete"].map((x) => html.indexOf(x));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain(">Tratar retorno<");
    expect(html).toContain(">Começar<");
    expect(html).toContain(">Abrir aqui<");
    expect(html).toContain(">Mover card<");
    expect(text(html)).toContain("O MR !7 já está em revisão, mas o card não");
    expect(html).toContain("Sem tarefa aqui");
  });

  it("o retorno do QA é dito na etapa e no estado, sem repetir na linha", () => {
    const back = (id: string, key: string) => tab(id, key, { mepro: { key, status: "Return QA", category: "in_progress", returns: 1, back: "qa" } });
    const html = render([back("A", "PF-1"), back("B", "PF-5")], [card("PF-1", "Return QA"), card("PF-5", "Return QA")]);
    const said = [...html.matchAll(/class="mr-said"[^>]*>(.*?)<\/span><\/div>/g)].map((m) => m[1].replace(/<[^>]+>/g, " "));
    expect(said).toHaveLength(2);
    for (const s of said) expect(s).not.toContain("Voltou do QA");
    // Um botão cheio só, no primeiro.
    expect(html.match(/btn-accent/g)).toHaveLength(1);
  });

  it("card reaberto continua dito na linha: o status não conta isso", () => {
    const html = render([tab("A", "PF-1", { mepro: { key: "PF-1", status: "In Development", category: "in_progress", returns: 1, back: "reopened" } })], [card("PF-1", "In Development")]);
    expect(html).toMatch(/class="card-back">Card reaberto/);
  });

  it("na visão por PDD, o status da história fica na coluna de status", () => {
    const story = card("PI-2", "To Do", { paiKey: "PI-1", titulo: "Replicar" });
    const html = render([tab("m", "PI-1", { kind: "maestro", work: { key: "PI-1", kind: "pdd" } })], [card("PI-1", "In Development")], { mine: [story], trees: { "PI-1": [story] }, byTree: true });
    expect(html).toMatch(/data-kind="story">.*?<span class="card-stage"><span class="card-status"/);
  });

  it("só o card com tarefa aqui troca de status", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { mine: [card("PF-4", "In Development")] });
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Mudar o status de PF-2. Agora: In Development"');
  });

  it("a cor do status é a do próprio card, não a do grupo em que ele aparece", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "To Do")]);
    expect(html).toContain("Em desenvolvimento");
    expect(html).toMatch(/class="card-status" data-group="ready"/);
  });

  it("história sem tarefa própria aparece uma vez, com a ação no cabeçalho", () => {
    const pdd = card("PI-1", "In Development", { titulo: "Alçada" });
    const story = card("PI-2", "To Do", { paiKey: "PI-1", titulo: "Replicar" });
    const maestro = tab("m", "PI-1", { kind: "maestro", work: { key: "PI-1", kind: "pdd" } });
    const html = render([maestro], [pdd], { mine: [story], trees: { "PI-1": [story] }, byTree: true });
    expect(html.match(/data-card="PI-2"/g)).toHaveLength(1);
    expect(html).toContain(">Começar<");
  });

  it("na edição pessoal os nomes concordam com issue", () => {
    const html = render([tab("Loja", "LJ-1", { card: { key: "LJ-1", title: "Loja", url: "https://x", tracker: "jira" } } as Partial<Session>)], [], { tracker: "Jira", states: { Loja: { cr: { ...(open as { cr: object }).cr, state: "merged" } } as ChangeState } });
    expect(html).toContain("Concluídas");
    expect(html).not.toContain("Concluídos");
  });

  it("diz de onde vem a lista e o que ficou de fora", () => {
    expect(text(render([], [], { mine: [card("PF-3", "To Do")] }))).toContain("atualizados nos últimos 60 dias");
  });

  it("erro na leitura mantém os cards das tarefas e oferece tentar de novo", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { error: "Limite de leituras do ME.PRO." });
    expect(html).toContain("Limite de leituras do ME.PRO.");
    expect(html).toContain("Tentar de novo");
    expect(html).toContain("Frete");
  });

  it("vazio, carregando e sem conexão são telas diferentes", () => {
    expect(render([], [])).toContain("Nenhum card aberto");
    expect(render([], [], { loading: true })).toContain("Buscando seus cards");
    expect(render([], [], { connected: false })).toContain("Conecte o ME.PRO");
  });

  it("na edição pessoal, as issues que têm tarefa, sem status nem a visão por PDD", () => {
    const html = render([tab("Login", "LOJA-1", { card: { key: "LOJA-1", url: "j", tracker: "jira" } })], [], { tracker: "Jira", title: "Issues no Jira" });
    expect(html).toContain("Issues no Jira");
    expect(html).not.toContain("PDD e história");
    expect(html).not.toContain("aria-haspopup");
    expect(text(html)).toContain("Entram aqui as issues que têm tarefa aberta");
  });
});

describe("CardPane", () => {
  const row = (over: Partial<CardPaneProps["row"]> = {}): CardPaneProps["row"] => ({ key: "PF-2", card: card("PF-2", "In Development"), session: tab("Frete", "PF-2"), group: "dev", back: null, late: null, movable: true, here: { situation: "idle", tone: "calm", icon: "ready", label: "Pronta", brief: "Pronta" }, cr: null, ...over });
  const pane = (over: Partial<CardPaneProps> = {}) => renderToStaticMarkup(<CardPane row={row()} title="Frete" where={null} project={project} tracker="ME.PRO" request="MR" url="u" details={{}} reading={false} error={null} draft="" onDraft={noop} onRetry={noop} onClose={noop} publish={async () => {}} {...actions} {...over} />);

  it("mostra a descrição como está e os comentários um a um", () => {
    const html = pane({ details: { description: "Linha 1\nh3. Critérios", comments: { list: [{ author: "Paula", at: "2026-12-14T18:35:36Z", body: "Com vírgula, quebra." }, { author: "Ana", at: "", body: "Ok" }], more: true } } });
    expect(html).toContain("Linha 1\nh3. Critérios");
    expect(html.match(/class="card-said"/g)).toHaveLength(2);
    expect(html).toContain("Paula");
    expect(text(html)).toContain("mais antigos no ME.PRO");
  });

  it("voltou do QA: os comentários vêm antes da descrição", () => {
    const html = pane({ row: row({ back: "qa", group: "back" }), details: { description: "Texto", comments: { list: [], more: false } } });
    expect(html.indexOf("Comentários")).toBeLessThan(html.indexOf("Descrição"));
    expect(html).toContain("Tratar retorno");
    expect(html).toContain("Nenhum comentário");
  });

  it("status atrasado explica e move para o status certo", () => {
    const html = pane({ row: row({ late: { event: "review", to: "Code Review", why: "O MR !7 já está em revisão, mas o card não" } }) });
    expect(html).toContain("Status atrasado");
    expect(html).toContain("Mover para Code Review");
  });

  it("avisa que o comentário não pode ser editado e só publica com texto", () => {
    expect(text(pane())).toContain("não dá para editar nem apagar");
    expect(pane()).toMatch(/<button type="submit"[^>]*disabled/);
    expect(pane({ draft: "Testado no trunk" })).not.toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("falha de leitura não vira descrição vazia", () => {
    const html = pane({ error: "Leitura incompleta do ME.PRO." });
    expect(html).toContain("Leitura incompleta do ME.PRO.");
    expect(html).not.toContain("Sem descrição");
    // Sem nada lido, um título sozinho pareceria vazio.
    expect(html).not.toContain(">Descrição<");
    expect(pane({ reading: true })).toContain("Lendo o card");
  });

  it("issue do Jira não tem comentários aqui", () => {
    const html = pane({ tracker: "Jira", row: row({ card: null, movable: false }), details: { description: "x" } });
    expect(html).not.toContain("Comentários");
    expect(html).not.toContain("Evidência para o QA");
  });
});
