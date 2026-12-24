import type { Project, Session } from "../types";
import { taskKey, type MeproCard } from "./mepro";

/** Cores dos projetos: claras o bastante para ler texto escuro por cima. */
export const PROJECT_COLORS = [
  "#8FA8FF",
  "#F29B6B",
  "#5FD3A0",
  "#C9A2FF",
  "#F5D76E",
  "#6FD0E0",
  "#F28FB8",
  "#B5D96B",
];

/** Sigla de 2 letras a partir do nome da pasta: "api-pagamentos" -> "AP". */
export function monogram(name: string): string {
  const parts = name.split(/[-_.\s]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const word = parts[0] ?? "?";
  return word.slice(0, 2).toUpperCase();
}

/** Primeira cor da paleta ainda não usada; se todas foram usadas, recomeça. */
export function nextColor(projects: Pick<Project, "color">[]): string {
  const used = new Set(projects.map((p) => p.color));
  return PROJECT_COLORS.find((c) => !used.has(c)) ?? PROJECT_COLORS[projects.length % PROJECT_COLORS.length];
}

/** Último segmento de um caminho, aceitando / e \. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Nome de branch/pasta a partir do título: "Corrigir login SSO" -> "corrigir-login-sso". */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "tarefa";
}

/** Compara caminhos ignorando barras e, em caminhos do Windows, maiúsculas. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const s = p.replace(/[\\/]+/g, "/").replace(/\/$/, "");
    return /^[a-z]:/i.test(s) || p.includes("\\") ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

/** Projetos novos para as pastas escolhidas, pulando as já adicionadas e cada uma com uma cor. */
export function projectsFromPaths(existing: Project[], paths: string[]): Project[] {
  const all = [...existing];
  const added: Project[] = [];
  for (const path of paths) {
    if (all.some((p) => samePath(p.path, path))) continue;
    const name = folderName(path);
    const project = { id: crypto.randomUUID(), name, path, mono: monogram(name), color: nextColor(all) };
    all.push(project);
    added.push(project);
  }
  return added;
}

/**
 * Título para exibir numa linha que já mostra a chave e o projeto: tira o
 * prefixo "CHAVE · " (ou "CHAVE ", "CHAVE - ", "CHAVE: ") e a etiqueta "[projeto]" do próprio projeto. Nunca vazio.
 * Sessão nomeada só com a chave mostra o título do card, quando ele é conhecido.
 */
export function displayTitle(title: string, key: string | null | undefined, projectName: string | undefined, cardTitle?: string | null): string {
  const esc = (x: string) => x.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  let t = key ? title.replace(new RegExp("^" + esc(key) + "\\s*[·:\\-–]?\\s+"), "") : title;
  if (projectName) t = t.replace(new RegExp("^\\[" + esc(projectName) + "\\]\\s*", "i"), "");
  const shown = t.trim() || title;
  return key && shown === key && cardTitle?.trim() ? cardTitle.trim() : shown;
}

/** "[prefs] [BFF] Alçada por nível": o nome e, à parte, as etiquetas do começo. Na lateral elas vão depois do nome, que é o que distingue as linhas. */
export function splitTags(title: string): { name: string; tags: string } {
  const [head] = title.match(/^(\[[^\]]+\]\s*)+/) ?? [""];
  const name = title.slice(head.length).trim();
  return name ? { name, tags: [...head.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim()).join(" ") } : { name: title, tags: "" };
}

/** O nome da tarefa em toda tela. Aberta pela branch, a sessão se chama como ela: o título do card diz mais. */
export function taskTitle(s: Session, cards: Record<string, MeproCard | undefined>, projectName: string | undefined): string {
  const key = taskKey(s);
  const card = cards[key ?? ""]?.titulo;
  return displayTitle(card && s.title === s.branch ? card : s.title, key, projectName, card);
}
