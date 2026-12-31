import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ChangesList } from "./ChangesList";

it("keeps inclusion controls separate from the selected comparison", () => {
  const file = { path:"src/a.ts",status:"M" as const,added:4,removed:1 };
  const html = renderToStaticMarkup(<ChangesList local={[file,{...file,path:"tests/a.ts"}]} committed={[file]}
    base="develop" expanded selected={{source:"committed",path:file.path}} off={new Set(["src/a.ts"])}
    notes={[]} dirty={[]} onSelect={()=>{}} onExpand={()=>{}} onInclude={()=>{}} />);
  expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toContain("vs. develop");
  expect(html).toContain("Incluir src/a.ts no commit");
});
