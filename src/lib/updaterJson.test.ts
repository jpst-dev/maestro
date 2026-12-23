import { describe, expect, it } from "vitest";
// @ts-expect-error script em JS puro, usado pelo CI de release
import { EDITIONS, compareVersions, manifest, nextBeta } from "../../scripts/updater-json.mjs";

const assets = [
  "Maestro_0.2.0_x64-setup.exe",
  "Maestro_0.2.0_x64_en-US.msi",
  "Maestro_aarch64.app.tar.gz",
  "Maestro_x64.app.tar.gz",
  "Maestro_0.2.0_amd64.AppImage",
  "ME.Maestro_0.2.0_x64-setup.exe",
  "ME.Maestro_aarch64.app.tar.gz",
].map((name) => ({ name }));
const sigs = Object.fromEntries(assets.filter((a) => !a.name.endsWith(".msi")).map((a) => [a.name, `sig-${a.name}\n`]));
const o = { repo: "dono/repo", tag: "v0.2.0", version: "0.2.0", date: "2026-12-08T00:00:00Z" };

describe("latest.json do atualizador", () => {
  it("separa as edições pelo prefixo e usa o instalador NSIS no Windows", () => {
    const m = manifest(assets, sigs, { ...o, prefix: EDITIONS[0].prefix });
    expect(Object.keys(m.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"]);
    expect(m.platforms["windows-x86_64"]).toEqual({
      signature: "sig-Maestro_0.2.0_x64-setup.exe",
      url: "https://github.com/dono/repo/releases/download/v0.2.0/Maestro_0.2.0_x64-setup.exe",
    });
    const me = manifest(assets, sigs, { ...o, prefix: EDITIONS[1].prefix });
    expect(Object.keys(me.platforms).sort()).toEqual(["darwin-aarch64", "windows-x86_64"]);
    expect(me.platforms["windows-x86_64"].url).toContain("ME.Maestro_0.2.0_x64-setup.exe");
  });
  it("arquivo sem assinatura fica de fora", () => {
    const m = manifest(assets, {}, { ...o, prefix: "Maestro" });
    expect(m.platforms).toEqual({});
    expect(m.version).toBe("0.2.0");
  });
});

describe("canal Beta", () => {
  it("compara versões: a estável passa à frente das betas dela", () => {
    expect(compareVersions("0.5.0", "0.5.0-beta.3")).toBeGreaterThan(0);
    expect(compareVersions("0.5.0-beta.10", "0.5.0-beta.9")).toBeGreaterThan(0);
    expect(compareVersions("0.4.2", "0.5.0-beta.1")).toBeLessThan(0);
    expect(compareVersions("v0.5.0", "0.5.0")).toBe(0);
  });

  it("próxima beta: sobe o patch se a versão já saiu e soma 1 ao último beta", () => {
    expect(nextBeta("0.4.1", ["v0.4.1", "v0.4.0"])).toBe("0.4.2-beta.1");
    expect(nextBeta("0.5.0", ["v0.4.1", "v0.5.0-beta.1", "v0.5.0-beta.2"])).toBe("0.5.0-beta.3");
    expect(nextBeta("0.5.0", ["v0.5.0-beta.10", "v0.5.0-beta.9"])).toBe("0.5.0-beta.11");
  });

  it("cada edição tem o seu json do canal Beta", () => {
    expect(EDITIONS.map((e: { beta: string }) => e.beta)).toEqual(["latest-beta.json", "latest-me-beta.json"]);
  });
});
