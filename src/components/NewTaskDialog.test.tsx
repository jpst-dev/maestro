import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardReadNotice } from "./NewTaskDialog";

it("failed card selection has a retry instead of an empty result", () => {
  const html = renderToStaticMarkup(<CardReadNotice error="Leitura incompleta" retry={() => {}} />);
  expect(html).toContain("Leitura incompleta");
  expect(html).toContain("Tentar novamente");
  expect(html).toContain('type="button"');
});

it("announces a deferred background refresh as a wait, with an optional manual refresh", () => {
  const html = renderToStaticMarkup(<CardReadNotice deferred error="Aguardando atualização" retry={() => {}} />);
  expect(html).toContain("Atualizar agora");
  expect(html).not.toContain("Tentar novamente");
});
