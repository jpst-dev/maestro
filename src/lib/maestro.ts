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

/** Primeiro pedido da aba maestro: conduz a divisão do PDD com uma única aprovação. */
export function maestroPrompt(key: string, focus: string | null): string {
  return [
    `Você é o maestro do PDD ${key} no Maestro: coordena o PDD inteiro (todas as histórias) a partir desta pasta.` +
      (focus ? ` Comece pela história ${focus}, que foi a colada na Nova tarefa.` : ""),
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
    "Não precisa perguntar para ler, comparar, escrever nesta pasta e mandar avisos informativos às abas filhas (send_to_session).",
    "Regra: não edite código. Você lê os repositórios e escreve só nesta pasta (o PDD.md é do app; o contrato.md e suas notas são seus).",
  ].join("\n");
}

/** Contexto que a pessoa trouxe ao abrir o maestro: texto e arquivos (copiados para `anexos/`). */
export type MaestroExtra = { request: string; files: string[]; model: string; effort: string };

/**
 * Primeiro pedido com o contexto da pessoa no fim: o texto e os anexos como
 * `@anexos/arquivo`, que o Claude Code lê junto com o pedido.
 */
export function withMaestroContext(prompt: string, request: string, refs: string[]): string {
  const text = request.trim();
  if (!text && !refs.length) return prompt;
  const parts = [prompt, "", "Contexto que eu trouxe para este PDD (leve em conta na leitura e na proposta):"];
  if (text) parts.push("", text);
  if (refs.length) parts.push("", "Arquivos anexados (cópias na pasta anexos/ desta pasta):", refs.map((r) => (/\s/.test(r) ? `@"${r}"` : `@${r}`)).join(" "));
  return parts.join("\n");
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
