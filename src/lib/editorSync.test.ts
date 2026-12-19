import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { afterWrite, canReplace, fileWriter, serialized, unsavedBySession, unsavedMessage, type WritableTab } from "./editorSync";

const doc = (text: string) => Text.of(text.split("\n"));

/** Resposta do disco que o teste libera quando quiser. */
function held<T>() {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((ok, no) => ((release = ok), (fail = no)));
  return { promise, release, fail };
}

const tab = (saved: string): WritableTab => ({ path: "src/a.ts", kind: "text", eol: "\n", encoding: "utf-8", mtime: 1, saved: doc(saved), dirty: true });

describe("afterWrite", () => {
  it("texto igual ao gravado fica salvo", () => {
    expect(afterWrite(doc("AAA"), doc("AAA")).dirty).toBe(false);
  });
  it("o que foi digitado durante a gravação continua pendente", () => {
    const r = afterWrite(doc("AAA"), doc("AAABBB"));
    expect(r.dirty).toBe(true);
    expect(r.saved.toString()).toBe("AAA");
  });
});

describe("canReplace", () => {
  it("troca o texto quando nada mudou durante a leitura", () => {
    const d = doc("x");
    expect(canReplace(d, d, false)).toBe(true);
  });
  it("não troca se alguém digitou enquanto o disco respondia", () => {
    expect(canReplace(doc("x"), doc("xy"), false)).toBe(false);
  });
  it("não troca com alteração não salva", () => {
    const d = doc("x");
    expect(canReplace(d, d, true)).toBe(false);
  });
});

describe("fileWriter", () => {
  it("digitar durante a gravação não marca o texto novo como salvo", async () => {
    const disk = held<number>();
    const sent: string[] = [];
    const write = fileWriter(async <T,>(_cmd: string, args: Record<string, unknown>) => {
      sent.push(String(args.text));
      return (await disk.promise) as T;
    });
    const t = tab("");
    let current = doc("AAA");
    const saving = write("/repo", t, () => ({ doc: current }), false);
    await Promise.resolve();
    current = doc("AAABBB");
    disk.release(2);
    await saving;
    expect(sent).toEqual(["AAA"]);
    expect(t.saved?.toString()).toBe("AAA");
    expect(t.dirty).toBe(true);
    expect(t.mtime).toBe(2);
  });

  it("duas gravações do mesmo arquivo vão em fila, na ordem pedida", async () => {
    const answers = [held<number>(), held<number>()];
    const order: string[] = [];
    let n = 0;
    const write = fileWriter(async <T,>(_cmd: string, args: Record<string, unknown>) => {
      order.push(`começou ${args.text} (mtime ${args.expectedMtime})`);
      return (await answers[n++].promise) as T;
    });
    const t = tab("");
    let current = doc("A");
    const first = write("/repo", t, () => ({ doc: current }), false);
    await Promise.resolve();
    current = doc("AB");
    const second = write("/repo", t, () => ({ doc: current }), false);
    await Promise.resolve();
    // A segunda só começa depois da primeira, já com o mtime que ela devolveu.
    expect(order).toEqual(["começou A (mtime 1)"]);
    answers[0].release(5);
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["começou A (mtime 1)", "começou AB (mtime 5)"]);
    answers[1].release(6);
    await second;
    expect(t.dirty).toBe(false);
    expect(t.saved?.toString()).toBe("AB");
  });

  it("conflito marca o arquivo e mantém a alteração pendente", async () => {
    const write = fileWriter(async () => {
      throw "conflito";
    });
    const t = tab("old");
    await expect(write("/repo", t, () => ({ doc: doc("new") }), false)).rejects.toBe("conflito");
    expect(t.external).toBe(true);
    expect(t.dirty).toBe(true);
  });

  it("uma falha não trava as gravações seguintes", async () => {
    let fail = true;
    const write = fileWriter(async <T,>() => {
      if (fail) throw "disco cheio";
      return 9 as T;
    });
    const t = tab("");
    await expect(write("/repo", t, () => ({ doc: doc("x") }), false)).rejects.toBe("disco cheio");
    fail = false;
    await write("/repo", t, () => ({ doc: doc("x") }), false);
    expect(t.dirty).toBe(false);
  });
});

describe("serialized", () => {
  it("chaves diferentes não esperam uma pela outra", async () => {
    const run = serialized();
    const slow = held<string>();
    const a = run("a", () => slow.promise);
    const b = await run("b", async () => "b");
    expect(b).toBe("b");
    slow.release("a");
    expect(await a).toBe("a");
  });
});

describe("aviso de arquivos não salvos", () => {
  const tabs = {
    s1: [{ path: "src/a.ts", dirty: true }, { path: "src/b.ts", dirty: false }],
    s2: [{ path: "README.md", dirty: false }],
  };
  it("lista só as sessões pedidas com alteração pendente", () => {
    expect(unsavedBySession(tabs, ["s1", "s2", "s3"])).toEqual([{ id: "s1", paths: ["src/a.ts"] }]);
    expect(unsavedBySession(tabs, ["s2"])).toEqual([]);
  });
  it("diz o que se perde, com até três nomes", () => {
    expect(unsavedMessage(["src/a.ts"], "Fechar a sessão")).toBe("a.ts tem alterações não salvas. Fechar a sessão descarta o que só está no editor.");
    expect(unsavedMessage(["a", "b", "c", "d", "e"], "Sair do Maestro")).toBe("a, b, c e mais 2 têm alterações não salvas. Sair do Maestro descarta o que só está no editor.");
  });
});
