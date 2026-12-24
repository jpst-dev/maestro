import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Automations, type AutomationsProps } from "./Automations";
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
  const html = render();
  expect(html).toContain("Todos os projetos");
  expect(html).toContain("O CI falha");
  expect(html).toContain("Aparece um conflito");
  expect(html).not.toContain("Mesmo modo de");
  expect(html).toContain('aria-pressed="true">Perguntar');
  expect(html.includes("Nos meus cards")).toBe(EDITION.mepro);
  expect(html.includes("O QA devolve")).toBe(EDITION.mepro);
  expect(html.includes(">Relatórios<")).toBe(EDITION.mepro);
  expect(render({}, false).includes("Conecte o ME.PRO")).toBe(EDITION.mepro);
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
  expect(html).toContain("LW");
  expect(html).toContain("só se branch começa com fix/");
  expect(html).toContain("vale no lugar da regra geral");
  expect(render({ custom: custom({}) })).not.toContain("vale no lugar");
});

it("só oferece Automática a quem pode rodar sozinha", () => {
  const modes = (rule: Partial<Rule>) => {
    const html = render({ rules: [], custom: custom(rule) });
    return ["Desligada", "Perguntar", "Automática"].filter((m) => html.includes(`>${m}<`));
  };
  expect(modes({})).toEqual(["Desligada", "Perguntar"]);
  expect(modes({ trigger: "base", action: "notify" })).toEqual(["Desligada", "Perguntar", "Automática"]);
  expect(modes({ trigger: "reviewRequested", action: "privateReview" })).toEqual(["Desligada", "Automática"]);
});

it("mostra a última vez só quando o histórico sabe", () => {
  const html = render({ activity: [{ at: Date.now() - 38 * 60_000, title: "Falha de CI", state: "Entregue", source: "ci" }] });
  expect(html.match(/>há 38 min</g)).toHaveLength(1);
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
