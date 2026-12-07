import { describe, expect, it } from "vitest";
import { editionOf, ME_GITLAB_URL, ME_MEPRO_URL } from "./edition";

describe("editionOf", () => {
  it("sem edição é o Maestro genérico, sem nada da ME", () => {
    const e = editionOf(undefined);
    expect(e.name).toBe("Maestro");
    expect(e.defaults.meproUrl).toBe("");
    expect(e.defaults.gitlabUrl).toBe("https://gitlab.com");
    expect(e.mewebRecipe).toBe(false);
    expect(editionOf("qualquer")).toBe(e);
  });
  it("me traz o ambiente da empresa", () => {
    const e = editionOf("me");
    expect(e.name).toBe("ME.Maestro");
    expect(e.defaults).toEqual({ meproUrl: ME_MEPRO_URL, gitlabUrl: ME_GITLAB_URL, teamTag: "APIA" });
    expect(e.mepro).toBe(true);
    expect(e.mewebRecipe).toBe(true);
  });
});
