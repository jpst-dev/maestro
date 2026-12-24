import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { EnvReport } from "../lib/diagnostics";
import { EnvStep } from "./Onboarding";

const env = (over: Partial<EnvReport> = {}) => ({ os: "windows 11", claude: { version: "2.1", path: "c", needsRestart: false }, login: { loggedIn: true, detail: null }, git: { version: "2.47" }, gitBash: "b", longpaths: true, gh: null, ...over }) as unknown as EnvReport;
const html = (e: EnvReport) => renderToStaticMarkup(<EnvStep env={e} error={null} checking={false} onRecheck={() => {}} />);

it("só explica os botões que estão na tela", () => {
  expect(html(env())).not.toContain("onb-callout");
  const login = html(env({ login: { loggedIn: false, detail: null } as never }));
  expect(login).toContain("claude auth login");
  expect(login).not.toContain("core.longpaths true");
  const paths = html(env({ longpaths: false }));
  expect(paths).toContain("core.longpaths true");
  expect(paths).not.toContain("claude auth login");
});
