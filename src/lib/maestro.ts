import type { Project, Session } from "../types";
import type { MeproCard } from "./mepro";

/**
 * Projeto interno das abas maestro (toda sessão precisa de um projeto). Não
 * é salvo, não aparece na Nova tarefa nem na seção Projetos; o caminho fica
 * vazio porque cada maestro roda na pasta do próprio PDD.
 */
export const MAESTRO_PROJECT_ID = "maestro";
/** O maestro não é um projeto: sigla neutra (token `--text`), fora da paleta dos projetos. */
export const MAESTRO_PROJECT: Project = { id: MAESTRO_PROJECT_ID, name: "Maestro", path: "", mono: "MA", color: "var(--text)" };

const line = (c: MeproCard, open: Set<string>) =>
  [`${c.key} · ${c.titulo ?? "(sem título)"}`, c.status ? ` — ${c.status}` : "", open.has(c.key) ? " · aba aberta" : ""].join("");

/** `PDD.md` da pasta do maestro: o que o app sabe do PDD ao abrir (ou reabrir) a aba. */
export function pddMarkdown(pdd: MeproCard, docs: string, tree: MeproCard[], sessions: Session[]): string {
  const open = new Set(sessions.flatMap((s) => (s.card && s.kind !== "maestro" ? [s.card.key] : [])));
  const stories = tree.filter((c) => c.paiKey === pdd.key).sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  const treeLines = stories.flatMap((h) => {
    const tasks = tree.filter((c) => c.paiKey === h.key).sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    return [`- ${line(h, open)}${tasks.length ? "" : " · sem tarefas"}`, ...tasks.map((t) => `  - ${line(t, open)}`)];
  });
  return [
    `# ${pdd.key} · ${pdd.titulo ?? "(sem título)"}`,
    "",
    [pdd.tipo, pdd.status, pdd.responsavelNome].filter(Boolean).join(" · "),
    "",
    "## Descrição",
    "",
    pdd.descricao?.trim() || "(sem descrição)",
    "",
    "## Docs",
    "",
    docs.trim() || "(sem docs)",
    "",
    "## Histórias e tarefas",
    "",
    ...(treeLines.length ? treeLines : ["(nenhuma história ainda)"]),
    "",
    "---",
    "Escrito pelo Maestro ao abrir a aba e reescrito ao reabrir. \"aba aberta\" = já existe uma aba no Maestro para o card.",
    "",
  ].join("\n");
}

/** Variáveis do modelo do maestro: a chave do PDD e o trecho da história em foco (vazio sem história). */
export const MAESTRO_VARS = ["pdd", "foco"] as const;

/**
 * Padrão do primeiro pedido da aba maestro: conduz a divisão do PDD com uma
 * única aprovação. É o texto que Configurações › Prompts mostra; a pessoa pode
 * salvar outro em `modelos/maestro.md`. O texto só orienta: concessões,
 * ferramentas e modo de permissão do maestro não dependem dele.
 */
export const DEFAULT_MAESTRO_TEMPLATE =
  [
    "Você é o maestro do PDD {pdd} no Maestro: coordena o PDD inteiro (todas as histórias) a partir desta pasta. {foco}",
    "",
    "1. Leia o PDD.md desta pasta: descrição, docs, histórias e tarefas com status, e quais já têm aba aberta. Se precisar de mais, leia pelo MCP do ME.PRO (getIssue, getIssueChildren).",
    "2. Descubra os repositórios: list_projects do Maestro, os títulos e descrições das histórias (costumam listar os repositórios) e, se precisar, o código dos projetos (só leitura).",
    "3. Compare com o que já existe e proponha só o que falta, numa tabela com as colunas: história | tarefa ('[repo] [camada] descrição') | repositório | onde (worktree, o padrão, ou main) | base (a branch padrão do remoto, ou a branch de uma tarefa irmã ainda não mergeada) | abrir agora (sim/não). Ponha as tarefas na ordem sugerida (por exemplo backend → gRPC → BFF → front). História nova é do tipo Tarefa, filha do PDD, com a descrição 'Como <papel>, quero <o quê>, para <por quê>' e critérios de aceite.",
    "4. Espere o meu ok. Ele é uma única aprovação: com ele você cria os cards e abre as abas da tabela, sem perguntar card por card.",
    "5. Depois do ok:",
    "   - releia os filhos com getIssueChildren logo antes do createIssues, para não duplicar card (o que já existir, use);",
    "   - crie os cards com createIssues, com o pai certo, eu como responsável e o Time do pai (campo Time no getIssue do pai; sem Time o ME.PRO não deixa mudar o status). Se o createIssues não aceitar o Time, preencha logo depois com updateIssue (fields: time);",
    "   - escreva o contrato.md nesta pasta: flags, APIs e campos combinados entre os repositórios;",
    "   - abra as abas marcadas com create_task: project = o repositório, from = a chave da tarefa, parent = a história, where e base como na tabela, e instructions com o escopo daquele repositório, o que não é com ele e o caminho completo do contrato.md.",
    "",
    "Pergunte sempre, mesmo depois do ok: antes de clonar um repositório novo (add_project), de editar ou cancelar um card que já existe, de mudar o escopo de uma aba filha que está trabalhando e de mudar status de card.",
    "Você pode ler, comparar e escrever nesta pasta. Use send_to_session apenas como coordenador com concessão aplicada nas duas abas e dentro do escopo autorizado. Sem concessão, apresente o aviso aqui.",
    "Regra: não edite código. Você lê os repositórios e escreve só nesta pasta (o PDD.md é do app; o contrato.md e suas notas são seus).",
  ].join("\n") + "\n";

/** Primeiro pedido da aba maestro, do modelo salvo (`template`) ou do padrão. Variável desconhecida fica como texto. */
export function maestroPrompt(key: string, focus: string | null, template?: string | null): string {
  const vars: Record<string, string> = { pdd: key, foco: focus ? `Comece pela história ${focus}, que foi a colada na Nova tarefa.` : "" };
  return (template?.trim() ? template : DEFAULT_MAESTRO_TEMPLATE)
    .replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
    .replace(/[ \t]+$/gm, "")
    .trim();
}

/** Avisos sobre um modelo do maestro: o que ele deixa de dizer ao Claude. Nenhum impede salvar. */
export function maestroTemplateIssues(text: string): string[] {
  const used = new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
  const unknown = [...used].filter((v) => !(MAESTRO_VARS as readonly string[]).includes(v));
  return [
    !used.has("pdd") && "O modelo não usa {pdd}: o pedido não dirá qual é o PDD.",
    !used.has("foco") && "O modelo não usa {foco}: a história colada na Nova tarefa ou escolhida em Tarefas não será citada.",
    !text.includes("PDD.md") && "O modelo não cita o PDD.md: é nele que o app grava a descrição, as histórias e as abas abertas do PDD.",
    unknown.length > 0 && `${unknown.length === 1 ? "Variável desconhecida" : "Variáveis desconhecidas"}: ${unknown.map((v) => `{${v}}`).join(", ")}. Vai para o pedido como texto, sem troca.`,
  ].filter((x): x is string => !!x);
}

/**
 * O que a pessoa escolheu na Nova tarefa ao abrir o maestro: o texto final do
 * editor (`null` abre sem mensagem; ausente, vale o modelo), os arquivos
 * (copiados para `anexos/`), o modelo e o esforço.
 */
export type MaestroExtra = { firstPrompt?: string | null; files: string[]; model: string; effort: string };

const refToken = (r: string) => (/\s/.test(r) ? `@"${r}"` : `@${r}`);
const CONTEXT_HEADER = "Contexto que eu trouxe para este PDD (leve em conta na leitura e na proposta):";

/** O texto já cita o anexo inteiro (e não outro de nome mais longo, como `ata.docx` para `ata.doc`). */
function cites(text: string, ref: string): boolean {
  const token = refToken(ref);
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    const rest = text.slice(i + token.length);
    // Depois do nome vem o fim, um espaço ou pontuação; um ponto só conta se não continuar o nome.
    if (token.endsWith('"') || !/^(?:[\w\-/\\]|\.\w)/.test(rest)) return true;
  }
  return false;
}

/**
 * Primeiro pedido com o contexto da pessoa no fim: o texto e os anexos como
 * `@anexos/arquivo`, que o Claude Code lê junto com o pedido. Cada anexo entra
 * uma vez (o que a pessoa já citou no texto não é repetido). Sem pedido, não
 * há mensagem: os anexos sozinhos não viram um envio.
 */
export function withMaestroContext(prompt: string | null, request: string, refs: string[]): string | null {
  if (!prompt?.trim()) return null;
  const text = request.trim();
  const fresh = [...new Set(refs)].filter((r) => !cites(prompt, r));
  if (!text && !fresh.length) return prompt;
  // O cabeçalho entra uma vez: o pedido pode já ter o contexto que a pessoa escreveu antes de colar o PDD.
  const parts = prompt.includes(CONTEXT_HEADER) ? [prompt] : [prompt, "", CONTEXT_HEADER];
  if (text) parts.push("", text);
  if (fresh.length) parts.push("", "Arquivos anexados (cópias na pasta anexos/ desta pasta):", fresh.map(refToken).join(" "));
  return parts.join("\n");
}

/**
 * Mensagem que o maestro recebe ao abrir. Pela Nova tarefa, é o texto do
 * editor (`firstPrompt`); pela barra lateral ou pela página Tarefas, o modelo salvo ou
 * o padrão. `refs` são os anexos já copiados para a pasta do PDD.
 */
export function maestroFirstPrompt(key: string, focus: string | null, o: { template?: string | null; firstPrompt?: string | null; refs: string[] }): string | null {
  const text = o.firstPrompt !== undefined ? o.firstPrompt?.trim() || null : maestroPrompt(key, focus, o.template);
  return withMaestroContext(text, "", o.refs);
}

/** Modelo e esforço do maestro: o escolhido ao abrir, senão o padrão do maestro, senão o das sessões. */
export function maestroLaunch(settings: { maestroModel: string; maestroEffort: string }, extra?: Pick<MaestroExtra, "model" | "effort"> | null) {
  return { model: extra?.model || settings.maestroModel || null, effort: extra?.effort || settings.maestroEffort || null, mode: null };
}

/** A aba maestro do PDD, se já existe (uma por PDD). */
export function findMaestro(sessions: Session[], key: string): Session | null {
  return sessions.find((s) => s.kind === "maestro" && s.work?.key === key) ?? null;
}

/** Uma execução por chave de cada vez: clicar duas vezes em "Abrir maestro" enquanto ele abre não cria duas abas. */
export function once(running: Map<string, Promise<void>>, key: string, run: () => Promise<void>): Promise<void> {
  const p = running.get(key) ?? run().finally(() => running.delete(key));
  running.set(key, p);
  return p;
}
