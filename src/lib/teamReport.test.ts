import { expect, it } from "vitest";
import snapshot from "../../dev/fixtures/mepro-team.json";
import { buildTeamReport, reportKey, type FixedReport, type TeamSnapshot } from "./teamReport";

const projectCodes = ["ALFA", "BETA", "GAMA"];
const byProject = Object.fromEntries(projectCodes.map(p => [p, "Sprint 12"]));
const types = {mode: "exclude" as const, values: []};
const request: FixedReport = { kind: "sprint", groupBy: "stage", staleDays: 3, types,
  selection: {kind: "team", team: "Time Exemplo", projectCodes, sprint:{kind:"selected", byProject}} };
const run = (data: TeamSnapshot = snapshot, req: FixedReport = request, now = snapshot.checkedAt) => buildTeamReport(data, req, now);

it("sprint_local, project_from_macro, parent_in_later_page and parent_only_team", () => {
  const result = run();
  expect([result.total, result.selected, result.work.length]).toEqual([6, 5, 4]);
  expect(result.projects.ALFA).toEqual({total:3, selected:3, work:2});
  expect(result.work.map(i=>i.key)).toContain("DEMO-21");
  expect(result.work.some(i=>i.key==="DEMO-10")).toBe(false);
  expect(result.groups.flatMap(g=>g.items)).toHaveLength(4);
  expect(result.blocked.map(i=>i.key)).toEqual(["DEMO-21","DEMO-10"]);
  expect(result.work[0].blocked).toBe(false);
  expect(result.unknownBlock).toBe(1);
});
it("two_signals_one_card and exact UTC day boundary", () => {
  const result = run(snapshot, {...request, kind:"attention"});
  expect(result.aged).toHaveLength(1);
  expect(result.signals.map(i=>i.key)).toEqual(["DEMO-21","DEMO-10"]);
  expect(run(snapshot,request,snapshot.checkedAt-1).aged).toHaveLength(0);
});
it("missing_not_empty, duplicate keys, multiple teams, version drift and cycles", () => {
  const [first, second] = snapshot.rows;
  const once = {total:1, checkedAt:1, rows:[first, first]};
  expect(run(once).work).toHaveLength(1);
  expect(()=>run({...once,rows:[first,{...first,version:4}]})).toThrow();
  expect(()=>run({...once,total:2})).toThrow();
  expect(()=>run({...once,rows:[{...first,sprint:undefined}]})).toThrow(/sprint/i);
  expect(()=>run({...once,total:2, rows:[{...first,parent:second.key},{...second,parent:first.key}]})).toThrow();
  expect(run({...once,total:0,rows:[]}).work).toHaveLength(0);
});
it("unknown_status, false_string and missing time", () => {
  const result=run({...snapshot,rows:[{...snapshot.rows[0],status:"Special",updatedAt:"bad",blocked:"false"}],total:1});
  expect(result.work[0]).toMatchObject({stage:"Sem classificação", status:"Special",days:null,blocked:false});
  expect(result.unknownDate).toBe(1);
});
it("personal_scope_only, field_omitted and empty fields", () => {
  const [a,b,c]=snapshot.rows;
  const rows=[{...a,team:[],sprint:""},{...b,team:["A","B"],sprint:undefined},{...c,team:undefined,sprint:"",category:"todo"}];
  const result=run({...snapshot,total:3,rows},{kind:"myHygiene",types,projectCodes});
  expect(result.noTeam).toHaveLength(1);
  expect(result.noSprint).toHaveLength(1);
  expect(result.signals).toHaveLength(1);
  expect([result.unknownTeam,result.unknownSprint]).toEqual([1,1]);
});
it("no_owner_by_default and identical team data can serve both reports", () => {
  expect(reportKey(request)).toBe(reportKey({...request,kind:"attention",staleDays:10}));
  expect(reportKey(request)).not.toBe(reportKey({...request,groupBy:"assignee"}));
  const rows=snapshot.rows.map(r=>({...r,assignee:"Private"}));
  expect(JSON.stringify(run({...snapshot,rows}))).not.toContain("Private");
  expect(run({...snapshot,rows},{...request,groupBy:"assignee"}).groups[0].name).toBe("Private");
});

it("flags only projects with cards but no exact sprint match", () => {
  const selection = { ...request.selection, sprint: {kind:"selected" as const, byProject:{...byProject, ALFA:"sprint 12"}} };
  const result = run(snapshot, { ...request, selection });
  expect(result.sprintMisses).toEqual([{project:"ALFA", sprint:"sprint 12"}]);
  expect(result.selected).toBe(2);
  expect(result.work.map(item => item.key)).toEqual(["DEMO-21","DEMO-31"]);
  expect(run({ ...snapshot, rows:[], total:0 }).sprintMisses).toEqual([]);
  expect(run(snapshot, {...request, kind:"attention", selection:{...selection, sprint:{kind:"all"}}}).sprintMisses).toEqual([]);
  expect(run(snapshot, {kind:"myHygiene",projectCodes,types}).sprintMisses).toEqual([]);
});

it("keeps verified sprint matches when the server confirms the omitted bucket", () => {
  const data = {...snapshot, sprintCountsVerified:true, rows:snapshot.rows.map((row,i) => i === 5 ? {...row,sprint:undefined} : row)};
  expect(run(data)).toMatchObject({total:6,selected:5,omittedSprints:1});
  expect(() => run({...data,sprintCountsVerified:false})).toThrow(/sprint/i);
  expect(() => run({...data,rows:data.rows.map(r=>({...r,sprint:123}))})).toThrow(/sprint/i);
});
it("does not collapse whitespace or trim sprint values when matching", () => {
  const label = "[AB] Sprint 1 -  Q1";
  const rows = [label,label.replace("  "," "),label+" "].map((sprint,i)=>({...snapshot.rows[i],sprint}));
  const req = {...request,selection:{...request.selection,sprint:{kind:"selected" as const,byProject:{ALFA:label,BETA:label}}}};
  expect(run({...snapshot,rows,total:3},req).selected).toBe(1);
});

it("groups the observed ME.PRO statuses and preserves distinct handoffs", () => {
  const expected: Record<string,string> = {
    "Preparação para QA":"Preparação para QA", "Preparação para STG":"Preparação para STG",
    "Ready For Testing QA":"QA", "Devolvido Solicitante":"Devolvido ao solicitante",
    "Refinement":"Refinamento", "Selected for Development":"Pendentes", "Backlog de Produtos":"Pendentes",
    "Planejado":"Pendentes", "Desenho":"Desenho", "Desenvolvimento":"Desenvolvimento",
  };
  for (const [status, stage] of Object.entries(expected)) {
    const row = {...snapshot.rows[0],status};
    expect(run({...snapshot,rows:[row],total:1}).groups[0].name, status).toBe(stage);
  }
});

it("keeps test work in QA and distinguishes preparation from a production release", () => {
  const rows = ["Production", "Preparation For Production", "Teste"].map((status,i) => ({
    ...snapshot.rows[0],key:"DEMO-"+i,status,
  }));
  expect(run({...snapshot,rows,total:3}).groups.map(g=>g.name)).toEqual(["QA","Preparação para produção","Produção"]);
});
