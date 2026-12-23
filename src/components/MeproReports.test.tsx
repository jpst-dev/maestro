import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MeproReports } from "./MeproReports";
import { initialScope, suggestedProjects, requestFor, commonSprints, projectOptions, optionNames, selectProjects, confirmedScope, parseScope, freshTeam } from "../lib/reportFilters";
import { readReportSnapshot, reportOptions } from "../lib/reportApi";
import { invoke } from "../lib/diagnostics";
import { EDITION } from "../lib/edition";
vi.mock("../lib/diagnostics", () => ({ invoke: vi.fn() }));

it("no_read_on_open and no_owner_by_default", () => {
  const html = renderToStaticMarkup(<MeproReports from="Tarefas" onResult={vi.fn()} connected onBack={vi.fn()} />);
  expect(html.includes("Gerar relatório")).toBe(EDITION.mepro);
  expect(invoke).not.toHaveBeenCalled();
  expect(html).not.toContain("Teste A");
});
it("explicit_grouping_resets, sprint by project and personal_scope_only", async () => {
  const scope = { ...initialScope(), team:"Time Exemplo", projects:"ALFA, BETA", sprints:{ALFA:"12",BETA:"13"} };
  const request = requestFor("sprint",scope);
  expect(request).toMatchObject({groupBy:"stage",selection:{sprint:{byProject:scope.sprints}}});
  expect(requestFor("attention",scope,"assignee")).toMatchObject({groupBy:"assignee"});
  expect(requestFor("myHygiene",scope)).not.toHaveProperty("selection");
  expect(requestFor("sprint",{...scope,sprints:{}})).toBeNull();
  expect(requestFor("sprint",{...scope,team:'" OR x'})).toBeNull();
  if (!EDITION.mepro) {
    await expect(readReportSnapshot(request!, "test")).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  }
});

const team = { ...initialScope(), team:"Time A", projects:"ALFA, BETA", sprints:{ ALFA:"11", BETA:"12" } };
it("offers only sprints found on every selected project", () => {
  expect(commonSprints(["ALFA","BETA"], {ALFA:["11","12"], BETA:["12","13"]})).toEqual(["12"]);
  expect(commonSprints(["ALFA","BETA"], {ALFA:["11","12"]})).toEqual([]);
  expect(commonSprints([], {})).toEqual([]);
});
it("a new team never inherits the previous project or sprint", () => {
  expect(freshTeam(team,"Time B")).toMatchObject({team:"Time B",projects:"",sprints:{}});
  expect(selectProjects(team, ["BETA","GAMA"])).toMatchObject({projects:"BETA, GAMA",sprints:{BETA:"12"}});
});
it("saves only confirmed filters without a broader sprint, people or stale projects", () => {
  const scope = {...team, all:true, assignee:"secret", sprints:{...team.sprints, OTHER:"hidden"}};
  const value = confirmedScope(scope, false);
  expect(value).not.toContain("secret");
  expect(value).not.toContain("hidden");
  expect(parseScope(value, false)).toEqual({...team, all:false});
  expect(parseScope("{}", false)).toBeNull();
  expect(parseScope("invalid", false)).toBeNull();
  expect(parseScope(JSON.stringify({...team,projects:"ALFA, bad!"}),false)).toBeNull();
  const mine = confirmedScope(team, true);
  expect(mine).not.toContain("Time A");
  expect(parseScope(mine,true)).toMatchObject({team:"",projects:"ALFA, BETA",sprints:{}});
});
it("the personal edition cannot discover ME.PRO options", async () => {
  if (!EDITION.mepro) {
    await expect(reportOptions({kind:"teams"})).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  }
});
it("offers guided controls and a manual alternative without automatic reads", () => {
  const html = renderToStaticMarkup(<MeproReports from="Tarefas" onResult={vi.fn()} connected onBack={vi.fn()} />);
  if (EDITION.mepro) {
    expect(html).toContain("Buscar time");
    expect(html).toContain("Digitar manualmente");
  }
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps team punctuation and the exact sprint label across confirmed selections", () => {
  const name = "[AB] Sprint 1 -  Q1/2030";
  const scope = { ...team, team:"Time Operação, Alfa [legado]", sprints:{ALFA:name,BETA:name}, types:"Histórico" };
  expect(requestFor("sprint",scope)).toMatchObject({ selection:{team:scope.team,sprint:{byProject:scope.sprints}} });
  expect(parseScope(confirmedScope(scope,false),false)).toEqual(scope);
});
it("never turns a missing group or an unsafe name into a selectable filter", () => {
  for (const name of ["(vazio)", " (vazio) ", 'x" OR y', "A\\B", "A\nB"]) {
    expect(requestFor("sprint",{...team,team:name})).toBeNull();
    expect(requestFor("sprint",{...team,sprints:{...team.sprints, ALFA:name}})).toBeNull();
  }
  expect(requestFor("myHygiene",{...team,types:"(vazio)"})).toBeNull();
});

it("orders shared sprints by selected open cards and retains projects without sprint", () => {
  const groups = [
    {project:"ALFA",value:"Sprint 1",total:5}, {project:"ALFA",value:"Sprint 2",total:2},
    {project:"BETA",value:"Sprint 2",total:10}, {project:"BETA",value:"Sprint 1",total:1},
    {project:"GAMA",value:null,total:5}, {project:"BETA",value:"Sprint 3",total:40},
    {project:"OUTRO",value:"Sprint 1",total:80},
  ];
  const lists = projectOptions(groups);
  expect(lists.GAMA).toEqual([]);
  expect(lists.BETA).toEqual(["Sprint 3","Sprint 2","Sprint 1"]);
  expect(commonSprints(["ALFA","BETA"],lists,groups)).toEqual(["Sprint 2","Sprint 1"]);
  expect(commonSprints(["ALFA","GAMA"],lists,groups)).toEqual([]);
  expect(optionNames(groups,["ALFA","GAMA"])).toEqual(["Sprint 1","Sprint 2"]);
});

it("only suggests a single project automatically and keeps the confirmed scope on refresh", () => {
  expect(suggestedProjects([], ["ALFA","BETA"])).toEqual([]);
  expect(suggestedProjects([], ["ALFA"])).toEqual(["ALFA"]);
  expect(suggestedProjects(["BETA","GAMA"], ["ALFA","BETA"])).toEqual(["BETA","GAMA"]);
  expect(suggestedProjects([], [])).toEqual([]);
});
