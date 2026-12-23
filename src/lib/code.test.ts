import { describe, expect, it } from "vitest";
import { changedDirs, changesNotice, detectEol, flattenTree, languageFileName, minimalChange, parentDirs, type DirEntry } from "./code";

const d = (path: string, dir = false): DirEntry => ({ name: path.split("/").pop()!, path, dir, ignored: false });

it("distinguishes failed Git reads from empty and recovered lists", () => {
  expect(changesNotice(0, undefined)).toBeNull();
  expect(changesNotice(0, true)).toContain("Não foi possível");
  expect(changesNotice(2, true)).toContain("desatualizada");
  expect(changesNotice(2, false)).toBeNull();
  expect(changesNotice(0, false)).toContain("Nenhuma alteração");
});

describe("árvore de arquivos", () => {
  it("desce só nas pastas abertas e marca as que ainda carregam", () => {
    const children = new Map<string, DirEntry[]>([
      ["", [d("src", true), d("docs", true), d("README.md")]],
      ["src", [d("src/app", true), d("src/main.ts")]],
      ["docs", [d("docs/a.md")]],
    ]);
    const rows = flattenTree(children, new Set(["src", "src/app"]));
    expect(rows.map((r) => [r.entry.path, r.depth, r.open, r.loading])).toEqual([
      ["src", 0, true, false],
      ["src/app", 1, true, true],
      ["src/main.ts", 1, false, false],
      ["docs", 0, false, false],
      ["README.md", 0, false, false],
    ]);
  });

  it("marca as pastas com alterações", () => {
    const dirs = changedDirs([
      { path: "a/b/c.cs", status: "M" },
      { path: "a/d.cs", status: "?" },
      { path: "raiz.txt", status: "A" },
    ]);
    expect([...dirs].sort()).toEqual(["a", "a/b"]);
  });

  it("lista as pastas a abrir para revelar um arquivo", () => {
    expect(parentDirs("a/b/c.cs")).toEqual(["a", "a/b"]);
    expect(parentDirs("c.cs")).toEqual([]);
  });
});

describe("arquivos", () => {
  it("mantém a quebra de linha do Windows", () => {
    expect(detectEol("a\r\nb")).toBe("\r\n");
    expect(detectEol("a\nb\r\n")).toBe("\n");
    expect(detectEol("sem quebra")).toBe("\n");
  });

  it("reconhece arquivos do .NET e do meweb", () => {
    expect(languageFileName("Views/Index.cshtml")).toBe("x.html");
    expect(languageFileName("Web/Web.csproj")).toBe("x.xml");
    expect(languageFileName("Web/web.config")).toBe("x.xml");
    expect(languageFileName("src/Pedido.cs")).toBe("Pedido.cs");
    expect(languageFileName(".env.local")).toBe("x.properties");
    expect(languageFileName("Dockerfile")).toBe("Dockerfile");
  });
});

describe("recarregar arquivo", () => {
  const apply = (a: string, c: ReturnType<typeof minimalChange>) => (c ? a.slice(0, c.from) + c.insert + a.slice(c.to) : a);
  it("troca só o trecho diferente", () => {
    expect(minimalChange("abc", "abc")).toBeNull();
    expect(minimalChange("um\ndois\ntres", "um\nDOIS\ntres")).toEqual({ from: 3, to: 7, insert: "DOIS" });
    for (const [a, b] of [["aaa", "aa"], ["aa", "aaa"], ["", "x"], ["x", ""], ["abcabc", "abc"]]) {
      expect(apply(a, minimalChange(a, b))).toBe(b);
    }
  });
});
