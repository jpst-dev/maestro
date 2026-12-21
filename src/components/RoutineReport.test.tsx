import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutineReport } from "./RoutineReport";
import snapshot from "../../dev/fixtures/mepro-team.json";
import { buildTeamReport, type FixedReport } from "../lib/teamReport";
const selection = {kind:"team" as const,team:"Time Exemplo",projectCodes:["ALFA","BETA","GAMA"],
  sprint:{kind:"selected" as const,byProject:{ALFA:"Sprint 12",BETA:"Sprint 12",GAMA:"Sprint 12"}}};
const request:FixedReport = {kind:"sprint",selection,groupBy:"stage",staleDays:3,types:{mode:"exclude",values:[]}};
it("daily_without_claude, initial grouping by stage and visible parent blocker", () => {
  const data = buildTeamReport(snapshot, request, snapshot.checkedAt);
  const html = renderToStaticMarkup(<RoutineReport request={request} result={data} onGroup={vi.fn()} onAttention={vi.fn()} />);
  expect(html).toContain("itens de trabalho");
  expect(html).toContain("cards na sprint");
  expect(html).toContain("DEMO-10");
  expect(html).toContain("Retorno do QA");
  expect(html).not.toContain("Claude");
});

it("does not report clean zeroes for hidden hygiene fields", () => {
  const mine: FixedReport = {kind:"myHygiene", projectCodes:["ALFA"], types:request.types};
  const result = buildTeamReport({
    ...snapshot, total:1, rows:[{...snapshot.rows[0], sprint:undefined, team:undefined}],
  }, mine, snapshot.checkedAt);
  const html = renderToStaticMarkup(<RoutineReport request={mine} result={result} onGroup={vi.fn()} onAttention={vi.fn()} />);
  expect(html).not.toContain("0 sem time");
  expect(html).not.toContain("0 em andamento sem sprint");
  expect(html).toContain("Verificação parcial");
});

it("shows unmatched project and sprint before the counts", () => {
  const edited: FixedReport = { kind:"sprint", groupBy:"stage", types:request.types, staleDays:3,
    selection:{...selection, sprint:{kind:"selected", byProject:{...selection.sprint.byProject, BETA:"Sprint 122"}}} };
  const result = buildTeamReport(snapshot, edited, snapshot.checkedAt);
  const html = renderToStaticMarkup(<RoutineReport request={edited} result={result} onGroup={vi.fn()} onAttention={vi.fn()} />);
  expect(html).toMatch(/role="status".*BETA.*Sprint 122.*Confira.*report-summary/);
});

it("shows when only the overall total could be compared to the server", () => {
  const data = { ...snapshot, localProjectCounts: true };
  const result = buildTeamReport(data, request, snapshot.checkedAt);
  const html = renderToStaticMarkup(<RoutineReport request={request} result={result} onGroup={vi.fn()} onAttention={vi.fn()} />);
  expect(html).toContain("por projeto");
  expect(html).toContain("localmente");
});

it("explains confirmed exclusions when the sprint field was omitted", () => {
  const data = {...snapshot, sprintCountsVerified:true, rows:snapshot.rows.map((row,i) => i === 5 ? {...row,sprint:undefined} : row)};
  const result = buildTeamReport(data,request,snapshot.checkedAt);
  const html = renderToStaticMarkup(<RoutineReport request={request} result={result} onGroup={vi.fn()} onAttention={vi.fn()} />);
  expect(html).toContain("1 card sem sprint visível");
  expect(html).toContain("5 cards na sprint");
});
