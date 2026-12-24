import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutineEditor } from "./RoutineEditor";

it("opens only on request and never renders hidden consent or personal fields", () => {
  const html = renderToStaticMarkup(<RoutineEditor title="Resumo da sprint" scope="Time de exemplo"
    facts={{QA:2}} revision="v" model="" effort="" denied={vi.fn()} />);
  expect(html).toContain("Redigir com o Claude");
  expect(html).not.toContain("Autorizar");
  expect(html).not.toContain("Time de exemplo");
});
