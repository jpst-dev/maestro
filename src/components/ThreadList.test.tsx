import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ThreadList } from "./ThreadList";

function render(path: string | null, line: number | null = 7) {
  const thread = { id: "t", author: "Ana", path, line, body: "Veja", replies: 0, lastNote: 1, webUrl: "" };
  return renderToStaticMarkup(<ThreadList threads={[thread]} max={5} onCode={() => {}} />);
}

it("oferece o código local apenas para caminhos do repositório e linhas válidas", () => {
  expect(render("src/A.cs")).toContain("Ver no código");
  for (const path of [null, "/a.cs", "d:/a.cs", "src/../a.cs", "src\\..\\a", "file:stream", "//share/x", ".git/config"])
    expect(render(path)).not.toContain("Ver no código");
  expect(render("src/A.cs", -1)).not.toContain("Ver no código");
  expect(render(null)).toContain("Veja");
});
