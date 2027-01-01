import { describe, expect, it } from "vitest";
import type { ChangeRequest, ChangeState } from "./board";
import { shipFiles, shipOptions, defaultTarget, prTitle, reviewMessage, requestKind, sendBlock, sameChanges } from "./ship";

describe("conferência antes do commit e do PR", () => {
  const a = { path: "src/a.ts", status: "M" } as const;
  const b = { path: "novo.txt", status: "?" } as const;
  it("a atualização em segundo plano não confirma inclusões, remoções ou trocas", () => {
    expect(sameChanges([a], [a, b])).toBe(false);
    expect(sameChanges([a, b], [b])).toBe(false);
    expect(sameChanges([a], [b])).toBe(false);
    expect(sameChanges([], [b])).toBe(false);
    expect(sameChanges([a], [{ ...a, status: "D" }])).toBe(false);
  });
  it("mantém a conferência se a lista foi só relida em outra ordem", () => {
    expect(sameChanges([a, b], [{ ...b }, { ...a }])).toBe(true);
    expect(sameChanges([], [])).toBe(true);
  });
});

describe("reviewMessage", () => {
  it("ordena por arquivo e linha e mostra a linha comentada", () => {
    const text = reviewMessage([
      { id: "2", path: "src/b.ts", line: 3, text: "renomeia", snippet: "const x = 1;" },
      { id: "1", path: "src/a.cs", line: 43, text: "Arredonda para 2 casas.\nComo no NF-e.", snippet: "  Itens.Sum(i => i.Preco * i.Qtd)  " },
    ]);
    expect(text).toBe(
      [
        "[Revisão das alterações, pelo Maestro]",
        "Ajuste o código conforme estes comentários de revisão. O número é a linha no arquivo como está agora; não faça commit, eu reviso de novo antes.",
        "",
        "1. src/a.cs:43 (`Itens.Sum(i => i.Preco * i.Qtd)`)",
        "   Arredonda para 2 casas.",
        "   Como no NF-e.",
        "2. src/b.ts:3 (`const x = 1;`)",
        "   renomeia",
      ].join("\n"),
    );
  });

  it("um comentário só, linha vazia e crase", () => {
    const text = reviewMessage([{ id: "1", path: "a.md", line: 1, text: "tira", snippet: "  " }]);
    expect(text).toContain("conforme este comentário");
    expect(text.endsWith("1. a.md:1\n   tira")).toBe(true);
    expect(reviewMessage([{ id: "1", path: "a", line: 1, text: "x", snippet: "a `b`" }])).toContain("(`a 'b'`)");
  });
});

describe("defaultTarget", () => {
  const branches = ["develop", "master", "feature/PI-1"];
  it("no ME: master no meweb, develop nos outros", () => {
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "meweb", me: true })).toBe("master");
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "tax-calculation-api", me: true })).toBe("develop");
    expect(defaultTarget({ branches: ["master"], remoteDefault: "master", repo: "x-grpc", me: true })).toBe("master");
  });
  it("fora do ME: a padrão do remoto", () => {
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "api", me: false })).toBe("master");
    expect(defaultTarget({ branches: ["main", "dev"], remoteDefault: null, repo: null, me: false })).toBe("main");
    expect(defaultTarget({ branches: [], remoteDefault: null, repo: null, me: false })).toBe("main");
  });
  it("a última escolhida no projeto vale mais, se ainda existe e não é a própria branch", () => {
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "meweb", me: true, saved: "develop" })).toBe("develop");
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "meweb", me: true, saved: "sumiu" })).toBe("master");
    expect(defaultTarget({ branches, remoteDefault: "master", repo: "a", me: false, saved: "feature/PI-1", current: "feature/PI-1" })).toBe("master");
  });
});

describe("prTitle", () => {
  it("padrão do ME.PRO com o título do card", () => {
    expect(prTitle({ key: "PF-94971", cardTitle: "Corrige frete", sessionTitle: "PF-94971 frete" })).toBe("ME.PRO PF-94971 - Corrige frete");
    expect(prTitle({ key: "PI-1", sessionTitle: "PI-1 · Ajusta total" })).toBe("ME.PRO PI-1 - Ajusta total");
  });
  it("sem card, o título da sessão", () => {
    expect(prTitle({ key: null, sessionTitle: " Corrigir login " })).toBe("Corrigir login");
    expect(requestKind("gitlab")).toBe("MR");
    expect(requestKind(null)).toBe("PR");
  });
});

describe("sendBlock", () => {
  it("só manda com o Claude parado e sem pergunta aberta", () => {
    expect(sendBlock("finished")).toBeNull();
    expect(sendBlock("idle")).toBeNull();
    expect(sendBlock("error")).toBeNull();
    expect(sendBlock("working")).toContain("trabalhando");
    expect(sendBlock("input")).toContain("resposta");
    expect(sendBlock("paused")).toBeTruthy();
    expect(sendBlock("exited")).toBeTruthy();
  });
});

it("partitions local files without including siblings or losing unknown totals", () => {
  const a = { path: "a", added: null, removed: null, status: "M" as const };
  const b = { ...a, path: "b" };
  expect(shipFiles([a,b], new Set(["b"]))).toEqual({included:[a], excluded:[b]});
});

it("distinguishes an unconfirmed lookup from absence and from a read-only request", () => {
  const cr = { provider: "gitlab", state: "open", gitlab: {role: "self"} } as ChangeRequest;
  const options = (lookup?: ChangeState) => shipOptions("fix", "gitlab", lookup && "cr" in lookup ? {originId:"alpha", ...lookup} : lookup, false, "alpha");
  for (const stale of [cr, null]) expect(options({cr:stale, originId:"beta"})).toMatchObject({open:null,own:false,checked:false,request:false});
  for (const state of [undefined, {loading:true}, {error:"offline"}, {unsupported:true}] as const)
    expect(options(state).request).toBe(false);
  expect(options({cr:null}).request).toBe(true);
  expect(options({cr:{...cr,state:"merged"}}).request).toBe(true);
  expect(options({cr})).toMatchObject({own:true,request:false});
  expect(options({cr,readOnly:true})).toMatchObject({own:false,request:false});
  expect(options({cr:{...cr,gitlab:undefined}}).own).toBe(false);
  expect(shipOptions("fix","github",undefined,true,"alpha").page).toBe(true);
  expect(shipOptions("fix","github",{loading:true},true,"alpha").page).toBe(false);
  expect(shipOptions("fix","github",{cr:null,readOnly:true},true,"alpha").page).toBe(false);
  expect(shipOptions("fix","github",{error:"offline"},false,"alpha").request).toBe(false);
  expect(shipOptions(null,"gitlab",{cr:null},false,"alpha").request).toBe(false);
});
