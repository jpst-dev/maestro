import { useMemo, useSyncExternalStore } from "react";
import { invoke } from "./diagnostics";
import { describeTool, type ChatItem, type ToolCall } from "./chat";
import { transcriptItems } from "./chatStore";

/**
 * Pedidos de permissão que o app está segurando (hook `PermissionRequest`,
 * eventos `chat://permission` e `chat://permission-closed`) e o que montar
 * como resposta para cada botão do cartão. O terminal continua com a mesma
 * caixa na tela: quem responder primeiro vale.
 */

/**
 * O Claude Code (2.1.339) ignora a resposta do hook para `ExitPlanMode`: a
 * caixa do terminal continua esperando. O plano fica no cartão antigo.
 */
export const PLAN_BY_HOOK = false;

export type PermissionSuggestion = { type: string; rules?: { toolName: string; ruleContent?: string }[]; behavior?: string; destination?: string; mode?: string };
export type PermissionRequest = { id: number; session: string; toolName: string; toolInput: Record<string, unknown>; suggestions: PermissionSuggestion[] | null };
export type Decision = { behavior: "allow" | "deny"; message?: string; interrupt?: boolean; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] };
export type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };
export type QuestionPick = { labels: string[]; other: string };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const edit = (v: unknown) => record(v) && typeof v.old_string === "string" && typeof v.new_string === "string";

/** Uma pergunta incompleta não pode virar uma aprovação comum nem perder opções. */
export function questionsOf(req: PermissionRequest): Question[] | null {
  if (req.toolName !== "AskUserQuestion" || !record(req.toolInput)) return null;
  const questions = req.toolInput.questions;
  if (!Array.isArray(questions) || !questions.length) return null;
  const seen = new Set<string>();
  for (const q of questions) {
    if (!record(q) || !text(q.question) || seen.has(q.question.trim()) || !Array.isArray(q.options) || !q.options.length ||
        (q.header !== undefined && typeof q.header !== "string") ||
        (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean")) return null;
    seen.add(q.question.trim());
    const labels = new Set<string>();
    for (const option of q.options) {
      if (!record(option) || !text(option.label) || labels.has(option.label.trim()) ||
          (option.description !== undefined && typeof option.description !== "string")) return null;
      labels.add(option.label.trim());
    }
  }
  return questions;
}

/** O JSON do hook vem de fora do TypeScript. Um formato desconhecido fica no terminal. */
export function handledByCard(req: PermissionRequest): boolean {
  const { toolName, toolInput: input, suggestions } = req;
  if (!text(toolName) || !record(input)) return false;
  if (suggestions != null && (!Array.isArray(suggestions) || !suggestions.every(s =>
    record(s) && s.type === "addRules" && s.behavior === "allow" && Array.isArray(s.rules) &&
    s.rules.length > 0 && s.rules.every(r => record(r) && text(r.toolName) &&
      (r.ruleContent === undefined || typeof r.ruleContent === "string"))))) return false;
  switch (toolName) {
    case "AskUserQuestion": return questionsOf(req) !== null;
    case "ExitPlanMode": return PLAN_BY_HOOK && text(input.plan);
    case "Bash": return text(input.command);
    case "Read": return text(input.file_path);
    case "Write": return text(input.file_path) && typeof input.content === "string";
    case "Edit": return text(input.file_path) && edit(input);
    case "MultiEdit": return text(input.file_path) && Array.isArray(input.edits) && input.edits.length > 0 && input.edits.every(edit);
    case "NotebookEdit": return text(input.notebook_path) && typeof input.new_source === "string";
    case "WebFetch": return text(input.url);
    case "WebSearch": return text(input.query);
    case "Grep":
    case "Glob": return text(input.pattern);
    case "LS": return text(input.path);
    case "Agent":
    case "Task": return text(input.prompt);
    default: return /^mcp__.+__.+$/.test(toolName);
  }
}

// ---------- Decisões ----------

export const allowDecision = (): Decision => ({ behavior: "allow" });

/** "Permitir sempre nesta tarefa": as regras que o próprio Claude Code sugeriu, só para esta sessão. */
export const allowSessionDecision = (s: PermissionSuggestion[]): Decision => ({
  behavior: "allow",
  updatedPermissions: s.map((x) => ({ ...x, destination: "session" })),
});

/** Sem texto: para o Claude, como o "No (esc)" do terminal. Com texto: ele segue o bilhete. */
export function denyDecision(note: string): Decision {
  const message = note.trim();
  return message ? { behavior: "deny", message } : { behavior: "deny", interrupt: true };
}

export const answerDecision = (input: Record<string, unknown>, answers: Record<string, string>): Decision => ({
  behavior: "allow",
  updatedInput: { ...input, answers },
});

export const planApproveDecision = (mode: "acceptEdits" | "default"): Decision => ({
  behavior: "allow",
  updatedPermissions: [{ type: "setMode", mode, destination: "session" }],
});

export const planReviseDecision = (note: string): Decision => ({
  behavior: "deny",
  message: note.trim() || "Ainda não aprovado: continue planejando.",
});

export function receiptText(d: Decision): string {
  if (d.behavior === "deny") return d.message ? `recusado: ${d.message}` : "recusado";
  const rules = d.updatedPermissions?.every((p) => (p as PermissionSuggestion).type !== "setMode");
  return rules ? "permitido nesta sessão" : "permitido por você";
}

// ---------- Textos ----------

export function approvalTitle(req: Pick<PermissionRequest, "toolName" | "toolInput">, root: string): string {
  switch (req.toolName) {
    case "Bash":
      return "Rodar este comando?";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "Editar este arquivo?";
    case "Write":
      return "Criar este arquivo?";
  }
  const v = describeTool({ id: "", name: req.toolName, input: req.toolInput }, root);
  return v.icon === "mcp" ? `Usar ${v.verb}: ${v.target}?` : `Usar ${req.toolName}?`;
}

/** O pedido em poucas palavras, para listas: "Quer rodar um comando", "Fez uma pergunta". */
export function requestLabel(req: Pick<PermissionRequest, "toolName">): string {
  switch (req.toolName) {
    case "AskUserQuestion":
      return "Fez uma pergunta";
    case "Bash":
      return "Quer rodar um comando";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "Quer editar um arquivo";
    case "Write":
      return "Quer criar um arquivo";
  }
  return "Pediu permissão";
}

export function ruleText(s: PermissionSuggestion[]): string {
  return s
    .flatMap((x) => x.rules ?? [])
    .map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName))
    .join(", ");
}

export const isRecommended = (label: string) => /\((recommended|recomendad[oa])\)\s*$/i.test(label);

/** Pergunta -> resposta: rótulos escolhidos juntos por ", " e o texto de "Outra" no fim. */
export function answersFor(questions: Question[], picks: QuestionPick[]): Record<string, string> {
  const out: Record<string, string> = {};
  questions.forEach((q, i) => {
    const p = picks[i] ?? { labels: [], other: "" };
    out[q.question] = [...p.labels, p.other.trim()].filter(Boolean).join(", ");
  });
  return out;
}

// ---------- Casamento com a conversa ----------

/** JSON com as chaves em ordem, para comparar objetos montados em lugares diferentes. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/**
 * O pedido é desta chamada? O hook não traz o id da chamada: casa pelo nome e
 * pela entrada. Campos a mais no hook (preenchidos pelo Claude Code) não contam.
 */
export function sameCall(req: Pick<PermissionRequest, "toolName" | "toolInput">, tool: ToolCall): boolean {
  if (req.toolName !== tool.name) return false;
  return Object.entries(tool.input).every(([k, v]) => v === undefined || stable(v) === stable(req.toolInput[k]));
}

function matchingCalls(items: ChatItem[], req: Pick<PermissionRequest, "toolName" | "toolInput">): ToolCall[] {
  return items.flatMap((it) => (it.kind === "tools" ? it.tools.filter((t) => sameCall(req, t)) : []));
}

const countResolved = (items: ChatItem[], req: PermissionRequest) => matchingCalls(items, req).filter((t) => t.result).length;

// ---------- Store (fora do React, como o chatStore) ----------

export type OpenRequest = PermissionRequest & { baseline: number };
export type Receipt = { toolName: string; toolInput: Record<string, unknown>; nth: number; text: string };

/** Só realça a chamada atual se o cartão visível e o histórico coincidirem sem ambiguidade. */
export function approvalToolId(items: ChatItem[], requests: OpenRequest[]): string | null {
  const req = requests[0];
  const latest = items[items.length - 1];
  if (!req || req.toolName === "AskUserQuestion" || latest?.kind !== "tools") return null;
  const calls = matchingCalls(items, req);
  const tool = calls[req.baseline];
  if (!tool || tool.result || !latest.tools.includes(tool)) return null;
  if (calls.length !== req.baseline + 1 || calls.some((t) => t !== tool && !t.result)) return null;
  if (!handledByCard({ ...req, toolInput: tool.input }) || requests.slice(1).some((r) => sameCall(r, tool))) return null;
  return tool.id;
}

let open: OpenRequest[] = [];
const receipts = new Map<string, Receipt[]>();
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

// O menu pode continuar visível depois que o hook foi respondido ou devolvido ao CLI.
// Só ExitPlanMode usa a leitura da tela como caminho principal.
const waiting = new Map<string, "hook" | "screen">();
export const hasHookPrompt = (session: string) => waiting.get(session) === "hook";
export const isPermissionPending = (session: string) => waiting.has(session);

export function beginPermissionWait(session: string): void {
  if (waiting.has(session)) return;
  waiting.set(session, "screen");
  changed();
}

export function useHookPrompt(session: string): boolean {
  return useSyncExternalStore(subscribe, () => hasHookPrompt(session));
}

export function endPermissionWait(session: string): void {
  if (waiting.delete(session)) changed();
}

/** Retorna false para devolver o pedido ao CLI sem decisão. */
export function addRequest(req: PermissionRequest): boolean {
  if (open.some((r) => r.id === req.id)) return true;
  const supported = handledByCard(req);
  waiting.set(req.session, req.toolName === "ExitPlanMode" && !PLAN_BY_HOOK ? "screen" : "hook");
  if (supported) open = [...open, { ...req, baseline: countResolved(transcriptItems(req.session), req) }];
  changed();
  return supported;
}

export function closeRequest(id: number): void {
  if (!open.some((r) => r.id === id)) return;
  open = open.filter((r) => r.id !== id);
  changed();
}

export const openRequests = (session: string): OpenRequest[] => open.filter((r) => r.session === session);

/** A fila enxerga também o intervalo entre a chegada do hook e a atualização do status. */
export function useDecisionRequests() {
  const v = useSyncExternalStore(subscribe, () => version, () => version);
  return useMemo(() => {
    const requests = new Map<string, "card" | "terminal">();
    for (const session of waiting.keys()) requests.set(session, "terminal");
    for (const req of open) requests.set(req.session, "card");
    return requests;
  }, [v]);
}

export function useRequests(session: string): OpenRequest[] {
  const v = useSyncExternalStore(subscribe, () => version, () => version);
  return useMemo(() => openRequests(session), [session, v]);
}

export function addReceipt(req: OpenRequest, text: string): void {
  // Pergunta respondida já aparece no próprio histórico; a marca só confundiria.
  if (req.toolName === "AskUserQuestion") return;
  receipts.set(req.session, [...(receipts.get(req.session) ?? []), { toolName: req.toolName, toolInput: req.toolInput, nth: req.baseline, text }]);
  changed();
}

const NO_RECEIPTS: Receipt[] = [];
export const receiptsOf = (session: string): Receipt[] => receipts.get(session) ?? NO_RECEIPTS;

/** Conversa recomeçou (`/clear`, outra conversa) ou a aba fechou: as marcas não valem mais. */
export function clearReceipts(session: string): void {
  if (receipts.delete(session)) changed();
}
export function useReceipts(session: string): Receipt[] {
  return useSyncExternalStore(subscribe, () => receipts.get(session) ?? NO_RECEIPTS);
}

/** Id da chamada -> marca. Cada marca vai para a chamada igual de número `nth`. */
export function receiptMap(list: Receipt[], items: ChatItem[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of list) {
    const call = matchingCalls(items, r)[r.nth];
    if (call) map.set(call.id, r.text);
  }
  return map;
}

/** Pedidos da sessão já resolvidos no terminal (o resultado da chamada apareceu): fecha e devolve os ids. */
export function settle(session: string, replay = false): number[] {
  const mine = openRequests(session);
  if (!mine.length) return [];
  const items = transcriptItems(session);
  if (replay) {
    // Um pedido pode chegar antes do primeiro lote de histórico do --resume.
    for (const req of mine) req.baseline = countResolved(items, req);
    return [];
  }
  const done = mine.filter((r) => countResolved(items, r) > r.baseline).map((r) => r.id);
  done.forEach(closeRequest);
  return done;
}

/**
 * Responde um pedido aberto (do chat ou do cartão do quadro): fecha o cartão e
 * manda a decisão. Se o terminal respondeu antes, só fecha, sem marca.
 */
export function respond(req: OpenRequest, d: Decision): void {
  if (!open.includes(req) || !handledByCard(req)) return;
  closeRequest(req.id);
  invoke<boolean>("permission_respond", { id: req.id, decision: d })
    .then((ok) => ok && addReceipt(req, receiptText(d)))
    .catch(() => {});
}

// ---------- Cuidados do cartão ----------

export type PromptWatch = { id: number; seen: boolean; misses: number; answered: boolean };

/**
 * Resposta pelo terminal antes do resultado aparecer (comando demorado,
 * subagente): a caixa de aprovação apareceu na tela do terminal e depois
 * sumiu por duas leituras seguidas (uma só pode ser redesenho).
 */
export function trackTerminalPrompt(prev: PromptWatch | null, id: number, visible: boolean): PromptWatch {
  const st = prev && prev.id === id ? prev : { id, seen: false, misses: 0, answered: false };
  if (visible) return { ...st, seen: true, misses: 0 };
  const misses = st.seen ? st.misses + 1 : 0;
  return { ...st, misses, answered: st.answered || misses >= 2 };
}

/** O cartão pega o foco só com a aba na tela e se a pessoa não está digitando em outro lugar. */
export function mayTakeFocus(o: { active: boolean; lastKeyAt: number; now: number; editableElsewhere: boolean }): boolean {
  return o.active && !o.editableElsewhere && o.now - o.lastKeyAt > 1500;
}

/** Enter e cliques só valem um instante depois do cartão aparecer (evita aprovar sem ler). */
export const ARM_MS = 400;
export const isArmed = (mountedAt: number, now: number) => now - mountedAt >= ARM_MS;
