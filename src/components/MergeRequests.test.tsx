import { keptStore } from "../lib/kept";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChangeRequest, ChangeState } from "../lib/board";
import { changeRows, type LooseMr } from "../lib/mrList";
import type { MrPage } from "../lib/mrPage";
import type { ReviewItem } from "../lib/reviewInbox";
import type { BoardReviews } from "../lib/useIncomingReviews";
import type { Project, Session } from "../types";
import type { AskPage } from "./InboxFocus";
import { MergeRequests, type MergeRequestsProps } from "./MergeRequests";
import { MrPane, type MrPaneProps } from "./MrPane";

const project = { id: "p", name: "loja-web", mono: "LW", color: "#7ab", path: "x" } as Project;
const tab = (id: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: id, status: "idle", cwd: "x", branch: "feature/" + id, ...over });
const cr = (over: Partial<ChangeRequest>): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: "a".repeat(40),
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
const mr = (over: Partial<ReviewItem> = {}) => ({ id: "r", iid: 42, title: "ME.PRO PI-1 - Cobrança", author: "ana", projectName: "loja-web", localProjectIds: ["p"], url: "u", revision: "v1", done: false, cardMatch: { state: "none", keys: [] }, works: [], ...over }) as unknown as ReviewItem;
const reviews = (over: Partial<BoardReviews> = {}): BoardReviews => ({ items: [], selected: [], batches: [], loading: false, consult: async () => {}, open: () => {}, ...over });

const noop = () => {};
const ask = { states: {}, builds: {}, feedbackModes: { comments: "button", ci: "button", conflict: "button", qa: "button" }, held: false, overrides: new Map(), request: "MR", onFeedback: noop, onFeedbackAction: noop } as unknown as AskPage;
function render(sessions: Session[], states: Record<string, ChangeState>, over: Partial<MergeRequestsProps> = {}, loose: LooseMr[] = []) {
  const rows = changeRows({ sessions, states, builds: {}, projects: [project], loose });
  return renderToStaticMarkup(<MergeRequests hidden={false} kept={keptStore()} rows={rows} projects={[project]} cards={{}} request="MR" title="MRs no GitLab" cardUrl={(key) => "u/" + key} connected loading={0} failed={0} checkedAt={null} refreshing={false} ask={{ ...ask, states }}
    railOnly={false} canReply={false} onRefresh={noop} onConnect={noop} onOpen={noop} read={async () => null as never} onReply={async () => null} {...over} />);
}
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("separa os MRs por quem precisa agir, com contagem por filtro", () => {
  const html = render([tab("Frete"), tab("Cotação"), tab("Exportar"), tab("Imposto")], {
    Frete: { cr: cr({ review: "approved" }) }, Cotação: { cr: cr({ number: 8 }) }, Exportar: { cr: cr({ number: 9, state: "merged" }) }, Imposto: { cr: cr({ number: 10, ci: "failed" }) },
  }, { incoming: reviews({ items: [mr()] }) }, [{ localProjectId: null, change: cr({ number: 11, title: "Ajuste no log", gitlab: { role: "self", project: "g/integracoes" } as never }) }]);
  expect(text(html)).toContain("Abertos 5 Precisam de você 3 Para revisar 1 Sem tarefa 1 Mergeados 1");
  const at = ["Ajustes pendentes", "Imposto", "Para revisar", "Cobrança", "Prontos para merge", "Frete", "Aguardando", "Cotação"].map((x) => html.indexOf(`>${x}`, html.indexOf("mr-list")));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  // O que já entrou só aparece no filtro dele.
  expect(html).not.toContain("Exportar");
  expect(text(html)).toContain("integracoes !11 Sem tarefa");
  expect(html).not.toContain("ME.PRO PI-1 - ");
});

it("mostra o card da tarefa aberta pela branch, quando o ME.PRO o conhece", () => {
  const s = tab("Frete", { branch: "feature/PF-7" });
  const states = { Frete: { cr: cr({}) } };
  expect(text(render([s], states))).toContain("Sem card");
  expect(render([s], states, { cards: { "PF-7": { key: "PF-7", titulo: "Frete" } as never } })).toContain("Abrir o card PF-7");
});

it("sem sessões, dá para consultar os pedidos de revisão", () => {
  const html = render([], {}, { incoming: reviews() });
  expect(text(html)).toContain("Para revisar 0");
  expect(html).toContain("Consultar pedidos");
  expect(html).toContain("Escolha os projetos");
});

it("o pedido de um colega diz de quem é e como está a sua revisão", () => {
  const said = (over: Partial<ReviewItem>) => text(render([], {}, { incoming: reviews({ items: [mr(over)], selected: ["p"] }) }).split('class="mr-row mr-request"')[1]);
  expect(said({})).toMatch(/de A ana Pediu sua revisão Revisar/);
  expect(said({ stale: true })).toMatch(/de A ana Desatualizado Ver detalhes/);
  expect(said({ myApproval: "unknown" })).toContain("Aprovação incerta");
  expect(said({ author: "ana.silva", cardMatch: { state: "suggested", keys: ["PI-1"] } as never })).toMatch(/PI-1 sugerido.*AS ana\.silva/);
});

it("Para revisar tem filtro próprio enquanto há pedido seu; sem pedido, o grupo continua em Abertos", () => {
  const filters = (html: string) => text(html.match(/aria-label="Filtrar os MRs">(.*?)<\/div>/)![1]).trim();
  const states = { A: { cr: cr({ ci: "failed" }) } };
  expect(filters(render([tab("A")], states, { incoming: reviews({ items: [mr()], selected: ["p"] }) }))).toBe("Abertos 2 Precisam de você 2 Para revisar 1");
  const none = render([tab("A")], states, { incoming: reviews({ selected: ["p"] }) });
  expect(filters(none)).toBe("Abertos 1 Precisam de você 1");
  expect(none).toContain("Consultar pedidos");
  const kept = keptStore();
  kept.first("tab", () => "review");
  const only = render([tab("A")], states, { kept, incoming: reviews({ items: [mr()], selected: ["p"] }) });
  expect(text(only)).toContain("Merge request Autor Situação");
  expect(only.match(/data-mr=/g)).toHaveLength(1);
});

it("sem conexão, diz o que conectar; sem GitLab, não oferece revisão", () => {
  const html = render([], {}, { connected: false });
  expect(html).toContain("Conecte o GitLab ou o GitHub");
  expect(html).not.toContain("Para revisar");
});

it("mostra uma vez o aviso do histórico e deixa a conclusão não confirmada fora das contagens", () => {
  const batches = ["p", "q"].map((id) => ({ localProjectIds: [id], scope: null, rows: [], checkedAt: 120, state: "complete" as const, historyUnavailable: true, historyWarning: "Histórico indisponível", message: id === "p" ? "Pedido de fork" : null }));
  const html = render([], {}, { incoming: reviews({ items: [mr({ historyUnavailable: true, completionUnconfirmed: true })], selected: ["p", "q"], batches }) });
  expect(html.match(/Histórico indisponível/g)).toHaveLength(1);
  expect(html).toContain("Pedido de fork");
  expect(html).toContain("!42");
  expect(html).toContain("Conclusão não confirmada");
  expect(text(html)).toContain("Para revisar 0");
  expect(html).not.toContain("Concluídos (1)");
});

it("avisa quando não conseguiu ler o MR de uma tarefa", () => {
  expect(text(render([tab("A")], { A: { error: "x" } }, { failed: 1 }))).toContain("Não consegui ler o MR de 1 tarefa.");
});

it("Comentários e CI abrem a parte deles só onde o app lê o MR; o merge não fica na linha", () => {
  const thread = { id: "t", author: "Marina", path: null, line: null, body: "x", replies: 0, lastNote: 1, webUrl: "n" };
  const own = text(render([tab("A")], { A: { cr: cr({ ci: "failed", threads: [thread], reviewers: ["Marina Lopes", "Paula Reis"] }) } }));
  expect(own).toContain("Abrir conversas de !7");
  expect(own).toContain("Abrir pipelines de !7");
  expect(own).toMatch(/ML Marina Lopes \+1/);
  const quiet = text(render([tab("A")], { A: { cr: cr({ ci: "none", review: "approved", approvedBy: ["Paula Reis"] }) } }));
  expect(quiet).toContain("Nenhum comentário");
  expect(quiet).not.toMatch(/Abrir (conversas|pipelines)|Fazer merge/);
  const github = text(render([tab("A")], { A: { cr: cr({ provider: "github", gitlab: undefined, ci: "failed", comments: 2 }) } }));
  expect(github).toContain("2 comentários");
  expect(github).not.toMatch(/Abrir (conversas|pipelines)/);
});

describe("MR aberto", () => {
  const page: MrPage = {
    headSha: "a".repeat(40), title: "t", description: "Arredonda **antes** do desconto.", author: "Ana", sourceBranch: "feature/Frete", targetBranch: "develop", createdAt: "2026-01-01T10:00:00Z", updatedAt: "2026-01-02T10:00:00Z",
    reviewers: [{ name: "Marina", state: "requested_changes" }, { name: "Paula", state: "approved" }, { name: "Rafa", state: null }], commits: 3,
    talks: [
      { id: "aberta", path: "a.cs", line: 2, side: "new", resolvable: true, resolved: false, webUrl: "n", lastNoteVersion: "v1", notes: [{ id: 5, author: "Marina", mine: false, body: "Trate o nulo", at: "2026-01-02T10:00:00Z" }] },
      { id: "respondida", path: null, line: null, side: "old", resolvable: true, resolved: false, webUrl: "n", lastNoteVersion: "v1", notes: [{ id: 6, author: "Marina", mine: false, body: "Falta teste", at: "" }, { id: 7, author: "Ana", mine: true, body: "Feito", at: "" }] },
      { id: "feita", path: null, line: null, side: "old", resolvable: true, resolved: true, webUrl: "n", lastNoteVersion: "v1", notes: [{ id: 8, author: "Rafa", mine: false, body: "Boa", at: "" }] },
    ],
    pipelines: [{ id: 88, ci: "passed", sha: "a".repeat(40), at: "2026-01-02T10:00:00Z", webUrl: "p" }],
    diff: { omitted: [], files: [{ oldPath: "a.cs", newPath: "a.cs", reason: null, lines: [{ old: 1, new: 1, text: "um" }, { old: null, new: 2, text: "valor = total;" }] }] },
  };
  const pane = (state: ChangeState, over: Partial<MrPaneProps> = {}, session: Session | null = tab("Frete")) => {
    const [row] = session ? changeRows({ sessions: [session], states: { Frete: state }, builds: {}, projects: [project] })
      : changeRows({ sessions: [], states: {}, builds: {}, projects: [project], loose: [{ localProjectId: "p", change: (state as { cr: ChangeRequest }).cr }] });
    return renderToStaticMarkup(<MrPane row={row} title="Frete" project={project} card={null} ask={{ ...ask, states: { Frete: state } }} page={page} reading={false} error={null} canReply tab="details" onTab={noop} replies={{}} now={Date.parse("2026-01-02T12:00:00Z")}
      onRetry={noop} onClose={noop} onOpenTask={noop} onReply={noop} onSend={noop} {...over} />);
  };
  const thread = { id: "aberta", author: "Marina", path: "a.cs", line: 2, body: "Trate o nulo", replies: 0, lastNote: 5, webUrl: "n" };

  const waiting = { cr: cr({ threads: [thread], reviewers: ["Marina", "Paula", "Rafa"] }) };
  const seen = { id: 5, body: "Trate o nulo", version: "v1" };

  it("Detalhes: de onde vem, o que falta para o merge e quem revisa", () => {
    const html = pane(waiting);
    const said = text(html);
    expect(said).toMatch(/feature\/Frete develop/);
    expect(html).toContain("<strong>antes</strong>");
    expect(said).toContain("Ajustes pendentes Arredonda");
    expect(said).toContain("1 conversa espera você De Marina. Mais 1 espera o revisor.");
    expect(said).toContain("Libera quando as conversas forem resolvidas e alguém aprovar.");
    expect(html).toMatch(/disabled=""[^>]*>Fazer merge no GitLab/);
    expect(said).toContain("Conversas 1 Alterações 1 Pipelines Detalhes");
    expect(said).toMatch(/Marina Pediu mudanças.*Paula Aprovou.*Rafa Falta revisar/);
    expect(said).toContain("3 commits · 1 arquivo +1 −0");
    expect(html).toContain("Abrir tarefa");
    // As conversas ficam na parte delas.
    expect(said).not.toContain("Trate o nulo");
  });

  it("conversa: só a primeira fala, com a linha que leva ao código; a que mudou não leva", () => {
    const html = pane(waiting, { tab: "talk" });
    expect(html).toMatch(/<button[^>]*title="a\.cs"[^>]*>.*?a\.cs:2/);
    expect(text(html)).toMatch(/Falta teste 1 resposta Você respondeu por último/);
    expect(html).not.toContain("Feito");
    const gone = pane(waiting, { tab: "talk", page: { ...page, diff: { omitted: [], files: [] } } });
    expect(text(gone)).toContain("Esta linha mudou depois do comentário.");
    expect(gone).not.toMatch(/<button[^>]*title="a\.cs"/);
  });

  it("responde só onde a última fala é de outra pessoa, e o rascunho é do MR e da conversa", () => {
    const html = pane(waiting, { tab: "talk" });
    expect(html.match(/Responder</g)).toHaveLength(1);
    expect(text(html)).toContain("Você respondeu por último. Falta quem comentou fechar a conversa.");
    expect(text(html)).toContain("1 conversa resolvida");
    expect(pane(waiting, { tab: "talk", replies: { "outro|aberta": { body: "x", resolve: false, seen } } })).not.toContain("Editar rascunho");
    expect(pane(waiting, { tab: "talk", replies: { "Frete|aberta": { body: "x", resolve: false, seen } } })).toContain("Editar rascunho");
  });

  const say = (id: number, body: string, mine = false) => ({ id, author: mine ? "Ana" : "Marina", mine, body, at: "" });
  const talking = (notes: ReturnType<typeof say>[], over = {}): Partial<MrPaneProps> =>
    ({ tab: "talk", page: { ...page, talks: [{ ...page.talks![0], notes, ...over }] } });

  it("o que o colega disse depois da sua última resposta fica à vista; só o que veio antes recolhe", () => {
    const html = pane(waiting, talking([say(5, "Trate o nulo"), say(6, "Feito", true), say(7, "Não resolva ainda"), say(8, "O requisito mudou")]));
    expect(text(html)).toMatch(/Trate o nulo.*1 resposta anterior.*Não resolva ainda.*O requisito mudou.*Responder/);
    expect(html).not.toContain("Feito");
  });

  it("fala nova durante a escrita: avisa e só envia depois de a pessoa dizer que leu", () => {
    const notes = [say(5, "Trate o nulo"), say(9, "O requisito mudou")];
    const writing = (read: typeof seen) => pane(waiting, { ...talking(notes), replies: { "Frete|aberta": { body: "Pronto", resolve: true, failed: "502", seen: read } } });
    expect(text(writing(seen))).toContain("Marina escreveu depois que você começou.");
    expect(writing(seen)).toMatch(/type="submit"[^>]*disabled=""/);
    const latest = { id: 9, body: "O requisito mudou", version: "v1" };
    expect(text(writing(latest))).not.toContain("depois que você começou");
    expect(writing(latest)).not.toMatch(/type="submit"[^>]*disabled=""/);
  });

  it("exige nova leitura se o texto ou a versão da última fala mudar sem trocar de ID", () => {
    const writing = (body: string, version: string | null) => pane(waiting, {
      ...talking([say(5, body)], { lastNoteVersion: version }),
      replies: { "Frete|aberta": { body: "Pronto", resolve: true, failed: "502", seen } },
    });
    for (const html of [writing("Ainda não resolva", "v1"), writing("Trate o nulo", "v2")]) {
      expect(text(html)).toContain("Já li");
      expect(text(html)).toContain("Pronto");
      expect(html).toMatch(/type="submit"[^>]*disabled=""/);
    }
    expect(writing("Trate o nulo", null)).toMatch(/type="submit"[^>]*disabled=""/);
    expect(writing("Trate o nulo", "v1")).not.toMatch(/type="submit"[^>]*disabled=""/);
  });

  it("conversa fechada durante a escrita: o rascunho continua na tela, sem envio", () => {
    const html = pane(waiting, { ...talking([say(5, "Trate o nulo")], { resolved: true }), replies: { "Frete|aberta": { body: "texto longo", resolve: false, seen } } });
    expect(text(html)).toMatch(/foi resolvida.*texto longo.*Descartar rascunho/);
    expect(html).not.toContain("<details");
    expect(html).not.toContain("Enviar resposta");
  });

  it("a resposta enviada sem resolução continua informada mesmo com a última fala agora sua", () => {
    const failed = "A resposta foi enviada sem resolver a conversa.";
    const html = pane(waiting, {
      ...talking([say(5, "Ainda não resolva"), say(6, "Pronto", true)]),
      replies: { "Frete|aberta": { body: "Pronto", resolve: true, failed, seen } },
    });
    expect(text(html)).toContain(failed);
    expect(html).toContain('aria-label="Rascunho guardado"');
    expect(html).not.toContain("Enviar resposta");
  });

  it("sem tarefa ou sem permissão de escrita, a resposta é no GitLab", () => {
    for (const html of [pane(waiting, { tab: "talk", canReply: false }), pane(waiting, { tab: "talk" }, null)]) {
      expect(html).not.toContain("Responder<");
      expect(html).toContain("Responder no GitLab");
    }
    expect(pane({ cr: cr({}) }, {}, null)).not.toContain("Abrir tarefa");
  });

  it("aprovado e com CI verde libera o merge, que é feito no GitLab", () => {
    expect(pane({ cr: cr({ review: "approved", approvedBy: ["Paula"] }) })).toMatch(/btn-accent"[^>]*>Fazer merge no GitLab/);
  });

  it("PR do GitHub mostra só os Detalhes, sem abas vazias", () => {
    const html = pane({ cr: cr({ provider: "github", gitlab: undefined, ci: "failed" }) }, { page: null, tab: "talk" });
    expect(html).not.toContain('role="tab"');
    expect(text(html)).toMatch(/CI falhou.*Fazer merge no GitHub/);
    expect(text(html)).not.toContain("Não consegui ler");
  });

  it("diz o que não deu para ler, sem esconder o resto", () => {
    const part = { ...page, talks: null, diff: null };
    expect(text(pane(waiting, { tab: "talk", page: part }))).toContain("Não consegui ler as conversas agora. Tentar de novo");
    expect(text(pane(waiting, { tab: "diff", page: part }))).toContain("Não consegui ler as alterações agora.");
    const lost = { page: null, error: "GitLab respondeu 502", replies: { "Frete|aberta": { body: "segredo", resolve: false, seen } } };
    expect(text(pane(waiting, lost))).toMatch(/GitLab respondeu 502.*1 conversa espera você/);
    // Sem acesso confirmado, nem a conversa nem o rascunho dela aparecem.
    expect(pane(waiting, { ...lost, tab: "talk" })).not.toMatch(/Trate o nulo|segredo|rascunho/);
  });
});
