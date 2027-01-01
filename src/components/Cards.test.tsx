import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cardRows, myName } from "../lib/cardList";
import { decisionQueue } from "../lib/decisionQueue";
import { taskState } from "../lib/taskState";
import type { ChangeState } from "../lib/board";
import { deliverySteps } from "../lib/deliverySteps";
import type { MeproCard } from "../lib/mepro";
import type { CardPage } from "../lib/cardPage";
import { keptStore } from "../lib/kept";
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
const actions = { onOpen: noop, onAgent: noop, onStart: noop, onMove: noop, onStatus: async () => true, onParent: noop, onEvidence: noop, readStatuses: async () => null, openFile: async () => {}, linkCard: async () => {}, editCard: async () => null, findPeople: async () => [], readSprints: async () => [], attachFile: async () => null };
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

type Extra = Partial<CardsProps> & { mine?: MeproCard[]; states?: Record<string, ChangeState> };
function render(sessions: Session[], list: MeproCard[], { mine = [], states = {}, trees = {}, ...over }: Extra = {}) {
  const cards = Object.fromEntries(list.map((c) => [c.key, c]));
  const rows = cardRows({ sessions, cards, mine, trees, states, stateOf: (s) => taskState({ session: s, steps: deliverySteps({ session: s, state: states[s.id], card: cards[s.card!.key], qa: true }), decision: decisionQueue({ sessions: [s], mrs: states })[0] }) });
  return renderToStaticMarkup(<Cards hidden={false} kept={keptStore()} rows={rows} sessions={sessions} cards={cards} trees={trees} parents={{}} news={{}} projects={[project]} title="Cards no ME.PRO" tracker="ME.PRO" cardUrl={(k) => "u/" + k} connected loading={false} error={null}
    checkedAt={null} onRefresh={noop} onConnect={noop} railOnly={false} read={async () => ({})} publish={async () => {}} readHistory={async () => ({ list: [], more: false })} {...actions} {...over} me={over.me ?? myName(mine)} />);
}

const qa = (key: string) => tab("Exportar", key, { mepro: { key, status: "Return QA", category: "in_progress", returns: 1, back: "qa" } });

const groups = (html: string) => [...html.matchAll(/<h2><button[^>]*class="mr-heading".*?<b>([^<]+)<\/b><span>(\d+)/g)].map((m) => `${m[1]} ${m[2]}`);
const rowOf = (html: string, key: string) => html.split(/<article class="mr-row card-row"/).find((x) => x.includes(`data-card="${key}"`))!;
const pdd = card("PI-1", "Em Andamento", { titulo: "Alçada", profundidade: "iniciativa" });
const story = card("PI-2", "In Development", { titulo: "Replicar", paiKey: "PI-1" });

describe("PDD e Bug", () => {
  it("agrupado, uma faixa para cada um com os prontos; os cards dizem a história", () => {
    saved.set("cardsGroup", "work");
    const html = render([], [], { mine: [card("PI-3", "Code Review", { paiKey: "PI-2" }), card("PI-4", "Concluído", { paiKey: "PI-2", updatedAt: new Date().toISOString() }), card("PF-3", "To Do")], parents: { "PI-1": pdd, "PI-2": story } });
    const said = text(html);
    expect(said).toMatch(/PDD PI-1 Alçada 2 .*1 de 2 prontos/);
    expect(html).toMatch(/<progress[^>]*max="2"[^>]*value="1"|<progress[^>]*value="1"[^>]*max="2"/);
    expect(said).toContain("Cards avulsos");
    expect(text(rowOf(html, "PI-3"))).toContain("História Replicar");
    expect(text(rowOf(html, "PI-3"))).not.toContain("Alçada");
  });

  it("a história que ficou para trás das tarefas pode ser movida na faixa", () => {
    saved.set("cardsGroup", "work");
    const kid = card("PI-3", "Code Review", { paiKey: "PI-2" });
    expect(render([], [pdd], { mine: [kid], trees: { "PI-1": [story, kid] } })).toContain("Mover PI-2");
  });
});

describe("o que a página guarda", () => {
  it("o comentário e a edição não publicados são da conta em que foram escritos", () => {
    const mine = [card("PF-1", "Code Review")];
    const a = keptStore(), b = keptStore();
    for (const s of [a, b]) { s.set("selected", "PF-1"); s.set("part", "talk"); }
    a.set("drafts", { "PF-1": { text: "texto da conta A" } });
    a.set("edits", { "PF-1": { field: "title", value: "título da conta A", from: "x", version: 1 } });
    for (const said of ["texto da conta A", "título da conta A"]) {
      expect(render([], [], { mine, kept: a })).toContain(said);
      expect(render([], [], { mine, kept: b })).not.toContain(said);
    }
  });

  it("a linha ao lado do card aberto diz o tipo, a chave e o status, ou que ele está para trás", () => {
    const kept = keptStore();
    kept.set("selected", "PF-3");
    const html = render([tab("Frete", "PF-1")], [card("PF-1", "In Development")], { kept, mine: [card("PF-3", "To Do")], states: { Frete: open } });
    expect(text(html)).toMatch(/Tarefa PF-3 To Do/);
    expect(text(html)).toMatch(/Tarefa PF-1 Status a atualizar/);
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

  it("os filtros que têm card, com a contagem do que está à vista", () => {
    const html = render([tab("Frete", "PF-2"), tab("Login", "PF-5")], [card("PF-2", "In Development"), card("PF-5", "In Development")], {
      mine: [card("PF-2", "In Development", { sprint: s2 }), card("PF-4", "To Do", { sprint: s2, tipo: "Bug" })], states: { Frete: open, Login: open },
    });
    // Os filtros não repetem os grupos da lista.
    expect(text(html)).toContain("Todos 2 Precisam de você 1 Status a atualizar 1 Bugs 1");
    expect(text(html)).not.toContain("Aguardando QA");
  });

  it("sem sprint conhecida, mostra todos sem a escolha", () => {
    const html = render([], [], { mine: [card("PF-3", "To Do")] });
    expect(html).not.toContain("Sprint atual");
    expect(html).toContain('data-card="PF-3"');
    expect(text(html)).toContain("atualizados nos últimos 60 dias");
  });
});

describe("Cards em lista", () => {
  it("é como a página abre, separada por situação, com o que voltou do QA primeiro", () => {
    const html = render([qa("PF-1"), tab("Frete", "PF-2")], [card("PF-1", "Return QA"), card("PF-2", "In Development")], { mine: [card("PF-3", "To Do")] });
    expect(html.match(/<article class="mr-row card-row"/g)).toHaveLength(3);
    expect(groups(html)).toEqual(["Retorno do QA 1", "A fazer 1", "Em desenvolvimento 1"]);
  });

  it("o que o QA liberou e o concluído ficam juntos em Prontos", () => {
    const html = render([], [], { mine: [card("PF-3", "LIBERADO EM STG"), card("PF-4", "Concluído", { updatedAt: new Date().toISOString() })] });
    expect(groups(html)).toEqual(["Prontos 2"]);
    expect(html).not.toContain("Quadro");
  });

  it("a linha diz de onde vem, o status, a tarefa daqui e o MR", () => {
    const bug = card("PF-9", "In Development", { tipo: "Bug", titulo: "Frete errado" });
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { mine: [card("PF-3", "To Do", { paiKey: "PF-9" }), card("PF-4", "In Development")], parents: { "PF-9": bug }, states: { Frete: open } });
    expect(text(rowOf(html, "PF-3"))).toMatch(/Título PF-3 .*Tarefa .*PF-3 .*Bug Frete errado .*To Do .*Sem tarefa no Maestro/);
    const own = text(rowOf(html, "PF-2"));
    expect(own).toMatch(/loja-web.* In Development .*MR em revisão .*Esperando revisão .*!7/);
    expect(text(rowOf(html, "PF-4"))).toContain("Sem tarefa no Maestro");
  });

  it("a linha diz a última mudança e não repete a etapa, que o status já conta", () => {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
    for (const group of ["stage", "work"]) {
      saved.set("cardsGroup", group);
      const html = render([], [], { mine: [card("PF-3", "Code Review", { updatedAt: at })] });
      expect(text(html)).toContain("Status no ME.PRO Agora Mudou");
      expect(text(rowOf(html, "PF-3"))).toMatch(/Code Review .*3 h/);
      expect(text(rowOf(html, "PF-3"))).not.toContain("Em revisão");
    }
  });

  it("o retorno do QA também é dito uma vez só: no status", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { states: { Exportar: open } });
    expect(text(rowOf(html, "PF-1"))).toMatch(/Return QA .*Esperando revisão .*!7/);
    expect(text(rowOf(html, "PF-1"))).not.toContain("Voltou do QA");
  });

  it("tarefa aberta e parada não parece card pronto", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "To Do")]);
    expect(text(html)).toContain("Aberta, parada");
    expect(text(html)).not.toMatch(/Pronta/);
  });

  it("cada grupo da lista tem o nome e o ícone da etapa, sem frase de apoio", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { mine: [card("PF-3", "Ready for Testing"), card("PF-4", "Code Review")] });
    expect(groups(html)).toEqual(["Retorno do QA 1", "Em revisão 1", "Aguardando QA 1"]);
    expect(html.match(/class="mr-stage"><svg/g)).toHaveLength(3);
    expect(html).not.toContain("card-hint");
  });

  it("a linha não tem botão de ação: o passo fica no card aberto", () => {
    const html = render([qa("PF-1")], [card("PF-1", "Return QA")], { mine: [card("PF-2", "To Do"), card("PF-5", "In Development")] });
    for (const name of ["Tratar retorno", "Abrir tarefa", "Começar", "Criar tarefa"]) expect(text(html)).not.toContain(name);
    expect(rowOf(html, "PF-1")).toContain('aria-label="Mudar o status');
  });

  it("o filtro do atraso diz o que fazer", () => {
    const html = render([tab("Frete", "PF-1")], [card("PF-1", "In Development")], { states: { Frete: open } });
    expect(text(html)).toContain("Status a atualizar 1");
    expect(text(rowOf(html, "PF-1"))).toContain("MR em revisão");
  });

  it("o projeto do card sem tarefa sai da etiqueta do título", () => {
    const html = render([], [], { mine: [card("PF-3", "To Do", { titulo: "[loja-web] Cupom vencido" })] });
    expect(text(rowOf(html, "PF-3"))).toContain("loja-web");
    expect(html).toMatch(/data-card="PF-3"[^>]*title="Cupom vencido"/);
  });

  it("status que o app não conhece fica em Outras etapas, com o nome", () => {
    const html = render([], [], { mine: [card("PF-1", "Devolvido N2")] });
    expect(text(html)).toMatch(/Outras etapas 1 .*Devolvido N2/);
    expect(groups(html)).toEqual(["Outras etapas 1"]);
  });

  it("com o MR integrado, a linha diz que o card ficou para trás", () => {
    const merged = { cr: { ...(open as { cr: object }).cr, state: "merged" } } as ChangeState;
    expect(text(render([tab("Frete", "PF-2")], [card("PF-2", "Code Review")], { states: { Frete: merged } }))).toContain("MR integrado");
  });

  it("dentro do grupo, o atrasado vem antes e depois o que mudou por último", () => {
    const at = (h: number) => ({ updatedAt: new Date(Date.now() - h * 3_600_000).toISOString() });
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { states: { Frete: open }, mine: [card("PF-3", "In Development", at(9)), card("PF-4", "In Development", at(1)), card("PF-2", "In Development", at(50))] });
    expect([...html.matchAll(/data-card="([^"]+)"/g)].map((m) => m[1])).toEqual(["PF-2", "PF-4", "PF-3"]);
  });

  it("grupo recolhido continua recolhido na próxima vez, mas o filtro mostra o que achou", () => {
    saved.set("cardsClosed", JSON.stringify(["stage:todo"]));
    const html = render([], [], { mine: [card("PF-3", "To Do"), card("PF-4", "In Development")] });
    expect(html).toMatch(/aria-expanded="false"[^>]*>(?:(?!<\/button>).)*<b>A fazer<\/b>/);
    expect(html).toMatch(/aria-expanded="true"[^>]*>(?:(?!<\/button>).)*<b>Em desenvolvimento<\/b>/);
    expect(html).not.toContain('data-card="PF-3"');
    expect(html).toContain('data-card="PF-4"');
  });

  it("comentário novo de outra pessoa diz de quem é e o que diz; o meu não", () => {
    saved.set("cardsSeen", JSON.stringify({ from: "2026-12-20T00:00:00Z", cards: {} }));
    const news = (author: string) => ({ "PF-3": { key: "PF-3", author, at: new Date(Date.now() - 3_600_000).toISOString(), body: "Falta o desconto", comments: { n: 5, more: true }, files: { n: 2, more: false } } });
    const html = render([], [], { mine: [card("PF-3", "To Do")], news: news("Paula Nunes") });
    expect(text(rowOf(html, "PF-3"))).toContain("Paula comentou Falta o desconto");
    expect(text(html)).toContain("Precisam de você 1");
    expect(text(rowOf(render([], [], { mine: [card("PF-3", "To Do")], news: news("Ana") }), "PF-3"))).toContain("Sem tarefa no Maestro 2 anexos, 5 ou mais comentários");
  });

  it("card concluído não reclama da falta de tarefa", () => {
    const html = render([], [], { mine: [card("PF-3", "Concluído", { updatedAt: new Date().toISOString() })] });
    expect(rowOf(html, "PF-3")).not.toMatch(/Sem tarefa|class="btn/);
  });

  it("qualquer card do ME.PRO troca de status na linha, com a cor da etapa", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { mine: [card("PF-4", "To Do")] });
    expect(html).toContain('aria-label="Mudar o status de PF-2. Agora: In Development"');
    expect(html).toContain('aria-label="Mudar o status de PF-4. Agora: To Do"');
    expect(html).toMatch(/class="card-status" data-group="ready"/);
  });

  it("card reaberto é dito na linha: o status não conta isso", () => {
    const html = render([tab("A", "PF-1", { mepro: { key: "PF-1", status: "In Development", category: "in_progress", returns: 1, back: "reopened" } })], [card("PF-1", "In Development")]);
    expect(html).toMatch(/class="card-under" data-tone="danger"[^>]*>.*?<\/svg>Card reaberto/);
  });
});

describe("Cards", () => {
  it("na edição pessoal, as issues que têm tarefa, sem sprint, status nem PDD", () => {
    const issue = (id: string) => tab(id, "LOJA-" + id, { card: { key: "LOJA-" + id, url: "j", tracker: "jira" } });
    const states = { 2: { cr: { ...(open as { cr: object }).cr, state: "merged" } } as ChangeState };
    const html = render([issue("1"), issue("2")], [], { tracker: "Jira", title: "Issues no Jira", states });
    expect(html).toContain("Issues no Jira");
    expect(groups(html)).toEqual(["Em desenvolvimento 1", "Prontos 1"]);
    expect(html).not.toContain("Agrupar por");
    expect(html).not.toContain("Bugs");
    expect(text(html)).toContain("Entram aqui as issues que têm tarefa aberta");
  });

  it("erro na leitura mantém os cards das tarefas e oferece tentar de novo", () => {
    const html = render([tab("Frete", "PF-2")], [card("PF-2", "In Development")], { error: "Limite de leituras do ME.PRO." });
    expect(html).toContain("Limite de leituras do ME.PRO.");
    expect(html).toContain("Tentar de novo");
    expect(html).toContain('data-card="PF-2"');
  });

  it("se a primeira leitura falha, diz de quando é a lista guardada", () => {
    const at = new Date(2026, 11, 24, 18, 2).getTime();
    expect(text(render([], [], { mine: [card("PF-3", "To Do")], error: "Leitura incompleta do ME.PRO.", saved: true, checkedAt: at }))).toMatch(/Esta é a lista lida (em 24\/12, )?às 18:02\./);
  });

  it("vazio, carregando e sem conexão são telas diferentes", () => {
    expect(render([], [])).toContain("Nenhum card aberto");
    expect(render([], [], { loading: true })).toContain("Buscando seus cards");
    expect(render([], [], { connected: false })).toContain("Conecte o ME.PRO");
  });
});

describe("CardPane", () => {
  const row = (over: Partial<CardPaneProps["row"]> = {}): CardPaneProps["row"] => ({ key: "PF-2", card: card("PF-2", "In Development"), session: tab("Frete", "PF-2"), group: "dev", back: null, late: null, movable: true, here: { situation: "idle", tone: "calm", icon: "ready", label: "Pronta", brief: "Pronta" }, cr: null, ...over });
  const pane = (over: Partial<CardPaneProps> = {}) => renderToStaticMarkup(<CardPane kept={keptStore()} row={row()} title="Frete" origin={null} me="Ana" now={Date.now()} onCard={noop} project={project} tracker="ME.PRO" request="MR" url="u" details={{}} reading={false} error={null} tab="summary" onTab={noop} draft={null} onDraft={noop} edit={null} onEdit={noop} onRetry={async () => null} onClose={noop} publish={async () => {}} {...actions} {...over} />);

  it("tem quatro partes, e cada uma mostra só o que é dela", () => {
    const details = { description: "O desconto some", comments: { list: [{ author: "Paula", at: "", body: "Ainda falha" }], more: false } };
    const parts = (["summary", "talk", "history", "details"] as const).map((tab) => pane({ tab, details }));
    for (const [i, name] of ["Resumo", "Comentários", "Histórico", "Detalhes"].entries()) {
      expect(text(parts[i])).toMatch(/Resumo Comentários 1 Histórico Detalhes/);
      expect(parts[i]).toMatch(new RegExp(`aria-selected="true"[^>]*>${name}`));
    }
    expect(parts.map((x) => x.includes("O desconto some"))).toEqual([true, false, false, false]);
    expect(parts.map((x) => x.includes("Ainda falha"))).toEqual([false, true, false, false]);
    expect(parts.map((x) => x.includes("Lendo o histórico"))).toEqual([false, false, true, false]);
    expect(parts.map((x) => x.includes("Responsável</dt>"))).toEqual([false, false, false, true]);
    expect(parts[0]).not.toContain("stage-path");
  });

  it("sem o acesso confirmado, nada do que foi lido ou escrito aparece, e nada pode ser gravado", () => {
    const page = { card: card("PF-2", "Return QA"), version: 1, can: null, fields: {} } as CardPage;
    const over = { blocked: true, error: "Sem acesso aos cards.", details: { page, description: "Descrição anterior" }, row: row({ back: "qa", group: "back" }) };
    for (const tab of ["summary", "talk", "history", "details"] as const) {
      const html = pane({ ...over, tab, draft: { text: "Comentário A" }, history: { of: "x", rev: 0, at: 0, whole: true, reading: false, got: { list: [], more: false }, turn: 1 } });
      expect(html).toContain("Sem acesso aos cards.");
      expect(html).toContain("Tentar de novo");
      expect(html).not.toMatch(/<textarea|<form|Comentário A|Anexar|Ligar card|Evidência|Mudar o status|Responder|Nenhuma mudança|Editar o título|Editar a descrição|Trocar o responsável|Trocar a sprint|Descrição anterior/);
    }
    // Enquanto confere, o aviso continua e o botão espera.
    expect(pane({ ...over, reading: true })).toMatch(/Sem acesso aos cards\..*disabled[^>]*>Conferindo…/);
  });

  it("mostra a descrição como está e os comentários um a um", () => {
    const details = { description: "Linha 1\nh3. Critérios", comments: { list: [{ author: "Paula", at: "2026-12-14T18:35:36Z", body: "Com vírgula, quebra." }, { author: "Ana", at: "", body: "Ok" }], more: true } };
    expect(pane({ details })).toContain("Linha 1\nh3. Critérios");
    const html = pane({ details, tab: "talk" });
    expect(html.match(/class="card-said"/g)).toHaveLength(2);
    expect(html).toContain("Paula");
    expect(text(html)).toContain("mais antigos no ME.PRO");
  });

  it("voltou do QA: o que o colega escreveu vem antes da descrição, com um botão cheio só", () => {
    const list = [{ author: "Ana", at: "", body: "Vou ver" }, { author: "Paula Nunes", at: "", body: "O total sai errado" }];
    const back = { row: row({ back: "qa", group: "back" }), details: { description: "Texto", comments: { list, more: false } } };
    const html = pane({ ...back, onAnalyze: noop });
    expect(text(html)).toMatch(/Retorno do QA .*Paula Nunes.*O total sai errado.*Analisar com Claude.*Responder.*Descrição/);
    expect(html.match(/btn-accent/g)).toHaveLength(1);
    // Sem Chat que possa receber, o botão leva à conversa.
    expect(text(pane(back))).toMatch(/Abrir conversa .*Responder/);
    expect(text(pane(back))).not.toContain("Analisar");
    // Em Comentários ele não se repete: fica o caminho de volta.
    const talk = text(pane({ ...back, tab: "talk" }));
    expect(talk).toContain("Ver retorno");
    expect(talk).toContain("Vou ver");
    expect(talk).not.toContain("O total sai errado");
    // Sem saber quem eu sou, nenhum comentário é dado como retorno.
    expect(text(pane({ ...back, me: null }))).not.toContain("O total sai errado");
    expect(text(pane({ ...back, me: null, tab: "talk" }))).toContain("O total sai errado");
    expect(text(pane({ row: row({ back: "qa", group: "back" }), details: { comments: { list: [], more: false } } }))).toContain("Ninguém comentou o motivo");
  });

  const page = { card: card("PF-2", "In Development"), version: 3, can: null, mentions: [{ token: "[~pessoa:7]", name: "@Caio" }], fields: { reporter: "Carla Dias", sprint: "Sprint 2", team: "Compras" }, comments: { list: [], more: false }, files: { list: [{ id: "a", name: "tela.png", author: "Carla", at: "" }], more: false }, links: [{ key: "PF-7", title: "Frete no extrato", card: card("PF-7", "Code Review") }], dev: { list: [{ kind: "branch", project: "g/r", state: "", title: "feature/PF-2", url: "", at: "", iid: null, place: null }], more: false } };
  it("mostra os detalhes, os anexos, os cards ligados e o desenvolvimento", () => {
    const html = pane({ row: row({ session: null, here: null }), details: { page, description: "x" } });
    expect(text(html)).toMatch(/Anexos 1 tela.png Cards ligados 1 PF-7 Frete no extrato Code Review/);
    expect(html).not.toContain("Não consegui ler");
    const more = text(pane({ tab: "details", row: row({ session: null, here: null }), details: { page, description: "x" } }));
    expect(more).toMatch(/Responsável .*Ana .*Relator .*Carla Dias .*Time Compras .*Sprint Sprint 2/);
    expect(more).toMatch(/Desenvolvimento Branch feature\/PF-2/);
    expect(more).toMatch(/No Maestro .*Tarefa Ainda não aberta/);
  });

  it("a parte que o ME.PRO não entregou é dita; a que veio vazia, não", () => {
    const html = text(pane({ details: { page: { ...page, files: null, dev: null }, description: "x" } }));
    expect(html).toContain("Não consegui ler os anexos e o desenvolvimento.");
    expect(text(pane({ details: { page: { ...page, files: { list: [], more: false }, links: [] } } }))).not.toMatch(/Não consegui ler|Anexos|Cards ligados/);
  });

  it("só oferece editar o que o ME.PRO deixa a pessoa mudar", () => {
    const edits = (can: CardPage["can"], over: Partial<CardPage> = {}) => {
      const html = (["summary", "details"] as const).map((tab) => pane({ tab, details: { page: { ...page, can, ...over }, description: "x" } })).join("");
      return ["Editar o título", "Editar a descrição", "Trocar o responsável", "Trocar a sprint", "Anexar"].filter((x) => html.includes(`"${x}`));
    };
    expect(edits(null)).toEqual(["Editar o título", "Editar a descrição", "Trocar o responsável", "Trocar a sprint", "Anexar"]);
    expect(edits({ title: false, description: false, assignee: true, sprint: false, files: true })).toEqual(["Trocar o responsável", "Anexar"]);
    expect(edits(null, { version: null })).toEqual(["Anexar"]);
    expect(pane({ details: { description: "x" } })).not.toContain("Editar");
  });

  it("card sem responsável ou sem sprint diz isso e deixa escolher", () => {
    const html = pane({ tab: "details", details: { page: { ...page, card: card("PF-2", "To Do", { responsavelNome: null }), fields: { ...page.fields, sprint: null as unknown as string } } } });
    expect(text(html)).toMatch(/Responsável Ninguém .*Sprint Sem sprint/);
  });

  it("a descrição mostra o nome de quem foi citado, não o código", () => {
    const html = pane({ details: { page, description: "Falar com [~pessoa:7]" } });
    expect(html).toContain("Falar com @Caio");
    expect(html).not.toContain("[~pessoa:7]");
  });

  it("o caminho no topo leva ao PDD, e a história vem antes do título", () => {
    const html = pane({ origin: { work: { key: "PI-1", kind: "pdd" }, title: "Alçada", story: { key: "PI-2", title: "Replicar" } } });
    expect(text(html)).toMatch(/PDD PI-1 Alçada .*PF-2 .*História PI-2 · Replicar Frete/);
  });

  it("status atrasado explica e move para o status certo", () => {
    const html = pane({ row: row({ late: { event: "review", to: "Code Review", why: "O MR !7 já está em revisão" } }) });
    expect(html).toContain("Status a atualizar");
    expect(html).toContain("O MR !7 já está em revisão");
    expect(text(html)).toContain("O card continua em In Development .");
    // O aviso já chama a atenção: o botão é secundário.
    expect(html).not.toContain("btn-accent");
    expect(html).toContain("Mover para Code Review");
  });

  it("avisa que o comentário não pode ser editado e só publica com texto", () => {
    expect(text(pane({ tab: "talk" }))).toContain("não dá para editar nem apagar");
    expect(pane({ tab: "talk" })).toMatch(/<button type="submit"[^>]*disabled/);
    expect(pane({ tab: "talk", draft: { text: "Testado no trunk" } })).not.toMatch(/<button type="submit"[^>]*disabled/);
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
    expect(text(html)).toMatch(/Resumo Detalhes/);
    for (const name of ["Comentários", "Histórico", "Evidência para o QA"]) expect(html).not.toContain(name);
    // A aba guardada de um card do ME.PRO não deixa a issue sem conteúdo.
    expect(pane({ tracker: "Jira", tab: "talk", row: row({ card: null, movable: false }), details: { description: "x" } })).toContain("Descrição");
  });
});
