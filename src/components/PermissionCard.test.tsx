import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { OpenRequest } from "../lib/permissions";
import { PermissionCard } from "./PermissionCard";

const req = { id: 1, baseline: 0, session: "s", toolName: "Bash", toolInput: { command: "npm test" }, suggestions: [{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] } as unknown as OpenRequest;

const task = (command: string) => renderToStaticMarkup(<PermissionCard req={{ ...req, toolInput: { command } }}
  more={0} root="C:/loja" active={false} lastKeyAt={0} onAnswer={() => {}} onShowTerminal={() => {}}
  task={{ branch: "feature/loja", onChanges: () => {} }} />);

it("na tarefa destaca a permissão única e separa a regra e a recusa", () => {
  const html = task('git commit -am "Ajusta o valor"');
  for (const s of ["Permitir este commit?", "rastreados", "feature/loja", "Permitir uma vez", "Mais opções", "Recusar…", "Ver alterações"]) expect(html).toContain(s);
  expect(html).not.toContain("Permitir sempre");
  expect(html).not.toContain("textarea");
});

it("não resume comandos compostos ou com substituições como um commit simples", () => {
  for (const s of ['git commit -am "ok" && git push', 'git commit -am "$(git push)"', 'git commit -am "ok"\ngit push', 'git commit -am "`git push`"', 'npm test'])
    expect(task(s)).not.toContain("Permitir este commit?");
});

it("na conversa, as escolhas têm os nomes e a ordem de Precisa de você", () => {
  const html = renderToStaticMarkup(<PermissionCard req={req} more={0} root="C:/loja" active={false} lastKeyAt={0} onAnswer={() => {}} onShowTerminal={() => {}} />);
  expect([...html.matchAll(/<button[^>]*class="btn[^>]*>([^<]+)</g)].map((m) => m[1].trim())).toEqual(["Permitir", "Permitir sempre nesta tarefa", "Recusar"]);
});
