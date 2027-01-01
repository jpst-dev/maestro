import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { modesOf } from "./CustomRules";
import { ruleEntries } from "./AutomationList";
import { Automations, decisionKey, type AutomationsProps } from "./Automations";
import { DEFAULT_SETTINGS } from "../lib/storage";
import { listAutomations, reportActivity, type Activity } from "../lib/automations";
import { blankRule, type Rule } from "../lib/rulePolicy";
import type { Project } from "../types";
import { EDITION } from "../lib/edition";

const project = { id: "p", name: "loja-web", path: "/p", color: "#abc", mono: "LW" } as Project;
const on = { paused: false, held: false, used: 0, error: "", busy: false, read: async () => {}, set: async () => {} };

function render(over: Partial<AutomationsProps> = {}, connected = true) {
  const rules = listAutomations(DEFAULT_SETTINGS, [project], { me: EDITION.mepro, mepro: connected, reviews: true });
  return renderToStaticMarkup(<Automations tab="rules" onTab={() => {}} rules={rules} pause={on} reports={connected ? <p>Relatório</p> : undefined}
    onReport={() => {}} onSave={async () => {}} onOpen={() => {}} activity={[]} railOnly={false} {...over} />);
}
function custom(rule: Partial<Rule>, me = EDITION.mepro) {
  const rules = [{ ...blankRule("comment"), id: "r", name: "Plano antes", projectIds: ["p"], ...rule }];
  return {
    projects: [project], settings: DEFAULT_SETTINGS, caps: { me, gitlab: true, mepro: true, reviewProjects: [] },
    controller: { book: { base: "https://g", userId: 7, version: 1, rules }, error: undefined, reload() {}, mutate: async () => {}, saveDefinition: async () => {} },
  };
}

it("agrupa por assunto, com um modo em cada linha", () => {
  const html = render({ custom: custom({ trigger: "base", action: "notify" }) });
  expect(html).toContain("workspace-frame");
  expect(html).toContain("Correções com Claude");
  expect(html).toContain("Projetos e revisões");
  expect(html).toContain("Última vez");
  expect(html).toContain("Onde vale");
  expect(html).toContain("Agenda");
  expect(html).toContain("Falha de CI");
  expect(html).toContain("Conflito de merge");
  expect(html.match(/aria-expanded="true"/g)).toHaveLength(3);
  expect(html.includes("Movimentação de cards")).toBe(EDITION.mepro);
  expect(html.includes("Retorno do QA")).toBe(EDITION.mepro);
  expect(html.includes(">Relatórios<")).toBe(EDITION.mepro);
  expect(render({tab:"reports"}, false).includes("Conecte o ME.PRO")).toBe(EDITION.mepro);
  expect(render({tab:"activity"})).toContain("Pausar tudo");
  expect(render({tab:"activity"})).not.toContain("Nova regra");
});

it("pausado, diz que nada roda e oferece retomar", () => {
  const html = render({ pause: { ...on, paused: true, held: true } });
  expect(html).toContain("Tudo pausado");
  expect(html).toContain("Retomar");
  expect(html).not.toContain("Pausar tudo");
  expect(render()).toContain("Pausar tudo");
});

it("o uso do Claude só aparece quando algo automático pode gastar", () => {
  expect(render()).not.toContain("de 3");
  expect(render({ pause: { ...on, used: 1 } })).toContain("1 de 3");
  expect(render({ pause: { ...on, used: null } })).not.toContain("de 3");
  expect(render({ custom: custom({ trigger: "reviewRequested", action: "privateReview", mode: "auto" }) })).toContain("0 de 3");
});

it("uma regra própria mostra projeto, condição e que vale no lugar da geral", () => {
  const html = render({ custom: custom({ where: { prefix: "fix/" }, mode: "ask" }) });
  expect(html).toContain("Plano antes");
  expect(html).toContain("loja-web");
  expect(html).toContain("branch começa com fix/");
  expect(html).toContain("exceção ativa");
  expect(html.indexOf("Plano antes")).toBeGreaterThan(html.indexOf("Comentários"));
  expect(html.indexOf("Plano antes")).toBeLessThan(html.indexOf("Falha de CI"));
  expect(render({ custom: custom({}) })).not.toContain("exceção ativa");
});

it("só oferece Automática a quem pode rodar sozinha", () => {
  const modes = (rule: Partial<Rule>) => modesOf({...blankRule(), ...rule});
  expect(modes({})).toEqual(["off","ask"]);
  expect(modes({ trigger: "base", action: "notify" })).toEqual(["off","ask","auto"]);
  expect(modes({ trigger: "reviewRequested", action: "privateReview" })).toEqual(["off","auto"]);
});

it("mostra a última vez só quando o histórico sabe", () => {
  const html = render({ activity: [{ at: Date.now() - 38 * 60_000, title: "Comentários", state: "Entregue", source: "comments" }] });
  expect(html).toMatch(/<time[^>]*>\d{2}:\d{2}</);
  expect(html).not.toContain("nunca");
});

it("a atividade explica de onde vem e separa o que espera e o que falhou", () => {
  const html = render({ tab: "activity", activity: [
    { at: 2, title: "Meus cards", state: "Aguardando você", waiting: true, target: { inbox: "routine:x" } },
    { at: 1, title: "Falha de CI", state: "Falha", failed: true },
  ] });
  expect(html).toContain("histórico das sessões");
  expect(html).toContain("desde que o Maestro foi aberto");
  expect(html.includes("relatórios gerados")).toBe(EDITION.mepro);
  expect(html).toMatch(/Aguardando você <span>1/);
  expect(html).toMatch(/Falhas <span>1/);
  expect(html).not.toContain("Gerar relatório");
});

it("only retains time, type and state for a report", () => {
  expect(reportActivity("sprint", "Parcial")).toEqual({ at: expect.any(Number), title: "Resumo da sprint", state: "Parcial" });
});

it("shows the local date outside today, even across midnight and the new year", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2027, 0, 1, 0, 5));
    const activity: Activity[] = [
      { at: new Date(2027, 0, 1, 0, 2).getTime(), title: "Resumo da sprint", state: "Concluído" },
      { at: new Date(2026, 11, 31, 23, 59).getTime(), title: "Análise privada", state: "Parcial" },
      { at: new Date(2026, 11, 30, 20, 8).getTime(), title: "Falha de CI", state: "Entregue" },
    ];
    const html = render({ tab: "activity", activity });
    const labels = Array.from(html.matchAll(/<time\b[^>]*>(.*?)<\/time>/g), match =>
      match[1].replace(/<[^>]*>/g, " ").trim().replace(/\s+/g, " "));
    expect(labels).toEqual(["00:02", "23:59 31/12", "20:08 30/12"]);
  } finally {
    vi.useRealTimers();
  }
});

it("retains an unrelated decision but invalidates a changed target, scope or permission", () => {
  const ctx = custom({ trigger: "ci", mode: "ask" }, true);
  const rules = listAutomations(ctx.settings, ctx.projects, { me: true, reviews: true, mepro: true });
  const entries = ruleEntries(rules, ctx.controller.book.rules, [], ctx.projects, {}, "MR");
  const conflict = entries.find(e => e.key === "conflict")!;
  const other = { ...ctx, settings: { ...ctx.settings, feedbackModes: { ...ctx.settings.feedbackModes, comments: "off" as const }, meproFlow: "off" as const } };
  const key = decisionKey(conflict, ctx, false);
  expect(decisionKey(conflict, other, false)).toBe(key);
  expect(decisionKey(conflict, ctx, true)).not.toBe(key);
  expect(decisionKey({ ...conflict, mode: "auto" }, ctx, false)).not.toBe(key);
  expect(decisionKey(entries[0], ctx, false)).not.toBe(key);
  expect(decisionKey(conflict, { ...ctx, caps: { ...ctx.caps, gitlab: false } }, false)).not.toBe(key);
  expect(decisionKey(conflict, { ...ctx, projects: [{ ...project, path: "/other" }] }, false)).not.toBe(key);
  for (const change of [{ userId: 8 }, { base: "https://other" }, { version: 2 }]) {
    const controller = { ...ctx.controller, book: { ...ctx.controller.book, ...change } };
    expect(decisionKey(conflict, { ...ctx, controller }, false)).not.toBe(key);
  }
  const own = entries.find(e => e.kind === "own")!;
  const saved = decisionKey(own, ctx, false);
  expect(decisionKey(own, other, false)).toBe(saved);
  const changed = { ...ctx.settings, feedbackModes: { ...ctx.settings.feedbackModes, ci: "auto" as const } };
  expect(decisionKey(own, { ...ctx, settings: changed }, false)).not.toBe(saved);
  const flow = custom({ trigger: "taskFlow", mode: "ask" }, true);
  const card = ruleEntries(rules, flow.controller.book.rules, [], flow.projects, {}, "MR").find(e => e.kind === "own")!;
  expect(decisionKey(card, flow, false)).not.toBe(decisionKey(card, other, false));
});
