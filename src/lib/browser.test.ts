import { describe, expect, it } from "vitest";
import {
  addressLabel, currentUrl, findLocalUrls, isLocal, newBrowser, normalizeUrl, openAddress, recentAddresses, reloadPage, stepAddress,
} from "./browser";

describe("endereço", () => {
  it("normaliza o endereço digitado", () => {
    expect(normalizeUrl("5173")).toBe("http://localhost:5173/");
    expect(normalizeUrl(" localhost:3000/a ")).toBe("http://localhost:3000/a");
    expect(normalizeUrl("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(normalizeUrl("exemplo.com")).toBe("https://exemplo.com/");
    expect(normalizeUrl("https://x.dev")).toBe("https://x.dev/");
    expect(normalizeUrl("localhost:5173/a?b=1#c")).toBe("http://localhost:5173/a?b=1#c");
  });
  it("recusa o que não é uma página", () => {
    for (const bad of ["", "qualquer coisa", "http://", "99999", "localhost:99999", "javascript:alert(1)", "file:///C:/x", "data:text/html,x"])
      expect(normalizeUrl(bad), bad).toBeNull();
  });
  it("recusa usuário e senha no endereço", () => {
    expect(normalizeUrl("http://ana:senha@localhost:5173")).toBeNull();
    expect(normalizeUrl("http://ana@localhost:5173")).toBeNull();
  });
  it("recusa a origem do próprio app", () => {
    expect(normalizeUrl("http://tauri.localhost/x", "http://tauri.localhost")).toBeNull();
    expect(normalizeUrl("localhost:5173", "http://tauri.localhost")).toBe("http://localhost:5173/");
  });
  it("reconhece endereço local", () => {
    expect(isLocal("http://localhost:5173/")).toBe(true);
    expect(isLocal("http://localhost.exemplo.com/")).toBe(false);
    expect(isLocal("https://github.com")).toBe(false);
  });
  it("encurta o endereço para leitura", () => {
    expect(addressLabel("http://localhost:5173/")).toBe("localhost:5173");
    expect(addressLabel("https://x.dev/a/b")).toBe("x.dev/a/b");
  });
  it("acha servidores locais na saída do terminal", () => {
    const out = "  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n Network: http://0.0.0.0:8080/.";
    expect(findLocalUrls("Now listening on: http://localhost:5000, http://localhost:5000/")).toEqual(["http://localhost:5000/"]);
    expect(findLocalUrls(out)).toEqual(["http://localhost:5173/", "http://localhost:8080/"]);
  });
});

describe("histórico", () => {
  const a = "http://localhost:5173/", b = a + "regras", c = a + "pedidos";
  const s = openAddress(openAddress(newBrowser(), a), b);

  it("começa sem página", () => {
    expect(currentUrl(newBrowser())).toBeNull();
    expect(currentUrl(s)).toBe(b);
  });
  it("abrir de novo o mesmo endereço recarrega, sem repetir no histórico", () => {
    expect(openAddress(s, b)).toMatchObject({ history: [a, b], index: 1, reload: 1 });
  });
  it("abrir depois de voltar descarta os endereços à frente", () => {
    expect(openAddress(stepAddress(s, -1), c).history).toEqual([a, c]);
  });
  it("para nas pontas", () => {
    expect(stepAddress(stepAddress(s, -1), -1).index).toBe(0);
    expect(stepAddress(s, 1).index).toBe(1);
    expect(stepAddress(newBrowser(), -1)).toMatchObject({ history: [], index: -1 });
  });
  it("cada navegação do app esquece o link seguido e o texto digitado", () => {
    const dirty = { ...s, moved: true, draft: "x" };
    for (const next of [openAddress(dirty, c), openAddress(dirty, b), stepAddress(dirty, -1), reloadPage(dirty)])
      expect(next).toMatchObject({ moved: false, draft: null });
    expect(reloadPage(dirty)).toMatchObject({ index: 1, reload: 1 });
  });
  it("não altera o estado recebido", () => {
    openAddress(s, c);
    expect(s.history).toEqual([a, b]);
  });
  it("guarda os 50 endereços mais novos", () => {
    let many = newBrowser();
    for (let i = 1; i <= 51; i++) many = openAddress(many, a + i);
    expect(many.history).toHaveLength(50);
    expect([many.history[0], currentUrl(many)]).toEqual([a + 2, a + 51]);
  });
  it("recentes não repetem o endereço atual nem os servidores do terminal", () => {
    expect(recentAddresses(openAddress(s, c), ["http://localhost:5173"])).toEqual([b]);
  });
  it("recentes traz os três últimos, sem repetição", () => {
    let many = newBrowser();
    for (const p of ["1", "2", "3", "4", "3", "5"]) many = openAddress(many, a + p);
    expect(recentAddresses(many, [])).toEqual([a + 3, a + 4, a + 2]);
  });
});
