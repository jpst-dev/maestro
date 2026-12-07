import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { commitPrefix, formatTempo, markCommitted, roundedMinutes, trackWork, workedMs } from "./worktime";

const s = (over: Partial<Session> = {}): Session => ({ id: "a", projectId: "p", title: "t", status: "idle", branch: null, cwd: "c", ...over });
const MIN = 60_000;

describe("tempo trabalhado", () => {
  it("soma só os trechos em Trabalhando", () => {
    let x = s();
    x = trackWork(x, { ...x, status: "working" }, 0);
    x = trackWork(x, { ...x, status: "working" }, 10 * MIN); // segue trabalhando: não reinicia
    x = trackWork(x, { ...x, status: "finished" }, 50 * MIN);
    x = trackWork(x, { ...x, status: "idle" }, 90 * MIN); // parado não conta
    x = trackWork(x, { ...x, status: "working" }, 100 * MIN);
    expect(workedMs(x, 120 * MIN)).toBe(70 * MIN);
    x = trackWork(x, { ...x, status: "exited" }, 130 * MIN);
    expect(x.workedMs).toBe(80 * MIN);
    expect(x.workingSince).toBeUndefined();
  });

  it("arredonda para cima em 15 min e formata como o time", () => {
    expect(roundedMinutes(0)).toBe(15);
    expect(roundedMinutes(61 * MIN)).toBe(75);
    expect(formatTempo(120)).toBe("02h00");
    expect(formatTempo(45)).toBe("00h45");
    expect(commitPrefix("APIA", "PI-6034", 120)).toBe("[APIA] ME.PRO PI-6034 - Tempo 02h00 - ");
    expect(commitPrefix("[APIA]", "PI-1", 15)).toBe("[APIA] ME.PRO PI-1 - Tempo 00h15 - ");
    expect(commitPrefix("", "PI-1", 15)).toBe("ME.PRO PI-1 - Tempo 00h15 - ");
  });

  it("depois do commit zera, mantendo o trecho em andamento", () => {
    const x = markCommitted(s({ status: "working", workedMs: 5 * MIN, workingSince: 1 }), 10 * MIN);
    expect(x).toMatchObject({ workedMs: 0, workingSince: 10 * MIN });
    expect(markCommitted(s({ workedMs: 5 }), 3).workingSince).toBeUndefined();
  });
});
