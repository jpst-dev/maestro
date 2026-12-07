import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("não interpreta HTML e só deixa link http(s)", () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"> [a](javascript:alert(1)) [b](https://x.dev)');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('<a href="https://x.dev" data-external="1">b</a>');
  });

  it("bloco de código com linguagem", () => {
    expect(renderMarkdown("```ts\nconst a = 1 < 2;\n```")).toContain('<span class="chat-code-lang">ts</span><button type="button" class="chat-code-copy">Copiar</button></div><pre><code>const a = 1 &lt; 2;');
  });
});
