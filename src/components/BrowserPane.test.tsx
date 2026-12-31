import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrowserPane } from "./BrowserPane";

const render = (found: string[]) =>
  renderToStaticMarkup(<BrowserPane sessionId="s" found={found} wide={false} onWide={() => {}} />);

describe("Navegador sem página", () => {
  it("oferece os servidores do terminal", () => {
    const html = render(["http://localhost:5173/", "http://localhost:4173"]);
    expect(html).toContain("Abrir uma página");
    expect(html).toContain("Do terminal desta sessão");
    expect(html).toContain(">localhost:5173<");
    expect(html).toContain(">localhost:4173<");
    expect(html).not.toContain("Recentes</p>");
  });
  it("explica de onde vêm os atalhos quando não há servidor", () => {
    expect(render([])).toContain("Quando um servidor local (localhost) aparecer no terminal");
  });
  it("não carrega nada nem oferece largura antes de um endereço", () => {
    const html = render(["http://localhost:5173/"]);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("Largura da página");
  });
});
