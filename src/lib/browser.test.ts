import { describe, expect, it } from "vitest";
import { findLocalUrls, isLocal, normalizeUrl } from "./browser";

describe("navegador", () => {
  it("normaliza o endereço digitado", () => {
    expect(normalizeUrl("5173")).toBe("http://localhost:5173/");
    expect(normalizeUrl("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(normalizeUrl("exemplo.com")).toBe("https://exemplo.com");
    expect(normalizeUrl("https://x.dev")).toBe("https://x.dev");
    expect(normalizeUrl("qualquer coisa")).toBeNull();
  });
  it("reconhece endereço local", () => {
    expect(isLocal("http://localhost:5173/")).toBe(true);
    expect(isLocal("https://github.com")).toBe(false);
  });
  it("acha servidores locais na saída do terminal", () => {
    const out = "  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n Network: http://0.0.0.0:8080/.";
    expect(findLocalUrls("Now listening on: http://localhost:5000, http://localhost:5000")).toEqual(["http://localhost:5000"]);
    expect(findLocalUrls(out)).toEqual(["http://localhost:5173/", "http://localhost:8080/"]);
  });
});
