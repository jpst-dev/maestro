import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChangeRequest, ChangeState } from "../lib/board";
import type { Project, Session } from "../types";
import { Board } from "./Board";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });

const project: Project = { id: "p", name: "loja-web", path: "C:/loja", color: "#88f", mono: "LW" };
const session = (id: string, extra: Partial<Session> = {}): Session => ({ id, projectId: "p", title: `Tarefa ${id}`, status: "idle", branch: `feature/${id}`, cwd: "C:/loja", ...extra });
const cr = (extra: Partial<ChangeRequest>): ChangeRequest => ({
  provider: "github", number: 7, title: "PR", state: "open", draft: false, webUrl: "https://example.test/7", targetBranch: "main", headSha: "abc",
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...extra,
});

function render(sessions: Session[], states: Record<string, ChangeState> = {}) {
  const noop = () => {};
  return renderToStaticMarkup(
    <Board projects={[project]} sessions={sessions} states={states} builds={{}} cards={{}} trees={{}} connected={["GitHub"]} checkedAt={{}} refreshing={false}
      onRefresh={noop} onOpen={noop} onConnect={noop} feedbackMode="off" onFeedbackAction={noop} onFeedback={noop} onMoveCard={noop} onBack={noop} onArchive={noop} archivedCount={0} onShowArchived={noop} />,
  );
}
/** Texto que a pessoa vê no rodapé: sem o que ficou só para leitor de tela. */
const footers = (html: string) => [...html.matchAll(/<footer[^>]*>(.*?)<\/footer>/g)].map((m) => m[1].replace(/<span class="sr-only">[^<]*<\/span>/g, "").replace(/<[^>]+>/g, ""));

it("não repete no rodapé do cartão o nome da raia nem escreve 'sem MR'", () => {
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
