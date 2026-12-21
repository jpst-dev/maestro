import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Automations } from "./Automations";
import { DEFAULT_SETTINGS } from "../lib/storage";
import { listAutomations, reportActivity, type Activity } from "../lib/automations";
import { EDITION } from "../lib/edition";

function render(connected: boolean, activity: Activity[] = []) {
  const rules = listAutomations(DEFAULT_SETTINGS, [{ id: "p" }], { me: EDITION.mepro, mepro: connected, reviews: true });
  return renderToStaticMarkup(<Automations rules={rules} reportsAvailable={connected} onReports={() => {}}
    onBack={() => {}} onSave={async () => {}} onOpen={() => {}} activity={activity} />);
}

it("shows the shared scope, without a second inbox or ME controls in personal", () => {
  const html = render(true);
  expect(html).toContain("Todos os projetos");
  expect(html).toContain("Perguntar");
  expect(html).toContain("histórico das sessões");
  expect(html).toContain("desde que o Maestro foi aberto");
  expect(html.includes("relatórios gerados")).toBe(EDITION.mepro);
  expect(html.includes("Relatórios do ME.PRO")).toBe(EDITION.mepro);
  expect(html.includes("Retorno do QA")).toBe(EDITION.mepro);
  expect(html).not.toContain("Precisa de você");
  expect(html).not.toContain("Gerar relatório");
  expect(render(false).includes("Conecte o ME.PRO")).toBe(EDITION.mepro);
});

it("only retains time, type and state for a report", () => {
  expect(reportActivity("sprint", "Parcial")).toEqual({ at: expect.any(Number), title: "Resumo da sprint", state: "Parcial" });
});

it("shows the local date outside today, even across midnight and the new year", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2027, 0, 1, 0, 5));
    const html = render(true, [
      { at: new Date(2027, 0, 1, 0, 2).getTime(), title: "Resumo da sprint", state: "Concluído" },
      { at: new Date(2026, 11, 31, 23, 59).getTime(), title: "Análise privada", state: "Parcial" },
      { at: new Date(2026, 11, 30, 20, 8).getTime(), title: "Falha de CI", state: "Entregue" },
    ]);
    const labels = Array.from(html.matchAll(/<time\b[^>]*>(.*?)<\/time>/g), match =>
      match[1].replace(/<[^>]*>/g, " ").trim().replace(/\s+/g, " "));
    expect(labels).toEqual(["00:02", "23:59 31/12", "20:08 30/12"]);
  } finally {
    vi.useRealTimers();
  }
});
