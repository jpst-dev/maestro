import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cardRows } from "../lib/cardList";
import { decisionQueue } from "../lib/decisionQueue";
import { taskState } from "../lib/taskState";
import type { ChangeState } from "../lib/board";
import { deliverySteps } from "../lib/deliverySteps";
import type { MeproCard } from "../lib/mepro";
import type { Project, Session } from "../types";
import { CardPane, type CardPaneProps } from "./CardPane";
import { Cards, type CardsProps } from "./Cards";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
beforeEach(() => saved.clear());

const project = { id: "p", name: "loja-web", mono: "LW", color: "#7ab", path: "x" } as Project;
const card = (key: string, status: string, over: Partial<MeproCard> = {}): MeproCard => ({
  key, titulo: `Título ${key}`, tipo: "Tarefa", status, statusCategoria: status === "To Do" ? "todo" : status === "Concluído" ? "done" : "in_progress", responsavelNome: "Ana", paiKey: null, macro: key.split("-")[0], profundidade: "tarefa", raizKey: null, ...over,
});
const tab = (id: string, key: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: id, status: "idle", cwd: "x", branch: "feature/" + id, card: { key, url: "u" }, ...over });
const open = { cr: { provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } } } as unknown as ChangeState;
const noop = () => {};
const actions = { onOpen: noop, onAgent: noop, onStart: noop, onMove: noop, onStatus: async () => true, onParent: noop, onEvidence: noop, readStatuses: async () => null };
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

type Extra = Partial<CardsProps> & { mine?: MeproCard[]; states?: Record<string, ChangeState> };
function render(sessions: Session[], list: MeproCard[], { mine = [], states = {}, trees = {}, ...over }: Extra = {}) {
  const cards = Object.fromEntries(list.map((c) => [c.key, c]));
  const rows = cardRows({ sessions, cards, mine, trees, states, stateOf: (s) => taskState({ session: s, steps: deliverySteps({ session: s, state: states[s.id], card: cards[s.card!.key], qa: true }), decision: decisionQueue({ sessions: [s], mrs: states })[0] }) });
  return renderToStaticMarkup(<Cards hidden={false} rows={rows} sessions={sessions} cards={cards} trees={trees} parents={{}} news={{}} projects={[project]} title="Cards no ME.PRO" tracker="ME.PRO" cardUrl={(k) => "u/" + k} connected loading={false} error={null}
    checkedAt={null} onRefresh={noop} onConnect={noop} railOnly={false} read={async () => ({})} publish={async () => {}} {...actions} {...over} />);
}

const columns = (html: string) => [...html.matchAll(/<section class="task-column card-column"[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/section>/g)].map((m) => [m[1], [...m[2].matchAll(/data-card="([^"]+)"/g)].map((k) => k[1])]);
const qa = (key: string) => tab("Exportar", key, { mepro: { key, status: "Return QA", category: "in_progress", returns: 1, back: "qa" } });

describe("Cards em quadro", () => {
  beforeEach(() => { saved.set("cardsLayout", "board"); });

  it("cada card na coluna da etapa dele, e o que voltou do QA primeiro", () => {
    const html = render([tab("Frete", "PF-2"), qa("PF-1")], [card("PF-1", "Return QA"), card("PF-2", "In Development")], { mine: [card("PF-3", "To Do"), card("PF-4", "Code Review"), card("PF-5", "Ready for Testing"), card("PF-6", "LIBERADO EM STG")] });
    expect(columns(html)).toEqual([
      ["A fazer, 1 card", ["PF-3"]], ["Em desenvolvimento, 2 cards", ["PF-1", "PF-2"]], ["Em revisão, 1 card", ["PF-4"]], ["Com o QA, 1 card", ["PF-5"]], ["Prontos, 1 card", ["PF-6"]],
    ]);
    expect(html).toMatch(/class="task-state card-note" data-tone="danger".*?Voltou do QA/);
    // O status só aparece quando a coluna não diz tudo.
    expect(text(html)).toContain("LIBERADO EM STG");
    expect(text(html)).not.toContain("In Development");
  });

  it("status que o app não conhece fica em Outras etapas, com o nome", () => {
    const html = render([], [], { mine: [card("PF-1", "Devolvido N2")] });
    expect(columns(html)).toContainEqual(["Outras etapas, 1 card", ["PF-1"]]);
    expect(text(html)).toContain("Devolvido N2");
  });

  it("mostra o MR que andou, o PDD ou Bug, o projeto e como está a tarefa daqui", () => {
    const bug = card("PF-9", "In Development", { tipo: "Bug", titulo: "Frete errado" });
    const html = render([tab("Frete", "PF-2", { status: "working" })], [card("PF-2", "In Development", { paiKey: "PF-9" })], { states: { Frete: open }, parents: { "PF-9": bug } });
    expect(html).toMatch(/class="task-state card-note" data-tone="attention".*?Status atrasado: o MR !7 já está em revisão/);
    expect(text(html)).toContain("PF-2 Tarefa");
    expect(text(html)).toContain("Bug Frete errado");
    expect(text(html)).toContain("loja-web");
    expect(text(html)).toContain("Trabalhando");
  });

  it("sem atraso, o cartão diz o MR e como ele está; de volta do QA, não repete o estado", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "Code Review")], { states: { Frete: open } });
    expect(text(html)).toContain("!7 Esperando revisão");
    expect(text(render([qa("PF-1")], [card("PF-1", "Return QA")])).match(/Voltou do QA/g)).toHaveLength(1);
  });

  it("o projeto do card sem tarefa sai da etiqueta do título", () => {
    const html = render([], [], { mine: [card("PF-3", "To Do", { titulo: "[loja-web] Cupom vencido" })] });
    expect(text(html)).toContain("loja-web");
    expect(html).toMatch(/data-card="PF-3"[^>]*title="Cupom vencido"/);
  });

  it("ponto de novidade só para comentário de outra pessoa", () => {
    saved.set("cardsSeen", JSON.stringify({ from: "2026-12-20T00:00:00Z", cards: {} }));
    const news = (author: string) => ({ "PF-3": { key: "PF-3", author, at: new Date(Date.now() - 3_600_000).toISOString(), comments: { n: 5, more: true }, files: { n: 2, more: false } } });
    for (const layout of ["board", "list"]) {
      saved.set("cardsLayout", layout);
      const html = render([], [], { mine: [card("PF-3", "To Do")], news: news("Paula Nunes") });
      expect(html).toContain("Paula comentou");
      expect(html).toContain('aria-label="5 comentários ou mais"');
      expect(html).toContain('aria-label="2 anexos"');
    }
    expect(render([], [], { mine: [card("PF-3", "To Do")], news: news("Paula") })).toContain("Comentário novo de Paula");
    expect(render([], [], { mine: [card("PF-3", "To Do")], news: news("Ana") })).not.toContain("Comentário novo");
  });

  it("etapa sem card vira tira, e o botão do cartão é o mesmo da lista", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { mine: [card("PF-3", "To Do")] });
    expect(html).toMatch(/data-empty="true"[^>]*>(?!<span class="stage-icon").*?Em revisão/);
    expect(html).toMatch(/<article class="card-tile".*?PF-3.*?>Começar</);
    expect(html).toMatch(/<article class="card-tile".*?PF-1.*?>Tratar retorno</);
  });

  it("agrupado por PDD e Bug, uma faixa para cada um com os prontos", () => {
    saved.set("cardsGroup", "work");
    const pdd = card("PI-1", "Em Andamento", { titulo: "Alçada", profundidade: "iniciativa" });
    const story = card("PI-2", "In Development", { titulo: "Replicar", paiKey: "PI-1" });
    const html = render([], [], { mine: [card("PI-3", "Code Review", { paiKey: "PI-2" }), card("PI-4", "Concluído", { paiKey: "PI-2", updatedAt: new Date().toISOString() }), card("PF-3", "To Do")], parents: { "PI-1": pdd, "PI-2": story } });
    const said = text(html);
    expect(said).toMatch(/PDD Alçada PI-1 1 de 2 prontos/);
    expect(said).toContain("Cards avulsos");
    // Na faixa do PDD, o cartão diz a história.
    expect(said).toContain("Replicar");
  });

  it("a história que ficou para trás das tarefas pode ser movida na faixa", () => {
    saved.set("cardsGroup", "work");
    const story = card("PI-2", "In Development", { titulo: "Replicar", paiKey: "PI-1" });
    const kid = card("PI-3", "Code Review", { paiKey: "PI-2" });
    const html = render([], [card("PI-1", "Em Andamento", { titulo: "Alçada", profundidade: "iniciativa" })], { mine: [kid], trees: { "PI-1": [story, kid] } });
    expect(html).toContain("Mover PI-2");
  });
});

describe("sprint e filtros", () => {
  const s2 = "[OM] Sprint 2 - Q4/2026";
  it("abre na sprint atual; Todos os meus traz o resto", () => {
    const mine = [card("PF-1", "In Development", { sprint: s2 }), card("PF-2", "To Do", { sprint: s2 }), card("PF-3", "To Do")];
    const html = render([], [], { mine });
    expect(text(html)).toContain("Sprint atual");
    expect(html).toContain(`data-tip="${s2}"`);
    expect(html).not.toContain('data-card="PF-3"');
    saved.set("cardsScope", "all");
    expect(render([], [], { mine })).toContain('data-card="PF-3"');
  });

  it("um filtro por situação que tem card, com a contagem do que está à vista", () => {
    const html = render([tab("Frete", "PF-2"), tab("Login", "PF-5")], [card("PF-2", "In Development"), card("PF-5", "In Development")], {
      mine: [card("PF-2", "In Development", { sprint: s2 }), card("PF-4", "To Do", { sprint: s2, tipo: "Bug" })], states: { Frete: open, Login: open },
    });
    expect(text(html)).toContain("Todos 2 A fazer 1 Desenvolvendo 1 Atrasados 1 Bugs 1");
    expect(text(html)).not.toContain("Com o QA");
  });

  it("sem sprint conhecida, mostra todos sem a escolha", () => {
    const html = render([], [], { mine: [card("PF-3", "To Do")] });
    expect(html).not.toContain("Sprint atual");
    expect(html).toContain('data-card="PF-3"');
    expect(text(html)).toContain("atualizados nos últimos 60 dias");
  });
});

describe("Cards em lista", () => {
  const rowOf = (html: string, key: string) => html.split('<article class="card-row"').find((x) => x.includes(`data-card="${key}"`))!;

  it("é como a página abre, separada por situação, com o que voltou do QA primeiro", () => {
    const html = render([qa("PF-1"), tab("Frete", "PF-2")], [card("PF-1", "Return QA"), card("PF-2", "In Development")], { mine: [card("PF-3", "To Do")] });
    expect(html.match(/<article class="card-row"/g)).toHaveLength(3);
    expect([...html.matchAll(/<h2>([^<]+) <span>/g)].map((m) => m[1])).toEqual(["Voltaram do QA para corrigir", "A fazer", "Em desenvolvimento"]);
  });

  it("o que o QA liberou e o concluído ficam juntos em Prontos, como no quadro", () => {
    const html = render([], [], { mine: [card("PF-3", "LIBERADO EM STG"), card("PF-4", "Concluído", { updatedAt: new Date().toISOString() })] });
    expect([...html.matchAll(/<h2>([^<]+) <span>(\d+)/g)].map((m) => [m[1], m[2]])).toEqual([["Prontos", "2"]]);
    expect(text(html)).toContain("Todos 2 Prontos 2");
  });

  it("a linha diz de onde vem, o status, a tarefa daqui, o MR e o próximo passo", () => {
    const bug = card("PF-9", "In Development", { tipo: "Bug", titulo: "Frete errado" });
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { mine: [card("PF-3", "To Do", { paiKey: "PF-9" }), card("PF-4", "In Development")], parents: { "PF-9": bug }, states: { Frete: open } });
    expect(text(rowOf(html, "PF-3"))).toMatch(/PF-3 Tarefa .*Bug Frete errado .*To Do .*Começar/);
    const own = text(rowOf(html, "PF-2"));
    expect(own).toMatch(/loja-web.* In Development .*Atrasado: MR em revisão .*!7 Esperando revisão .*Mover para revisão/);
    expect(text(rowOf(html, "PF-4"))).toMatch(/Sem tarefa aqui .*Criar tarefa/);
  });

  it("a linha diz a última mudança e não repete a etapa, que o status já conta", () => {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
    for (const group of ["stage", "work"]) {
      saved.set("cardsGroup", group);
      const html = render([], [], { mine: [card("PF-3", "Code Review", { updatedAt: at })] });
      expect(text(html)).toContain("Última mudança");
      expect(text(rowOf(html, "PF-3"))).toMatch(/há 3 h .*Code Review/);
      expect(text(rowOf(html, "PF-3"))).not.toContain("Em revisão");
    }
  });

  it("o retorno do QA também é dito uma vez só: no status", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { states: { Exportar: open } });
    expect(text(rowOf(html, "PF-1"))).toMatch(/Return QA .*!7 Esperando revisão/);
    expect(text(rowOf(html, "PF-1"))).not.toContain("Voltou do QA");
  });

  it("tarefa aberta e parada não parece card pronto", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "To Do")]);
    expect(text(html)).toContain("Aberta, parada");
    expect(text(html)).not.toMatch(/Pronta/);
  });

  it("cada grupo da lista diz pelo título o que falta e tem o ícone da etapa", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { mine: [card("PF-3", "Ready for Testing"), card("PF-4", "Code Review")] });
    expect(text(html)).toMatch(/Voltaram do QA para corrigir 1 .*QA achou um problema/);
    expect(text(html)).toMatch(/Esperando revisão 1 .*código está pronto/);
    expect(text(html)).toMatch(/Esperando o QA 1 .*build ou o teste/);
    expect(html.match(/class="stage-icon"/g)).toHaveLength(3);
    expect(html).not.toContain("stage-dot");
  });

  it("card com tarefa aberta leva até ela com um clique, na lista e no quadro", () => {
    for (const layout of ["list", "board"]) {
      saved.set("cardsLayout", layout);
      const html = render([tab("Frete", "PF-2")], [card("PF-2", "Code Review")], { mine: [card("PF-5", "In Development")] });
      expect(html).toMatch(/PF-2.*?>Abrir tarefa</);
      expect(html).toMatch(/<button[^>]*class="card-task"[^>]*aria-label="Abrir a tarefa do PF-2/);
      // Sem tarefa, o botão diz que vai criar uma.
      expect(html).toMatch(/PF-5.*?>Criar tarefa</);
    }
  });

  it("o botão diz para onde o card vai", () => {
    const merged = { cr: { ...(open as { cr: object }).cr, state: "merged" } } as ChangeState;
    expect(text(render([tab("Frete", "PF-2")], [card("PF-2", "Code Review")], { states: { Frete: merged } }))).toContain("Mover para o QA");
  });

  it("dentro do grupo, o atrasado vem antes e depois o que mudou por último", () => {
    const at = (h: number) => ({ updatedAt: new Date(Date.now() - h * 3_600_000).toISOString() });
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { states: { Frete: open }, mine: [card("PF-3", "In Development", at(9)), card("PF-4", "In Development", at(1)), card("PF-2", "In Development", at(50))] });
    expect([...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1])).toEqual(["PF-2", "PF-4", "PF-3"]);
  });

  it("grupo recolhido continua recolhido na próxima vez, mas o filtro mostra o que achou", () => {
    saved.set("cardsClosed", JSON.stringify(["stage:todo"]));
    const html = render([], [], { mine: [card("PF-3", "To Do"), card("PF-4", "In Development")] });
    expect(html).toContain('aria-label="Mostrar A fazer"');
    expect(html).toContain('aria-label="Recolher Em desenvolvimento"');
    expect(html).not.toContain('data-card="PF-3"');
    expect(html).toContain('data-card="PF-4"');
  });

  it("o comentário novo diz de quem é também no cartão que voltou do QA", () => {
    saved.set("cardsLayout", "board");
    saved.set("cardsSeen", JSON.stringify({ from: "2026-12-20T00:00:00Z", cards: {} }));
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { news: { "PF-1": { key: "PF-1", author: "Paula Nunes", at: new Date(Date.now() - 3_600_000).toISOString(), comments: { n: 1, more: false }, files: { n: 0, more: false } } } });
    expect(text(html)).toMatch(/Voltou do QA .*Paula comentou/);
  });

  it("só o primeiro retorno do QA tem o botão cheio", () => {
    const html = render([qa("PF-1"), { ...qa("PF-2"), id: "b" }], [card("PF-1", "Return QA"), card("PF-2", "Return QA")]);
    expect(html.match(/btn-accent">Tratar retorno/g)).toHaveLength(1);
    expect(html.match(/btn-primary">Tratar retorno/g)).toHaveLength(1);
  });

  it("card concluído não oferece nada nem reclama da falta de tarefa", () => {
    const html = render([], [], { mine: [card("PF-3", "Concluído", { updatedAt: new Date().toISOString() })] });
    expect(rowOf(html, "PF-3")).not.toMatch(/Sem tarefa aqui|class="btn/);
  });

  it("qualquer card do ME.PRO troca de status na linha, com a cor da etapa", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { mine: [card("PF-4", "To Do")] });
    expect(html).toContain('aria-label="Mudar o status de PF-2. Agora: In Development"');
    expect(html).toContain('aria-label="Mudar o status de PF-4. Agora: To Do"');
    expect(html).toMatch(/class="card-status" data-group="ready"/);
  });

  it("card reaberto é dito na linha: o status não conta isso", () => {
    const html = render([tab("A", "PF-1", { mepro: { key: "PF-1", status: "In Development", category: "in_progress", returns: 1, back: "reopened" } })], [card("PF-1", "In Development")]);
    expect(html).toMatch(/class="card-under" data-tone="danger"[^>]*>Card reaberto/);
  });
});

describe("Cards", () => {
  it("na edição pessoal, as issues que têm tarefa, sem sprint, status nem PDD", () => {
    const issue = (id: string) => tab(id, "LOJA-" + id, { card: { key: "LOJA-" + id, url: "j", tracker: "jira" } });
    const states = { 2: { cr: { ...(open as { cr: object }).cr, state: "merged" } } as ChangeState };
    const html = render([issue("1"), issue("2")], [], { tracker: "Jira", title: "Issues no Jira", states });
    expect(html).toContain("Issues no Jira");
    saved.set("cardsLayout", "board");
    expect(columns(render([issue("1"), issue("2")], [], { tracker: "Jira", title: "Issues no Jira", states }))).toEqual([["Em desenvolvimento, 1 issue", ["LOJA-1"]], ["Em revisão, nenhuma issue", []], ["Prontos, 1 issue", ["LOJA-2"]]]);
    expect(html).not.toContain("Agrupar por");
    expect(html).not.toContain("Bugs");
    expect(text(html)).toContain("Entram aqui as issues que têm tarefa aberta");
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
});

describe("CardPane", () => {
  const row = (over: Partial<CardPaneProps["row"]> = {}): CardPaneProps["row"] => ({ key: "PF-2", card: card("PF-2", "In Development"), session: tab("Frete", "PF-2"), group: "dev", back: null, late: null, movable: true, here: { situation: "idle", tone: "calm", icon: "ready", label: "Pronta", brief: "Pronta" }, cr: null, ...over });
  const pane = (over: Partial<CardPaneProps> = {}) => renderToStaticMarkup(<CardPane row={row()} title="Frete" where={null} project={project} tracker="ME.PRO" request="MR" url="u" details={{}} reading={false} error={null} draft="" onDraft={noop} onRetry={noop} onClose={noop} publish={async () => {}} {...actions} {...over} />);

  it("mostra o caminho do card com o nome de cada etapa e onde ele está", () => {
    const said = text(pane());
    expect(said).toMatch(/A fazer .*Desenvolvendo .*Em revisão .*Com o QA .*Pronto/);
    expect(pane()).toMatch(/data-state="now" aria-current="step"[^>]*>Desenvolvendo/);
    expect(pane({ row: row({ back: "qa", group: "back" }) })).toMatch(/data-state="back" aria-current="step"[^>]*>Desenvolvendo/);
    expect(pane({ row: row({ group: "other" }) })).not.toContain("aria-current");
  });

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
