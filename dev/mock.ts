import { agoIso, looseMr, mrPage } from "./mrPages";
import { FREIGHT, STORE_TEST } from "./changes";
import type { Draft, Outcome } from "../src/lib/reviewPublication";
import type { Scheduled } from "../src/lib/routineSchedule";
// Prévia da interface no navegador, sem o Tauri: simula o backend com dados
// de exemplo. Uso: `npm run dev` e abrir http://localhost:1420/dev/preview.html
// Demonstração completa da edição ME: `npm run dev:me` e abrir
// http://localhost:1420/dev/preview.html?demo
import examples from "./fixtures/incoming-reviews.json";
import demoClaude from "./fixtures/claude-code.json";
import { readProfiles } from "../src/lib/agentProfiles";
import type { ReviewRun, ReviewSnapshot } from "../src/lib/reviewSession";
import { categoryOf } from "../src/lib/cardBoard";
import { EDITION } from "../src/lib/edition";
import { maestroPrompt } from "../src/lib/maestro";
import { newsMessage } from "../src/lib/maestroNews";
import demoTeam from "./fixtures/mepro-team.json";
import type { OptionGroup, OptionQuery } from "../src/lib/reportApi";
import { routineFacts } from "../src/lib/routines";
import { buildTeamReport, type FixedReport } from "../src/lib/teamReport";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { opinionMock } from "./opinion";
import { emit as emitEvent } from "@tauri-apps/api/event";

// O seletor e o relatório usam os mesmos cards, inclusive ao mudar de sprint.
const example = demoTeam.rows.map(row => row.project === "GAMA" ? { ...row, type:"História" } : row);
const paymentsCard = { ...example.find(row => row.project === "GAMA")!, key:"DEMO-32", sprint:"Ciclo 3", title:"Revisar prazo do estorno" };
const logistics = example.filter(row => row.project === "BETA");
const reportTeams = new Map([
  ["Time Exemplo", example],
  ["Time de Pagamentos", [...example.filter(row => row.project !== "BETA")
    .map(row => row.project === "GAMA" ? { ...row, sprint:"Ciclo 4" } : row), paymentsCard]],
  ["Time de Logística", logistics],
  ["Time Operação, Alfa [legado]", logistics.map(row => ({ ...row, sprint:row.sprint === "Sprint 12" ? "[AB] Sprint 1 -  Q1/2030" : "" }))],
]);
const myReportCards = [...example.slice(0,3),paymentsCard];
function myTeamFor(key: string) {
  if (key === paymentsCard.key) return ["Time de Pagamentos"];
  if (key === "DEMO-12") return ["Time Exemplo"];
  return key === "DEMO-11" ? [] : undefined;
}
function reportGroups(q: OptionQuery): OptionGroup[] {
  if (q.kind === "teams" || q.kind === "myTeams") {
    return [...reportTeams].flatMap(([value, rows]) => {
      const total = q.kind === "teams" ? rows.length : myReportCards.filter(row => myTeamFor(row.key)?.includes(value)).length;
      return total ? [{project:null,value,total}] : [];
    });
  }
  const rows = "team" in q ? reportTeams.get(q.team) ?? [] : myReportCards;
  const groups: OptionGroup[] = [];
  for (const { project, sprint, type } of rows) {
    const value = q.kind === "myProjects" ? null : q.kind === "sprints" ? sprint || null : type;
    const prior = groups.find(g => g.project === project && g.value === value);
    if (prior) prior.total++;
    else groups.push({project,value,total:1});
  }
  return groups;
}

const completed = new Set<string>();
const demoRuns: ReviewRun[] = [];
const investigations=new Map<string,string>();
const investigationTickets=new Map<string,string>();
const demoPreviews=new Map<string,{runId:string;drafts:Draft[]}>();
const demoReceipts=new Map<string,Outcome[]>();
let demoRules: { version:number; userId:number; rules:import("../src/lib/rulePolicy").Rule[] } = {version:0,userId:7,rules:[]};
const grants = new Map<string,string>();
const permission = (id:string,revision:string,key:string) => grants.get(id.split("/")[0]) ?? grants.get(JSON.stringify([id,revision,key]));
const cancelledRuns = new Set<string>();
const projects = [
  { id: "p1", name: "meweb", path: "C:/repos/meweb", mono: "ME", color: "#8fa8ff" },
  { id: "p2", name: "service-sheet-api", path: "C:/repos/service-sheet-api", mono: "SS", color: "#f29b6b" },
  { id: "p3", name: "claude-workspace", path: "C:/repos/claude-workspace", mono: "CW", color: "#5fd3a0" },
];
// ?primeiro-uso: app recém-instalado (sem projetos), abre a configuração inicial.
// ?ambiente=sem-claude | sem-login: como a etapa Ambiente aparece nesses casos.
/** SHA de exemplo do PR (o histórico só aceita SHA de verdade). */
const MOCK_SHA = "abc123".padEnd(40, "0");
const params = new URLSearchParams(location.search);
const draftQueue=params.get("draft-queue");
const demoEnvironment=(id:string)=>"Maestro/review-worktrees/"+id+"/view";
const demoKey=(key:string)=>(key.startsWith("p1/")?"a":"b").repeat(64);
const investigationMode=params.get("investigate");
let cleanupInterrupted=false;
if(["residue","blocked","read-lock","removed"].includes(investigationMode ?? "")){
  const id=demoKey("p1/4821");
  investigations.set(id,investigationMode==="residue"?demoEnvironment(id).replace("/view",".creating"):demoEnvironment(id));
}
if(investigationMode==="offline"){
  for(const key of ["p1/4821","p2/4821"]){
    const id=demoKey(key);
    investigations.set(id,demoEnvironment(id));
  }
}
if (params.has("review-auto")) {
  const active=params.has("publish-stale");
  demoRules={userId:7,version:1,rules:[{id:"demo",version:1,mode:active?"auto":"off",name:"Revisão privada do meweb",
    trigger:"reviewRequested",action:"privateReview",projectIds:["p1"],remoteIds:active?[101]:[],where:{},profileId:"review",
    instructions:"Priorize riscos de regressão e indique testes para os casos de borda.",comparePrevious:false,localTime:""}]};
}
if(draftQueue && draftQueue!=="manual"){
  const ask=draftQueue==="ask";
  demoRules={userId:7,version:1,rules:[{id:"drafts",version:1,name:"Revisão",mode:ask?"ask":"auto",
    trigger:draftQueue==="revision"?"newRevision":"reviewRequested",action:ask?"notify":"privateReview",
    projectIds:params.has("single-rule")?["p1"]:["p1","p2"],remoteIds:params.has("single-rule")?[101]:params.has("copies")?[101,101]:[101,102],where:{},profileId:ask?"":"review",instructions:"",comparePrevious:false,localTime:""}]};
  if(params.has("two-rules"))demoRules.rules.push({...demoRules.rules[0],id:"other",projectIds:["p2"],remoteIds:[102]});
}
if (params.has("baseNotice")) {
  demoRules={userId:7,version:1,rules:[{id:"base",version:1,mode:params.has("ask")?"ask":"auto",name:"Base da minha branch",
    trigger:"base",action:"notify",projectIds:["p1"],remoteIds:[101],where:{target:"develop"},profileId:"",
    instructions:"",comparePrevious:false,localTime:""}]};
}
// ?regras: uma regra de cada tipo, para ver a página de Automações cheia.
if (params.has("regras")) {
  const me = EDITION.mepro && !params.has("vitrine");
  const rule = (id: string, name: string, trigger: string, rest: object) => ({ id, version:1, name, trigger, action:"notify", mode:"off", projectIds:["p1","p2"], remoteIds:[101,102], where:{}, profileId:"", instructions:"", comparePrevious:false, localTime:"", ...rest });
  demoRules={userId:7,version:1,rules:[
    rule("base","Manter as branches em dia","base",{mode:"auto",where:{target:"develop"}}),
    rule("plano","Plano antes de mexer","comment",{mode:"ask",action:"sessionRequest",projectIds:["p2"],remoteIds:[102],where:me?{pdd:"PI-5877"}:{prefix:"fix/"},instructions:"Apresente um plano curto antes de alterar o código."}),
    rule("limpar","Limpar depois do merge","merged",{action:"suggestArchive",remoteIds:[]}),
    rule("revisoes","Adiantar as revisões da API","reviewRequested",{mode:"auto",action:"privateReview",profileId:"review",projectIds:["p2"],remoteIds:[102]}),
    rule("daily","Preparar a daily","weekday",{mode:"ask",localTime:"08:45",zone:Intl.DateTimeFormat().resolvedOptions().timeZone,projectIds:["p1"],remoteIds:[101]}),
  ] as typeof demoRules.rules};
  if (params.has("sections") || params.has("lista")) {
    demoRules.rules = demoRules.rules.filter(rule => rule.id !== "limpar").map(rule =>
      rule.id === "revisoes" ? { ...rule, mode: "off", remoteIds: [] }
      : rule.id === "plano" && params.has("lista") ? { ...rule, name: "Revisar falha antes de corrigir", trigger: "ci", instructions: "Explique a causa da falha e proponha um plano antes de alterar o código." }
      : rule.id === "plano" ? { ...rule, instructions: "Antes de alterar o código, proponha um plano para atender ao comentário." } : rule);
  }
}
const firstRun = params.has("primeiro-uso");
// ?demo: tudo preenchido com dados fictícios para apresentar o app (abas retomadas,
// PDD e bug com várias abas, MRs com comentários, builds, limites de uso, Quadro e Arquivadas).
// As abas acordam em estados diferentes: trabalhando, pedindo aprovação, terminada, com erro.
const demo = params.has("demo") && !firstRun;
const has = (flag: string) => params.has(flag) || (demo && ["retomar", "comentarios", "builds"].includes(flag));
const store: Record<string, unknown> = firstRun ? { settings: {} } : { projects, settings: { onboarded: true, ...(draftQueue && !params.has("no-review-projects")?{reviewProjects:["p1","p2"]}:params.has("review-auto") || params.has("regras")?{reviewProjects:["p1","p2"].slice(0,params.has("regras")?2:1)}:{}) } };
// Modelos do primeiro pedido "editados" (Configurações › Prompts): o "arquivo" de cada origem e a versão dele.
const templates: Record<string, string> = {};
const templateVersions: Record<string, number> = {};
const templateVersion = (origin: string) => (origin in templates ? `v${templateVersions[origin] ?? 0}` : "absent");
const setTemplate = (origin: string, text: string | null) => {
  templateVersions[origin] = (templateVersions[origin] ?? 0) + 1;
  if (text === null) delete templates[origin];
  else templates[origin] = text;
};
const templateText = (origin: string) => (templates[origin]?.trim() ? templates[origin] : null);
const TEMPLATE_ORIGINS = ["card", "jira", "issue", "link", "maestro"];
// ?builds na URL: TeamCity e Jenkins conectados e o meweb acompanhando builds.
if (has("builds")) {
  (projects[0] as any).builds = { teamcity: ["MeWeb_Build"], jenkins: [] };
  (projects[1] as any).builds = { teamcity: [], jenkins: ["grpc/core-deploy"] };
  store.settings = { teamcityUrl: "https://teamcity.miisy.me", jenkinsUrl: "https://jenkins.miisy.me" };
}
if (params.has("qa-auto") && EDITION.mepro) store.settings = { feedbackMode:"auto", meproFlow:"auto", onboarded:true };
// ?retomar na URL: o app reabre com abas da última vez (pausadas).
if (has("retomar")) {
  const u = (modelId: string, model: string, effort: string) => ({ model, modelId, effort, contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 });
  store.sessions = [
    { id: "r0", projectId: "p1", title: "PI-6024 · Preferências do comprador", branch: "develop", cwd: "C:/repos/meweb", card: { key: "PI-6024", url: "https://me.pro.mercadoe.rocks/PI-6024" }, claudeSession: "c-0" },
    { id: "r1", projectId: "p1", parent: "PI-6024", card: { key: "PF-1234", url: "https://me.pro.mercadoe.rocks/PF-1234" }, title: "PF-1234 Corrigir cálculo de frete", branch: "feature/PF-1234-frete", cwd: "C:/wt/PF-1234/meweb", worktreePath: "C:/wt/PF-1234/meweb", summary: "Ajusta o arredondamento do frete", claudeSession: "c-1", usage: u("claude-opus-5-5", "Opus 5.5", "high") },
    { id: "r2", projectId: "p2", parent: "PI-6024", title: "Paginação da API", branch: "feature/paginacao", cwd: "C:/repos/service-sheet-api", summary: "Adiciona cursor na listagem", claudeSession: "c-2", interrupted: true, permissionMode: "plan", usage: u("claude-sonnet-5-5", "Sonnet 5.5", "medium") },
    { id: "r4", projectId: "p2", title: "feature/PI-6050", branch: "feature/PI-6050", cwd: "C:/wt/PI-6050/service-sheet-api", worktreePath: "C:/wt/PI-6050/service-sheet-api", summary: "pode commitar", claudeSession: "c-4" },
    { id: "r5", todos: { done: 3, total: 5 }, projectId: "p1", parent: "PI-6024", title: "Revisar a regra de aprovação de pedidos acima do limite do comprador quando há rateio entre centros de custo", branch: "feature/PI-6024-uma-branch-com-nome-muito-longo-para-testar-o-corte", cwd: "C:/wt/longa/meweb", worktreePath: "C:/wt/longa/meweb", summary: "Leu ApprovalService.cs, PurchaseOrderRules.cs e mais 14 arquivos; propõe separar a validação de rateio da de limite e criar testes para os três centros de custo", claudeSession: "c-5" },
    { id: "r3", projectId: "p3", title: "Retomar conversas", branch: "main", cwd: "C:/repos/claude-workspace", claudeSession: "c-3" },
    // Chat maestro: um PDD com a aba maestro e outra história, e um Bug com duas abas (as de cima ganham o work pelo ME.PRO).
    { id: "m1", projectId: "maestro", kind: "maestro", work: { key: "PI-5877", kind: "pdd" }, title: "PI-5877 · Maestro", branch: null, cwd: "C:/Users/joao/AppData/Local/ME.Maestro/pdd/PI-5877", card: { key: "PI-5877", url: "https://me.pro.mercadoe.rocks/pi-5877" }, claudeSession: "c-m1" },
    { id: "r6", projectId: "p1", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card: { key: "PI-6034", url: "https://me.pro.mercadoe.rocks/pi-6034" }, title: "PI-6034 · [meweb] [Backend] FRS por nível", branch: "feature/PI-6034", cwd: "C:/wt/PI-6034/meweb", worktreePath: "C:/wt/PI-6034/meweb", claudeSession: "c-6" },
    // Formato do create_task antigo: a mãe é o próprio PDD e o card só está na branch.
    { id: "r7", projectId: "p1", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-5877", card: null, title: "feature/PI-6037", branch: "feature/PI-6037", cwd: "C:/wt/PI-6037/meweb", worktreePath: "C:/wt/PI-6037/meweb", claudeSession: "c-7" },
    { id: "b1", projectId: "p1", work: { key: "PF-94400", kind: "bug" }, parent: "PF-94400", card: { key: "PF-94532", url: "https://me.pro.mercadoe.rocks/pf-94532" }, title: "PF-94532 · [meweb] Flag Emissor", branch: "feature/PF-94532", cwd: "C:/wt/PF-94532/meweb", worktreePath: "C:/wt/PF-94532/meweb", claudeSession: "c-b1" },
    { id: "b2", projectId: "p2", work: { key: "PF-94400", kind: "bug" }, parent: "PF-94400", card: { key: "PF-94533", url: "https://me.pro.mercadoe.rocks/pf-94533" }, title: "PF-94533 · [service-sheet-api] Flag Emissor", branch: "feature/PF-94533", cwd: "C:/wt/PF-94533/service-sheet-api", worktreePath: "C:/wt/PF-94533/service-sheet-api", claudeSession: "c-b2" },
  ];
}
if (params.has("close-test")) {
  store.settings = { ...(store.settings as object), onboarded: true, resumeMode: "all" };
}
// ?retomar&comentarios: MRs do GitLab com fios de revisão abertos (retorno dos comentários do MR).
if (has("comentarios")) {
  const T = (id: string, author: string, path: string | null, line: number | null, body: string, lastNote: number, replies = 0) =>
    ({ id, author, path, line, body, replies, lastNote, lastNoteVersion: `preview-${lastNote}`, lastAuthor:author, lastBody:body,
      ...(id === "d1" && params.has("edited-reply") ? {replies:2, lastNote:19, lastNoteVersion:"v19-edited",
        lastAuthor:"Ana Luz", lastBody:params.has("missing-body") ? null : "Ajuste a regra.\n".repeat(6)+"Ainda não resolva."} : {}),
      webUrl: `https://gitlab.com/g/r/-/merge_requests/1#note_${lastNote}` });
  const mr = (number: number, title: string, more: Record<string, unknown>) => ({
    provider: "gitlab", number, title, state: "open", draft: false, webUrl: `https://gitlab.com/g/r/-/merge_requests/${number}`, targetBranch: "master",
    conflict: false, blocker: "discussions", review: "pending", approvedBy: [], comments: 3, ci: "none", ...more,
  });
  const reviews: Record<string, unknown> = {
    "feature/PI-6034": mr(418, "ME.PRO PI-6034 - FRS por nível", { reviewers: ["Marina Lopes", "Paula Reis"], updatedAt: agoIso(2), threads: [
      T("d1", "Marina Lopes", "src/Frs/FrsService.cs", 142, "O nível pode vir nulo quando a filial herda a regra. Trate antes do ToList(), senão estoura na tela de aprovação.", 7),
      T("d2", "Rafael Costa", null, null, "Falta um teste para o nível 3 obrigatório.", 9),
    ] }),
    "feature/PF-1234-frete": mr(421, "ME.PRO PF-1234 - Arredondamento do frete", { reviewers: ["Marina Lopes"], updatedAt: agoIso(5), comments: 2, threads: [
      T("d3", "Marina Lopes", "src/Frete/FreteCalculator.cs", 88, "Use Math.Round com MidpointRounding.AwayFromZero, igual ao resto do módulo.", 14, 1),
    ] }),
    "feature/PI-6037": mr(422, "ME.PRO PI-6037 - Tela de níveis", { reviewers: ["Marina Lopes"], updatedAt: agoIso(6), blocker: null, comments: 0, threads: [] }),
  };
  (window as any).__review = (branch: string) => reviews[branch] ?? null;
}
if (params.has("baseNotice")) {
  const previous = (window as any).__review;
  (window as any).__review = (branch:string) => params.has("two-tasks") && branch === "feature/PI-6034"
    ? {...(window as any).__review("feature/PI-6037"),number:423} : branch === "feature/PI-6037" ? params.has("no-base") ? null : {
    provider:"gitlab", number:422, title:"Tela de níveis", state:params.has("merged-base")?"merged":"open", draft:false,
    webUrl:"https://gitlab.com/g/r/-/merge_requests/422", targetBranch:"develop",
    conflict:!params.has("behind-only"), conflictChecked:true, blocker:null, review:"pending", approvedBy:[], comments:0, ci:"none", threads:[],
  } : previous?.(branch);
}
// ?demo: completa o que ?retomar, ?comentarios e ?builds já trazem.
if (demo) {
  store.settings = { ...(store.settings as object), onboarded: true, resumeMode: "all", teamcityUrl: "https://teamcity.exemplo.dev", jenkinsUrl: "https://jenkins.exemplo.dev" };
  const sessions = store.sessions as any[];
  const usage = (model: string, modelId: string, effort: string) => ({ model, modelId, effort, contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 });
  for (const s of sessions) s.usage ??= usage("Opus 5.5", "claude-opus-5-5", "medium");
  sessions.find((s) => s.id === "m1")!.view = "chat";
  // Abre direto na conversa que pede aprovação.
  const first = sessions.findIndex((s) => s.id === "r1");
  sessions.unshift({ ...sessions.splice(first, 1)[0], view: "chat" });
  // Mais MRs: bug com MR aprovado, outro com pipeline falhando, um em rascunho e um já mergeado.
  const base = (window as any).__review as (branch: string) => unknown;
  const mr = (number: number, title: string, more: Record<string, unknown>) => ({
    provider: "gitlab", number, title, state: "open", draft: false, webUrl: `https://gitlab.com/g/r/-/merge_requests/${number}`, targetBranch: "develop",
    conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...more,
  });
  const more: Record<string, unknown> = {
    "feature/PF-94532": mr(430, "ME.PRO PF-94532 - Flag Emissor", { review: "approved", approvedBy: ["Marina Lopes"], reviewers: ["Marina Lopes"], updatedAt: agoIso(0.4), comments: 1 }),
    "feature/PF-94533": mr(431, "ME.PRO PF-94533 - Flag Emissor (API)", { ci: "failed", blocker: "ci", reviewers: ["Marina Lopes"], updatedAt: agoIso(0.7) }),
    "feature/PI-6050": mr(433, "ME.PRO PI-6050 - Exportar pedidos em lote", { state: "merged", review: "approved", approvedBy: ["Rafael Costa"], updatedAt: agoIso(28) }),
    "feature/paginacao": mr(427, "Paginação da API", { draft: true, ci: "running", updatedAt: agoIso(0.2) }),
  };
  (window as any).__review = (branch: string) => more[branch] ?? base(branch);
  // Builds no TeamCity e no Jenkins: um falhou, um rodando e um aprovado.
  const build = (config: string, name: string, n: number, ci: string, statusText: string | null) => ({
    provider: "teamcity", config, name, id: String(9000 + n), number: String(n), ci, webUrl: `https://teamcity.exemplo.dev/build/${9000 + n}`, revision: MOCK_SHA, statusText,
  });
  const builds: Record<string, unknown[]> = {
    "feature/PI-6034": [build("MeWeb_Build", "MeWeb Build", 981, "failed", "Tests failed: 2 (FrsServiceTests)")],
    "feature/PF-1234-frete": [build("MeWeb_Build", "MeWeb Build", 984, "running", "Step 3/5: dotnet test")],
    "feature/PF-94532": [build("MeWeb_Build", "MeWeb Build", 979, "passed", "Success")],
  };
  (window as any).__builds = (branch: string) => builds[branch] ?? [];
  // Tarefas já entregues, para a lista de Arquivadas.
  const hour = 3_600_000;
  const A = (id: string, projectId: string, key: string, title: string, mrNumber: number, ago: number, extra: Record<string, unknown> = {}) => ({
    id, projectId, projectName: projects.find((p) => p.id === projectId)!.name, title: `${key} · ${title}`, branch: `feature/${key}`,
    card: { key, url: `https://me.pro.exemplo.dev/${key}` },
    pr: { kind: "MR", ref: `!${mrNumber}`, url: `https://gitlab.com/g/r/-/merge_requests/${mrNumber}`, title: `ME.PRO ${key} - ${title}` },
    summary: null, workedMs: 80 * 60_000, claudeSession: null, archivedAt: Date.now() - ago, worktree: "removed", branchState: "deleted", note: null, ...extra,
  });
  store.archived = [
    A("da1", "p1", "PI-6021", "Cadastro de níveis de FRS", 410, 5 * hour, { summary: "Tabela de níveis e tela de cadastro" }),
    A("da2", "p2", "PF-94210", "Timeout na exportação", 402, 30 * hour, { branchState: "kept", note: "1 commit fora do MR" }),
    A("da3", "p1", "PI-5990", "Filtro por centro de custo", 395, 4 * 24 * hour, { workedMs: 210 * 60_000 }),
  ];
}
if (params.has("handling-base") && Array.isArray(store.sessions)) {
  const task = store.sessions.find(s=>s.id==="r7");
  if (task) task.feedback = {key:"conflict:422:" + MOCK_SHA,at:Date.now()};
}
// ?vitrine na URL: dados de exemplo neutros (sem nomes da empresa) para os
// prints do README. Os prints saem de `node scripts/screenshots.mjs`.
if (params.has("automacoes") && params.has("retomar")) {
  const now = Date.now();
  store.history = { version: 1, seq: 2, sessions: {
    r6: { projectId: "p1", since: now - 3_600_000, read: 2, events: [
      { seq: 2, at: now - 300_000, type: "delivery", origin: "app", result: "sent", kind: "comments" },
    ] },
    b2: { projectId: "p2", since: now - 3_600_000, read: 1, events: [
      { seq: 1, at: now - 1_200_000, type: "delivery", origin: "app", result: "sent", kind: "ci" },
    ] },
  } };
}
const vitrine = params.has("vitrine");
if (vitrine) {
  const P = (id: string, name: string, mono: string, color: string) => ({ id, name, path: `C:/dev/${name}`, mono, color });
  projects.splice(0, projects.length, P("p1", "loja-web", "LW", "#8FA8FF"), P("p2", "api-pagamentos", "AP", "#F29B6B"), P("p3", "app-mobile", "AM", "#5FD3A0"), P("p4", "design-system", "DS", "#C9A2FF"));
  const repo = (id: string) => projects.find((p) => p.id === id)!.name;
  const u = (model: string, modelId: string, effort: string) => ({ model, modelId, effort, contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 });
  const S = (id: string, projectId: string, key: string | null, title: string, branch: string, summary: string, usage = u("Opus 5.5", "claude-opus-5-5", "medium")) => ({
    id,
    projectId,
    title: key ? `${key} ${title}` : title,
    branch,
    cwd: key ? `C:/wt/${key}/${repo(projectId)}` : `C:/dev/${repo(projectId)}`,
    worktreePath: key ? `C:/wt/${key}/${repo(projectId)}` : undefined,
    card: key ? { key, url: `https://exemplo.atlassian.net/browse/${key}`, tracker: "jira" } : null,
    summary,
    claudeSession: `c-${id}`,
    usage,
  });
  if (!firstRun) store.settings = { onboarded: true, resumeMode: "all", keySource: "jira", jiraUrl: "https://exemplo.atlassian.net" };
  if (!firstRun) store.sessions = [
    S("v1", "p1", "LOJA-142", "Desconto do cliente no total", "feature/LOJA-142-desconto", "Aplicar o desconto do cliente no total do pedido"),
    S("v2", "p1", "LOJA-138", "Checkout em uma página", "feature/LOJA-138-checkout", "Juntar endereço, frete e pagamento numa tela", u("Sonnet 5.5", "claude-sonnet-5-5", "high")),
    S("v8", "p1", null, "Investigar lentidão na busca", "main", "Perfilar a busca de produtos"),
    S("v3", "p2", "PAG-57", "Webhook de estorno", "feature/PAG-57-estorno", "Receber o estorno do gateway e conciliar"),
    S("v4", "p2", "PAG-51", "Retentativa de cobrança com backoff", "feature/PAG-51-retentativa", "Backoff exponencial com limite de 5 tentativas", u("Sonnet 5.5", "claude-sonnet-5-5", "medium")),
    S("v5", "p3", "APP-64", "Modo escuro nas telas de conta", "feature/APP-64-modo-escuro", "Trocar cores fixas por tokens do tema"),
    S("v7", "p3", null, "Atualizar React Native", "chore/react-native-0-82", "Subir o React Native e corrigir as quebras", u("Fable 5.2", "claude-fable-5-2", "high")),
    S("v6", "p4", "DS-31", "Tokens de espaçamento", "feature/DS-31-espacamento", "Grade de 4 px para margens e paddings"),
  ];
  // ?vitrine&codex: duas sessões são do Codex (edição pessoal).
  if (!firstRun && params.has("codex"))
    for (const s of store.sessions as any[])
      if (s.id === "v2" || s.id === "v7") Object.assign(s, { agent: "codex", launch: { agent: "codex", model: "gpt-5.5", effort: "high" }, usage: u("gpt-5.5", "gpt-5.5", "high") });
  const day = 86_400_000;
  const A = (id: string, projectId: string, key: string, title: string, pr: number, ago: number, more: Record<string, unknown> = {}) => ({
    id, projectId, projectName: repo(projectId), title: `${key} ${title}`, branch: `feature/${key}`, card: { key, url: `https://exemplo.atlassian.net/browse/${key}`, tracker: "jira" },
    pr: { kind: "PR", ref: `#${pr}`, url: `https://github.com/exemplo/repo/pull/${pr}`, title: `${key} ${title}` }, summary: null, workedMs: 95 * 60_000, claudeSession: null,
    archivedAt: Date.now() - ago, worktree: "removed", branchState: "deleted", note: null, ...more,
  });
  if (!firstRun && !params.has("sem-arquivadas")) store.archived = [
    A("a1", "p1", "LOJA-131", "Cupom no carrinho", 79, 3 * 3_600_000, { summary: "Validar o cupom antes de fechar o pedido" }),
    A("a2", "p2", "PAG-49", "Pix com QR dinâmico", 201, day + 3_600_000, { worktree: "removed", branchState: "kept", note: "1 commit fora do PR" }),
    A("a3", "p3", "APP-58", "Login com biometria", 58, 3 * day, { workedMs: 240 * 60_000 }),
    A("a4", "p4", "DS-27", "Cores de feedback", 27, 21 * day),
  ];
  const cr = (number: number, title: string, more: Record<string, unknown>) => ({ provider: "github", number, title, state: "open", draft: false, updatedAt: agoIso(number % 9 + 1), webUrl: `https://github.com/exemplo/repo/pull/${number}`, targetBranch: "main", conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...more });
  const reviews: Record<string, unknown> = {
    "feature/LOJA-138-checkout": cr(87, "LOJA-138 Checkout em uma página", { draft: true, ci: "running" }),
    "feature/PAG-57-estorno": cr(212, "PAG-57 Webhook de estorno", { comments: 2 }),
    "feature/PAG-51-retentativa": cr(208, "PAG-51 Retentativa de cobrança", { review: "approved", approvedBy: ["marina"], comments: 4 }),
    "feature/APP-64-modo-escuro": cr(64, "APP-64 Modo escuro nas telas de conta", { ci: "failed", comments: 1 }),
    "feature/DS-31-espacamento": cr(31, "DS-31 Tokens de espaçamento", { state: "merged", review: "approved", approvedBy: ["rafa"] }),
  };
  // ?vitrine&parado: só o PR do DS-31 (mergeado) existe, então nada anda e o Quadro mostra a grade de paradas.
  const parked = params.has("parado");
  (window as any).__review = (branch: string) => (parked && !branch.includes("DS-31") ? null : reviews[branch] ?? null);

  // Histórico observado (etapa 4 da 0.3): fatos de exemplo. APP-64 e DS-31 guardam
  // uma leitura mais velha que o estado de agora, para aparecer "visto ao reabrir".
  // ?historico=futuro simula um arquivo gravado por uma versão mais nova.
  const hour = 3_600_000;
  const now = Date.now();
  let seq = 0;
  const E = (ago: number, type: string, origin: string, more: Record<string, unknown> = {}) => ({ seq: ++seq, at: now - ago, type, origin, ...more });
  const seenPr = (number: number, more: Record<string, unknown> = {}) => ({ provider: "github", number, state: "open", review: "pending", conflict: false, sha: MOCK_SHA.slice(0, 12), ci: "passed", ...more });
  const logs = {
    a1: { projectId: "p1", since: now - 4 * day, events: [
      E(4 * day, "opened", "app"), E(3 * day, "mr", "github", { number: 79, state: "open" }), E(2 * day, "ci", "github", { number: 79, ci: "passed" }),
      E(day, "review", "github", { number: 79, review: "approved" }), E(4 * hour, "mr", "github", { number: 79, state: "merged" }), E(3 * hour, "closed", "app"),
    ] },
    x1: { projectId: "p2", since: now - 2 * day, events: [E(2 * day, "opened", "app"), E(47 * hour, "claude", "claude", { state: "finished" }), E(46 * hour, "closed", "app")] },
    v4: { projectId: "p2", since: now - 3 * day, seen: { claude: "paused", pr: seenPr(208, { review: "approved" }) }, events: [
      E(3 * day, "opened", "app"), E(50 * hour, "mr", "github", { number: 208, state: "open" }), E(26 * hour, "review", "github", { number: 208, review: "changes" }),
      E(25 * hour, "delivery", "app", { result: "sent", kind: "changes" }), E(24 * hour, "claude", "claude", { state: "finished" }),
      E(24 * hour - 60_000, "revision", "github", { number: 208, sha: MOCK_SHA.slice(0, 12) }), E(23 * hour, "ci", "github", { number: 208, ci: "passed" }),
      E(5 * hour, "review", "github", { number: 208, review: "approved" }),
    ] },
    v5: { projectId: "p3", since: now - 2 * day, seen: { claude: "paused", pr: seenPr(64, { ci: "running" }) }, events: [
      E(2 * day, "opened", "app"), E(20 * hour, "claude", "claude", { state: "finished" }), E(19 * hour, "mr", "github", { number: 64, state: "open" }), E(19 * hour - 30_000, "ci", "github", { number: 64, ci: "running" }),
    ] },
    v6: { projectId: "p4", since: now - 5 * day, seen: { claude: "paused", pr: seenPr(31, { review: "approved" }) }, events: [
      E(30 * hour, "mr", "github", { number: 31, state: "open" }), E(28 * hour, "ci", "github", { number: 31, ci: "passed" }), E(18 * hour, "review", "github", { number: 31, review: "approved" }),
    ] },
  };
  // Marcas de leitura (etapa 5): PAG-51 com seis fatos depois da última visita; APP-64 e DS-31
  // em dia até fechar o app (a novidade é o que foi visto ao reabrir). As outras abas nunca foram visitadas.
  const last = (log: { events: { seq: number }[] }) => log.events[log.events.length - 1].seq;
  Object.assign(logs.v4, { read: logs.v4.events[1].seq });
  Object.assign(logs.v5, { read: last(logs.v5) });
  Object.assign(logs.v6, { read: last(logs.v6) });
  if (!firstRun) store.history = params.get("historico") === "futuro" ? { version: 2 } : { version: 1, seq, sessions: logs };
}
// ?historico=sessao: o histórico sobrevive ao recarregar a página (como fechar e reabrir o app).
const keepHistory = params.get("historico") === "sessao";
if (keepHistory && sessionStorage.getItem("mock.history")) store.history = JSON.parse(sessionStorage.getItem("mock.history")!);
// ?demo&regras: o que as automações já fizeram, para "Última vez" e a aba Atividade.
if (params.has("regras") && !vitrine && !firstRun) {
  const at = (min: number) => Date.now() - min * 60_000;
  const sent = (seq: number, min: number, kind: string, result = "sent") => ({ seq, at: at(min), type: "delivery", origin: "app", result, kind });
  const rows = (store.sessions as { id: string; projectId: string }[]).slice(0, 4);
  const past = params.has("sections") || params.has("lista") ? [[sent(1, 72, "conflict", "failed")], [sent(2, 48, "ci")], EDITION.mepro ? [sent(3, 23, "mepro")] : [], []] : [[sent(1, 190, "ci"), sent(2, 38, "comments")], [sent(3, 51, "ci")], [sent(4, 1500, "conflict", "failed")], [sent(5, 26, "mepro")]];
  store.history = { version: 1, seq: 5, sessions: Object.fromEntries(rows.map((s, i) => [s.id, { projectId: s.projectId, since: at(3000), events: past[i] }])) };
}
/** Arquivo de exemplo da vitrine, antes (HEAD) e depois da alteração do Claude. */
const PEDIDO_HEAD = `using Loja.Models;

namespace Loja.Controllers;

public class PedidoController
{
    public Pedido Pedido { get; }
    public Cliente Cliente { get; }

    public PedidoController(Pedido pedido, Cliente cliente)
    {
        Pedido = pedido;
        Cliente = cliente;
    }

    public decimal Subtotal() => Pedido.Itens.Sum(i => i.Preco * i.Qtd);

    public decimal Total() => Subtotal() + Pedido.Frete;
}
`;
const PEDIDO_NOVO = PEDIDO_HEAD.replace(
  "    public decimal Total() => Subtotal() + Pedido.Frete;",
  `    /// <summary>Desconto do cliente vale só para os itens (contrato.md).</summary>
    public decimal Desconto() => Math.Round(Subtotal() * Cliente.Desconto, 2);

    public decimal Total() => Subtotal() - Desconto() + Pedido.Frete;`,
);
/** O que mudou na pasta da tarefa; um commit da prévia tira o arquivo da lista. */
const changedFiles: typeof FREIGHT = vitrine
  ? { "src/Controllers/PedidoController.cs": { status: "M", head: PEDIDO_HEAD, text: PEDIDO_NOVO }, "tests/PedidoControllerTests.cs": { status: "?", head: null, text: STORE_TEST } }
  : FREIGHT;
const committed = new Set<string>();
/** Chave do card nos exemplos de chat e aprovação. */
const KEY = vitrine ? "LOJA-142" : demo ? "PF-1234" : "PF-123";
let mcpRequest = 0;
let lastBranch: string | undefined;
let lastWorktree = vitrine ? "C:/wt/LOJA-142/loja-web" : "C:/repos/meweb";
const usageById: Record<string, Record<string, unknown>> = {};
// Ids previsíveis (s1, s2…) para simular eventos de cada sessão.
let nextId = 0;
crypto.randomUUID = () => `s${++nextId}` as ReturnType<Crypto["randomUUID"]>;

const banner = (cwd: string) =>
  "\x1b[38;5;174m╭───────────────────────────────────────────╮\r\n" +
  "│\x1b[0m ✻ Welcome to \x1b[1mClaude Code\x1b[0m!                    \x1b[38;5;174m│\r\n" +
  `│\x1b[0m   cwd: ${cwd.padEnd(36)}\x1b[38;5;174m│\r\n` +
  "╰───────────────────────────────────────────╯\x1b[0m\r\n\r\n> ";

// Hierarquia do ME.PRO simulada (os cards da classificação do chat maestro).
const mc = (key: string, tipo: string, profundidade: string | null, paiKey: string | null, titulo: string, status = "To Do", more: Record<string, unknown> = {}) => ({
  key, titulo, macro: key.split("-")[0], tipo, profundidade, status, statusCategoria: status === "To Do" ? "todo" : "in_progress", responsavelNome: "João Teixeira", paiKey, raizKey: null, ...more,
});
const hierarchy = [
  mc("PI-5302", "Ideia", null, null, "FRS obrigatório"),
  mc("PI-5877", "Iniciativa", "iniciativa", "PI-5302", "Obrigatoriedade FRS", "In Development", { descricao: "Tornar o FRS obrigatório por nível." }),
  mc("PI-5900", "Iniciativa", "iniciativa", "PI-5302", "Cotação em lote", "To Do", { descricao: "Permitir cotar vários itens de uma vez." }),
  // História do PDD sem aba maestro: colar PI-5910 abre o maestro de PI-5900 com ela em foco.
  mc("PI-5910", "Tarefa", "tarefa", "PI-5900", "Cotar por fornecedor"),
  mc("PI-6023", "Tarefa", "tarefa", "PI-5877", "Configurar por nível"),
  mc("PI-6034", "Tarefa", "subtarefa", "PI-6023", "[meweb] [Backend] FRS por nível", "Waiting for Build"),
  mc("PI-6037", "Tarefa", "subtarefa", "PI-6023", "[prefs] [BFF] FRS por nível", "In Development"),
  mc("PI-6024", "Tarefa", "tarefa", "PI-5877", "Preferências do comprador"),
  mc("PI-6025", "Tarefa", "tarefa", "PI-5877", "Replicar para filiais"),
  mc("PF-94400", "Incidente", null, null, "Flag Emissor não respeitada"),
  mc("PF-94532", "Tarefa", "tarefa", "PF-94400", "[meweb] Flag Emissor"),
];
// ?cards: cards meus em outras etapas, alguns sem tarefa aqui, e um que voltou do QA.
const MY_CARDS = [
  byHierarchy("PI-5900"),
  byHierarchy("PI-6025"),
  mc("PF-8902", "Bug", "tarefa", null, "Fornecedor duplicado na cotação", "Ready for Development", { statusCategoria: "todo" }),
  mc("PF-8860", "Tarefa", "tarefa", null, "Máscara de CNPJ no cadastro de fornecedores com filial e matriz na mesma tela", "In Development"),
  mc("PF-8811", "Tarefa", "tarefa", null, "Aviso de prazo da cotação", "Ready for Testing"),
  mc("PF-8790", "Tarefa", "tarefa", null, "Paginação do extrato", "Devolvido N2"),
  mc("PF-8801", "Tarefa", "tarefa", null, "Filtro por filial no extrato", "To Do"),
  mc("PF-8770", "Bug", "tarefa", null, "Total errado na segunda página do extrato", "LIBERADO EM STG"),
  mc("PF-8755", "Tarefa", "tarefa", "PF-94400", "Log da integração com o ERP", "Concluído", { statusCategoria: "done" }),
];
// A sprint e a data de cada card meu; os que faltam aqui estão sem sprint.
const SPRINT = "[Compras] Sprint 2 - Q4/2026";
const MY_READ: Record<string, { sprint?: string; hours: number }> = {
  "PF-1234": { sprint: SPRINT, hours: 1 }, "PF-94533": { sprint: SPRINT, hours: 3 }, "PI-6050": { sprint: SPRINT, hours: 26 }, "PI-6024": { sprint: SPRINT, hours: 50 },
  "PF-8902": { sprint: SPRINT, hours: 5 }, "PF-8860": { sprint: SPRINT, hours: 9 }, "PF-8811": { sprint: SPRINT, hours: 30 }, "PF-8770": { sprint: SPRINT, hours: 70 }, "PF-8755": { sprint: SPRINT, hours: 90 },
  "PF-8790": { sprint: "[Compras] Sprint 1 - Q4/2026", hours: 400 }, "PF-8801": { hours: 200 }, "PI-5900": { hours: 300 }, "PI-6025": { hours: 120 },
};
// ?demo&pdd: uma história já dividida em tarefas que ninguém abriu, e o maestro perguntando se abre.
if (params.has("pdd")) hierarchy.push(mc("PI-6041", "Tarefa", "subtarefa", "PI-6025", "[api] Copiar os níveis entre filiais"), mc("PI-6042", "Tarefa", "subtarefa", "PI-6025", "[prefs] Tela de filiais herdadas"));
// ?demo&pdd-steps: seis sessões no PDD, uma tarefa sem sessão, uma história sem tarefas e a PI-6034 devolvida depois do merge.
if (params.has("pdd-steps")) {
  hierarchy.push(mc("PI-6042", "Tarefa", "subtarefa", "PI-6024", "[prefs] Validar o limite de aprovação"));
  byHierarchy("PI-6034").status = "Return QA";
  const review = (window as any).__review as (branch: string) => object | null;
  (window as any).__review = (branch: string) => branch === "feature/PI-6034" ? { ...review(branch), state: "merged", review: "approved", approvedBy: ["Marina Lopes"], blocker: null, threads: [], comments: 0, ci: "passed" } : review(branch);
  Object.assign((store.sessions as any[]).find((s) => s.id === "r6"), { mepro: { key: "PI-6034", status: "Return QA", category: "in_progress", returns: 1, back: "qa" } });
}
if (params.has("cards")) hierarchy.push(mc("PF-94533", "Tarefa", "tarefa", "PF-94400", "[service-sheet-api] Flag Emissor", "Return QA"), ...MY_CARDS.slice(2));
function byHierarchy(key: string) { return hierarchy.find((c) => c.key === key)!; }
const OWN_CARDS = [
  { key: "PF-1234", titulo: "Corrigir cálculo de frete", tipo: "Tarefa", status: "In Development", statusCategoria: "in_progress", responsavelNome: "Ana Souza", paiKey: "PI-6024" },
  { key: "PI-6050", titulo: "Exportar pedidos em lote", tipo: "Tarefa", status: "To Do", statusCategoria: "todo", responsavelNome: "João Teixeira", paiKey: "PI-6024" },
].map((c) => ({ ...c, descricao: "Contexto fictício para conferir a página.\n\n- O valor considera a filial.\n- O arredondamento acontece só no total." }));
// ?cards: o app não mexe no status sozinho, para o atraso aparecer.
if (params.has("lista")) store.settings = { ...(store.settings as object), feedbackModes: { comments:"button", ci:"auto", conflict:"off", qa:"button" } };
if (params.has("cards") && EDITION.mepro) store.settings = { ...(store.settings as object), meproFlow: "off", onboarded: true };
const byKey = Object.fromEntries([...OWN_CARDS, ...hierarchy].map((c) => [c.key, c]));

mockWindows("main");
const launches = new Map<string, string>();
/** Quantas saídas cada terminal já teve, como o Rust conta. */
const outputs = new Map<string, number>();
function emit(event: string, payload: Record<string, unknown>) {
  const id = String(payload.sessionId ?? payload.session ?? payload.id);
  if (event === "pty://output") {
    outputs.set(id, (outputs.get(id) ?? 0) + 1);
    payload = { ...payload, n: outputs.get(id) };
  }
  if (event.startsWith("pty://") || event === "chat://permission" || event === "mcp://call") {
    return emitEvent(event, { launch: launches.get(id), instance: "fixture-" + id, ...payload });
  }
  return emitEvent(event, payload);
}
// Status movidos no ME.PRO simulado.
const moved: Record<string, string> = {};
const linked: Record<string, string[]> = {};
// O que foi editado no card aberto.
const version: Record<string, number> = {};
const sprintOf: Record<string, string> = {};
const attached: Record<string, { id: string; name: string; author: string; at: string }[]> = {};
/** O último comentário é de agora, e a lista e o card dizem o mesmo sobre ele. */
const newsAt = new Date().toISOString();
const posted: Record<string, { author: string; at: string; body: string }[]> = {};
let pendingLists=0,attempts=0,reminderChecks=0;
// ?paradas: duas tarefas sem mexer há 5 dias, que a lateral junta no fim.
if (params.has("paradas") && Array.isArray(store.sessions))
  for (const s of store.sessions as any[]) if (["r0", "r3", "v7", "v8"].includes(s.id)) s.statusAt = Date.now() - 5 * 86_400_000;
let blockedAgenda=params.has("agenda-blocked");
let scheduled:Scheduled[]=params.has("agenda")?[{
  id:"sample",at:Date.now(),checked:0,state:params.has("agenda-retry")?"ready":"ask",pending:params.has("agenda-retry")?null:"example",
  plan:{mode:"ask",trigger:"time",days:[1,2,3,4,5],time:"09:00",zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    request:{kind:"myHygiene",projectCodes:["DEMO"],types:{mode:"exclude",values:[]}}}
}]:[];
let automationsPaused = params.has("pausadas");
const opinion = params.has("opinion") ? opinionMock(params, store) : null;
/** Resposta (ou erro) depois de `window.__slow` ms; sem ele, na hora. */
const later = <T,>(value: T, error?: string): Promise<T> =>
  new Promise((ok, fail) => setTimeout(() => (error ? fail(error) : ok(value)), (window as any).__slow ?? 0));
mockIPC(
  (cmd, args) => {
    const a = (args ?? {}) as Record<string, any>;
    // window.__calls: quantas vezes cada comando foi chamado (para conferir que nada consulta a mais).
    const calls = ((window as any).__calls ??= {});
    const name = cmd === "plugin:store|set" ? `set:${a.key}` : cmd;
    calls[name] = (calls[name] ?? 0) + 1;
    if (opinion && (cmd.startsWith("consultation_") || cmd === "notify_session")) return opinion(cmd, a);
    if (cmd.startsWith("consultation_")) return cmd === "consultation_tabs" ? [] : Promise.reject("unsupported");
    const failure=draftQueue && (window as any).__draftFailure;
    const action=cmd==="automation_rules"?a.request.op:cmd;
    for(const reason of ["credential_unconfirmed","account_changed","investigation_metadata_unconfirmed"])
      if(failure===action+":"+reason)throw reason;
    const poll=cmd==="poll_review_rules" || (cmd==="automation_rules" && a.request.op==="check");
    if(((poll || cmd==="list_incoming_reviews") && ["hold-credential","hold-account"].includes(failure)) ||
      (cmd==="list_incoming_reviews" && failure==="hold-list"))
      return new Promise((_,reject)=>{(window as any).__releaseIdentity=()=>reject(
        failure==="hold-account"?"account_changed":"credential_unconfirmed");});
    if(failure==="credential" && (cmd==="poll_review_rules" ||
      (cmd==="automation_rules" && a.request.op==="check")))throw "credential_unconfirmed";
    if(failure && (
      (cmd==="analyze_review" && failure===(a.request?.question?"question":"analysis")) ||
      (cmd==="clear_review_history" && failure===(a.previous?"previous":"clear")) ||
      (cmd==="review_requirement" && failure===a.action)
    ))throw "investigation_unconfirmed";
    switch (cmd) {
      case "plugin:app|version":
        return "0.1.0";
      case "update_check":
        // ?atualizar na URL: há uma versão nova; sem ele, já está na mais recente.
        return new URLSearchParams(location.search).has("atualizar") ? { version: "0.2.0", current: "0.1.0", notes: "Nova tarefa com pedido, modo e modelo", date: null } : null;
      case "update_install":
        [10, 35, 70].forEach((pct, i) => setTimeout(() => void emit("update://progress", { downloaded: pct, total: 100 }), 300 * (i + 1)));
        return new Promise(() => {});
      case "plugin:store|load":
        return 1;
      case "plugin:store|get":
        return [store[a.key], a.key in store];
      case "plugin:store|set":
        // window.__failHistory: disco indisponível só para o histórico.
        if (a.key === "history" && (window as any).__failHistory) throw (window as any).__failHistory;
        if (a.key === "history" && keepHistory) sessionStorage.setItem("mock.history", JSON.stringify(a.value));
        store[a.key] = a.value;
        return null;
      // ?pausadas começa com tudo pausado; ?usos=N, com N usos do Claude no dia.
      case "automation_state": return { paused: automationsPaused, used: params.has("usos") ? Number(params.get("usos")) : 0 };
      case "automation_pause": {
        if ((window as any).__failPause) throw "Não foi possível gravar a pausa. Tente de novo.";
        const save = () => {
          automationsPaused = a.value;
          return { paused: automationsPaused, used: params.has("usos") ? Number(params.get("usos")) : 0 };
        };
        // window.__slowPause: a gravação demora (ms).
        const slow = (window as any).__slowPause;
        return slow ? new Promise((done) => setTimeout(() => done(save()), slow)) : save();
      }
      case "automation_rules_inactive":
        if (params.has("rules-unreadable")) throw "Arquivo ilegível";
        return !params.has("rules-active") && demoRules.rules.every(r => r.mode === "off");
      case "automation_rules": {
        const { op, id, draft, expectedVersion } = a.request;
        const remote = (key:string) => params.has("same-origin") && key === "p2" ? 101 : projects.findIndex(p=>p.id===key)+101;
        const snapshot = () => ({...demoRules,...params.has("wrong-book")?{userId:8}:{}, cardRemotes:Object.fromEntries(projects.map(p=>[p.id,remote(p.id)]))});
        if (op === "load" && params.has("rules-unreadable")) throw "Arquivo ilegível";
        if (op === "load") return snapshot();
        if (expectedVersion !== demoRules.version) throw "As regras mudaram. Recarregue antes de continuar.";
        const version = demoRules.version + 1;
        const old = demoRules.rules.find(r=>r.id===id);
        if (op === "checkBase") {
          calls.checkBase = (calls.checkBase ?? 0) + 1;
          if (old?.trigger !== "base" || old.mode === "off") throw "Regra inativa";
          const comparisons = Object.fromEntries(a.request.probes.map((probe:any) => [probe.id, {
            base:probe.target, branch:probe.branch, baseRef:"refs/remotes/origin/" + probe.target,
            headSha:MOCK_SHA, baseSha:"b".repeat(40), remoteSha:params.has("stale-base") ? MOCK_SHA : "b".repeat(40),
            counted:true, ahead:3, behind:2, files:[],
          }]));
          const result = {...snapshot(),comparisons};
          return (window as any).__baseRead?.(result) ?? result;
        }
        if (op === "check") {
          if(old?.trigger==="reviewRequested")calls.reviewChecks=(calls.reviewChecks ?? 0)+1;
          if(failure==="hold-denied")return new Promise(resolve=>{
            (window as any).__releaseIdentity=()=>resolve({...snapshot(),reviewFailures:[
              {state:"denied",scope:null,localProjectIds:["p1"],checkedAt:null,rows:[]}]});
          });
          if(failure==="hold-user")return new Promise(resolve=>{
            (window as any).__releaseIdentity=()=>resolve({...snapshot(),userId:8});
          });
          if(failure==="hold-rule"){
            const saved=snapshot();
            return new Promise(resolve=>{(window as any).__releaseRule=()=>resolve(saved);});
          }
          if(failure==="account")return {...snapshot(),reviewFailures:[{state:"denied",loss:"account",scope:null,localProjectIds:["p1"],checkedAt:null,rows:[]}]};
          if(failure==="check")return {...snapshot(),reviewFailures:["p1","p2"].map(id=>({
            state:"error",localProjectIds:[id],scope:null,checkedAt:null,rows:[],message:"Origem indisponível."}))};
          if (old?.trigger==="weekday" && params.has("agenda-retry") && !reminderChecks++) throw "offline";
          if (old?.mode !== "ask") throw "Regra inativa";
          if (old.trigger !== "reviewRequested" && old.trigger !== "weekday" && !old.remoteIds.includes(remote(a.request.targetProjectId))) throw "Projeto inválido";
          return snapshot();
        }
        const row = draft ?? old;
        if (!row) throw "Regra ausente";
        const updated = { ...row, id:row.id || crypto.randomUUID(), version, mode:op==="activateAuto" || op==="activateBaseAuto"?"auto":op==="activate"?"ask":"off",
          remoteIds:op==="activate" || op==="activateAuto" || op==="activateBaseAuto"?row.projectIds.map(remote):[] };
        const rules=demoRules.rules.filter(r=>r.id!==updated.id);
        if (op!=="delete") rules.push(updated);
        demoRules={userId:7,version,rules};
        return snapshot();
      }
      case "poll_review_rules":
      case "list_incoming_reviews": {
        const ids=a.projectIds ?? [...new Set(demoRules.rules.filter(r=>r.mode==="auto" && r.action==="privateReview").flatMap(r=>r.projectIds))];
        const batches=ids.map((id: string) => {
          const sample = examples.find(e => e.project === id);
          const ex = sample && params.has("investigate") && id==="p2" ? {...sample,iid:4821} : sample;
          const localProjectIds = [id];
          const scope = { edition: EDITION.id, instance: a.gitlabUrl ?? a.base, userId: 7, projectId: projects.findIndex(p => p.id === id) + 101 };
          if(failure==="mixed-account" && id==="p2")return {state:"denied",loss:"account",scope:null,localProjectIds,rows:[]};
          if(failure==="manual-account")scope.userId=8;
          if(failure==="account")return {state:"complete",scope:{...scope,userId:8},localProjectIds,checkedAt:Date.now(),rows:[]};
          if((id==="p1" && failure==="stale") ||
            (cmd==="poll_review_rules" && params.has("publish-stale") && calls[cmd]===2))
            return {state:"error",localProjectIds,scope,checkedAt:null,rows:[]};
          if(id==="p1" && (failure==="origin" || failure==="denied"))
            return {state:failure==="origin"?"error":"denied",localProjectIds,scope:null,checkedAt:null,rows:[],message:"Projeto indisponível."};
          const checkedAt = Date.now();
          const version = { source: ex?.branch, target: "develop", baseSha: "b".repeat(40), startSha: "c".repeat(40), headSha: (failure==="new-sha"?"d":"a").repeat(40) };
          const key = id + "/" + ex?.iid;
          const rows = ex ? [{
            ...ex, id: key, checkedAt, localProjectIds, scope, sourceBranch: ex.branch, targetBranch: "develop",
            revision: JSON.stringify(version), version, url: "https://git.example/group/" + id + "/-/merge_requests/" + ex.iid,
            myApproval: id === "p1" ? "absent" : "unknown", done: completed.has(key),
          }] : [];
          if (params.has("sibling") && id === "p1" && rows.length) {
            rows.push({ ...rows[0], id: "p1/4822", iid: 4822, title: "Conferir o limite mensal",
              url: "https://git.example/group/p1/-/merge_requests/4822", done: completed.has("p1/4822") });
          }
          if(id==="p1" && failure==="removed")rows.shift();
          return { state: "complete", localProjectIds, scope, checkedAt, rows };
        });
        if(failure==="hold-listing" || failure==="hold-profile"){
          batches[0].rows[0].automatic={partial:false,findings:2};
          batches[0].rows.push({...batches[0].rows[0],id:"p1/4900",iid:4900});
        }
        if(failure==="hold-offline")return new Promise((_,reject)=>{
          (window as any).__releaseIdentity=()=>reject("offline");
        });
        if(failure==="hold-scoped")batches[0]={...batches[0],rows:[],state:"error",message:"Projeto indisponível."};
        if(params.has("copies")){
          if(failure==="hold-copy"){
            const first=batches[0];
            first.rows.push({...first.rows[0],id:"p1/4900",iid:4900});
            batches[1]={...batches[1],scope:null,rows:[],state:"denied",loss:"binding"};
          }else{
            batches[0].localProjectIds.push("p2");
            batches.pop();
          }
        }
        if(["hold-listing","hold-scoped","hold-copy","hold-batch","hold-success","hold-removed","hold-revision"].includes(failure))return new Promise(resolve=>{
          if(failure==="hold-removed")batches[1].rows=[];
          if(failure==="hold-revision")batches[1].rows[0].revision="new";
          const result=failure==="hold-batch" ? [{...batches[0],loss:"account",rows:[]},...batches.slice(1)] : batches;
          (window as any).__releaseIdentity=()=>resolve(cmd==="list_incoming_reviews" ? result : {batches:result,
            summary:{baseline:false,used:0,finished:0,manual:0,failed:0}});
        });
        return cmd==="poll_review_rules" ? {batches,summary:{baseline:true,used:0,finished:0,manual:0,failed:0}} : batches;
      }
      case "prepare_investigation": {
        if(investigationMode==="missing")return later({missingSource:"Projetos/meweb"});
        if(params.get("investigate")==="unsafe")throw "investigation_unsafe";
        const key=a.id, previewId=crypto.randomUUID();
        investigationTickets.set(previewId,demoKey(key));
        return later({previewId,id:key,revision:a.revision,versionId:51,sha:"a".repeat(40),
          project:key.startsWith("p1/")?"group/meweb":"group/service-sheet-api",authorId:11,author:key.startsWith("p1/")?"ana.silva":"bruno.lima",
          source:"Projetos/"+(key.startsWith("p1/")?"meweb":"service-sheet-api"),recovered:false,
          path:demoEnvironment(demoKey(key)),resume:investigations.has(demoKey(key))});
      }
      case "start_investigation": {
        const key=investigationTickets.get(a.previewId);
        if(!key)throw "expired";
        investigationTickets.delete(a.previewId);
        if(investigationMode==="late-start")return later(null,"denied");
        if(investigationMode==="busy" && calls[cmd]===1)throw "investigation_busy";
        if(investigationMode==="removed" && calls[cmd]===1){
          investigations.delete(key);
          throw "expired";
        }
        if(investigationMode==="expired" && calls[cmd]===1){
          investigations.set(key,demoEnvironment(key));
          throw "expired";
        }
        if(params.get("investigate")==="changed")throw "changed";
        if(params.get("investigate")==="retry-start" && calls[cmd]===1)throw "investigation_temporary";
        investigations.set(key,demoEnvironment(key));
        return later({investigationId:key,omitted:1,files:["src/ApprovalService.cs","src/Order.cs","tests/ApprovalTests.cs"]});
      }
      case "read_investigation":
        if(investigationMode==="held-metadata" || investigationMode==="held-denial" || investigationMode==="held-change" || investigationMode==="held-unconfirmed"){
          const reason=investigationMode==="held-metadata"?"investigation_metadata_unconfirmed":investigationMode==="held-denial"?"denied":investigationMode==="held-change"?"changed":"investigation_unconfirmed";
          return new Promise((_,reject)=>window.addEventListener("preview-release-read",()=>reject(reason),{once:true}));
        }
        if(investigationMode==="unconfirmed")throw "investigation_unconfirmed";
        if(investigationMode==="late-read")return later(null,"denied");
        if(investigationMode==="source" && calls[cmd]===2)throw "investigation_source";
        if(params.get("investigate")==="denied")throw "denied";
        if(calls[cmd]===2 && params.get("investigate")==="limited")throw "limited";
        if(calls[cmd]===2 && params.get("investigate")==="temporary")throw "investigation_temporary";
        return later({legacy:a.path==="src/Order.cs",text:a.path==="src/Order.cs"?"public record Order(decimal Total, Buyer Buyer);":
          a.path.startsWith("tests/")?"Assert.True(service.RequiresApproval(order));":
          "public bool RequiresApproval(Order order)\n{\n    var limit = order.Buyer.ApprovalLimit;\n    return order.Total >= limit;\n}"});
      case "local_investigations": return [...investigations].map(([investigationId,path])=>({
        investigationId,path,created:Date.UTC(2026,11,22),sha:cleanupInterrupted || investigationMode==="read-lock" || investigationMode==="residue"?null:investigationId.slice(0,8),
        state:cleanupInterrupted?"removing":investigationMode==="read-lock"?"in_use":investigationMode==="residue"?"unverified":"ready"
      }));
      case "discard_investigation": return investigationTickets.delete(a.token);
      case "request_cleanup": {
        if(params.get("investigate")==="dirty")throw "investigation_extra";
        const token=crypto.randomUUID();
        investigationTickets.set(token,a.investigationId);
        return later({token,environmentId:a.investigationId,path:investigations.get(a.investigationId),interrupted:cleanupInterrupted});
      }
      case "confirm_cleanup": {
        const id=investigationTickets.get(a.token);
        if(!id)throw "expired";
        investigationTickets.delete(a.token);
        if((investigationMode==="blocked" || investigationMode==="blocked-reader") && !cleanupInterrupted){
          cleanupInterrupted=true;
          investigations.set(id,demoEnvironment(id).replace("/view",investigationMode==="blocked-reader"?".removing":""));
          throw "investigation_in_use";
        }
        return investigations.delete(id);
      }
      case "prepare_discussions": {
        if(failure==="limited" || failure==="incomplete")throw failure;
        if(failure==="read-denied")throw a.restore?"permission":"denied";
        const runId=a.target.runId;
        const outcomes=[...(demoReceipts.get(runId) ?? [])];
        if(params.has("publish-pending") && calls[cmd]>=2) {
          outcomes.push({index:1,state:"blocked"});
          if(!a.drafts.length || a.drafts.some((d:Draft)=>d.index===1))
            return later({outcomes,scanFailed:calls[cmd]===3});
        }
        if(failure==="hold" && a.drafts.length)return new Promise((_,reject)=>{
          (window as any).__releaseDraft=reject;
        });
        if(failure==="permission" && a.drafts.length)throw "permission";
        if(a.restore){
          calls.restore=(calls.restore ?? 0)+1;
          if(a.drafts.length || a.restore.some((p:any)=>"body" in p))throw "invalid";
          if(failure==="missing-proof")return later({outcomes});
          if(failure==="hold")return new Promise((resolve,reject)=>{
            (window as any).__releaseDraft=(error?:string)=>error?reject(error):resolve({outcomes,restored:true});
          });
          if(failure==="permission")throw "permission";
          return later({outcomes,restored:true});
        }
        if(!a.drafts.length)return later({outcomes});
        if(!has("comentarios"))throw "permission";
        if(a.drafts.some((d:Draft)=>outcomes.some(r=>r.index===d.index)))throw "already";
        const previewId=crypto.randomUUID();
        demoPreviews.set(previewId,{runId,drafts:structuredClone(a.drafts)});
        if(failure==="preview")return new Promise(resolve=>{
          (window as any).__releasePreview=()=>resolve({previewId,drafts:structuredClone(a.drafts),outcomes});
        });
        return later({previewId,drafts:structuredClone(a.drafts),outcomes,prior:params.has("publish-prior")?{0:501}:{}});
      }
      case "discard_discussions": return demoPreviews.delete(a.previewId);
      case "publish_discussions": {
        const saved=demoPreviews.get(a.previewId);
        if(!saved)throw "expired";
        demoPreviews.delete(a.previewId);
        if(params.has("publish-expired") && calls[cmd]===1)throw "expired";
        const results=saved.drafts.map<Outcome>(({index},i)=>i===0?{index,state:"sent",noteId:500+index}:
          failure==="after-first"?{index,state:"failed",reason:"credential_unconfirmed"}:
          params.has("publish-changed")?{index,state:"failed",reason:"changed"}:{index,state:i===1?"uncertain":"notAttempted"});
        demoReceipts.set(saved.runId,[...(demoReceipts.get(saved.runId)??[]),...results.filter(r=>r.state!=="notAttempted")]);
        return later(results);
      }
      case "read_review_diff": {
        if(failure==="read_review_diff:not_requested")throw "not_requested";
        if(failure==="read_review_diff:denied")throw "denied";
        if(investigationMode==="unconfirmed" && calls[cmd]===2)throw "limited";
        if(investigationMode==="unconfirmed" && [3,4].includes(calls[cmd]))throw "investigation_unconfirmed";
        const problem = params.get("diff");
        if (problem === "removed" && a.id === "p1/4821") return Promise.reject("not_requested");
        if (problem === "changed" || problem === "denied") return Promise.reject(problem);
        const approval = !!draftQueue || a.id.startsWith("p1/");
        const newPath = approval ? "src/ApprovalService.cs" : "src/BranchPreferences.cs";
        const statements: [number|null,number|null,string][] = approval ? [
          [40,40,"public bool RequiresApproval(Order order)"],
          [41,41,"{"],
          [42,42,"    var limit = order.Buyer.ApprovalLimit;"],
          [43,null,"    return order.Total > limit;"],
          [null,43,"    return order.Total >= limit;"],
          [44,44,"}"],
        ] : [[12,12,"foreach (var branch in branches)"], [13,13,"{"],
          [14,null,"    Save(branch);"], [null,14,"    Save(branch, preferences);"], [15,15,"}"]];
        const profile = readProfiles(undefined).find(p=>p.id==="review")!;
        const data:ReviewSnapshot = {
          id:a.id, revision:a.revision, receipt:"sample", profile,
          blocked:problem==="unsafe" ? "unsafe" : problem==="newer" ? "newer_history" : null,
          recovered:problem==="recovered",
          runner:{installed:problem==="unsupported" ? "2.1.999" : "2.1.353",verified:["2.1.353"]},
          history:demoRuns.filter(r=>r.reviewId===a.id && !r.card),
          diff:{versionId:51,omitted:approval ? ["assets/approval.png · Arquivo binário"] : [],files:[
            {oldPath:newPath,newPath,reason:null,lines:statements.map(([old,n,text])=>({old,new:n,text}))},
            ...(approval ? [{oldPath:"assets/approval.png",newPath:"assets/approval.png",lines:[],reason:"Arquivo binário"}] : []),
          ]},
        };
        if (problem === "unavailable" || failure==="empty-patch") data.diff = {versionId:51,files:[],omitted:["Confira os arquivos no GitLab."]};
        if(failure==="hold-diff")return new Promise((resolve,reject)=>{
          (window as any).__releaseDiff=(reason?:string)=>reason?reject(reason):resolve(data);
        });
        return later(data);
      }
      case "clear_review_history": return (async()=>{
        if(failure==="hold-clear")await new Promise<void>((resolve,reject)=>{
          (window as any).__releaseClear=(code?:string)=>code?reject(code):resolve();
        });
        for(let i=demoRuns.length-1;i>=0;i--) {
          if (demoRuns[i].reviewId===a.id && (demoRuns[i].revision!==a.revision)===a.previous) demoRuns.splice(i,1);
        }
        for (const key of grants.keys()) {
          if (!key.startsWith("[")) continue;
          const [id,revision]=JSON.parse(key);
          if (id===a.id && (revision!==a.revision)===a.previous) grants.delete(key);
        }
        return null;
      })();
      case "reset_review_schedule":
      case "clear_review_link": return;
      case "revoke_review_context":
        for (const [key,id] of grants) if (a.grantId==="all" || a.grantId===id) grants.delete(key);
        return null;
      case "review_requirement": {
        if (!EDITION.mepro || params.get("diff")==="nocard") return Promise.reject("requirement");
        const {id,revision,key,action}=a;
        if (action==="review" || action==="project") {
          if (a.stamp!==key+"-preview") return Promise.reject("context_changed");
          grants.set(action==="project" ? id.split("/")[0] : JSON.stringify([id,revision,key]),crypto.randomUUID());
        }
        if(action==="check" && failure==="card-temporary")throw "rate_limited";
        if(action==="check" && failure==="new-grant")grants.set(id.split("/")[0],crypto.randomUUID());
        const grant=permission(id,revision,key);
        if (action==="check" && !grant) return null;
        if (action==="check" && failure==="card-origin")throw "investigation_unconfirmed";
        if (action==="check" && params.get("diff")==="recheckfailed") return later(null,"context_changed");
        calls.mockDescription=(calls.mockDescription ?? 0)+1;
        const response={id,revision,key,stamp:failure==="new-stamp"?"changed":key+"-preview",grant:grant ?? null,project:grants.has(id.split("/")[0]),
          description:key==="PI-6034" ? "Pedir aprovação adicional somente quando o total ultrapassar o limite do comprador.\n\nCritério de aceite\nUm pedido no valor exato do limite deve seguir direto." : "Conferir as preferências antes de salvar cada filial.",
          history:failure==="no-history"?[]:demoRuns.filter(r=>r.reviewId===id && r.card && r.card.grant===grant && r.card.key===key)};
        if (action==="check" && failure==="hold-context")return new Promise((resolve,reject)=>{
          (window as any).__releaseDiff=(reason?:string)=>reason?reject(reason):resolve(response);
        });
        return response;
      }
      case "analyze_review": {
        // Keep Cancel focused until the delayed read interrupts this simulated run.
        if(investigationMode==="held-unconfirmed"){
          return new Promise((_,reject)=>window.addEventListener("preview-cancel-"+a.runId,()=>reject("interrupted"),{once:true}));
        }
        if (params.get("diff")==="policyfailed") return Promise.reject("unsafe_policy_failed");
        const approval = !!draftQueue || a.id.startsWith("p1/");
        const { file:_,side,line,...details } = demoClaude.privateReview.structured_output.findings[0];
        const path = "src/ApprovalService.cs";
        const run: ReviewRun = { id:a.runId,revision:a.revision,reviewId:a.id,origin:"manual",createdAt:Date.now(),
          state:approval ? "partial":"complete", omitted:approval ? ["assets/approval.png · Arquivo binário"] : [],
          inputTokens:750,outputTokens:110,findings:approval ? [{...details,position:{oldPath:path,newPath:path,side:side as "new",line}}] : [] };
        if(approval && params.has("publish"))run.findings.push({
          impact:"A comparação anterior dispensava aprovação no valor exato.",
          evidence:"A remoção altera o comportamento no limite.",
          suggestion:"Podemos cobrir esse caso com um teste de regressão?",
          test:"Compare um pedido no limite antes e depois da alteração.",
          position:{oldPath:path,newPath:path,side:"old",line:43}
        });
        const {question,card}=a.request ?? {};
        if (card) {
          if (params.get("diff")==="badkey") return Promise.reject("context_key");
          if (card.grant!==permission(a.id,a.revision,card.key) || params.get("diff")==="cardchanged")
            return Promise.reject("context_changed");
          run.card={key:card.key,grant:card.grant};
        }
        if (question) {
          run.findings=[];
          const answer = !approval ? "Confira se a segunda filial recebe as preferências. A chamada de gravação mudou na linha 14."
            : /reproduzir/i.test(question) ? "1. Configure o limite do comprador em **100**.\n2. Crie um pedido de **100**.\n3. Confira se a aprovação extra é solicitada. A condição atual inclui o valor do limite."
            : /que teste/i.test(question) ? demoClaude.privateAnswer.structured_output.answer
            : card ? "O requisito deixa passar pedidos iguais ao limite. Na linha 43, `>=` exige aprovação também nesse caso. **Sugestão** · use `>` e teste o valor exato."
            : demoClaude.privateAnswer.structured_output.answer;
          run.turn={question,answer};
        }
        return new Promise((resolve,reject)=>setTimeout(()=>{
          if (cancelledRuns.delete(a.runId)) { reject("interrupted"); return; }
          if (params.get("diff")==="ended" && a.id === "p1/4821") {
            demoRuns.unshift({...run, state:"not_requested", findings:[], inputTokens:null, outputTokens:null});
            reject("not_requested");
            return;
          }
          if (params.get("diff")==="revoked") { reject("denied"); return; }
          if (params.get("diff")==="malformed") { reject("malformed"); return; }
          demoRuns.unshift(run);
          resolve(run);
        },900));
      }
      case "cancel_review_run":
        if(investigationMode==="held-unconfirmed"){
          window.dispatchEvent(new Event("preview-cancel-"+a.runId));
          return null;
        }
        cancelledRuns.add(a.runId);
        return null;
      case "set_review_done":
        if (a.done) completed.add(a.id);
        else completed.delete(a.id);
        return null;
      case "gitlab_status":
        if(failure==="hold-profile")return new Promise(resolve=>{
          (window as any).__releaseIdentity=()=>resolve({userId:7,username:"renewed",scopes:["api"]});
        });
        if(failure==="gitlab_status:no-token")return null;
        if(failure==="gitlab_status:offline")throw "offline";
        if (params.has("account-error")) throw "Conta indisponível";
        return vitrine || params.has("disconnected") ? null : { userId:failure==="other-profile"?8:7, username: failure==="renewed"?"renewed":"joao", name: "João", scopes: [has("comentarios") ? "api" : "read_api"], expiresAt: null };
      case "my_loose_mrs":
        if (params.has("sem-mrs-soltos")) throw "offline";
        return later({ list: demo ? [looseMr(MOCK_SHA)] : [], partial: false });
      case "my_mr_page": {
        if (params.has("mr-falha")) throw "GitLab respondeu 502";
        const task = (store.sessions as any[]).find((x) => (window as any).__review?.(x.branch)?.number === a.iid);
        const mr = a.iid === 409 ? looseMr(MOCK_SHA).change : { headSha: MOCK_SHA, ...(window as any).__review(task.branch) };
        return later(mrPage(mr, task?.branch ?? "ajuste-log", "João Teixeira"));
      }
      case "gitlab_reply":
        if (params.has("hold-reply")) return new Promise((resolve, reject) => {
          (window as any).__resolveReply = resolve;
          (window as any).__rejectReply = reject;
        });
        return `Respostas enviadas no MR: ${(a.replies as { thread: string; resolve: boolean }[]).map((r) => r.thread + (r.resolve ? " (resolvido)" : "")).join(", ")}.`;
      case "mepro_report_options": {
        const q = a.query as OptionQuery;
        const fault = params.get("listas");
        if (fault === "empty") return [];
        if (fault) return Promise.reject({ code: fault });
        return later(reportGroups(q));
      }
      case "cancel_report":
        return null;
      case "read_report_snapshot": {
        const error = params.get("relatorio") ?? (calls[cmd] > 1 && params.has("refresh-fails") ? "incomplete" : null);
        if (error) return Promise.reject({ code: error });
        const request = a.request as FixedReport;
        const now = Date.now();
        const mine = request.kind === "myHygiene";
        const projects = mine ? request.projectCodes : request.selection.projectCodes;
        const source = mine ? myReportCards : reportTeams.get(request.selection.team) ?? [];
        const rows = source.filter(row => projects.includes(row.project) &&
          (request.types.mode === "include") === request.types.values.includes(row.type)
        ).map(row => ({
          ...row,
          updatedAt: new Date(now - (demoTeam.checkedAt - Date.parse(row.updatedAt))).toISOString(),
          ...(mine ? { team: myTeamFor(row.key),
            sprint: row.key === "DEMO-12" || row === paymentsCard ? row.sprint : "", blocked: undefined } :
            request.groupBy === "assignee" ? { assignee: row.project === "ALFA" ? "Ana Demo" : "Caio Demo" } : {}),
        }));
        const data = { rows, total: rows.length, checkedAt: now, sprintCountsVerified: !mine,
          readCount: mine ? projects.length : 3 };
        const facts = routineFacts(buildTeamReport(data, request, now), mine);
        return later({ ...data, routine:{ revision:a.id, facts } });
      }
      case "claim_reminder": return true;
      case "routine_agenda": {
        if(!EDITION.mepro) return Promise.reject("denied");
        const {op,id,plan}=a.cmd;
        if(op==="list"){
          if(params.has("agenda-errors") && !pendingLists++) throw "busy";
          return later(structuredClone(blockedAgenda?[{id:"blocked",blocked:true},...scheduled]:scheduled));
        }
        if(op==="tick" && params.has("agenda-retry") && !attempts++)throw "busy";
        if(op==="stop" && id==="blocked")blockedAgenda=false;
        if(op==="stop") scheduled=scheduled.filter(j=>j.id!==id);
        if(op==="add"){
          if(plan.request.kind!=="myHygiene")return Promise.reject("invalid");
          scheduled.push({id:crypto.randomUUID(),at:0,checked:0,state:"ready",plan});
        }
        const row=scheduled.find(j=>j.id===id);
        if(row){
          row.at=Date.now();row.checked=row.at;
          if(op==="execute" && params.has("agenda-errors") && !attempts++){
            row.state="limited";row.pending="retry";
            return later(null);
          }
          if(op==="dismiss"){row.state="dismissed";row.pending=null;}
          else if(op==="tick" && row.plan.mode==="ask"){row.state="ask";row.pending=crypto.randomUUID();}
          else {
            row.pending=null;row.state="done";
            return later({facts:{"Itens de trabalho":4,"Sem time":1},brief:row.plan.writing?{omitted:0,lines:[{source:"Sem time",text:"Quais itens precisam de um time?"}]}:undefined});
          }
        }
        return later(null);
      }
      case "compose_report": {
        const scenario = params.get("routine");
        const lines = [{ source:"Itens de trabalho", text:"Qual entrega precisa de uma decisão hoje?" }];
        const partial = scenario === "partial";
        return later({ lines, omitted:partial ? 1 : 0 }, partial ? undefined : scenario ?? undefined)
          .then(brief => cancelledRuns.has(a.runId) ? Promise.reject("cancelled") : brief);
      }
      case "mepro_status":
        return true;
      // ?saved: a lista do disco aparece antes, e a leitura só chega com window.__releaseCards().
      case "mepro_kept_cards":
        return params.has("saved") ? { at: Date.now() - 26 * 3_600_000, cards: [{ key: "PF-8860", titulo: "[loja-web] Cupom guardado", status: "To Do", sprint: null, paiKey: null }] } : null;
      // window.__changes: o que o feed traz na próxima conferência. window.__feedFails: a resposta de erro.
      case "mepro_changes": {
        const items = a.skip ? [] : ((window as any).__changes ?? []);
        if ((window as any).__feedFails) return Promise.reject((window as any).__feedFails);
        if (!a.skip) (window as any).__changes = [];
        return { connection: 1, cursor: "9-9", done: true, items: items.map((c: any) => ({ fields: true, parent: null, owner: null, ...c })) };
      }
      case "mepro_cards":
      case "mepro_my_cards": {
        const cards = [
          ...OWN_CARDS,
          ...(a.keys ? hierarchy : [byKey["PI-6024"], ...(params.has("cards") ? [...MY_CARDS, byKey["PF-94533"]] : [])]),
        ]
          .map((c) => ({ ...c, status: params.has("qa-auto") && c.key === "PF-1234" ? "Return QA" : moved[c.key] ?? c.status }))
          .map((c) => (moved[c.key] ? { ...c, statusCategoria: categoryOf(c.status) } : c))
          .filter((c) => !a.keys || a.keys.includes(c.key));
        if (cmd === "mepro_cards") return { connection: 1, cards };
        const mine = { connection: 1, cards: cards.map((c) => ({ ...c, sprint: MY_READ[c.key]?.sprint ?? null, updatedAt: MY_READ[c.key] ? new Date(Date.now() - MY_READ[c.key].hours * 3_600_000).toISOString() : null })) };
        return params.has("saved") ? new Promise((resolve) => { (window as any).__releaseCards = () => resolve(mine); }) : mine;
      }
      case "mepro_ancestors": {
        const out: any[] = [];
        for (let next = a.keys as string[]; next.length; next = out.flatMap((c) => (c.paiKey && !out.some((x) => x.key === c.paiKey) ? [c.paiKey] : []))) out.push(...next.map((k) => byKey[k]).filter((c) => c && !out.includes(c)));
        return out;
      }
      // O último comentário de cada card: um de outra pessoa vira novidade.
      case "mepro_card_news":
        return params.has("cards") ? ([["PF-94533", "Paula Nunes", 3, 2], ["PF-8811", "João Teixeira", 1, 0], ["PF-1234", "João Teixeira", 2, 0], ["PI-6037", "João Teixeira", 5, 1], ["PF-8902", "", 0, 1], ["PF-8770", "João Teixeira", 4, 3]] as const)
          .map(([key, author, n, files]) => ({ key, author, at: author && newsAt, body: key === "PF-94533" ? "Retorno QA Com vírgula no nome do fornecedor, as colunas saem deslocadas no arquivo." : author && "Pode testar pela cotação de exemplo.", comments: { n, more: n === 5 }, files: { n: files, more: false } })) : [];
      case "mepro_deployed":
        return { state: "unknown" };
      case "mepro_transitions":
        return ["To Do", "In Development", "Code Review", "Revisão de Código", "Waiting for Build", "Ready for Testing", "Return QA", ...(a.key === "PF-8902" ? [] : ["Concluído"])];
      // window.__failMove = "msg": o ME.PRO recusa a mudança.
      case "mepro_transition":
        if ((window as any).__failMove) throw (window as any).__failMove;
        return (moved[a.key] = a.status);
      case "mepro_issue":
        if ((window as any).__failIssue) throw (window as any).__failIssue;
        if (!byKey[a.key]) throw `ME.PRO: card ${a.key} não encontrado`;
        return byKey[a.key];
      // window.__failPart = "comments" | "files" | "links" | "dev" | "fields": a parte que o ME.PRO não entrega.
      case "mepro_card_page": {
        const card = byKey[a.key];
        if ((window as any).__failCard) throw (window as any).__failCard;
        if (!card) throw `ME.PRO: card ${a.key} não encontrado`;
        const full = a.key === "PF-94533";
        const page = {
          card: { ...card, status: moved[a.key] ?? card.status, updatedAt: MY_READ[a.key] ? new Date(Date.now() - MY_READ[a.key].hours * 3_600_000).toISOString() : null },
          version: version[a.key] ?? 1,
          can: (window as any).__can ?? { title: true, description: true, assignee: true, sprint: true, files: true },
          mentions: [{ token: "[~pessoa:7]", name: "@Paula Nunes" }],
          fields: { reporter: "Carla Dias", sprint: sprintOf[a.key] ?? MY_READ[a.key]?.sprint ?? null, team: "Compras" },
          comments: { more: a.key === "PF-94533", list: [
              ...(posted[a.key] ?? []),
              ...(a.key === "PF-94533" ? [
                { author: "Paula Nunes", at: newsAt, body: "Retorno QA\nCom vírgula no nome do fornecedor, as colunas saem deslocadas no arquivo." },
                { author: "Rafael Costa", at: "2026-12-22T12:05:00Z", body: "MR no ar no trunk, pode testar." },
              ] : a.key === "PF-94532" ? [{ author: "Rafael Costa", at: "2026-12-21T14:00:00Z", body: "Vale também para a cotação aberta por API." }] : []),
            ] },
          files: { more: false, list: (attached[a.key] ?? []).concat(full ? [{ id: "f1", name: "cotacao-exemplo.xlsx", author: "Carla Dias", at: "2026-12-21T14:02:00Z" }, { id: "f2", name: "colunas-deslocadas.png", author: "Paula Nunes", at: "2026-12-23T17:19:00Z" }] : []) },
          links: [...(full ? ["PF-94532"] : []), ...(linked[a.key] ?? [])].map((key) => ({ key, title: byKey[key]?.titulo ?? "", card: byKey[key] ?? null })),
          dev: { more: false, list: full || a.key === "PF-8811" ? [
            { kind: "branch", project: "g/service-sheet-api", state: "", title: `feature/${a.key}`, url: "", at: "", iid: null, place: null },
            { kind: "mr", project: "g/service-sheet-api", state: "merged", title: "Flag Emissor", url: "https://gitlab.com/g/service-sheet-api/-/merge_requests/409", at: "2026-12-22T11:00:00Z", iid: 409, place: null },
            ...(full ? [] : [{ kind: "deploy", project: "g/service-sheet-api", state: "successful", title: "trunk", url: "", at: "2026-12-22T12:00:00Z", iid: null, place: "trunk" }]),
          ] : [] },
        };
        return later({ ...page, ...((window as any).__failPart ? { [(window as any).__failPart]: null } : {}) });
      }
      case "mepro_card_history": {
        if ((window as any).__failHistory) throw (window as any).__failHistory;
        const change = (field: string, author: string, at: string, from = "", to = "") => ({ field, action: "update", from, to, author, at });
        return later({ more: false, list: [
          change("status", "Paula Nunes", "2026-12-23T17:21:00Z", "Ready for Testing", "Return QA"),
          change("comment", "Paula Nunes", "2026-12-23T17:20:00Z"),
          change("attachment", "Paula Nunes", "2026-12-23T17:19:00Z", "", "colunas-deslocadas.png"),
          change("status", "João Teixeira", "2026-12-22T12:04:00Z", "Code Review", "Ready for Testing"),
          change("description", "Carla Dias", "2026-12-21T14:10:00Z"), change("description", "Carla Dias", "2026-12-21T14:06:00Z"),
          change("assignee", "Carla Dias", "2026-12-21T14:03:00Z", "", "João Teixeira"),
          change("issue", "Carla Dias", "2026-12-21T14:00:00Z"),
        ] });
      }
      case "mepro_file_url":
        return `https://example.com/${a.id}`;
      // window.__clash = (card) => {…}: outra pessoa mexe no card antes de gravar. window.__failEdit = "msg": o ME.PRO recusa.
      case "mepro_edit_card": {
        const card = byKey[a.key];
        const meddle = (window as any).__clash;
        if (meddle) { meddle(card); version[a.key] = (version[a.key] ?? 1) + 1; (window as any).__clash = null; }
        if ((window as any).__failEdit) throw (window as any).__failEdit;
        if (a.version !== (version[a.key] ?? 1)) throw "conflict";
        version[a.key] = a.version + 1;
        if (a.field === "title") card.titulo = a.value;
        if (a.field === "description") card.descricao = a.value;
        if (a.field === "assignee") card.responsavelNome = a.value;
        if (a.field === "sprint") sprintOf[a.key] = a.value;
        return later(null);
      }
      case "mepro_people":
        return later(["Carla Dias", "Carlos Prado", "Paula Nunes", "Pedro Lima"].filter((n) => n.toLowerCase().includes(a.term.toLowerCase())));
      case "mepro_card_sprints":
        return later([...new Set(Object.values(MY_READ).flatMap((r) => r.sprint ?? [])), "[Fiscal] Sprint 3 - Q4/2026"]);
      case "mepro_attach":
        if ((window as any).__failAttach) throw (window as any).__failAttach;
        (attached[a.key] ??= []).push({ id: `n${attached[a.key].length}`, name: a.path.split("/").pop(), author: "João Teixeira", at: new Date().toISOString() });
        return later(null);
      case "mepro_link":
        if (!byKey[a.other]) throw `ME.PRO: card ${a.other} não encontrado`;
        (linked[a.key] ??= []).push(a.other);
        return null;
      case "mepro_children":
        return hierarchy.filter((c) => c.paiKey === a.key);
      case "mepro_tree": {
        // ?tree-failed, ?tree-slow e ?tree-empty: a leitura das histórias falha, demora ou não traz nenhuma.
        if (params.has("tree-failed")) throw "ME.PRO: sem resposta";
        if (params.has("tree-slow")) return new Promise(() => {});
        if (params.has("tree-empty")) return [];
        const kids = hierarchy.filter((c) => c.paiKey === a.key);
        // A árvore, as listas e o detalhe refletem a mesma transição confirmada.
        return [...kids, ...hierarchy.filter((c) => kids.some((k) => k.key === c.paiKey))]
          .map(c => moved[c.key] ? { ...c, status: moved[c.key], statusCategoria: categoryOf(moved[c.key]) } : c);
      }
      case "mepro_docs":
        return "Doc do PDD: regras de obrigatoriedade por nível.";
      // window.__slow = ms: segura a resposta (ver as etapas da aba que está abrindo).
      case "mepro_bug_task":
        return later({ ...mc("PF-94999", "Tarefa", "tarefa", a.bug, `[${a.project}] ${a.title}`) });
      // window.__failAttach = "msg": a cópia dos anexos falha (nada é copiado). As cópias ficam em window.__attached.
      case "pdd_attach":
        if ((window as any).__failAttach) throw (window as any).__failAttach;
        ((window as any).__attached ??= []).push({ key: a.key, paths: a.paths });
        return (a.paths as string[]).map((p) => `anexos/${p.split(/[\\/]/).pop()}`);
      // Resposta das ferramentas do MCP do app (ex.: create_task): fica em window.__mcpReplies.
      case "mcp_claim":
      case "mcp_current":
        return !(window as any).__expiredCall;
      case "mcp_respond":
        ((window as any).__mcpReplies ??= []).push({ requestId: a.requestId, ok: a.ok, text: a.text });
        return null;
      case "pdd_prepare":
        return `C:/Users/joao/AppData/Local/ME.Maestro/pdd/${a.key}`;
      case "github_status":
        return { username: vitrine ? "ana-dev" : "jpst-dev", name: null, scopes: [], expiresAt: null };
      case "jira_connect":
      case "jira_status":
        return { username: "ana@exemplo.com", name: vitrine ? "Ana" : "João", scopes: [], expiresAt: null };
      case "jira_issue":
        return { key: a.key, title: "Login com SSO quebra no Safari", body: "Passos para reproduzir…", url: `https://acme.atlassian.net/browse/${a.key}`, kind: "Bug", status: "To Do" };
      case "repo_issue":
        return { key: `#${a.number}`, title: "Exportar faturas em CSV", body: "Detalhes", url: "https://github.com/x/y/issues/1", kind: "enhancement", status: "open" };
      case "review_status":
        if (params.has("redirect-lookup") && a.branch === "feature/PI-6037")
          throw "GitLab respondeu 301. Confira o endereço do GitLab em Configurações e o origin do projeto.";
        if (params.has("failed-lookup") && a.branch === "feature/PI-6037" && !calls.failedLookup) {
          calls.failedLookup = 1;
          throw "Leitura interrompida";
        }
        const review = ((r: any) => r && {
          headSha: MOCK_SHA,
          gitlab: r.provider === "gitlab" ? {
            role: "self", accountId: 7, project: "g/r",
            projectId: params.has("automacoes") || params.has("baseNotice") ? 101 + projects.findIndex(p => p.id === (store.sessions as any[])?.find(s => s.cwd === a.path)?.projectId) : 17,
            instance: a.gitlabUrl,
            iid: r.number, branch: a.branch, targetBranch: r.targetBranch, headSha: r.headSha ?? MOCK_SHA, mergeCommitSha: null,
          } : undefined, ...r,
        })((window as any).__review?.(a.branch) ?? null);
        const result = { cr: review, originId: vitrine ? "demo-shop" : "demo-frs" };
        if (params.has("pending-lookup") && a.branch === "feature/PI-6037" && !(window as any).__releaseLookup)
          return new Promise(resolve=>{ (window as any).__releaseLookup = () => resolve(result); });
        return result;
      case "mepro_comment":
        if ((window as any).__failComment) throw (window as any).__failComment;
        (posted[a.key] ??= []).unshift({ author: "Ana Souza", at: new Date().toISOString(), body: a.body });
        return null;
      case "review_details":
      case "mepro_return_details":
        return "";
      case "teamcity_status":
        return { username: "joao", name: "João Teixeira", scopes: [], expiresAt: null };
      case "jenkins_status":
        return { username: "joao", name: "joao", scopes: [], expiresAt: null };
      case "build_status":
        return { builds: (window as any).__builds?.(a.branch) ?? [], error: null };
      case "build_details":
        return "## TeamCity \"MeWeb Build\" falhou\nhttps://tc/981";
      case "git_branches":
        return ["main", "develop"];
      // A branch da sessão salva (o quadro relê a cada atualização); senão develop.
      case "git_branch":
        if (a.path === lastWorktree && lastBranch) return lastBranch;
        return (store.sessions as any[] | undefined)?.find((x) => x.cwd === a.path)?.branch ?? "develop";
      case "repo_config_read":
        return null;
      case "orca_config_read":
        // O meweb de exemplo tem orca.yaml e .worktreeinclude.
        return !params.has("new-worktree") && a.repo.includes("meweb")
          ? { found: true, setup: "dotnet restore", archive: "docker compose down", waitForSetup: false, sharedDirectories: ["dotNET/packages"], include: [".env", ".vscode/settings.json"], warnings: [] }
          : { found: false, setup: null, archive: null, waitForSetup: false, sharedDirectories: [], include: [], warnings: [] };
      case "worktree_safety":
        // Vitrine: a sessão mergeada (DS-31) está limpa, a não ser com ?arquivar-risco.
        if (vitrine && String(a.path).includes("DS-31") && !params.has("arquivar-risco"))
          return { changeCount: 0, changes: [], unpushed: { count: 0, upstream: "origin/feature/DS-31-espacamento", commits: [] }, orphanCommits: 0, localFiles: [], localFilesComplete: true, errors: [] };
        if (vitrine && String(a.path).includes("DS-31"))
          return { changeCount: 1, changes: [{ status: " M", path: "tokens/spacing.json" }], unpushed: null, orphanCommits: 0, localFiles: [".env.local"], localFilesComplete: true, errors: [] };
        return {
          changeCount: 2,
          changes: [{ status: " M", path: "dotNET/Web/Login.aspx.cs" }, { status: "??", path: "docs/notas.md" }],
          unpushed: { count: 3, upstream: null, commits: ["a1b2c3d Corrige login com SSO", "d4e5f6a Ajusta testes", "0f9e8d7 Renomeia serviço"] },
          orphanCommits: 0,
          localFiles: [".env"],
          localFilesComplete: true,
          errors: [],
        };
      case "branch_check":
        return params.has("arquivar-risco") ? { exists: true, extra: 1, commits: ["9c1d2e3 Ajusta o gap do card"] } : { exists: true, extra: 0, commits: [] };
      case "branch_delete_merged":
        return true;
      case "worktree_identity":
        return { path: a.path, branch: a.branch };
      case "worktree_reserve":
        return "fixture-reservation";
      case "worktree_release":
      case "worktree_wait":
      case "worktree_remove":
        return null;
      // window.__failWorktree = "msg": a criação da worktree falha (ver o erro da aba).
      case "worktree_create":
        if ((window as any).__failWorktree) return later(null, (window as any).__failWorktree);
        lastWorktree = `C:/wt/${a.task}/${a.repo.split("/").pop()}`;
        if (params.has("new-worktree")) lastBranch = a.branch;
        return later({ path: lastWorktree, branch: a.branch, main: false,
          base:a.existing ? undefined : (a.base ?? "develop").replace(/^origin\//,"") });
      case "pty_spawn": {
        launches.set(a.id, a.launch);
        ((window as any).__spawns ??= []).push(a);
        if (a.shell) {
          setTimeout(() => emit("pty://output", { id: a.id, data: `PS ${a.cwd}> ` }), 50);
          return true;
        }
        const r = a.resume;
        // Aba do Codex: só o aviso do que abriria (a linha real tem hooks e MCP por -c).
        if (a.codex) {
          const args = [a.codex.model && `-m ${a.codex.model}`, a.codex.effort && `-c model_reasoning_effort="${a.codex.effort}"`].filter(Boolean).join(" ");
          setTimeout(() => emit("pty://output", { id: a.id, data: `\x1b[2m$ codex${r ? ` resume ${r.sessionId}` : ""} ${args} (+ hooks e MCP do Maestro)\x1b[0m\r\n\r\n\x1b[1m>_ OpenAI Codex\x1b[0m\r\n\x1b[2mdirectory: ${a.cwd}\x1b[0m\r\n\r\n› ` }), 50);
          if (a.codex.model) setTimeout(() => emit("pty://usage", { id: a.id, model: a.codex.model, modelId: a.codex.model, effort: a.codex.effort, contextPercent: null, fiveHour: null, sevenDay: null }), 120);
          return true;
        }
        // Concessão do PDD: o autoMode vai no --settings; aqui só o aviso.
        const grant = a.grant ? `\x1b[2m  --append-system-prompt "${a.grant.systemPrompt}"\x1b[0m\r\n\x1b[2m  autoMode.allow: ${a.grant.autoMode.allow.length} · hard_deny: ${a.grant.autoMode.hard_deny.length}\x1b[0m\r\n` : "";
        const text = r
          ? `\x1b[2m$ claude --resume ${r.sessionId}${r.model ? ` --model ${r.model}` : ""}${r.effort ? ` --effort ${r.effort}` : ""}${r.permissionMode ? ` --permission-mode ${r.permissionMode}` : ""}\x1b[0m\r\n${grant}\r\n` + banner(a.cwd)
          : grant + banner(a.cwd);
        const composer = params.has("automacoes") ? "\r\n──────\r\n❯ \r\n──────\x1b[1A\r\x1b[2C" : "";
        setTimeout(() => emit("pty://output", { id: a.id, data: text + composer }), 50);
        // ?vitrine&central: oito sessões, uma aprovação, um CI falho e um resultado novo.
        if (vitrine && params.has("central") && a.id === "v1") {
          setTimeout(async () => {
            await window.preview.chat("v1", true);
            await window.preview.permission("v1", "bash");
          }, 350);
        }
        if (vitrine && params.has("central") && a.id === "v7")
          setTimeout(() => window.preview.activity("v7", "finished", "Atualização concluída"), 350);
        if (r) setTimeout(async () => {
          await emit("pty://activity", { id: a.id, status: "idle", summary: null, tool: null, subagents: 0, error: null, claudeSession: r.sessionId });
          ((window as any).__resumed ??= []).push(a.id);
        }, 120);
        if (demo && DEMO[a.id]) setTimeout(DEMO[a.id], 400);
        return true;
      }
      case "__unused_pty_spawn":
        return null;
      case "pty_kill":
        if (params.has("stop-fails")) throw "Terminal ainda aberto";
        setTimeout(() => emit("pty://exit", { id: a.id, launch: a.launch }), 30);
        return null;
      case "pty_write": {
        // window.__writeFails = true recusa o que a pessoa manda ao terminal.
        if (!a.automatic && (window as any).__writeFails) throw "sessão não encontrada";
        if (a.automatic && automationsPaused) throw "As automações estão pausadas.";
        if (params.has("automacoes") && a.automatic) emit("pty://output", { id: a.id, data: a.data === "\r" ? "\r\x1b[K❯ " : "[texto colado]" });
        if (params.has("automacoes")) ((window as any).__ruleWrites ??= []).push({ id: a.id, data: a.data });
        // Shift+Tab: avança o modo e redesenha o rodapé, como o Claude Code.
        if (a.data === "\x1b[Z") {
          const cycle = ["default", "acceptEdits", "plan", "auto"];
          modeById[a.id] = cycle[(cycle.indexOf(modeById[a.id] ?? "default") + 1) % cycle.length];
          setTimeout(() => emit("pty://output", { id: a.id, data: footerLine(modeById[a.id]) }), 60);
          return null;
        }
        // "/model x" e "/effort x" mudam o que a statusLine simulada informa.
        const [cmd, value] = String(a.data).split(" ");
        const names: Record<string, string> = { fable: "Fable 5.2", opus: "Opus 5.5", sonnet: "Sonnet 5.5", haiku: "Haiku 5.5" };
        const u = (usageById[a.id] ??= { model: "Opus 5.5", effort: "medium" });
        if (cmd === "/model") u.model = names[value] ?? "Opus 5.5";
        else if (cmd === "/effort") u.effort = value === "auto" ? "medium" : value;
        else return null;
        emit("pty://output", { id: a.id, data: `${a.data}\r\n` });
        setTimeout(() => emit("pty://usage", { id: a.id, ...u }), 50);
        return null;
      }
      case "permission_respond":
        console.info("permission_respond", JSON.stringify(a));
        return true;
      case "permission_release":
        return null;
      case "chat_commands":
        return [
          { name: "meweb-setup", description: "Prepara a worktree do meweb", scope: "projeto" },
          { name: "release-notes", description: "Escreve as notas da versão", scope: "pessoal" },
        ];
      case "fs_find":
        return ["src/Controllers/PedidoController.cs", "src/Models/Cliente.cs", "src/Models/Pedido.cs"].filter((f) => f.toLowerCase().includes(String(a.query).toLowerCase()));
      case "worktree_list":
        return [{ path: a.repo, branch: "develop", main: true }];
      case "fs_list_dir":
        return a.dir
          ? [{ name: "App.tsx", path: `${a.dir}/App.tsx`, dir: false, ignored: false }, { name: "styles.css", path: `${a.dir}/styles.css`, dir: false, ignored: false }]
          : [
              { name: "src", path: "src", dir: true, ignored: false },
              { name: "node_modules", path: "node_modules", dir: true, ignored: true },
              { name: "package.json", path: "package.json", dir: false, ignored: false },
              { name: "README.md", path: "README.md", dir: false, ignored: false },
            ];
      // Branch comparada com a base, para os Detalhes (window.__gitSummary troca o exemplo).
      case "git_overlap": {
        const root = String(a.root);
        const repo = root.split("/").pop();
        const common = /LOJA-142|LOJA-138|PAG-57/.test(root);
        const partial = params.has("partial") && root.includes("PAG-57");
        return later({ repo, root, head: (window as any).__head?.(root) ?? MOCK_SHA, base: partial ? null : a.base ?? "develop", complete: !partial,
          ignoreCase: true, paths: common ? ["src/Services/PedidoService.cs"] : [] });
      }
      case "git_summary":
        if (params.has("failed-summary")) throw "Git indisponível";
        return (window as any).__gitSummary ?? {
          base: a.base ?? "develop", counted:true,
          branch:a.root === lastWorktree && lastBranch ? lastBranch : (store.sessions as any[] | undefined)?.find(s=>s.cwd===a.root)?.branch ?? "develop",
          headSha:MOCK_SHA,baseSha:"b".repeat(40),baseRef:"refs/remotes/origin/" + (a.base ?? "develop"),
          ahead: 3,
          behind: params.has("baseNotice") ? 2 : 1,
          files: vitrine ? [
            { path: "src/Controllers/PedidoController.cs", added: 64, removed: 21 },
            { path: "src/Models/Cliente.cs", added: 18, removed: 6 },
            { path: "tests/PedidoControllerTests.cs", added: 46, removed: 0 },
            { path: "docs/contrato.md", added: 0, removed: 10 },
          ] : [
            { path: "src/Frete/CalculoFrete.cs", added: 61, removed: 27 },
            { path: "src/Controllers/PedidoController.cs", added: 42, removed: 8 },
            { path: "tests/Frete/CalculoFreteTests.cs", added: 25, removed: 0 },
            { path: "src/Frete/Arredondamento.cs", added: 0, removed: 2 },
          ],
        };
      case "git_local_stats":
        return { prefix:"", files:Object.entries(changedFiles).map(([path, f]) => ({
          path, status:f.status, added:null, removed:null,
        })) };
      case "git_committed_changes":
        return {
          revision: {branch:a.branch, base:a.base ?? "develop", baseRef:"refs/heads/" + (a.base ?? "develop"),
            headSha:MOCK_SHA, baseSha:"b".repeat(40), mergeBaseSha:"c".repeat(40)},
          files:[{ path:Object.keys(changedFiles)[0], status:"M", added:1, removed:1 }],
        };
      case "git_committed_file":
        return {kind:"text",before:"// Versão anterior\n",after:"// Versão na branch\n"};
      case "git_head_file":
        return changedFiles[String(a.path)]?.head ?? null;
      case "git_changes":
        return Object.entries(changedFiles).filter(([path]) => !committed.has(`${a.root}:${path}`)).map(([path, f]) => ({ path, status: f.status }));
      // ask/message: guarda o texto em window.__dialogs e responde "sim".
      case "plugin:dialog|message":
        ((window as any).__dialogs ??= []).push(a.message);
        return (window as any).__dialogNo ? "No" : (a.buttons?.OkCancelCustom?.[0] ?? "Yes");
      case "plugin:dialog|ask":
        return true;
      case "plugin:dialog|open":
        // "+" do chat pede vários arquivos; os outros usos escolhem uma pasta.
        if (String(a.options?.title).startsWith("Escolha o arquivo")) return (window as any).__cancel ? null : "C:/Users/exemplo/tela-corrigida.png";
        return a.options?.multiple ? ["C:/wt/PI-6034/meweb/src/Controllers/PedidoController.cs", "C:/Users/joao/Desktop/print do erro.png"] : "C:/www";
      case "shell_output_tail":
        return "Restaurando pacotes…\nCompilando meweb.Tests.csproj\n  meweb -> C:\\repos\\meweb\\bin\\Debug\\meweb.dll\n  42 avisos";
      case "chat_save_image":
        return `C:/tmp/claude-workspace/images/${a.session}/1.${a.ext}`;
      case "repos_scan":
        return {
          isRepo: false,
          truncated: false,
          repos: ["admin-panel", "loja-web", "meweb", "service-sheet-api", "clientes/acme-site", "clientes/acme-api", "estudos/rust-cli"].map(
            (rel) => ({ path: `C:/${rel.startsWith("clientes") || rel.startsWith("estudos") ? "www" : rel === "meweb" || rel === "service-sheet-api" ? "repos" : "www"}/${rel}`, name: rel.split("/").pop(), relative: rel }),
          ),
        };
      case "env_check": {
        const mode = params.get("ambiente");
        // ?ambiente=erro: a conferência falha (a pessoa pode pular e seguir).
        if (mode === "erro") throw "Não foi possível conferir o ambiente.";
        const noClaude = mode === "sem-claude";
        return {
          os: "windows x86_64 · Microsoft Windows [versão 10.0.26100.2605]",
          claude: noClaude ? null : { version: "2.1.326 (Claude Code)", path: "C:\\Users\\ana\\.local\\bin\\claude.exe", needsRestart: false },
          login: noClaude ? null : { loggedIn: mode !== "sem-login", detail: mode === "sem-login" ? null : "ana@empresa.com" },
          git: noClaude ? null : { version: "git version 2.47.1.windows.1", path: null },
          gitBash: noClaude ? null : "C:\\Program Files\\Git\\bin\\bash.exe",
          longpaths: mode === "sem-login" ? null : !noClaude,
          gh: null,
          glab: null,
        };
      }
      case "env_open_terminal":
      case "env_enable_longpaths":
        return null;
      case "log_path":
        return "C:\\Users\\ana\\AppData\\Local\\com.maestro.me\\logs\\maestro.log";
      case "templates_read":
        return Object.fromEntries(Object.entries(templates).filter(([, t]) => t.trim()));
      // window.__templateError = { link: "msg" }: a leitura dessa origem falha (não é o mesmo que ausente).
      case "templates_state":
        return Object.fromEntries(
          TEMPLATE_ORIGINS.map((o) => {
            const error = (window as any).__templateError?.[o] ?? null;
            return [o, { text: error ? null : templateText(o), version: templateVersion(o), error }];
          }),
        );
      case "template_edit":
        if (!(String(a.origin) in templates)) setTemplate(String(a.origin), String(a.default));
        return null;
      // window.__failTemplateSave = "msg": a gravação falha e o "arquivo" fica como estava.
      case "template_save": {
        const o = String(a.origin);
        if (!TEMPLATE_ORIGINS.includes(o)) throw `Origem de modelo desconhecida: ${o}`;
        if (!String(a.text).trim()) throw "O modelo não pode ficar vazio. Para voltar ao texto do app, restaure o padrão.";
        if ((window as any).__failTemplateSave) throw (window as any).__failTemplateSave;
        if (templateVersion(o) !== a.expected) return { status: "conflict", text: templateText(o), version: templateVersion(o) };
        setTemplate(o, String(a.text));
        ((window as any).__templateSaves ??= []).push({ origin: o, text: a.text });
        return { status: "done", version: templateVersion(o) };
      }
      case "template_reset": {
        const o = String(a.origin);
        if (a.expected != null && templateVersion(o) !== a.expected) return { status: "conflict", text: templateText(o), version: templateVersion(o) };
        setTemplate(o, null);
        return { status: "done", version: "absent" };
      }
      // Revisão e entrega (commit, push, PR/MR): as chamadas ficam em window.__ship.
      case "ship_info":
        return {
          originId: vitrine ? "demo-shop" : "demo-frs",
          destination: vitrine ? {id:"demo-shop",label:"github.example.test/exemplo/loja-web"}
            : {id:"demo-frs",label:"gitlab.example.test/exemplo/frs"},
          provider: vitrine ? "github" : "gitlab",
          branches: vitrine ? ["main", "develop", "LOJA-142-desconto"] : ["master", "develop"],
          remoteDefault: vitrine ? "main" : "master",
          repo: vitrine ? "loja-web" : String(a.root).split("/").pop(),
          added: 18,
          removed: 4,
          lastSubject: "Ajusta o total do pedido",
        };
      case "git_commit_all":
      case "git_push":
      case "change_request_open":
        ((window as any).__ship ??= []).push({ cmd, ...a });
        // window.__shipStale = true simula um arquivo novo depois da conferência.
        if (cmd === "git_commit_all" && (window as any).__shipStale) throw "Os arquivos mudaram desde que você conferiu. Confira a lista de novo antes de commitar.";
        // window.__pushFails = true recusa o envio: o commit fica só no computador.
        if (cmd === "git_push" && (window as any).__pushFails) throw "O push falhou: sem conexão com o servidor";
        if (cmd === "git_commit_all") {
          for (const path of (a.paths as string[] | null) ?? Object.keys(changedFiles)) committed.add(`${a.root}:${path}`);
          return "abc1234";
        }
        if (cmd === "change_request_open")
          return { url: a.githubUrl && vitrine ? `https://github.com/exemplo/loja-web/pull/57` : "https://gitlab.com/g/r/-/merge_requests/12", created: true, note: null };
        return null;
      case "ship_snapshot":
        // window.__shipHold = true segura a conferência até window.__shipRelease().
        if ((window as any).__shipHold) return new Promise((done) => { (window as any).__shipRelease = () => done({ tree: "arvore-conferida", files: [] }); });
        return { tree: "arvore-conferida", files: Object.keys(changedFiles).map(path => ({ path, id: "100644 demo" })) };
      case "fs_read_file":
        if (changedFiles[String(a.path)]) {
          const { text } = changedFiles[String(a.path)];
          return { text, blob:"demo", encoding: "utf-8", mtime: 1, size: text.length, binary: false, tooLarge: false };
        }
        return { text: `// ${a.path}\nexport function exemplo() {\n  return "olá";\n}\n`, encoding: "utf-8", mtime: 1, size: 60, binary: false, tooLarge: false };
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);

declare global {
  interface Window {
    preview: {
      /** Chama create_task como um Claude chamaria; `extra` leva outros argumentos (ex.: { bug: "PF-94400" }) e `sessionId` diz de qual aba veio. */
      task: (project: string, name: string, from?: string, extra?: Record<string, unknown>, sessionId?: string) => Promise<void>;
      activity: (id: string, status: string, summary?: string, error?: string) => Promise<void>;
      /** Qualquer ferramenta do MCP do app, como o Claude da aba `sessionId` chamaria (ex.: mr_reply). */
      tool: (sessionId: string, tool: string, args: Record<string, unknown>) => Promise<void>;
      usage: (id: string, usage: Record<string, unknown>) => Promise<void>;
      /** Conversa de exemplo na sessão; `ask` deixa um pedido de aprovação na tela. */
      chat: (id: string, ask?: boolean) => Promise<void>;
      output: (id: string, data: string) => Promise<void>;
      /** Quantas saídas o terminal já teve. */
      outputs: (id: string) => number;
      /** Simula a edição do arquivo do modelo fora do app (null apaga o arquivo). */
      templateExternal: (origin: string, text: string | null) => void;
      /** Entradas da conversa (formato do pty://transcript), para testar o que é lido dela. */
      transcript: (id: string, entries: unknown[], reset?: boolean) => Promise<void>;
      /** Pedido segurado pelo hook (cartão novo): aprovação de comando ou pergunta. */
      permission: (id: string, kind: "bash" | "ask" | "single") => Promise<number>;
    };
  }
}

/** ?demo: como cada aba acorda (estado, resumo, modelo e limites de uso). */
const limits = (ctx: number, five: number, seven: number) => ({
  contextPercent: ctx, fiveHour: { usedPercentage: five, resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600 }, sevenDay: { usedPercentage: seven, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400 },
});
const DEMO: Record<string, () => void> = {
  // Maestro do PDD coordenando as abas.
  m1: () => {
    void window.preview.usage("m1", { model: "Fable 5.2", modelId: "claude-fable-5-2", effort: "high", ...limits(38, 46, 22) });
    const at = (uuid: string, minutes: number, type: string, content: unknown) => ({ type, uuid, timestamp: new Date(Date.now() - minutes * 60_000).toISOString(), message: { content } });
    const news = (text: string) => newsMessage("PI-5877", [{ key: text, text }])!;
    void window.preview.transcript("m1", [
      at("m-u1", 95, "user", maestroPrompt("PI-5877", null)),
      at("m-a1", 90, "assistant", [{ type: "text", text: "Li o PDD e as três histórias. Duas já têm tarefas abertas. A **PI-6025** pode esperar o contrato do nível." }]),
      at("m-u2", 60, "user", news("PI-6034: MR !418 aberto para revisão")),
      at("m-a2", 58, "assistant", [{ type: "text", text: "O contrato do nível já está publicado na API. Avisei a tarefa que depende dele." }]),
      at("m-a3", 57, "assistant", [{ type: "tool_use", id: "m-t1", name: "mcp__claude-workspace__send_to_session", input: { session: "r7", message: "A API já expõe o campo nivel. Use esse campo no lugar do cálculo local." } }]),
      at("m-r1", 57, "user", [{ type: "tool_result", tool_use_id: "m-t1", content: "Mensagem enviada ao Claude da sessão.", is_error: false }]),
      at("m-u3", 20, "user", news("PI-6034: 2 comentários abertos no MR !418 (Marina Lopes em FrsService.cs:142; Rafael Costa)")),
      at("m-a4", 18, "assistant", [{ type: "text", text: "Os comentários não mudam o contrato, então ninguém mais precisa parar. A história **PI-6025** já pode começar: uma tarefa na API e outra na tela." }]),
    ], true);
    if (!params.has("pdd")) return void window.preview.activity("m1", "working", "Coordenando 6 abas do PI-5877");
    void window.preview.activity("m1", "input", "Abrir as tarefas de PI-6025?");
    void emit("chat://permission", { id: ++permissionId, session: "m1", toolName: "AskUserQuestion", suggestions: null, toolInput: { questions: [{ header: "Tarefas", question: "Abrir as 2 tarefas de PI-6025?", multiSelect: false, options: [{ label: "Abrir", description: "Copiar os níveis entre filiais e Tela de filiais herdadas" }, { label: "Agora não", description: "Fica para depois da revisão" }] }] } });
  },
  // Pedido de aprovação na conversa (aparece em "Precisa de você").
  r1: () => {
    void window.preview.usage("r1", { model: "Opus 5.5", modelId: "claude-opus-5-5", effort: "high", ...limits(61, 48, 23), costUsd: 1.84, linesAdded: 42, linesRemoved: 9 });
    void window.preview.chat("r1", true).then(() => window.preview.permission("r1", "bash"));
  },
  r2: () => {
    void window.preview.usage("r2", { model: "Sonnet 5.5", modelId: "claude-sonnet-5-5", effort: "medium", ...limits(12, 47, 22) });
    void window.preview.activity("r2", "error", "Paginação da API", "Rate limit: tente de novo em 2 min");
  },
  r4: () => void window.preview.activity("r4", "finished", "Exportação em lote pronta; pode commitar"),
  r5: () => {
    void window.preview.usage("r5", { model: "Opus 5.5", modelId: "claude-opus-5-5", effort: "xhigh", ...limits(83, 48, 23), linesAdded: 120, linesRemoved: 34 });
    void window.preview.activity("r5", "working", "Separando a validação de rateio da de limite");
  },
  r6: () => {
    void window.preview.usage("r6", { model: "Opus 5.5", modelId: "claude-opus-5-5", effort: "high", ...limits(44, 48, 23) });
    if (params.has("pdd-steps")) return void window.preview.activity("r6", "finished", "FRS por nível entregue");
    void window.preview.activity("r6", "working", "Corrigindo os 2 testes do FrsService");
  },
  r7: () => void window.preview.activity("r7", "input", "Pergunta: qual nível de FRS vale para filiais?").then(() => window.preview.permission("r7", "ask")),
  b1: () => void window.preview.activity("b1", "finished", "Flag Emissor respeitada no meweb; MR aprovado"),
  b2: () => void window.preview.activity("b2", "working", "Investigando o pipeline que falhou"),
};

let permissionId = 0;

/** Modo de cada sessão no terminal simulado e a linha de rodapé do Claude Code. */
const modeById: Record<string, string> = {};
const FOOTER: Record<string, string> = {
  default: "⏸ manual mode on",
  acceptEdits: "⏵⏵ accept edits on (shift+tab to cycle)",
  plan: "⏸ plan mode on (shift+tab to cycle)",
  auto: "⏵⏵ auto mode on (shift+tab to cycle)",
};
const footerLine = (mode: string) => `\r\n${FOOTER[mode]}`;

window.preview = {
  task: (project, name, from = "", extra = {}, sessionId = "") =>
    emit("mcp://call", { requestId: ++mcpRequest, sessionId, tool: "create_task", args: { project, name, from, ...extra } }),
  tool: (sessionId, tool, args) => emit("mcp://call", { requestId: ++mcpRequest, sessionId, tool, args }),
  activity: (id, status, summary, error) =>
    emit("pty://activity", { id, status, summary: summary ?? null, tool: null, subagents: 0, error: error ?? null }),
  usage: (id, usage) => emit("pty://usage", { id, ...usage }),
  output: (id: string, data: string) => emit("pty://output", { id, data }),
  outputs: id => outputs.get(id) ?? 0,
  templateExternal: (origin, text) => {
    setTemplate(origin, text);
    // A tela relê os arquivos quando a janela volta a ter foco.
    window.dispatchEvent(new Event("focus"));
  },
  transcript: (id: string, entries: unknown[], reset = false) => emit("pty://transcript", { id, entries, reset }),
  permission: (id, kind) => {
    const toolInput: Record<string, unknown> =
      kind === "bash"
        ? { command: `git commit -am "${KEY} aplica desconto do cliente no total"`, description: "Commita a correção" }
        : {
            questions: [
              {
                question: "Onde aplicar o desconto do cliente?",
                header: "Desconto",
                multiSelect: false,
                options: [
                  { label: "Só nos itens (Recommended)", description: "Como diz o contrato.md; o frete fica como está." },
                  { label: "Itens e frete", description: "Muda o total cobrado de quem tem frete." },
                  { label: "Só no frete", description: "Raro; só se o card pedir." },
                ],
              },
              {
                question: "Quais testes devo rodar antes de commitar?",
                header: "Testes",
                multiSelect: true,
                options: [{ label: "Unitários" }, { label: "Integração" }, { label: "Ponta a ponta" }],
              },
            ],
          };
    if (kind === "single") toolInput.questions = [{
      question: "Qual regra usar na filial sem configuração?",
      options: [{ label: "Herdar os níveis da matriz" }, { label: "Exigir configuração própria da filial" }, { label: "Manter o comportamento atual" }],
    }];
    const suggestions = kind === "bash" ? [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }], behavior: "allow", destination: "localSettings" }] : null;
    const requestId = ++permissionId;
    return emit("chat://permission", { id: requestId, session: id, toolName: kind === "bash" ? "Bash" : "AskUserQuestion", toolInput, suggestions }).then(() => requestId);
  },
  chat: async (id, ask = true) => {
    const root = (store.sessions as any[] | undefined)?.find((s) => s.id === id)?.cwd ?? lastWorktree;
    let minute = 0;
    const t0 = Date.now() - 40 * 60_000;
    const t = (uuid: string, type: string, content: unknown) => ({ type, uuid, timestamp: new Date(t0 + (minute += 3) * 60_000).toISOString(), message: { content } });
    const entries = [
      t("u1", "user", "O total do pedido está ignorando o desconto do cliente. Corrige e roda os testes."),
      t("a1", "assistant", [{ type: "thinking", text: "O total vem do PedidoController; vou ver onde o desconto é calculado." }]),
      t("a2", "assistant", [{ type: "text", text: "Achei a causa: `PedidoController.Total()` soma os itens mas não aplica `Cliente.Desconto`." }]),
      t("a3", "assistant", [{ type: "tool_use", id: "t1", name: "Grep", input: { pattern: "Desconto", path: `${root}/src` } }]),
      t("a4", "assistant", [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: `${root}/src/Models/Cliente.cs` } }]),
      t("a5", "assistant", [{ type: "tool_use", id: "t3", name: "Edit", input: { file_path: `${root}/src/${vitrine ? "Controllers" : "Pedidos"}/PedidoController.cs`, old_string: "public decimal Total() => Itens.Sum(i => i.Preco * i.Qtd);", new_string: "public decimal Total() =>\n    Itens.Sum(i => i.Preco * i.Qtd)\n    * (1 - Cliente.Desconto);" } }]),
      t("a6", "assistant", [{ type: "tool_use", id: "t4", name: "Bash", input: { command: "dotnet test" } }]),
      t("r1", "user", [
        { type: "tool_result", tool_use_id: "t1", content: "src/Models/Cliente.cs:12\nsrc/Models/Pedido.cs:30", is_error: false },
        { type: "tool_result", tool_use_id: "t2", content: "public class Cliente { … }", is_error: false },
        { type: "tool_result", tool_use_id: "t3", content: "ok", is_error: false },
        { type: "tool_result", tool_use_id: "t4", content: "Aprovado! Com falha: 0, Aprovado: 128", is_error: false },
      ]),
      t("a7", "assistant", [{ type: "tool_use", id: "t5", name: "TodoWrite", input: { todos: [
        { content: "Aplicar o desconto no total", status: "completed" },
        { content: "Teste para o caso com desconto", status: "in_progress", activeForm: "Escrevendo o teste do desconto" },
        { content: "Commitar com a chave do card", status: "pending" },
      ] } }]),
      t("r2", "user", [{ type: "tool_result", tool_use_id: "t5", content: "ok", is_error: false }]),
      t("a8", "assistant", [{ type: "text", text: "Testes passando (128). Vou adicionar um teste para o caso de desconto e commitar:\n\n```csharp\npublic decimal Total() => Itens.Sum(i => i.Preco * i.Qtd) * (1 - Cliente.Desconto);\n```" }]),
      t("u2", "user", "O frete também deveria ter o desconto do cliente? Confere a regra no contrato antes de mexer."),
      t("a10", "assistant", [{ type: "text", text: "Não: pelo **contrato.md**, o desconto vale só para os itens. O frete fica como está." }]),
      t("u3", "user", "Beleza. Commita com a chave do card."),
      t("a9", "assistant", [{ type: "tool_use", id: "t6", name: "Bash", input: { command: `git commit -am "${KEY} aplica desconto do cliente no total"` } }]),
    ];
    await emit("pty://transcript", { id, reset: true, entries: ask ? entries : entries.slice(0, -1) });
    await emit("pty://output", { id, data: footerLine((modeById[id] ??= "default")) });
    if (ask) {
      const box = [
        "",
        "╭──────────────────────────────────────────────────────────────╮",
        "│ Bash command                                                  │",
        `│   git commit -am "${KEY} aplica desconto do cliente no total" │`,
        "│ Do you want to proceed?                                       │",
        "│ ❯ 1. Yes                                                      │",
        "│   2. Yes, and don't ask again for git commit commands in      │",
        vitrine ? "│      C:\\wt\\LOJA-142\\loja-web                               │" : "│      C:\\wt\\PF-123\\meweb                                     │",
        "│   3. No, and tell Claude what to do differently (esc)         │",
        "╰──────────────────────────────────────────────────────────────╯",
      ];
      await emit("pty://output", { id, data: box.join("\r\n") });
      await emit("pty://activity", { id, status: "input", summary: "Corrigir desconto no total", tool: "Bash", subagents: 0, error: null, permissionMode: "default" });
    } else {
      await emit("pty://activity", { id, status: "working", summary: "Corrigir desconto no total", tool: "Bash", subagents: 0, error: null, permissionMode: "acceptEdits" });
    }
  },
};
