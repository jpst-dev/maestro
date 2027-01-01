/** Partes do painel de código que não dependem do editor nem do React. */

export type DirEntry = { name: string; path: string; dir: boolean; ignored: boolean };
export type Change = { path: string; status: "M" | "A" | "D" | "R" | "U" | "?" };
export type Encoding = "utf-8" | "utf-8-bom" | "windows-1252";
export type FileContent = {
  blob?: string | null;
  text: string | null;
  encoding: Encoding;
  mtime: number;
  size: number;
  binary: boolean;
  tooLarge: boolean;
};

/** Uma linha da árvore já aberta, na ordem em que aparece. */
export type TreeRow = { entry: DirEntry; depth: number; open: boolean; loading: boolean };

/**
 * Achata a árvore em linhas, descendo só nas pastas abertas cujo conteúdo já
 * foi carregado. Assim a lista pode ser virtualizada mesmo em pastas enormes.
 */
export function flattenTree(
  children: Map<string, DirEntry[]>,
  expanded: Set<string>,
  dir = "",
  depth = 0,
  out: TreeRow[] = [],
): TreeRow[] {
  for (const entry of children.get(dir) ?? []) {
    const open = entry.dir && expanded.has(entry.path);
    out.push({ entry, depth, open, loading: open && !children.has(entry.path) });
    if (open) flattenTree(children, expanded, entry.path, depth + 1, out);
  }
  return out;
}

export function changesNotice(count: number, unavailable: boolean | undefined): string | null {
  if (unavailable) {
    return count ? "Não foi possível consultar o Git. A lista está desatualizada." : "Não foi possível consultar o Git.";
  }
  return unavailable === false && count === 0 ? "Nenhuma alteração desde o último commit." : null;
}

/** Pastas que contêm alguma alteração, para marcar na árvore. */
export function changedDirs(changes: Change[]): Set<string> {
  const dirs = new Set<string>();
  for (const c of changes) {
    let p = c.path;
    for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/")) {
      p = p.slice(0, i);
      if (dirs.has(p)) break;
      dirs.add(p);
    }
  }
  return dirs;
}

/** Pastas a abrir para mostrar o arquivo na árvore. */
export function parentDirs(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Quebra de linha usada no arquivo, para gravar do mesmo jeito. */
export function detectEol(text: string): "\r\n" | "\n" {
  const i = text.indexOf("\n");
  return i > 0 && text[i - 1] === "\r" ? "\r\n" : "\n";
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function dirName(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export const CHANGE_LABEL: Record<Change["status"], string> = {
  M: "alterado",
  A: "novo",
  D: "apagado",
  R: "renomeado",
  U: "em conflito",
  "?": "novo, fora do git",
};

/** Extensões comuns no time que o pacote de linguagens não reconhece sozinho. */
const ALIASES: Record<string, string> = {
  cshtml: "x.html",
  razor: "x.html",
  aspx: "x.html",
  ascx: "x.html",
  master: "x.html",
  csproj: "x.xml",
  vbproj: "x.xml",
  props: "x.xml",
  targets: "x.xml",
  config: "x.xml",
  resx: "x.xml",
  xaml: "x.xml",
  wsdl: "x.xml",
  nuspec: "x.xml",
  pubxml: "x.xml",
  proj: "x.xml",
  editorconfig: "x.ini",
  env: "x.properties",
  mjs: "x.js",
  cjs: "x.js",
  mts: "x.ts",
  cts: "x.ts",
};

/** Nome a usar para escolher a linguagem do arquivo. */
export function languageFileName(path: string): string {
  const name = baseName(path);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (name.startsWith(".env")) return ALIASES.env;
  return ALIASES[ext] ?? name;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Menor troca que leva `before` a `after` (corta o começo e o fim iguais).
 * Recarregar um arquivo assim mantém o cursor e a rolagem no lugar.
 */
export function minimalChange(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < max - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  )
    end++;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
