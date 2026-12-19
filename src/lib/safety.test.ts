import { describe, expect, it } from "vitest";
import { newRisks, type Safety } from "./safety";

const clean: Safety = { changeCount: 0, changes: [], unpushed: null, orphanCommits: 0, localFiles: [], localFilesComplete: true, errors: [] };
const one: Safety = { ...clean, changeCount: 1, changes: [{ status: " M", path: "a.ts" }] };

describe("newRisks", () => {
  it("nada mudou desde a conferência: pode remover", () => {
    expect(newRisks(one, one)).toEqual([]);
    expect(newRisks(null, clean)).toEqual([]);
  });

  it("alteração nova depois do 'Remover mesmo assim' interrompe", () => {
    const two = { ...one, changeCount: 2, changes: [...one.changes, { status: "??", path: "novo.ts" }] };
    expect(newRisks(one, two)).toEqual(["1 alteração nova: novo.ts"]);
  });

  it("lista truncada: conta a diferença", () => {
    expect(newRisks(one, { ...one, changeCount: 3 })).toEqual(["2 alterações novas sem commit"]);
  });

  it("arquivo local novo, commit solto e falha de leitura também interrompem", () => {
    const now = { ...clean, localFiles: [".env"], orphanCommits: 1, errors: ["git status falhou"], localFilesComplete: false };
    expect(newRisks(clean, now)).toEqual([
      "não deu para conferir de novo: git status falhou",
      "1 arquivo local novo: .env",
      "commits novos fora de qualquer branch",
      "os arquivos locais não puderam ser conferidos por inteiro",
    ]);
  });

  it("sem conferência aceita (arquivar), qualquer risco interrompe", () => {
    expect(newRisks(null, one)).toEqual(["1 alteração nova: a.ts"]);
  });
});
