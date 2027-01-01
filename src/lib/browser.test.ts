import { describe, expect, it } from "vitest";
import {
  addressLabel, browserNote, currentUrl, findLocalUrls, isLocal, localLinks, newBrowser, readServers, normalizeUrl, openAddress, recentAddresses, reloadPage, showAddress, stepAddress,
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
  it("keeps the note but requires opting in again for another page", () => {
    const writing = { ...s, note: "About B", noteSize: "390 × 680" };
    for (const next of [openAddress(writing, c), showAddress(writing, a), stepAddress(writing, -1)])
      expect(next).toMatchObject({ note: writing.note, noteSize: null });
    for (const same of [openAddress(writing, b), showAddress(writing, b), stepAddress(writing, 1), reloadPage(writing)])
      expect(same.noteSize).toBe(writing.noteSize);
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

describe("local server in the terminal", () => {
  it("finds where each local address starts and ends in a line", () => {
    expect(localLinks("  Local:   http://localhost:5173/")).toEqual([{ start: 11, end: 33, url: "http://localhost:5173/" }]);
    expect(localLinks("em http://127.0.0.1:3000.")[0]).toMatchObject({ end: 24, url: "http://127.0.0.1:3000/" });
    expect(localLinks("http://0.0.0.0:8080/a (http://localhost:81)").map(l => l.url)).toEqual(["http://localhost:8080/a", "http://localhost:81/"]);
    expect(localLinks("https://exemplo.com")).toEqual([]);
  });
  it("reads an address that arrives in two pieces", () => {
    const first = readServers("", "  Local: http://localhost:51");
    expect(first).toMatchObject({ urls: ["http://localhost:51/"], open: "http://localhost:51/" });
    expect(readServers(first.tail, "73/pedidos\r\n")).toEqual({ urls: ["http://localhost:5173/pedidos"], open: undefined, tail: "" });
    // O começo pode vir sem a porta, e a cor pode separar os pedaços.
    const cut = readServers("", "http://local");
    expect(cut.urls).toEqual([]);
    expect(readServers(cut.tail, "host:\x1b[1m3000\x1b[22m/ ok").urls).toEqual(["http://localhost:3000/"]);
    expect(readServers("", "x".repeat(9000)).tail).toBe("");
  });
  it("does not join text written elsewhere on the screen to an address", () => {
    const first = readServers("", "Local: http://localhost:5173/");
    expect(readServers(first.tail, "\x1b[10;1HPronto").urls).toEqual(["http://localhost:5173/"]);
    expect(findLocalUrls("http://localhost:5173/\x1b[2K\x1b[1GPronto")).toEqual(["http://localhost:5173/"]);
    // A cor continua sem separar.
    expect(findLocalUrls("http://localhost:\x1b[1;36m5173\x1b[0m/pedidos")).toEqual(["http://localhost:5173/pedidos"]);
  });
  it("shows an address already open without reloading it", () => {
    const s = openAddress(newBrowser(), "http://localhost:5173/");
    expect(showAddress(s, "http://localhost:5173/")).toMatchObject({ index: 0, reload: 0 });
    expect(showAddress({ ...s, draft: "x" }, "http://localhost:5173/").draft).toBeNull();
    expect(showAddress(s, "http://localhost:3000/").history).toHaveLength(2);
  });
});

it("takes the note alone or under the page it is about", () => {
  expect(browserNote(" Falta a FRS ", null)).toBe("Falta a FRS");
  expect(browserNote("Falta", { url: "http://localhost:5173/pedidos/1?token=x#a", size: "390 × 700" })).toBe("Página /pedidos/1 · 390 × 700 px\nFalta");
  expect(browserNote("Falta", { url: "https://exemplo.com/a?b=1", size: "390 × 700" })).toBe("Página exemplo.com/a · 390 × 700 px\nFalta");
});
