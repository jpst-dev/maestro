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
  expect(text(html)).toContain("Abertos 5 Precisam de você 3 Sem tarefa 1 Mergeados 1");
  const at = ["Devolvidos para você", "Imposto", "Para você revisar", "Cobrança", "Prontos para merge", "Frete", "Esperando revisão", "Cotação"].map((x) => html.indexOf(`>${x}`));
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
  expect(html).toContain("Para você revisar");
  expect(html).toContain("Consultar pedidos");
  expect(html).toContain("Escolha os projetos");
});

it("o estado do pedido de um colega fica em Revisão, não em Comentários", () => {
  const said = (over: Partial<ReviewItem>) => render([], {}, { incoming: reviews({ items: [mr(over)], selected: ["p"] }) }).split('class="mr-row"')[1].match(/<span class="mr-review">.*?<span class="mr-talk">(.*?)<\/span><span class="mr-build">/)!;
  expect(text(said({})[0])).toContain("ana Pediu a sua revisão");
  const old = said({ stale: true });
  expect(text(old[0])).toContain("ana Desatualizado");
  expect(old[1]).toBe("");
});

it("sem conexão, diz o que conectar; sem GitLab, não oferece revisão", () => {
  const html = render([], {}, { connected: false });
  expect(html).toContain("Conecte o GitLab ou o GitHub");
  expect(html).not.toContain("Para você revisar");
});

it("mostra uma vez o aviso do histórico e deixa a conclusão não confirmada fora das contagens", () => {
  const batches = ["p", "q"].map((id) => ({ localProjectIds: [id], scope: null, rows: [], checkedAt: 120, state: "complete" as const, historyUnavailable: true, historyWarning: "Histórico indisponível", message: id === "p" ? "Pedido de fork" : null }));
  const html = render([], {}, { incoming: reviews({ items: [mr({ historyUnavailable: true, completionUnconfirmed: true })], selected: ["p", "q"], batches }) });
  expect(html.match(/Histórico indisponível/g)).toHaveLength(1);
  expect(html).toContain("Pedido de fork");
  expect(html).toContain("!42");
  expect(html).toContain("Conclusão não confirmada");
  expect(text(html)).toContain("Para você revisar 0");
  expect(html).not.toContain("Concluídos (1)");
});

it("avisa quando não conseguiu ler o MR de uma tarefa", () => {
  expect(text(render([tab("A")], { A: { error: "x" } }, { failed: 1 }))).toContain("Não consegui ler o MR de 1 tarefa.");
});

it("um botão cheio só, no primeiro da fila; os outros ficam no contorno", () => {
  const failed = { cr: cr({ ci: "failed" }) };
  const html = render([tab("A"), tab("B"), tab("C")], { A: failed, B: { cr: cr({ number: 8, review: "approved" }) }, C: { cr: cr({ number: 9, ci: "failed" }) } });
  expect(html.match(/btn-accent/g)).toHaveLength(1);
  expect(html.match(/btn btn-small btn-primary/g)).toHaveLength(2);
  expect(html.indexOf("btn-accent")).toBeLessThan(html.indexOf("btn btn-small btn-primary"));
});

describe("MR aberto", () => {
  const page: MrPage = {
    headSha: "a".repeat(40), title: "t", description: "Arredonda **antes** do desconto.", author: "Ana", sourceBranch: "feature/Frete", targetBranch: "develop", createdAt: "2026-01-01T10:00:00Z", updatedAt: "2026-01-02T10:00:00Z",
    reviewers: [{ name: "Marina", state: "requested_changes" }, { name: "Paula", state: "approved" }, { name: "Rafa", state: null }], commits: 3,
    talks: [
      { id: "aberta", path: "a.cs", line: 2, side: "new", resolvable: true, resolved: false, webUrl: "n", notes: [{ id: 5, author: "Marina", mine: false, body: "Trate o nulo", at: "2026-01-02T10:00:00Z" }] },
      { id: "respondida", path: null, line: null, side: "old", resolvable: true, resolved: false, webUrl: "n", notes: [{ id: 6, author: "Marina", mine: false, body: "Falta teste", at: "" }, { id: 7, author: "Ana", mine: true, body: "Feito", at: "" }] },
      { id: "feita", path: null, line: null, side: "old", resolvable: true, resolved: true, webUrl: "n", notes: [{ id: 8, author: "Rafa", mine: false, body: "Boa", at: "" }] },
    ],
    pipelines: [{ id: 88, ci: "passed", sha: "a".repeat(40), at: "2026-01-02T10:00:00Z", webUrl: "p" }],
    diff: { omitted: [], files: [{ oldPath: "a.cs", newPath: "a.cs", reason: null, lines: [{ old: 1, new: 1, text: "um" }, { old: null, new: 2, text: "valor = total;" }] }] },
  };
  const pane = (state: ChangeState, over: Partial<MrPaneProps> = {}, session: Session | null = tab("Frete")) => {
    const [row] = session ? changeRows({ sessions: [session], states: { Frete: state }, builds: {}, projects: [project] })
      : changeRows({ sessions: [], states: {}, builds: {}, projects: [project], loose: [{ localProjectId: "p", change: (state as { cr: ChangeRequest }).cr }] });
    return renderToStaticMarkup(<MrPane row={row} title="Frete" project={project} card={null} ask={{ ...ask, states: { Frete: state } }} page={page} reading={false} error={null} canReply now={Date.parse("2026-01-02T12:00:00Z")}
      onRetry={noop} onClose={noop} onOpenTask={noop} onReply={async () => null} {...over} />);
  };
  const thread = { id: "aberta", author: "Marina", path: "a.cs", line: 2, body: "Trate o nulo", replies: 0, lastNote: 5, webUrl: "n" };

  it("mostra de onde vem, o que falta para o merge, as conversas com o trecho e quem revisa", () => {
    const html = pane({ cr: cr({ threads: [thread], reviewers: ["Marina", "Paula", "Rafa"] }) });
    const said = text(html);
    expect(said).toContain("Você quer levar feature/Frete para develop desde ontem");
    expect(html).toContain("<strong>antes</strong>");
    expect(said).toContain("2 conversas abertas Marina espera você");
    expect(said).toContain("Libera quando as conversas forem resolvidas e alguém aprovar.");
    expect(html).toMatch(/disabled=""[^>]*>Fazer merge no GitLab/);
    expect(said).toContain("Alterações 1");
    expect(said).toContain("Conversas 2");
    expect(html).toContain("valor = total;");
    expect(said).toMatch(/Marina Pediu mudanças.*Paula Aprovou.*Rafa Falta revisar/);
    expect(said).toContain("+1 −0");
    expect(html).toContain("Abrir tarefa");
  });

  it("responde só onde a última fala é de outra pessoa", () => {
    const html = pane({ cr: cr({ threads: [thread] }) });
    expect(html.match(/>Responder</g)).toHaveLength(1);
    expect(text(html)).toContain("Você respondeu por último. Falta quem comentou fechar a conversa.");
    expect(text(html)).toContain("1 conversa resolvida");
  });

  it("sem tarefa ou sem permissão de escrita, a resposta é no GitLab", () => {
    for (const html of [pane({ cr: cr({ threads: [thread] }) }, { canReply: false }), pane({ cr: cr({ threads: [thread] }) }, {}, null)]) {
      expect(html).not.toContain(">Responder<");
      expect(html).toContain("Responder no GitLab");
    }
    expect(pane({ cr: cr({}) }, {}, null)).not.toContain("Abrir tarefa");
  });

  it("aprovado e com CI verde libera o merge, que é feito no GitLab", () => {
    expect(pane({ cr: cr({ review: "approved", approvedBy: ["Paula"] }) })).toMatch(/btn-accent"[^>]*>Fazer merge no GitLab/);
  });

  it("diz o que não deu para ler, sem esconder o resto", () => {
    expect(text(pane({ cr: cr({ threads: [thread] }) }, { page: { ...page, talks: null, diff: null } }))).toContain("Não consegui ler as conversas agora.");
    const html = text(pane({ cr: cr({ threads: [thread] }) }, { page: null, error: "GitLab respondeu 502" }));
    expect(html).toContain("GitLab respondeu 502");
    expect(html).toContain("1 conversa aberta");
  });
});
