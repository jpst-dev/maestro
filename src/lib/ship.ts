/**
 * Revisar as alterações da sessão e entregá-las sem sair do app: comentários
 * na linha que vão para o Claude da sessão, commit e PR/MR.
 */

import { crOf, observedCr, type ChangeState } from "./board";
import type { FileStat } from "./changes";
import type { Change } from "./code";

/** Uma releitura do Git só preserva a conferência se os mesmos caminhos têm os mesmos estados. */
export function sameChanges(reviewed: Change[], current: Change[]): boolean {
  if (reviewed.length !== current.length) return false;
  const status = new Map(reviewed.map((c) => [c.path, c.status]));
  return current.every((c) => status.get(c.path) === c.status);
}

/** Comentário numa linha de um arquivo (linha do arquivo como está agora). */
export type ReviewComment = {
  id: string;
  path: string;
  line: number;
  text: string;
  /** A linha comentada, para o Claude achar mesmo se o arquivo mudar. */
  snippet: string;
};

export type Provider = "github" | "gitlab";

/** O que o app sabe do repositório para a entrega (comando `ship_info`). */
export type ShipInfo = {
  /** Endereço de escrita sem credenciais e identificação conferida pelo Git. */
  destination: { id: string; label: string } | null;
  originId?: string | null;
  provider: Provider | null;
  branches: string[];
  remoteDefault: string | null;
  repo: string | null;
  added: number;
  removed: number;
  lastSubject: string | null;
};

export type Opened = { url: string | null; created: boolean; note: string | null };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Pedido ao Claude com os comentários, em ordem de arquivo e linha. */
export function reviewMessage(comments: ReviewComment[]): string {
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const items = sorted.map((c, i) => {
    const code = c.snippet.trim() ? ` (\`${clip(c.snippet.trim().replace(/`/g, "'"), 80)}\`)` : "";
    const body = c.text
      .trim()
      .split(/\r?\n/)
      .map((l) => `   ${l}`)
      .join("\n");
    return `${i + 1}. ${c.path}:${c.line}${code}\n${body}`;
  });
  const one = sorted.length === 1;
  return [
    "[Revisão das alterações, pelo Maestro]",
    `Ajuste o código conforme ${one ? "este comentário" : "estes comentários"} de revisão. O número é a linha no arquivo como está agora; não faça commit, eu reviso de novo antes.`,
    "",
    ...items,
  ].join("\n");
}

/**
 * Branch de destino sugerida. Vale, nesta ordem: a última escolhida para o
 * projeto; no ME, master no meweb e develop nos outros repos (APIs/gRPC);
 * a branch padrão do remoto; main/master/develop.
 */
export function defaultTarget(o: { branches: string[]; remoteDefault: string | null; repo: string | null; me: boolean; saved?: string | null; current?: string | null }): string {
  const has = (b: string) => o.branches.includes(b) && b !== o.current;
  if (o.saved && has(o.saved)) return o.saved;
  if (o.me) {
    if (o.repo?.toLowerCase() === "meweb" && has("master")) return "master";
    if (has("develop")) return "develop";
  }
  if (o.remoteDefault && has(o.remoteDefault)) return o.remoteDefault;
  return ["main", "master", "develop"].find(has) ?? o.remoteDefault ?? "main";
}

/** Título do PR/MR: no padrão do ME.PRO quando há card ("ME.PRO PI-1 - título do card"). */
export function prTitle(o: { key: string | null; cardTitle?: string | null; sessionTitle: string }): string {
  if (o.key) {
    const rest = (o.cardTitle ?? o.sessionTitle).replace(new RegExp(`^\\s*${o.key}\\s*[-:·]?\\s*`, "i"), "").trim();
    return `ME.PRO ${o.key} - ${rest}`;
  }
  return o.sessionTitle.trim();
}

/** "PR" no GitHub, "MR" no GitLab. */
export const requestKind = (p: Provider | null) => (p === "gitlab" ? "MR" : "PR");

/** Chave do localStorage com o último destino escolhido no projeto. */
export const targetKey = (projectId: string) => `shipTarget:${projectId}`;

/** Por que não dá para mandar ao Claude da sessão agora (null = dá). */
export function sendBlock(status: string): string | null {
  switch (status) {
    case "working":
      return "O Claude está trabalhando. Junte os comentários à revisão e mande quando ele terminar.";
    case "input":
      return "O Claude está esperando uma resposta sua. Responda antes de mandar os comentários.";
    case "paused":
      return "Abra a aba da sessão para o Claude voltar antes de mandar.";
    case "exited":
      return "O Claude desta aba foi encerrado.";
    default:
      return null;
  }
}

export function shipFiles(local: FileStat[], off: ReadonlySet<string>) {
  return { included: local.filter(c => !off.has(c.path)), excluded: local.filter(c => off.has(c.path)) };
}

export function shipOptions(branch: string | null, provider: Provider | null, lookup: ChangeState | undefined, noGithubToken: boolean, originId: string | null | undefined) {
  const matched = !!provider && !!originId && !!lookup && "cr" in lookup && lookup.originId === originId;
  const cr = matched ? observedCr(lookup) : null;
  const open = cr?.state === "open" ? cr : null;
  const own = !!open && open.provider === provider && !!crOf(lookup);
  const checked = matched && (!cr || cr.provider === provider);
  const page = !!branch && provider === "github" && noGithubToken && !open &&
    (!lookup || "error" in lookup || (checked && !lookup.readOnly));
  const request = !!branch && !!provider && checked && !open && !lookup?.readOnly;
  return { open, own, checked, page, request };
}
