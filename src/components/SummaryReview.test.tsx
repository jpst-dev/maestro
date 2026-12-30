import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChangeRequest, ReviewThread, Build } from "../lib/board";
import { SummaryReview } from "./SummaryReview";

const thread: ReviewThread = { author: "Marina", path: "src/FrsService.cs", line: 142, id: "t", body: "Corrigir", lastNote: 8, replies: 1, webUrl: "https://example.test/8" };
const sha = "a".repeat(40);
const cr: ChangeRequest = { provider: "gitlab", number: 418, title: "FRS", state: "open", webUrl: "https://example.test/418", targetBranch: "develop",
  headSha: sha, conflict: false, blocker: null, review: "pending", approvedBy: [], draft: false, comments: 17, ci: "none" };
const build: Build = { provider: "teamcity", name: "Test", config: "t", id: "b", number: "981", statusText: "2 testes falharam", revision: sha, ci: "failed", webUrl: "" };
const render = (threads?: ReviewThread[] | null, revision: string | null = sha, other = {}) => renderToStaticMarkup(
  <SummaryReview cr={{ ...cr, threads, ...other }} own={false} builds={[{ ...build, revision }]} onCode={() => {}} commentsOpen onToggle={() => {}} />
);

it("counts only unresolved threads and keeps safe local positions and overflow", () => {
  const html = render([thread, { ...thread, id: "r", path: "../unsafe", author: "Rafael" }]);
  expect(html).toContain("2 em aberto");
  expect(html).toContain("Marina");
  expect(html).toContain("Rafael");
  expect(html.match(/Ver no código local/g)).toHaveLength(1);
  expect(html).toContain("FrsService.cs:142");
  expect(html).toContain("1 resposta");
  expect(html).toContain("só leitura");
  expect(render(Array.from({ length: 6 }, (_, i) => ({ ...thread, id: String(i) })))).toContain("e mais 1");
  expect(render([])).toContain("Nenhum comentário em aberto");
  expect(render(null)).toContain("Comentários não disponíveis");
  expect(render()).not.toContain("Nenhum comentário");
});

it("shows the build without a dead link and does not report stale results as current", () => {
  expect(render()).toContain("2 testes falharam");
  expect(render()).not.toContain('class="summary-link summary-build"');
  expect(render([], "b".repeat(40))).toContain("Aguardando build atual");
  expect(render([], null)).toContain("Revisão não confirmada");
  expect(render([], null)).not.toContain("2 testes falharam");
  expect(render([], sha, { state: "merged" })).toContain("Integrado em develop");
  expect(render([], sha, { ciUnconfirmed: true, ci: "passed" })).not.toContain("CI passou");
});

it("keeps the MR title accessible without repeating it above CI", () => {
  const html = render([thread], sha, { title: "Repeated card title", conflict: true, draft: true });
  expect(html).toContain('title="Repeated card title"');
  expect(html).not.toContain(">Repeated card title<");
  expect(html).toContain("!418");
  expect(html).toContain("Rascunho");
  expect(html).toContain("Conflito com develop");
  expect(html.indexOf("1 resposta")).toBeGreaterThan(html.indexOf("Corrigir"));
});

it("exposes missing CI or comments only when requested, without stale threads", () => {
  const inspect = (part?: "ci" | "comments", state: ChangeRequest["state"] = "merged") => renderToStaticMarkup(
    <SummaryReview cr={{ ...cr, state, provider: "github", threads: state === "merged" ? [thread] : null }}
      own builds={[]} part={part} onCode={() => {}} commentsOpen onToggle={() => {}} />
  );
  expect(inspect()).not.toContain("stage-review-body");
  expect(inspect("ci")).toContain("Sem resultados de CI");
  expect(inspect("comments")).toContain("Consulte os comentários no GitHub");
  expect(inspect("comments")).not.toContain("Corrigir");
  expect(inspect("comments", "open")).toContain('data-part="comments"');
  expect(inspect(undefined, "open")).not.toContain('data-part="comments"');
});
