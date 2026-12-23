import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "../types";
import { grantFor, grantStamp } from "../lib/grant";
import { GrantMenu, GrantPanel, grantRows, stateOf } from "./GrantPanel";

const work = { key: "PI-5877", kind: "pdd" as const };
const base = { projectId: "p", status: "idle" as const, branch: null, cwd: "c", work };
const grant = { coordinator: "m", items: ["code" as const], at: 0 };
const maestro: Session = { ...base, id: "m", title: "Maestro", kind: "maestro", grant };
const ocupada: Session = { ...base, id: "r6", title: "PI-6034", status: "working" };
const parada: Session = { ...base, id: "r7", title: "PI-6037" };
const pausada: Session = { ...base, id: "r8", title: "PI-6038", status: "paused" };
const all = [maestro, ocupada, parada, pausada];
// Todas abriram com a concessão (a pausada nunca abriu).
const applied = all.map((s) => (s.status === "paused" ? s : { ...s, grantApplied: grantStamp(grantFor(s, all)) }));
const revoked = applied.map((s) => (s.id === "m" ? { ...s, grant: null } : s));

describe("painel da concessão", () => {
  it("com a concessão valendo, lista as abas alcançadas", () => {
    expect(grantRows(maestro, applied).map((s) => s.id)).toEqual(["m", "r6", "r7", "r8"]);
    expect(stateOf(applied[1], applied)).toBe("valendo");
    expect(stateOf(pausada, applied)).toBe("vale quando você abrir a aba");
  });

  it("depois de revogar, mostra a aba ocupada como pendente em vez de sumir", () => {
    const m = revoked[0];
    expect(grantRows(m, revoked).map((s) => s.id)).toEqual(["m", "r6", "r7"]);
    expect(stateOf(revoked[1], revoked)).toBe("vale quando o Claude parar (o app reabre sozinho)");
    const html = renderToStaticMarkup(<GrantPanel maestro={m} sessions={revoked} onApply={() => {}} onRetry={() => {}} />);
    expect(html).toContain("Revogação pendente nestas abas");
    const list = html.slice(html.indexOf("grant-tabs"));
    expect(list).toContain("PI-6034");
    expect(list).not.toContain("PI-6038");
  });

  it("aba reaberta sem a concessão sai da lista", () => {
    const done = revoked.map((s) => ({ ...s, grantApplied: "" }));
    expect(grantRows(done[0], done)).toEqual([]);
    expect(renderToStaticMarkup(<GrantPanel maestro={done[0]} sessions={done} onApply={() => {}} onRetry={() => {}} />)).not.toContain("Revogação pendente");
  });

  it("revogar durante a abertura mantém a aba na lista até receber o resultado", () => {
    const opening = { ...revoked[2], grantApplied: "", grantOpening: applied[2].grantApplied };
    const list = [{ ...revoked[0], grantApplied: "" }, opening];
    expect(grantRows(list[0], list).map((s) => s.id)).toEqual(["r7"]);
    expect(stateOf(opening, list)).not.toBe("valendo");
  });

  it("falha ao reabrir oferece aplicar a revogação sem uma nova concessão", () => {
    const list = [{ ...revoked[0], grantApplied: "" }, { ...revoked[2], grantRetry: "stop" as const }];
    const html = renderToStaticMarkup(<GrantPanel maestro={list[0]} sessions={list} onApply={() => {}} onRetry={() => {}} />);
    expect(html).toContain("Aplicar revogação");
    expect(html).not.toContain("Conceder e aplicar");
  });

  it("o botão Permissões avisa quando a concessão não chegou a uma tarefa", () => {
    const menu = (list: Session[]) => renderToStaticMarkup(<GrantMenu maestro={list[0]} sessions={list} onApply={() => {}} onRetry={() => {}} />);
    expect(menu(applied)).not.toContain("Falta aplicar");
    expect(menu(applied.map((s) => (s.id === "r7" ? { ...s, grantRetry: "start" as const } : s)))).toContain("Falta aplicar em 1 tarefa");
  });
});
