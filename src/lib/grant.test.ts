import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { canRelaunch, needsTerminalStop, grantDiffers, grantFor, grantSessions, grantStamp, staleGrant, transferGuard, grantStarted } from "./grant";

const work = { key: "PI-5877", kind: "pdd" as const };
const at = new Date(2026, 11, 8).getTime();
const base = { projectId: "p", status: "idle" as const, branch: null, cwd: "c", work };
const painel: Session = { ...base, id: "painel", title: "PI-5877 · Painel", card: { key: "PI-5877", url: "u" } };
const maestro: Session = { ...base, id: "m", title: "PI-5877 · Maestro", kind: "maestro", card: { key: "PI-5877", url: "u" }, grant: { coordinator: "painel", items: ["code", "commit", "cards"], at } };
const filha: Session = { ...base, id: "f", title: "feature/PI-6036", branch: "feature/PI-6036", cwd: "C:/wt/api" };
const fora: Session = { ...base, id: "x", title: "outra", work: { key: "PI-1", kind: "pdd" } };
const all = [painel, maestro, filha, fora];

describe("concessão por PDD", () => {
  it("invalidates the applied grant when the coordinator ID or approval changes", () => {
    const applied = grantStamp(grantFor(filha, all));
    const clone = { ...painel, id: "clone" };
    const replacement = { ...maestro, grant: { ...maestro.grant!, coordinator: clone.id } };
    expect(grantStamp(grantFor(filha, [clone, replacement, filha]))).not.toBe(applied);
    expect(grantStamp(grantFor(filha, [painel, { ...maestro, grant: { ...maestro.grant!, at: at + 1 } }, filha]))).not.toBe(applied);
  });

  it("does not grant access to a bug with a matching key", () => {
    const bug = { ...filha, work: { ...work, kind: "bug" as const } };
    expect(grantFor(bug, [painel, maestro, bug])).toBeNull();
  });

  it("does not trust a namesake coordinator or a moved target", () => {
    const other = { ...painel, id: "other" };
    const list = [...all, other];
    expect(transferGuard(other.id, filha.id, list)(list)).toBe(false);
    expect(transferGuard(painel.id, filha.id, all)([painel, maestro, { ...filha, projectId: "other" }])).toBe(false);
  });
  it("SessionEnd with a live shell still requires stopping the old grant before reopening", () => {
    const ended: Session = { ...filha, status: "exited", grantApplied: grantStamp(grantFor(filha, all)) };
    const revoked = all.map(s => s.id === maestro.id ? { ...maestro, grant: undefined } : s);
    expect(grantDiffers(ended, revoked)).toBe(true);
    expect(canRelaunch(ended)).toBe(true);
    expect(needsTerminalStop(ended, "first")).toBe(true);
    expect(needsTerminalStop(ended, undefined)).toBe(false);
    expect(needsTerminalStop({ ...ended, grantRetry: "start" }, "failed")).toBe(false);
  });

  it("aba do PDD aceita pedidos da coordenadora só no que foi concedido", () => {
    const g = grantFor(filha, all)!;
    expect(g.autoMode.allow).toHaveLength(1);
    const allow = g.autoMode.allow[0];
    expect(allow).toContain('start with "[Mensagem da aba PI-5877 (PI-5877 · Painel), pelo Maestro]"');
    expect(allow).toContain("editing source and test files");
    expect(allow).toContain("never git push");
    expect(allow).not.toContain("issue tracker"); // "cards" é só da coordenadora
    expect(allow).toContain("08/12/2026");
    expect(g.autoMode.environment[0]).toContain("branch feature/PI-6036");
    expect(g.autoMode.hard_deny.join(" ")).toContain("configuration file");
    expect(g.systemPrompt).toContain("espere o usuário pedir nesta aba");
  });

  it("coordenadora pode pedir às abas e editar os cards, sem afirmar autorização", () => {
    const g = grantFor(painel, all)!;
    expect(g.autoMode.allow.join(" ")).toContain("send_to_session tool to ask the other sessions of PDD PI-5877");
    expect(g.autoMode.allow.join(" ")).toContain("issue tracker");
    expect(g.systemPrompt).toContain("Não escreva que o usuário autorizou");
  });

  it("nada para quem está fora, para o maestro que não coordena e sem concessão", () => {
    expect(grantFor(fora, all)).toBeNull();
    expect(grantFor(maestro, all)).toBeNull();
    expect(grantFor(filha, [painel, { ...maestro, grant: null }, filha])).toBeNull();
    // Coordenadora fechada: a concessão não vale mais.
    expect(grantFor(filha, [maestro, filha])).toBeNull();
  });

  it("sem itens das abas, a aba só recebe os limites", () => {
    const só = [painel, { ...maestro, grant: { coordinator: "painel", items: ["cards" as const], at } }, filha];
    const g = grantFor(filha, só)!;
    expect(g.autoMode.allow).toEqual([]);
    expect(g.autoMode.hard_deny).toHaveLength(2);
  });

  it("o maestro pode ser a coordenadora", () => {
    const m = { ...maestro, grant: { coordinator: "m", items: ["code" as const], at } };
    expect(grantFor(m, [m, filha])!.systemPrompt).toContain("você coordena o PDD");
    expect(grantFor(filha, [m, filha])!.autoMode.allow[0]).toContain("[Mensagem da aba PI-5877 (PI-5877 · Maestro), pelo Maestro]");
  });

  it("abas alcançadas, carimbo e quando reiniciar", () => {
    expect(grantSessions(maestro, all, "painel").map((s) => s.id)).toEqual(["painel", "f"]);
    expect(grantStamp(null)).toBe("");
    expect(grantStamp(grantFor(filha, all))).not.toBe(grantStamp(grantFor(painel, all)));
    expect(canRelaunch(filha)).toBe(true);
    expect(canRelaunch({ ...filha, status: "working" })).toBe(false);
    expect(canRelaunch({ ...filha, status: "paused" })).toBe(false);
  });
});

describe("concessão aplicada em cada abertura", () => {
  const stamp = grantStamp(grantFor(filha, all));
  const revoked = [painel, { ...maestro, grant: null }, fora];

  it("a resposta da abertura antiga não confirma a concessão do novo terminal", () => {
    const current = { ...filha, restarts: 2, grantApplied: stamp, grantOpening: "" };
    expect(grantStarted(current, 1, stamp)).toBe(current);
    const done = grantStarted(current, 2, "");
    expect(done.grantApplied).toBe("");
    expect(done.grantOpening).toBeUndefined();
    expect(staleGrant(done, revoked)).toBe(false);
  });

  it("não reabre enquanto há abertura ou envio de feedback pendente", () => {
    expect(canRelaunch({ ...filha, grantOpening: "" })).toBe(false);
    expect(canRelaunch({ ...filha, pendingFeedback: "ci:1" })).toBe(false);
  });

  it("o Enter depende da mesma origem, destino e autorização", () => {
    const sender = { ...painel, grantApplied: grantStamp(grantFor(painel, all)) };
    const target = { ...filha, grantApplied: stamp };
    const valid = transferGuard(sender.id, target.id, [sender, target, maestro]);
    expect(valid([sender, target, maestro, fora])).toBe(true);
    expect(valid([sender, { ...target, grantApplied: "" }, maestro])).toBe(false);
    expect(valid([{ ...sender, grantApplied: undefined }, target, maestro])).toBe(false);
    expect(valid([sender, target, { ...maestro, grant: null }])).toBe(false);
    expect(valid([{ ...sender, restarts: 1 }, target, maestro])).toBe(false);
    expect(valid([sender, { ...target, restarts: 1 }, maestro])).toBe(false);
    expect(valid([sender, { ...target, status: "input" }, maestro])).toBe(false);
    expect(valid([sender, maestro])).toBe(false);
    expect(valid([target, maestro])).toBe(false);
  });

  it("diverge só para aba que abriu com outra concessão", () => {
    expect(grantDiffers({ ...filha, grantApplied: stamp }, all)).toBe(false);
    // Revogada depois de abrir: ainda segue a antiga, e aceitaria pedido colado.
    const aberta = { ...filha, grantApplied: stamp };
    expect(grantDiffers(aberta, [...revoked, aberta])).toBe(true);
    expect(staleGrant(aberta, [...revoked, aberta])).toBe(true);
    // Abriu sem concessão e depois ganhou uma: falta aplicar, mas não é antiga.
    const semNada = { ...filha, grantApplied: "" };
    expect(grantDiffers(semNada, all)).toBe(true);
    expect(staleGrant(semNada, all)).toBe(false);
    // Ainda não abriu (pausada ou abrindo): recebe a atual quando abrir.
    expect(grantDiffers({ ...filha, grantApplied: undefined }, revoked)).toBe(false);
  });
});
