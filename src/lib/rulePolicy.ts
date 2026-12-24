import type { AutomationGroup } from "./automations";
import type { FeedbackMode } from "./feedback";

export const actions = {
  notify: "Avisar em Tarefas", privateReview: "Analisar automaticamente em privado", sessionRequest: "Propor pedido à sessão",
  transition: "Propor mudança de status", suggestArchive: "Sugerir arquivamento",
};
export const fields = {
  pdd: "PDD", prefix: "Prefixo da branch", author: "Autor do MR", label: "Label do MR",
  status: "Status do card", target: "Branch de destino",
};
export type Field = keyof typeof fields;
export type Action = keyof typeof actions;
const mr = ["pdd","prefix","label"] as const;
const review = [...mr,"author","status"] as const;
const card = ["pdd","status"] as const;
const session = ["sessionRequest","notify"] as const;
export const triggers = {
  reviewRequested: ["Um colega pede minha revisão", ["notify","privateReview"], review],
  newRevision: ["Chega versão nova de um MR que revisei", ["notify","privateReview"], review],
  comment: ["Alguém comenta ou pede ajuste no meu MR", session, mr],
  ci: ["O CI falha no meu MR", session, mr],
  conflict: ["Aparece um conflito no meu MR", session, mr],
  qa: ["O QA devolve ou reabre um card", session, card],
  cardChanged: ["Um card meu muda de status", ["notify","sessionRequest"], card],
  taskFlow: ["A tarefa ou o MR avança", ["transition"], card],
  merged: ["Meu MR entra no merge", ["suggestArchive","notify"], card],
  base: ["A branch de destino avança", ["notify","sessionRequest"], ["target"]],
  weekday: ["Chega a hora, em dia útil", ["notify"], []],
} as const;
export type Trigger = keyof typeof triggers;
/** O assunto de cada gatilho, na página e no editor. */
export const groups: [AutomationGroup, string, Trigger[]][] = [
  ["mr", "Nos meus MRs", ["comment", "ci", "conflict", "base", "merged"]],
  ["card", "Nos meus cards", ["qa", "cardChanged", "taskFlow"]],
  ["review", "Nas revisões que me pedem", ["reviewRequested", "newRevision"]],
  ["time", "Com hora marcada", ["weekday"]],
];
/** Os que ocupam o lugar de uma regra geral enquanto ligados. */
export const replacesGlobal = (t: Trigger) => t === "comment" || t === "ci" || t === "conflict" || t === "qa" || t === "taskFlow";
const conditions: Record<Field, string> = {
  pdd: "PDD é", prefix: "branch começa com", author: "autor é", label: "label é", status: "status do card é", target: "branch de destino é",
};
export const whereText = (where: Rule["where"]) =>
  Object.entries(where).map(([key, value]) => `${conditions[key as Field]} ${value}`).join(" e ");
export const templates = {
  reviewRequested: "Revisão de código", comment: "Comentários no meu MR", qa: "Retorno do QA",
  base: "Base da minha branch", taskFlow: "Status no ME.PRO",
};
export type Template = keyof typeof templates;
export type Rule = {
  id: string; version: number; name: string; mode: "off" | "ask" | "auto"; trigger: Trigger; action: Action;
  projectIds: string[]; remoteIds: number[]; where: Partial<Record<Field,string>>;
  instructions: string; profileId: string; comparePrevious: boolean; localTime: string; zone?: string;
};
export type RuleCaps = { me: boolean; gitlab: boolean; mepro: boolean; reviewProjects: string[] };
export type RuleEvent = {
  trigger: Trigger; projectId: string; remoteId?: number; key: string; handled?: boolean;
  branch?: string; pdd?: string; label?: string[]; status?: string; author?: string; target?: string;
};
export const isCard = (t: Trigger) => t === "qa" || t === "cardChanged" || t === "taskFlow";
export function fieldsFor(trigger: Trigger, me: boolean): Field[] {
  return triggers[trigger][2].filter(key => me || (key !== "pdd" && key !== "status"));
}
export function blankRule(trigger: Trigger = "comment"): Rule {
  return { id:"", version:0, name:"", mode:"off", trigger, action:triggers[trigger][1][0],
    projectIds:[], remoteIds:[], where:{}, instructions:"", profileId:"", comparePrevious:false, localTime:"" };
}
export function templateRule(key: Template): Rule {
  return { ...blankRule(key), name:templates[key],
    instructions: key === "comment" ? "Confira os comentários abertos deste MR e proponha os ajustes antes de alterar o código." :
      key === "qa" ? "Analise o retorno do QA e proponha um plano de correção." : "" };
}
export function duplicateRule(rule: Rule): Rule {
  return { ...rule, id:"", version:0, name:(rule.name.slice(0,70) + " · Cópia"), remoteIds:[], mode:"off" };
}
export function invalidDraft(rule: Rule, me: boolean): string | undefined {
  if (!rule.name.trim() || rule.name.length > 80) return "Dê um nome à regra com até 80 caracteres.";
  if (rule.projectIds.length > 50) return "Selecione no máximo 50 projetos.";
  if (!rule.projectIds.length || new Set(rule.projectIds).size !== rule.projectIds.length) return "Selecione pelo menos um projeto.";
  if (isCard(rule.trigger) && !me) return "Esta edição não oferece esse gatilho.";
  if (!(triggers[rule.trigger][1] as readonly Action[]).includes(rule.action)) return "Escolha uma ação compatível.";
  for (const [key, value] of Object.entries(rule.where)) {
    if (!fieldsFor(rule.trigger,me).includes(key as Field) || value.trim()!==value || !value.trim() || value.length > 120) return "Preencha ou remova as condições vazias.";
  }
  if (rule.trigger === "weekday" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.localTime)) return "Escolha um horário.";
  if (rule.action === "sessionRequest" && !safeRequest(rule.instructions)) return "Escreva um pedido em uma linha, sem começar com / ou !.";
}
export const safeRequest = (text: string) => !!text.trim() && text.length <= 1000 && !/^\s*[!/]/.test(text) && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text);

export function activationIssue(rule: Rule, caps: RuleCaps) {
  const invalid = invalidDraft(rule, caps.me);
  if (invalid) return invalid;
  if (!caps.gitlab) return "Conecte o GitLab para ativar.";
  if (rule.trigger === "base") return rule.action === "notify" ? undefined : "Selecione Avisar em Tarefas. A decisão fica nos Detalhes.";
  if (rule.mode === "auto" && rule.action !== "privateReview") return "Esta ação exige confirmação. A regra não pode executar sozinha.";
  if (rule.trigger==="weekday") {
    if (!rule.zone || rule.zone!==Intl.DateTimeFormat().resolvedOptions().timeZone) return "Edite o horário para confirmar o fuso local.";
    return;
  }
  if (isCard(rule.trigger) && !caps.mepro) return "Conecte o ME.PRO para usar os cards.";
  if (rule.trigger === "reviewRequested" || rule.trigger === "newRevision") {
    if (rule.projectIds.some(id => !caps.reviewProjects.includes(id))) return "Consulte esses projetos em Para você revisar antes de ativar.";
    if (rule.action === "privateReview") {
      if (rule.profileId !== "review" || rule.comparePrevious) return "Use o perfil Revisar sem comparação com a versão anterior.";
      if (Object.keys(rule.where).some(k=>k!=="prefix" && k!=="author")) return "A análise automática aceita autor e prefixo da branch.";
      return;
    }
    if (rule.trigger === "newRevision") return "Para novas versões, escolha a análise privada.";
    if (rule.action !== "notify" || Object.keys(rule.where).length) return "Nesta etapa, a consulta de revisão aceita avisos por projeto, sem condições extras.";
    return;
  }
  if (["comment","ci","conflict","qa","taskFlow","merged"].includes(rule.trigger)) {
    if (rule.where.label) return "O app ainda não confirma labels. Salve a regra desligada.";
    return;
  }
  return "Este gatilho está disponível para simulação. Salve a regra desligada.";
}

function matchRule(rule: Rule, event: RuleEvent) {
  if (event.trigger !== rule.trigger || !rule.projectIds.length) return "no";
  const local = rule.projectIds.includes(event.projectId);
  const index = rule.projectIds.indexOf(event.projectId);
  const bound = rule.remoteIds.length > 0;
  if (bound && local && rule.remoteIds[index] !== event.remoteId) return "unknown";
  if (!local && !(bound && event.remoteId && rule.remoteIds.includes(event.remoteId))) return "no";
  let unknown = false;
  for (const [key, value] of Object.entries(rule.where) as [Field,string][]) {
    const actual = key === "prefix" ? event.branch : event[key];
    if (actual == null) { unknown = true; continue; }
    if (Array.isArray(actual) ? !actual.includes(value) : key === "prefix" ? !actual.startsWith(value) : actual !== value) return "no";
  }
  return unknown ? "unknown" : "yes";
}
export function previewRule(rule: Rule, events: RuleEvent[], caps: RuleCaps) {
  const issue = activationIssue(rule,caps);
  return events.map(event => ({ key:event.key, match:matchRule({ ...rule, remoteIds:[] },event), issue, action:actions[rule.action] }));
}

export function overlaps(a: Rule, b: Rule) {
  if (a.trigger==="weekday" && b.trigger==="weekday" && a.localTime!==b.localTime) return false;
  const reviewTrigger = (r:Rule) => r.trigger==="reviewRequested" || r.trigger==="newRevision";
  if ((a.trigger !== b.trigger && !(reviewTrigger(a) && reviewTrigger(b) && a.action!==b.action)) || !(a.projectIds.some(id=>b.projectIds.includes(id)) || a.remoteIds.some(id=>b.remoteIds.includes(id)))) return false;
  for (const field of ["prefix","author","pdd","status","target"] as const) {
    const x = a.where[field], y = b.where[field];
    if (x && y && (field === "prefix" ? !(x.startsWith(y) || y.startsWith(x)) : x !== y)) return false;
  }
  return true;
}

type Decision = { kind:"legacy"; mode:FeedbackMode } | { kind:"ask"; rule:Rule } | { kind:"check" | "skip" };
export function resolveEffect(event: RuleEvent, rules: Rule[], mode: FeedbackMode): Decision {
  const matches = rules.filter(r=>r.mode !== "off").map(rule=>({ rule, match:matchRule(rule,event) })).filter(r=>r.match !== "no");
  if (!matches.length) return { kind:"legacy", mode };
  if (event.handled) return { kind:"skip" };
  if (matches.length !== 1 || matches[0].match !== "yes" || matches[0].rule.mode !== "ask") return { kind:"check" };
  return { kind:"ask", rule:matches[0].rule };
}
