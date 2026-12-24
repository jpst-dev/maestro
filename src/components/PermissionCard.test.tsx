import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { OpenRequest } from "../lib/permissions";
import { PermissionCard } from "./PermissionCard";

const req = { id: 1, baseline: 0, session: "s", toolName: "Bash", toolInput: { command: "npm test" }, suggestions: [{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] } as unknown as OpenRequest;

it("na conversa, as escolhas têm os nomes e a ordem de Precisa de você", () => {
  const html = renderToStaticMarkup(<PermissionCard req={req} more={0} root="C:/loja" active={false} lastKeyAt={0} onAnswer={() => {}} onShowTerminal={() => {}} />);
  expect([...html.matchAll(/<button[^>]*class="btn[^>]*>([^<]+)</g)].map((m) => m[1].trim())).toEqual(["Permitir", "Permitir sempre nesta tarefa", "Recusar"]);
});
