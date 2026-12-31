import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TerminalFoot, type FootProps } from "./TerminalFoot";

vi.mock("../lib/terminals", () => ({}));

const render = (props: Partial<FootProps>) =>
  renderToStaticMarkup(<TerminalFoot terminalId="s" label="Claude" findSignal={0} {...props} />);

it("shows the agent's status and leads to the Chat only with a request", () => {
  const idle = render({ status: { text: "Pronta", asking: false } });
  expect(idle).toContain("Pronta");
  expect(idle).not.toContain("data-asking");
  expect(idle).not.toContain("Ver no Chat");
  expect(idle).not.toContain("Renomear");
  const asking = render({ status: { text: "Precisa de você", asking: true }, onChat: () => {} });
  expect(asking).toContain("data-asking");
  expect(asking).toContain("Ver no Chat");
});

it("names the shell to rename and offers its server only when the session has a browser", () => {
  const rename = { name: "Servidor", open: () => {} };
  const html = render({ label: "PowerShell", rename, url: "http://localhost:5173/", onUrl: () => {} });
  expect(html).toContain('aria-label="Renomear Servidor"');
  expect(html).toContain('aria-label="Abrir localhost:5173 no Navegador"');
  expect(render({ label: "PowerShell", rename, onUrl: () => {} })).not.toContain("no Navegador");
});
