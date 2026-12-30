/**
 * Visão de chat de uma sessão.
 *
 * O Claude continua rodando no terminal; o chat lê o histórico que o Claude
 * Code grava (o backend manda as linhas já enxutas em `pty://transcript`) e
 * digita as mensagens no mesmo terminal. Aqui fica a parte sem tela:
 * transformar o histórico em itens de conversa, descrever ferramentas, ler o
 * menu de aprovação que está na tela do terminal e a lista de comandos "/".
 */

export type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string | null; is_error: boolean }
  | { type: "image" };

export type TranscriptEntry = {
  type: "user" | "assistant" | "system";
  uuid?: string;
  timestamp?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  subtype?: string;
  message?: { id?: string; content: string | Block[] };
};

/** Mensagem que entrou ou saiu da fila do Claude Code enquanto ele trabalhava. */
export type QueueEntry = { type: "queue"; operation: string; text?: string; timestamp?: string };
export type QueuedMessage = { text: string; timestamp?: string };

/**
 * A fila depois de cada linha do histórico: `enqueue` põe no fim, `dequeue`
 * tira a primeira (vira o próximo pedido) e `remove`/`popAll` tiram a que
 * citam (lida no meio da rodada, ou puxada de volta com a seta para cima).
 */
export function applyQueue(queue: QueuedMessage[], e: QueueEntry): QueuedMessage[] {
  if (e.operation === "enqueue") return [...queue, { text: e.text ?? "", timestamp: e.timestamp }];
  if (e.operation === "popAll" && e.text === undefined) return [];
  if (!["dequeue", "remove", "popAll"].includes(e.operation)) return queue;
  const at = e.text === undefined ? 0 : queue.findIndex((q) => q.text === e.text);
  return at < 0 ? queue : queue.filter((_, i) => i !== at);
}

/** O que a pessoa mandou e ainda espera: avisos de tarefas em segundo plano também passam pela fila. */
export function waitingMessages(queue: QueuedMessage[]): QueuedMessage[] {
  return queue
    .filter((q) => !q.text.includes("<task-notification>"))
    .map((q) => ({ ...q, text: ownText(q.text) }))
    .filter((q) => q.text);
}

export type ToolCall = {
  timestamp?: string;
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: { text: string; error: boolean };
};

export type ChatItem =
  | { kind: "user"; key: string; timestamp?: string; text: string; images: number }
  | { kind: "assistant"; key: string; timestamp?: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | { kind: "tools"; key: string; tools: ToolCall[] }
  | { kind: "command"; key: string; name: string; args: string }
  | { kind: "output"; key: string; text: string; error?: boolean }
  | { kind: "notice"; key: string; text: string };

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function tag(text: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1] : null;
}

/** Tira o que o Claude Code acrescenta ao texto da pessoa: lembretes do sistema e as marcas em volta de uma colagem longa. */
function ownText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/^<\/?pasted_content(?: id="[^"\n]*")?>\n?/gm, "")
    .trim();
}

/** Texto de usuário que não é pergunta: comando, saída de comando, interrupção. */
function userTextItems(text: string, key: string): ChatItem[] {
  const name = tag(text, "command-name");
  if (name !== null) {
    return [{ kind: "command", key, name: name.trim(), args: (tag(text, "command-args") ?? "").trim() }];
  }
  const bash = tag(text, "bash-input");
  if (bash !== null) return [{ kind: "command", key, name: "!", args: bash.trim() }];
  const stdout = tag(text, "local-command-stdout") ?? tag(text, "bash-stdout");
  const stderr = tag(text, "bash-stderr");
  if (stdout !== null || stderr !== null) {
    const items: ChatItem[] = [];
    const out = (stdout ?? "").replace(ANSI, "").trim();
    const err = (stderr ?? "").replace(ANSI, "").trim();
    if (out) items.push({ kind: "output", key, text: out });
    if (err) items.push({ kind: "output", key: `${key}:err`, text: err, error: true });
    return items;
  }
  if (/^\[Request interrupted by user/.test(text.trim())) return [{ kind: "notice", key, text: "Interrompido por você" }];
  if (text.includes("<task-notification>")) {
    const summary = tag(text, "summary") ?? tag(text, "status") ?? "Tarefa em segundo plano terminou";
    return [{ kind: "notice", key, text: summary.trim() }];
  }
  const clean = ownText(text);
  return clean ? [{ kind: "user", key, text: clean, images: 0 }] : [];
}

function resultText(content: string | null): string {
  return (content ?? "").replace(ANSI, "");
}

/** Transforma o histórico em itens de conversa, com o resultado de cada ferramenta junto dela. */
export function buildChat(entries: TranscriptEntry[]): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, ToolCall>();
  let lastTools: { kind: "tools"; key: string; tools: ToolCall[] } | null = null;

  entries.forEach((e, i) => {
    const key = e.uuid ?? String(i);
    if (e.type === "system") {
      if (e.subtype === "compact_boundary") items.push({ kind: "notice", key, text: "Conversa resumida para liberar contexto" });
      lastTools = null;
      return;
    }
    if (e.isMeta || !e.message) return;
    if (e.isCompactSummary) return;
    const content = e.message.content;

    if (e.type === "user") {
      if (typeof content === "string") {
        const add = userTextItems(content, key);
        if (add.length) lastTools = null;
        for (const item of add) if (item.kind === "user" && e.timestamp) item.timestamp = e.timestamp;
        items.push(...add);
        return;
      }
      let text = "";
      let images = 0;
      for (const b of content) {
        if (b.type === "tool_result") {
          const tool = tools.get(b.tool_use_id);
          if (tool) tool.result = { text: resultText(b.content), error: b.is_error };
        } else if (b.type === "text") text += (text ? "\n" : "") + b.text;
        else if (b.type === "image") images++;
      }
      if (text || images) {
        const add = text ? userTextItems(text, key) : [];
        if (images) {
          const user = add.find((x) => x.kind === "user");
          if (user && user.kind === "user") user.images = images;
          else add.push({ kind: "user", key, text: "", images });
        }
        if (add.length) lastTools = null;
        for (const item of add) if (item.kind === "user" && e.timestamp) item.timestamp = e.timestamp;
        items.push(...add);
      }
      return;
    }

    // assistant: cada bloco pode chegar numa linha separada.
    const blocks = typeof content === "string" ? [{ type: "text", text: content } as Block] : content;
    blocks.forEach((b, j) => {
      const k = `${key}:${j}`;
      if (b.type === "text") {
        if (!b.text.trim()) return;
        // Texto que é continuação do anterior (mesma mensagem) vai junto.
        const prev = items[items.length - 1];
        if (prev && prev.kind === "assistant") prev.text += "\n\n" + b.text;
        else items.push({ kind: "assistant", key: k, text: b.text, timestamp: e.timestamp });
        lastTools = null;
      } else if (b.type === "thinking") {
        items.push({ kind: "thinking", key: k, text: b.text });
      } else if (b.type === "tool_use") {
        const tool: ToolCall = { id: b.id, name: b.name, input: b.input ?? {}, timestamp: e.timestamp };
        tools.set(b.id, tool);
        const prev = items[items.length - 1];
        if (lastTools && prev === lastTools) lastTools.tools.push(tool);
        else {
          lastTools = { kind: "tools", key: k, tools: [tool] };
          items.push(lastTools);
        }
      }
    });
  });
  return items;
}

/** Ferramenta chamada e ainda sem resultado (a que está rodando ou pedindo aprovação). */
export function pendingTool(items: ChatItem[]): ToolCall | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "tools") {
      for (let j = it.tools.length - 1; j >= 0; j--) if (!it.tools[j].result) return it.tools[j];
      return null;
    }
    if (it.kind === "user" || it.kind === "command") return null;
  }
  return null;
}

/** Uma marca do histórico: a pergunta e o começo da resposta do Claude. */
export type HistoryMark = { key: string; question: string; answer: string | null };
export function historyMarks(items: ChatItem[]): HistoryMark[] {
  const marks: HistoryMark[] = [];
  for (const it of items) {
    if (it.kind === "user") {
      const question = it.text || (it.images === 1 ? "1 imagem" : `${it.images} imagens`);
      marks.push({ key: it.key, question, answer: null });
    } else if (it.kind === "assistant" && marks.length && marks[marks.length - 1].answer === null) {
      const answer = it.text.replace(/[`*#]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (answer) marks[marks.length - 1].answer = answer;
    }
  }
  return marks;
}

/** Última lista de tarefas (TodoWrite) da conversa. */
export type Todo = { content: string; status: "pending" | "in_progress" | "completed"; activeForm?: string };
export function validTodos(value: unknown): value is Todo[] {
  return Array.isArray(value) && value.every(t =>
    t && typeof t.content === "string" && ["pending", "in_progress", "completed"].includes(t.status) &&
    (t.activeForm === undefined || typeof t.activeForm === "string"));
}

export function latestTodos(items: ChatItem[]): Todo[] | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "tools") continue;
    for (let j = it.tools.length - 1; j >= 0; j--) {
      const t = it.tools[j];
      if (t.name === "TodoWrite") return validTodos(t.input.todos) ? t.input.todos : null;
    }
  }
  return null;
}

// ---------- Ferramentas ----------

export type ToolIcon = "search" | "read" | "edit" | "run" | "web" | "agent" | "todo" | "mcp" | "plan" | "question" | "tool";

export type ToolView = {
  icon: ToolIcon;
  verb: string;
  /** Arquivo, comando ou assunto (mostrado em fonte mono quando `mono`). */
  target: string;
  mono: boolean;
  added?: number;
  removed?: number;
  /** Caminho do arquivo, para abrir no editor do app. */
  file?: string;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const lineCount = (s: string) => (s ? s.split("\n").length : 0);

/** Caminho relativo à pasta da sessão (com "/"), ou null se o arquivo é de fora. */
export function relativePath(path: string, root: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path);
  const r = norm(root);
  if (!p.startsWith("/") && !/^[A-Za-z]:\//.test(p)) return p;
  const win = /^[A-Za-z]:\//.test(r);
  const [pc, rc] = win ? [p.toLowerCase(), r.toLowerCase()] : [p, r];
  if (pc === rc) return "";
  return pc.startsWith(rc + "/") ? p.slice(r.length + 1) : null;
}

function shortPath(path: string, root: string): string {
  return relativePath(path, root) ?? path.replace(/\\/g, "/");
}

export function describeTool(t: ToolCall, root: string): ToolView {
  const i = t.input;
  const file = str(i.file_path) || str(i.notebook_path);
  const rel = file ? relativePath(file, root) ?? undefined : undefined;
  switch (t.name) {
    case "Bash":
      return { icon: "run", verb: "Rodou", target: str(i.command), mono: true };
    case "BashOutput":
      return { icon: "run", verb: "Leu a saída do comando", target: "", mono: false };
    case "KillShell":
      return { icon: "run", verb: "Parou um comando", target: "", mono: false };
    case "Read":
      return { icon: "read", verb: "Leu", target: shortPath(file, root), mono: true, file: rel };
    case "Edit":
      return { icon: "edit", verb: "Editou", target: shortPath(file, root), mono: true, added: lineCount(str(i.new_string)), removed: lineCount(str(i.old_string)), file: rel };
    case "MultiEdit": {
      const edits = Array.isArray(i.edits) ? (i.edits as Record<string, unknown>[]) : [];
      const added = edits.reduce((n, e) => n + lineCount(str(e?.new_string)), 0);
      const removed = edits.reduce((n, e) => n + lineCount(str(e?.old_string)), 0);
      return { icon: "edit", verb: "Editou", target: shortPath(file, root), mono: true, added, removed, file: rel };
    }
    case "Write":
      return { icon: "edit", verb: "Escreveu", target: shortPath(file, root), mono: true, added: lineCount(str(i.content)), file: rel };
    case "NotebookEdit":
      return { icon: "edit", verb: "Editou o notebook", target: shortPath(file, root), mono: true, file: rel };
    case "Grep":
      return { icon: "search", verb: "Procurou", target: `"${str(i.pattern)}"${i.path ? ` em ${shortPath(str(i.path), root)}` : ""}`, mono: false };
    case "Glob":
      return { icon: "search", verb: "Listou arquivos", target: str(i.pattern), mono: true };
    case "LS":
      return { icon: "search", verb: "Listou", target: shortPath(str(i.path), root), mono: true };
    case "WebFetch":
      return { icon: "web", verb: "Abriu", target: str(i.url), mono: true };
    case "WebSearch":
      return { icon: "web", verb: "Pesquisou na web", target: `"${str(i.query)}"`, mono: false };
    case "Task":
    case "Agent":
      return { icon: "agent", verb: "Subagente", target: str(i.description) || str(i.subagent_type), mono: false };
    case "TodoWrite":
      return { icon: "todo", verb: "Atualizou a lista de tarefas", target: "", mono: false };
    case "ExitPlanMode":
      return { icon: "plan", verb: "Apresentou o plano", target: "", mono: false };
    case "AskUserQuestion":
      return { icon: "question", verb: "Perguntou", target: firstQuestion(i) ?? "", mono: false };
    case "Skill":
      return { icon: "tool", verb: "Usou a skill", target: str(i.skill) || str(i.command), mono: true };
    case "SlashCommand":
      return { icon: "tool", verb: "Rodou o comando", target: str(i.command), mono: true };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(t.name);
  if (mcp) return { icon: "mcp", verb: mcp[1].replace(/[_-]/g, " "), target: mcp[2].replace(/_/g, " "), mono: false };
  return { icon: "tool", verb: t.name, target: "", mono: false };
}

/** O recibo confirma uma decisão. Só o resultado confirma a execução do comando. */
export function describeChatTool(tool: ToolCall, root: string, awaiting: boolean, receipt?: string): ToolView {
  const view = describeTool(tool, root);
  if (awaiting && !tool.result && !receipt) return { ...view, verb: "Aguardando aprovação" };
  if ((tool.name === "Bash" || tool.name === "SlashCommand") && (!tool.result || tool.result.error || receipt?.startsWith("recusado"))) {
    return { ...view, verb: "Comando" };
  }
  return view;
}

/** O que o Claude está fazendo, para a linha "Trabalhando · …" (só pelo nome da ferramenta). */
export function toolActivity(name: string | null | undefined): string | null {
  if (!name) return null;
  const map: Record<string, string> = {
    Bash: "rodando um comando",
    BashOutput: "lendo a saída de um comando",
    Read: "lendo arquivos",
    Edit: "editando arquivos",
    MultiEdit: "editando arquivos",
    Write: "escrevendo um arquivo",
    NotebookEdit: "editando um notebook",
    Grep: "procurando no código",
    Glob: "procurando arquivos",
    LS: "listando arquivos",
    WebFetch: "lendo um site",
    WebSearch: "pesquisando na web",
    Task: "com um subagente",
    Agent: "com um subagente",
    TodoWrite: "organizando as tarefas",
    ExitPlanMode: "apresentando o plano",
    AskUserQuestion: "preparando uma pergunta",
    Skill: "usando uma skill",
  };
  if (map[name]) return map[name];
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return `usando ${mcp[1].replace(/[_-]/g, " ")}`;
  return `usando ${name}`;
}

function firstQuestion(input: Record<string, unknown>): string | null {
  const qs = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
  return qs.length ? str(qs[0]?.question) : null;
}

/** Texto de entrada de uma ferramenta para mostrar ao abrir a linha (ou no cartão de aprovação). */
export function toolDetail(t: ToolCall): string {
  const i = t.input;
  switch (t.name) {
    case "Bash":
      return str(i.command);
    case "Edit":
      return diffText(str(i.old_string), str(i.new_string));
    case "MultiEdit":
      return (Array.isArray(i.edits) ? (i.edits as Record<string, unknown>[]) : []).map((e) => diffText(str(e?.old_string), str(e?.new_string))).join("\n⋯\n");
    case "Write":
      return str(i.content);
    case "ExitPlanMode":
      return str(i.plan);
    case "Task":
    case "Agent":
      return str(i.prompt);
    case "WebFetch":
      return [str(i.url), str(i.prompt)].filter(Boolean).join("\n\n");
  }
  if (t.name === "TodoWrite" || t.name === "AskUserQuestion") return "";
  const entries = Object.entries(i).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return entries.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
}

function diffText(before: string, after: string): string {
  const minus = before ? before.split("\n").map((l) => "- " + l) : [];
  const plus = after ? after.split("\n").map((l) => "+ " + l) : [];
  return [...minus, ...plus].join("\n");
}

// ---------- Menu de aprovação/pergunta na tela do terminal ----------

/** `send`: teclas para escolher a opção quando o menu não tem número (setas + Enter). */
export type PromptOption = { key: string; label: string; original: string; selected: boolean; send?: string };
export type TerminalPrompt = { screen: string; question: string | null; options: PromptOption[] };

const BOX = /^[\s│┃|╭╮╰╯─━┌┐└┘]+|[\s│┃|╭╮╰╯─━┌┐└┘]+$/g;
const OPTION = /^(?:([❯›>▶])\s*)?(\d)\.\s+(.*\S)$/;

const LABELS: [RegExp, string][] = [
  [/^Yes$/i, "Sim"],
  [/^No$/i, "Não"],
  [/^Yes, and don't ask again/i, "Sim, e não perguntar de novo"],
  [/^Yes, allow all edits during this session$/i, "Sim, liberar as edições nesta sessão"],
  [/^Yes, and auto-accept edits$/i, "Sim, e aceitar as edições sozinho"],
  [/^Yes, and manually approve edits$/i, "Sim, aprovando cada edição"],
  [/^Yes, and bypass permissions$/i, "Sim, sem pedir mais aprovações"],
  [/^Yes, I trust this folder$/i, "Sim, confio nesta pasta"],
  [/^No, and tell Claude what to do differently$/i, "Não, e dizer ao Claude o que fazer"],
  [/^No, keep planning$/i, "Não, continuar planejando"],
  [/^No, exit$/i, "Não, sair"],
  [/^Yes, switch to (.+)$/i, "Trocar para $1"],
  [/^No, go back$/i, "Manter o modelo atual"],
];

export function translateOption(label: string): string {
  const clean = label.replace(/\s*\((?:esc|shift\+tab|tab)\)\s*$/i, "").trim();
  for (const [re, pt] of LABELS) {
    const m = re.exec(clean);
    if (m) return pt.replace("$1", m[1] ?? "");
  }
  return clean;
}

/**
 * Lê o menu numerado que o Claude Code mostra no fim da tela (aprovar
 * ferramenta, plano, pergunta). As opções vêm da própria tela, então os
 * botões do chat são sempre as opções de verdade, na ordem de verdade.
 */
export function parseTerminalPrompt(screen: string[]): TerminalPrompt | null {
  // Terminal alto e pouca saída (pasta nova): o menu fica no topo e o resto são
  // linhas vazias. Sem cortá-las, a busca nas últimas linhas não o acharia.
  let end = screen.length;
  while (end > 0 && !screen[end - 1].trim()) end--;
  // Tira só as bordas de caixa; os espaços da esquerda dizem o que é continuação.
  const raw = screen.slice(0, end).map((l) => l.replace(/^\s*[│┃|](?=\s)/, "").replace(/[\s│┃|╮╯┐┘]+$/, ""));
  const lines = raw.map((l) => l.replace(BOX, ""));
  // Procura o último bloco de opções 1., 2., 3. nas linhas de baixo.
  let last = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    if (OPTION.test(lines[i])) {
      last = i;
      break;
    }
  }
  if (last < 0) return trustMenu(lines, screen);
  const found: { idx: number; key: string; text: string; selected: boolean }[] = [];
  for (let i = last; i >= 0 && last - i < 30; i--) {
    const m = OPTION.exec(lines[i]);
    if (m) {
      found.unshift({ idx: i, key: m[2], text: m[3], selected: !!m[1] });
      if (m[2] === "1") break;
    }
  }
  if (found.length < 2 || found[0].key !== "1") return null;
  // As opções têm que ser 1, 2, 3... sem buracos.
  if (found.some((o, n) => o.key !== String(n + 1))) return null;
  const selected = found.filter(o => o.selected).length;
  if (selected > 1 || (!selected && !lines.slice(last + 1).some(l => /^esc to cancel\b/i.test(l)))) return null;
  const indent = (l: string) => l.length - l.trimStart().length;
  // Opção comprida quebra em linhas alinhadas com o texto dela.
  const consumed = new Set(found.map(o => o.idx));
  const options = found.map((o, n) => {
    const textCol = raw[o.idx].indexOf(o.text);
    const end = n + 1 < found.length ? found[n + 1].idx : Math.min(lines.length, o.idx + 4);
    let text = o.text;
    for (let i = o.idx + 1; i < end; i++) {
      const extra = lines[i].trim();
      if (!extra || promptFooter(extra) || OPTION.test(lines[i]) || indent(raw[i]) < textCol - 1) break;
      consumed.add(i);
      text += " " + extra;
    }
    return { key: o.key, label: translateOption(text), original: text, selected: o.selected };
  });
  // Listas de texto e diálogos novos não são necessariamente menus de autorização.
  if (lines.some((line, i) => i >= found[0].idx && line && !consumed.has(i) && !(i > last && promptFooter(line)))) return null;
  if (new Set(options.map(o => o.label)).size !== options.length) return null;
  if (options.some((o, i) => {
    const clean = o.original.replace(/\s*\((?:esc|shift\+tab|tab)\)\s*$/i, "");
    const expected = i === options.length - 1 ? /^No\b/i : /^Yes\b/i;
    return !expected.test(clean) || !LABELS.some(([re]) => re.test(clean));
  })) return null;
  if (options.some(o => /trust this folder|No, exit/i.test(o.original)) &&
      (options.length !== 2 || !/^Yes, I trust this folder$/i.test(options[0].original) || !/^No, exit$/i.test(options[1].original))) return null;
  // "Yes, switch to…" também aparece em outras telas (plugins): aqui, só a troca de modelo.
  if (isModelSwitch({ options }) && !lines.slice(Math.max(0, found[0].idx - 10), found[0].idx).some(l => /^Switch model\?$/i.test(l))) return null;
  let question: string | null = null;
  for (let i = found[0].idx - 1; i >= 0 && found[0].idx - i < 8; i--) {
    const t = lines[i].trim();
    if (t) {
      question = t;
      break;
    }
  }
  return { screen: screen.join("\n"), question, options };
}

/**
 * O Claude Code novo pergunta se confia na pasta num menu sem número
 * ("No, exit" / "❯ Yes, I trust this folder"). Só esse menu é lido sem número:
 * um "❯ texto" solto pode ser o próprio campo de mensagem.
 */
function trustMenu(lines: string[], screen: string[]): TerminalPrompt | null {
  const ITEM = /^(?:([❯›>▶])\s*)?(Yes, I trust this folder|No, exit)$/i;
  const start = Math.max(0, lines.length - 40);
  const idx = lines.findIndex((l, i) => i >= start && /^(?:[❯›>▶]\s*)?Yes, I trust this folder/i.test(l.trim()));
  if (idx < 0) return null;
  // As opções ficam juntas: sobe e desce a partir do "Yes" enquanto forem opções.
  let a = idx;
  while (a > start && ITEM.test(lines[a - 1].trim())) a--;
  let b = idx;
  while (b + 1 < lines.length && ITEM.test(lines[b + 1].trim())) b++;
  const items = lines.slice(a, b + 1).map((l) => ITEM.exec(l.trim())!);
  if (items.length !== 2 || items[0][2].toLowerCase() === items[1][2].toLowerCase() ||
      items.filter(m => m[1]).length !== 1 || lines.slice(b + 1).some(l => l && !promptFooter(l))) return null;
  const cur = items.findIndex(m => m[1]);
  const options = items.map((m, i) => {
    const moves = (i > cur ? "\x1b[B" : "\x1b[A").repeat(Math.abs(i - cur));
    return { key: String(i + 1), label: translateOption(m[2]), original: m[2], selected: !!m[1], send: moves + "\r" };
  });
  // "Sim" primeiro, como no menu numerado: o primeiro botão é o de destaque.
  options.sort((x, y) => Number(/^Yes/i.test(y.original)) - Number(/^Yes/i.test(x.original)));
  let question: string | null = null;
  for (let i = a - 1; i >= 0 && a - i < 8; i--) {
    const t = lines[i].trim();
    if (t) {
      question = t;
      break;
    }
  }
  return { screen: screen.join("\n"), question, options };
}

function promptFooter(line: string) {
  return /^(?:enter to confirm · )?esc to cancel(?: · ctrl\+g to edit plan)?$/i.test(line) || FOOTER_LINE.test(line);
}

/** O texto acima das opções pode ter mudado entre a leitura da tela e o clique. */
export function promptReply(prompt: TerminalPrompt, key: string, current: string[]): string | null {
  if (current.join("\n") !== prompt.screen) return null;
  const option = prompt.options.find(o => o.key === key);
  return option ? option.send ?? option.key : null;
}

// Uma linha de entrada nova separa a resposta anterior do menu atual.
function currentDialog(lines: string[]): string[] {
  const visible = lines.map(l => l.replace(BOX, "")).filter(Boolean);
  let start = visible.length;
  while (start > 0 && !/^[❯›>▶]$/.test(visible[start - 1])) start--;
  return visible.slice(start);
}

export function hasTrustCue(lines: string[]): boolean {
  return currentDialog(lines).slice(-6).some(l => /^(?:[❯›>▶]\s*)?(?:\d\.\s*)?Yes, I trust this folder\b/i.test(l));
}

/**
 * Sugestão de resposta do Claude Code: texto em cinza (dim) na caixa de
 * digitação, logo depois do "❯", quando a resposta termina. `line` é a linha
 * da caixa e `dim` diz se todo o texto depois do "❯" está em cinza. A dica
 * inicial (`Try "…"`) usa o mesmo cinza e não é sugestão.
 */
export function promptSuggestion(line: string, dim: boolean): string | null {
  const m = /^❯[\s\u00a0]+(.+)$/.exec(line.trimEnd());
  if (!m || !dim) return null;
  const text = m[1].trim();
  return /^Try "/.test(text) ? null : text;
}

/** Linha da tela já resumida. A partir da 3ª coluna: `typed` = há texto normal; `cursor` = há texto só sob o cursor. */
export type ComposerRow = { text: string; typed: boolean; cursor: boolean };

/**
 * Há texto digitado e não enviado na caixa do Claude Code? A caixa é o último
 * "❯" logo abaixo de uma régua, e vai até a régua seguinte. Dica e sugestão
 * ficam em cinza e não contam. `null` = não deu para saber pela tela.
 */
export function composerDraft(rows: ComposerRow[], cursorRow?: number): boolean | null {
  const at = composerBox(rows, cursorRow);
  const box = at && rows.slice(...at);
  return box && (box.some((r) => r.typed) ? true : box.some((r) => r.cursor) ? null : false);
}

/** `full` é a linha inteira, inclusive o que está em cinza. `wrapped` = o terminal quebrou a linha anterior e continuou nesta. */
export type ComposerLine = ComposerRow & { full: string; wrapped: boolean };

/**
 * Tudo o que a caixa mostra. O Claude quebra as linhas com um recuo de duas
 * colunas, e elas são unidas por um espaço. O que estiver nessas colunas faz parte
 * do texto. `null` = não deu para ler, ou uma régua pode ser parte do texto.
 */
export function composerText(rows: ComposerLine[], cursorRow: number): string | null {
  const at = composerBox(rows, cursorRow);
  if (!at) return null;
  const [start, end] = at;
  if (rows[end].wrapped || !/^─+$/.test(rows[end].text)) return null;
  // Outra caixa logo acima, com a mesma régua, pode ser o começo desta.
  let above = start - 2;
  while (above > 0 && !isRule(rows[above])) above--;
  if (above >= 0 && above < start - 2 && isRule(rows[above]) && rows[above + 1].text.startsWith("❯")) return null;
  const lines: string[] = [];
  for (const [i, { full, wrapped }] of rows.slice(start, end).entries()) {
    const line = i ? full : full.replace("❯", " ");
    if (i && wrapped && line.trim()) lines[lines.length - 1] += line;
    else lines.push(line.slice(0, 2).trim() ? line.trimStart() : line.slice(2));
  }
  return lines.map((line) => line.trimEnd()).join(" ");
}

const isRule = (r: ComposerRow | undefined) => !!r?.text.startsWith("───");

/** Da linha do "❯" até a régua de baixo, sem ela. */
function composerBox(rows: ComposerRow[], cursorRow?: number): [number, number] | null {
  for (let y = rows.length - 1; y > 0; y--) {
    if (!rows[y].text.startsWith("❯") || !isRule(rows[y - 1])) continue;
    const size = rows.slice(y).findIndex(isRule);
    if (size < 0 || (cursorRow !== undefined && (cursorRow < y || cursorRow >= y + size))) return null;
    return [y, y + size];
  }
  return null;
}

/** O `/model` pede confirmação quando a conversa já está em cache no modelo atual. Nenhum hook avisa. */
export const isModelSwitch = (p: Pick<TerminalPrompt, "options"> | null) => !!p?.options.some((o) => /^(?:Yes, switch to |No, go back$)/i.test(o.original));

/** Pergunta do Claude Code ao abrir numa pasta nova: confiar nos arquivos dela? */
export const isTrustPrompt = (p: TerminalPrompt | null) => !!p?.options.some((o) => /^Yes, I trust this folder/i.test(o.original));

// ---------- Comandos "/" ----------

export type SlashItem = {
  name: string;
  description: string;
  /** "terminal": abre uma tela interativa do CLI; o app troca para o terminal. */
  mode: "send" | "terminal";
  group: "Comandos" | "Skills e comandos do projeto" | "Seus comandos e skills";
};

const BUILTIN: [string, string, SlashItem["mode"]][] = [
  ["compact", "Resume a conversa para liberar contexto", "send"],
  ["clear", "Começa uma conversa nova nesta aba", "send"],
  ["review", "Revisa as alterações da branch", "send"],
  ["security-review", "Revisa a segurança das alterações", "send"],
  ["init", "Cria o CLAUDE.md do projeto", "send"],
  ["pr-comments", "Traz os comentários do PR", "send"],
  ["context", "Mostra o uso do contexto", "send"],
  ["cost", "Mostra o custo da sessão", "send"],
  ["add-dir", "Dá acesso a outra pasta", "send"],
  ["model", "Troca o modelo", "terminal"],
  ["effort", "Troca o esforço", "terminal"],
  ["agents", "Gerencia os subagentes", "terminal"],
  ["mcp", "Gerencia os MCPs", "terminal"],
  ["permissions", "Regras de aprovação", "terminal"],
  ["hooks", "Gerencia os hooks", "terminal"],
  ["memory", "Edita a memória (CLAUDE.md)", "terminal"],
  ["config", "Configurações do Claude Code", "terminal"],
  ["resume", "Retoma outra conversa", "terminal"],
  ["rewind", "Volta a conversa e o código a um ponto anterior", "terminal"],
  ["status", "Conta, modelo e versão", "terminal"],
  ["usage", "Uso do plano", "terminal"],
  ["doctor", "Diagnóstico da instalação", "terminal"],
  ["login", "Entra na conta", "terminal"],
  ["help", "Ajuda do Claude Code", "terminal"],
];

/** Comandos embutidos que só funcionam com argumento no chat (sem ele abrem menu). */
const SEND_WITH_ARGS = new Set(["model", "effort"]);

export function slashItems(custom: { name: string; description: string; scope: string }[]): SlashItem[] {
  const builtin = BUILTIN.map(([name, description, mode]) => ({ name, description, mode, group: "Comandos" as const }));
  const names = new Set(builtin.map((b) => b.name));
  const extra = custom
    .filter((c) => !names.has(c.name))
    .map((c) => ({
      name: c.name,
      description: c.description,
      mode: "send" as const,
      group: c.scope === "projeto" ? ("Skills e comandos do projeto" as const) : ("Seus comandos e skills" as const),
    }));
  return [...builtin, ...extra];
}

/** Itens do menu para o que foi digitado depois da "/". */
export function filterSlash(items: SlashItem[], query: string): SlashItem[] {
  const q = query.toLowerCase();
  const starts = items.filter((i) => i.name.toLowerCase().startsWith(q));
  const contains = items.filter((i) => !starts.includes(i) && (i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)));
  return [...starts, ...contains];
}

/** Mensagem que abre uma tela interativa do CLI (o app mostra o terminal). */
export function opensTerminal(text: string, items: SlashItem[]): boolean {
  const m = /^\/([\w:-]+)(\s+\S.*)?$/s.exec(text.trim());
  if (!m) return false;
  const item = items.find((i) => i.name === m[1]);
  if (!item || item.mode !== "terminal") return false;
  return !(m[2] && SEND_WITH_ARGS.has(m[1]));
}

// ---------- Envio ----------

/**
 * Texto a digitar no terminal. Com várias linhas vai como colagem (bracketed
 * paste), para o Enter de cada linha não enviar a mensagem pela metade.
 */
export function typedText(text: string): string {
  const t = text.replace(/\r\n/g, "\n").trimEnd();
  return t.includes("\n") ? `\x1b[200~${t}\x1b[201~` : t;
}

/**
 * Texto de outro agente (send_to_session): sempre colagem e sem caracteres de
 * controle. Sem o ESC, um `\x1b[201~` no texto não fecha a colagem, e nada
 * dele chega ao Claude como se o usuário tivesse digitado.
 */
export function agentPaste(text: string): string {
  const t = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
  return `\x1b[200~${t}\x1b[201~`;
}

// ---------- Anexos ----------

/**
 * Como o anexo vai na mensagem: `@caminho`, que o Claude Code lê sozinho
 * (imagem também). Relativo à pasta da sessão quando está dentro dela; com
 * espaço, entre aspas.
 */
export function attachmentRef(path: string, cwd: string): string {
  const p = path.replace(/\\/g, "/");
  const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  const inside = p.toLowerCase().startsWith(root.toLowerCase()) && p.length > root.length;
  const ref = inside ? p.slice(root.length) : p;
  return /\s/.test(ref) ? `@"${ref}"` : `@${ref}`;
}

/** Mensagem com os anexos no fim, numa linha própria. */
export function withAttachments(text: string, refs: string[]): string {
  if (!refs.length) return text;
  return text ? `${text}\n\n${refs.join(" ")}` : refs.join(" ");
}

// ---------- Colar e atalhos ----------

/** Imagens a anexar de uma colagem. Com texto junto (Excel, Word), vale o texto. */
export function pasteImages<T extends { type: string }>(files: T[], text: string): T[] {
  return text.trim() ? [] : files.filter((f) => f.type.startsWith("image/"));
}

/** Ctrl+F (ou Cmd+F) que ninguém tratou antes (o editor de código tem a própria busca). */
export function isFindKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.defaultPrevented && e.key.toLowerCase() === "f";
}

// ---------- Busca na conversa ----------

/** Caractere sem acento e minúsculo (um para um, para os índices baterem com o original). */
const fold = (c: string) => c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()[0] ?? c;

/** Trechos de `text` que batem com `query`, sem diferenciar maiúsculas nem acentos. */
export function matchOffsets(text: string, query: string): [number, number][] {
  if (!query.trim()) return [];
  const t = text.split("").map(fold).join(""); // unidades UTF-16, como os offsets do DOM
  const q = query.split("").map(fold).join("");
  const out: [number, number][] = [];
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) out.push([i, i + q.length]);
  return out;
}

/** Modos que o Shift+Tab percorre, na ordem do menu. */
export const MODES = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"] as const;

/** Nome de cada modo de permissão (o valor vem dos hooks e do rodapé do terminal). */
export const MODE_LABEL: Record<string, string> = {
  default: "Pedir aprovação",
  acceptEdits: "Aceitar edições",
  plan: "Planejar",
  auto: "Aprovar por mim",
  bypassPermissions: "Acesso total",
  dontAsk: "Sem perguntar",
};

/** Aviso de quem escolhe "Acesso total" (Nova tarefa, Configurações, primeiro uso). */
export const BYPASS_WARNING = "Acesso total: o Claude edita arquivos e roda comandos sem pedir aprovação, inclusive os que apagam coisas ou saem para a internet. Use só em repositórios em que você confia.";

/** Linha do rodapé do Claude Code (2.1.339): "⏸ manual mode on", "⏵⏵ accept edits on (shift+tab…)". */
const FOOTER_LINE = /^\s*(?:⏸|⏵⏵)\s+(manual mode|accept edits|plan mode|auto mode|bypass permissions) on\b/;
const FOOTER_MODE: Record<string, string> = {
  "manual mode": "default",
  "accept edits": "acceptEdits",
  "plan mode": "plan",
  "auto mode": "auto",
  "bypass permissions": "bypassPermissions",
};

/**
 * Modo atual lido no rodapé do terminal; null se não aparece. Só as últimas
 * linhas com texto e só a linha do rodapé: o mesmo texto citado num diff ou
 * numa resposta do Claude não conta.
 */
export function footerMode(lines: string[]): string | null {
  for (const line of lines.filter((l) => l.trim()).slice(-3).reverse()) {
    const m = FOOTER_LINE.exec(line);
    if (m) return FOOTER_MODE[m[1]];
  }
  return null;
}

/** Shells rodando em paralelo, pelo rodapé ("… · 1 shell · ↓ to manage"); 0 se não aparece. */
export function footerShells(lines: string[]): number {
  for (const line of lines.filter((l) => l.trim()).slice(-3)) {
    const m = /(?:^|·)\s*(\d+) (?:shells?|background tasks?)\s*(?:·|$)/.exec(line.trim());
    if (m) return Number(m[1]);
  }
  return 0;
}

/** Modo na tela, ou null com uma caixa de permissão aberta (lá o Shift+Tab aprova coisas). */
export function screenMode(lines: string[]): string | null {
  const mode = footerMode(lines);
  if (!mode) return null;
  // Mesmo um menu desconhecido pode interpretar Shift+Tab como uma resposta.
  const options = currentDialog(lines).map(l => OPTION.exec(l)).filter(m => m !== null);
  if (options.length >= 2 || options.some(m => m[1]) || hasTrustCue(lines)) return null;
  return mode;
}

/**
 * Aperta Shift+Tab até o rodapé mostrar `target`. Para ao voltar ao modo de
 * partida (o modo não está no ciclo desta sessão) ou se o rodapé some.
 */
export async function cycleTo(
  target: string,
  io: { press: () => void; read: () => string | null; wait: (ms: number) => Promise<void> },
): Promise<{ mode: string | null; reached: boolean }> {
  const start = io.read();
  if (start == null) return { mode: null, reached: false };
  let cur: string | null = start;
  for (let i = 0; i < 6 && cur !== target; i++) {
    const prev: string = cur;
    io.press();
    // Espera o terminal redesenhar o rodapé (até ~800 ms).
    for (let t = 0; t < 16 && (cur = io.read()) === prev; t++) await io.wait(50);
    // Não redesenhou: não dá para saber onde parou; apertar de novo passaria do ponto.
    if (cur === prev) return { mode: null, reached: false };
    if (cur == null || cur === start) break;
  }
  return { mode: cur, reached: cur === target };
}

/** Ferramentas só de leitura, juntadas numa linha "Explorou…". */
const EXPLORE = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch"]);

/** Só contamos uma suíte identificada com segurança no final da saída. */
export function passedTests(output: string) {
  const lines = output.trim().split(/\r?\n/);
  const last = lines.pop() ?? "";
  if (lines.some(line => /^(Passed|Aprovado|Failed|Falha|Reprovado)!/i.test(line))) return;
  const count = /^(?:Aprovado|Passed)!\s*[-–]?\s*(?:Com falha|Failed):\s*0,\s*(?:Aprovado|Passed):\s*([1-9]\d*)(?:,|$)/i.exec(last)?.[1];
  if (count) return count === "1" ? "1 teste passou" : count + " testes passaram";
}

/** Compacta somente blocos concluídos de operações conhecidas. */
export function completedTools(tools: ToolCall[]) {
  if (tools.length < 2) return null;
  const files = new Set<string>();
  let reads = 0;
  let tests: string | undefined;
  let runs = 0;
  for (const t of tools) {
    if (!t.result || t.result.error !== false || t.input.run_in_background) return null;
    if (EXPLORE.has(t.name)) reads++;
    else if (["Edit", "MultiEdit", "Write"].includes(t.name) && typeof t.input.file_path === "string" && t.input.file_path)
      files.add(t.input.file_path);
    else if (t.name === "Bash" && typeof t.input.command === "string" && /^(dotnet test|npm test|cargo test|pytest)$/.test(t.input.command)) {
      runs++;
      if (t.input.command === "dotnet test") tests = passedTests(t.result.text);
    } else if (t.name !== "TodoWrite") return null;
  }
  if (!files.size && !runs) return null; // groupTools já resume a exploração.
  const label = [
    files.size === 1 ? "1 arquivo editado" : files.size ? files.size + " arquivos editados" : "",
    !files.size && reads ? (reads === 1 ? "1 consulta" : reads + " consultas") : "",
    runs > 1 ? runs + " execuções de testes" : runs && !tests ? "Testes executados" : "",
  ].filter(Boolean).join(" · ");
  return { label, tests: runs === 1 ? tests : undefined, edited: files.size > 0 };
}

export type ToolGroup = { kind: "explore"; key: string; tools: ToolCall[]; label: string } | { kind: "tool"; key: string; tool: ToolCall };

/** Junta leituras e buscas seguidas (2 ou mais) numa linha só; o resto fica uma linha por ferramenta. */
export function groupTools(tools: ToolCall[]): ToolGroup[] {
  const out: ToolGroup[] = [];
  let run: ToolCall[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const files = run.filter((t) => t.name === "Read").length;
      const searches = run.length - files;
      const parts = [
        files ? `${files} arquivo${files > 1 ? "s" : ""}` : "",
        searches ? `${searches} busca${searches > 1 ? "s" : ""}` : "",
      ].filter(Boolean);
      out.push({ kind: "explore", key: run[0].id, tools: run, label: `Explorou ${parts.join(", ")}` });
    } else for (const t of run) out.push({ kind: "tool", key: t.id, tool: t });
    run = [];
  };
  for (const t of tools) {
    if (EXPLORE.has(t.name)) run.push(t);
    else {
      flush();
      out.push({ kind: "tool", key: t.id, tool: t });
    }
  }
  flush();
  return out;
}

// ---------- Conversa do maestro ----------

/** Recado do maestro (ou de outra aba) para uma tarefa, pela ferramenta do app. `to` é como ela foi citada. */
export function sentMessage(tool: ToolCall): { to: string; text: string } | null {
  if (!/^mcp__.+__send_to_session$/.test(tool.name)) return null;
  const [to, text] = [str(tool.input.session_id ?? tool.input.session), str(tool.input.message)];
  return to && text ? { to, text } : null;
}

/** Chaves das mensagens que começam uma fala do agente: a primeira depois de cada pedido. */
export function speechStarts(items: ChatItem[]): Set<string> {
  const keys = new Set<string>();
  let speaking = false;
  for (const it of items) {
    if (it.kind === "user" || it.kind === "command") speaking = false;
    else if (it.kind === "assistant" && !speaking) {
      keys.add(it.key);
      speaking = true;
    }
  }
  return keys;
}
