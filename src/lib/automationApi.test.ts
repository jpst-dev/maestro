import { expect, it } from "vitest";
import { chain } from "./automationApi";

it("cada passo usa a versão que o anterior gravou e o que falha não desfaz o que já valeu", async () => {
  const sent: [string, number][] = [];
  const saved: number[] = [];
  const book = { base: "https://g", userId: 7, version: 4, rules: [] };
  const run = async (at: typeof book, op: string) => {
    sent.push([op, at.version]);
    if (op === "bad") throw "recusado";
    return { userId: 7, version: at.version + 1, rules: [] };
  };
  await chain(book, ["pause", "activate"], run, (d) => saved.push(d.version));
  expect(sent).toEqual([["pause", 4], ["activate", 5]]);
  await expect(chain(book, ["pause", "bad", "activate"], run, (d) => saved.push(d.version))).rejects.toBe("recusado");
  expect(saved).toEqual([5, 6, 5]);
});
