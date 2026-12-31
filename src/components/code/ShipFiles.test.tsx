import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ShipFiles } from "./ShipDialog";

it("lista o que entra no commit, com os novos primeiro e contados", () => {
  const html = renderToStaticMarkup(
    <ShipFiles changes={[{ path: "src/a.ts", status: "M" }, { path: "teste-local.txt", status: "?" }, { path: "src/b.ts", status: "D" }]} />,
  );
  expect(html).toContain("3 arquivos entram no commit");
  expect(html).toContain("1 novo");
  expect(html.indexOf("teste-local.txt")).toBeLessThan(html.indexOf("src/a.ts"));
  expect(html).toContain('data-new="true"');
  expect(html).toContain("apagado");
  expect(html).toContain("<details class=\"ship-files\" open=\"\"");
});

it("lista longa começa recolhida, com a contagem à vista", () => {
  const many = Array.from({ length: 13 }, (_, i) => ({ path: `f${i}.ts`, status: "M" as const }));
  const html = renderToStaticMarkup(<ShipFiles changes={many} />);
  expect(html).toContain("13 arquivos entram no commit");
  expect(html).not.toContain("open=");
});

it("shows exclusions separately, sums only files with complete counts and expands on recheck", () => {
  const files = Array.from({ length: 13 }, (_, i) => ({path: `src/${i}.ts`, status: "M" as const, added:1, removed:0}));
  const html = renderToStaticMarkup(<ShipFiles changes={files} excluded={[{path:"other/1.ts",status:"D"}]} expanded />);
  expect(html).toContain("Fora do commit");
  expect(html).toContain("other/1.ts");
  expect(html).toContain("+13");
  expect(html).toContain("open=");
  expect(renderToStaticMarkup(<ShipFiles changes={[...files,{path:"binary",status:"A"}]}/>)).not.toContain("+13");
});
