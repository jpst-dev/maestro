import { describe, expect, it } from "vitest";
import { tipPosition } from "./tooltip";

const VW = 1000, VH = 700;
const box = (left: number, top: number, width = 40, height = 20) => ({ left, top, width, height });

describe("tipPosition", () => {
  it("abaixo e alinhada à direita do alvo por padrão", () => {
    expect(tipPosition("below-end", box(500, 100), 120, 24, VW, VH)).toEqual({ left: 420, top: 124, side: "below-end" });
  });

  it("não passa da borda direita (sem scroll horizontal)", () => {
    const p = tipPosition("below-start", box(900, 100), 300, 24, VW, VH);
    expect(p.left + 300).toBeLessThanOrEqual(VW - 8);
  });

  it("não passa da borda esquerda", () => {
    expect(tipPosition("below-end", box(10, 100), 300, 24, VW, VH).left).toBe(8);
  });

  it("vai para cima quando não cabe embaixo", () => {
    expect(tipPosition("below-end", box(500, 670), 120, 24, VW, VH)).toMatchObject({ side: "above-end", top: 642 });
  });

  it("troca de lado quando não cabe à esquerda", () => {
    expect(tipPosition("left", box(20, 300), 200, 24, VW, VH).side).toBe("right");
  });

  it("texto maior que a janela fica preso à margem", () => {
    expect(tipPosition("right", box(500, 300), 2000, 24, VW, VH).left).toBe(8);
  });
});
