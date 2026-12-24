import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChangeRequest, ChangeState } from "../lib/board";
import { deliverySteps } from "../lib/deliverySteps";
import { changeRows } from "../lib/mrList";
import type { ReviewItem } from "../lib/reviewInbox";
import type { BoardReviews } from "../lib/useIncomingReviews";
import type { Project, Session } from "../types";
import { MergeRequests, type MergeRequestsProps } from "./MergeRequests";

const project = { id: "p", name: "loja-web", mono: "LW", color: "#7ab", path: "x" } as Project;
const tab = (id: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: id, status: "idle", cwd: "x", branch: "feature/" + id, ...over });
const cr = (over: Partial<ChangeRequest>): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: "a".repeat(40),
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
const mr = (over: Partial<ReviewItem> = {}) => ({ id: "r", iid: 42, title: "ME.PRO PI-1 - Cobrança", author: "ana", projectName: "loja-web", localProjectIds: ["p"], url: "u", revision: "v1", done: false, cardMatch: { state: "none", keys: [] }, works: [], ...over }) as unknown as ReviewItem;
const reviews = (over: Partial<BoardReviews> = {}): BoardReviews => ({ items: [], selected: [], batches: [], loading: false, consult: async () => {}, open: () => {}, ...over });

function render(sessions: Session[], states: Record<string, ChangeState>, over: Partial<MergeRequestsProps> = {}) {
  const rows = changeRows({ sessions, states, builds: {}, stepsOf: (s) => deliverySteps({ session: s, state: states[s.id], qa: false }) });
  const noop = () => {};
  return renderToStaticMarkup(<MergeRequests hidden={false} rows={rows} projects={[project]} cards={{}} request="MR" title="MRs no GitLab" cardUrl={(key) => "u/" + key} connected loading={0} failed={0} checkedAt={null} refreshing={false}
    railOnly={false} onRefresh={noop} onConnect={noop} onOpen={noop} onAction={noop} {...over} />);
}
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("separa os MRs por quem precisa agir, com contagem por filtro", () => {
  const html = render([tab("Frete"), tab("Cotação"), tab("Exportar")], { Frete: { cr: cr({ review: "approved" }) }, Cotação: { cr: cr({ number: 8 }) }, Exportar: { cr: cr({ number: 9, state: "merged" }) } }, { incoming: reviews({ items: [mr()] }) });
  expect(text(html)).toContain("Todos 4 Precisam de você 1 Para você revisar 1 Esperando os outros 1 Mergeados 1");
  const at = ["Frete", "Cobrança", "Cotação", "Exportar"].map((x) => html.indexOf(x));
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(html).toContain("Fazer merge no GitLab");
  expect(html).not.toContain("ME.PRO PI-1 - ");
});

it("mostra o card da tarefa aberta pela branch, quando o ME.PRO o conhece", () => {
  const s = tab("Frete", { branch: "feature/PF-7" });
  const states = { Frete: { cr: cr({}) } };
  expect(render([s], states)).not.toContain("Abrir o card PF-7");
  expect(render([s], states, { cards: { "PF-7": { key: "PF-7", titulo: "Frete" } as never } })).toContain("Abrir o card PF-7");
});

it("sem sessões, dá para consultar os pedidos de revisão", () => {
  const html = render([], {}, { incoming: reviews() });
  expect(html).toContain("Para você revisar");
  expect(html).toContain("Consultar pedidos");
  expect(html).toContain("Escolha os projetos");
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
