import { describe, expect, it } from "vitest";
import { footerShells } from "./chat";

describe("footerShells", () => {
  it("lê os shells em paralelo no rodapé", () => {
    expect(footerShells(["❯ pode seguir", "  meweb | feature/PI-6171 | Opus 5.5 | ctx 67%", "  ⏵⏵ auto mode on · MR !41148 · 1 shell · ↓ to manage"])).toBe(1);
    expect(footerShells(["  2 shells · ↓ to manage"])).toBe(2);
    expect(footerShells(["  ⏸ manual mode on · 3 background tasks"])).toBe(3);
  });
  it("sem o aviso, ou o texto fora do rodapé, é 0", () => {
    expect(footerShells(["  ⏵⏵ auto mode on · MR !41148"])).toBe(0);
    expect(footerShells(["Rodei 2 shells em paralelo", "", "❯ ", "  ⏸ manual mode on", "  meweb | ctx 10%", "  ? for shortcuts"])).toBe(0);
  });
});
