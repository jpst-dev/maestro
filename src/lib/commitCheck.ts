import type { FileStat } from "./changes";
import type { Change } from "./code";
import { sameChanges } from "./ship";

/** Leitura do conteúdo exato que entraria no commit (`ship_snapshot`). */
export type Snapshot = { state: "loading" } | { state: "failed"; error: string } | { state: "ready"; tree: string };

/** O conteúdo de um arquivo no commit preparado: muda mesmo com os totais iguais. */
export type SnapshotFile = { path: string; id: string };
/** Resposta de `ship_snapshot`. */
export type SnapshotReading = { tree: string; files: SnapshotFile[] };

/** Antes de iniciar a entrega, só os diffs apresentados fixam a referência. Depois, vale toda a seleção. */
export const contentChanged = (known: ReadonlyMap<string, string>, files: SnapshotFile[], presented?: ReadonlySet<string> | ReadonlyMap<string, string | null>) =>
  files.some(({ path, id }) => (!presented || presented.has(path)) && known.has(path) && known.get(path) !== id);

/** O blob vem dos próprios bytes exibidos. A ausência de prova também exige aceite. */
export function displayedChanged(seen: ReadonlyMap<string, string | null> | undefined, files: SnapshotFile[], selected: string[]) {
  if (!seen?.size) return false;
  const ids = new Map(files.map(f => [f.path, f.id]));
  return selected.some(path => {
    if (!seen.has(path)) return false;
    const blob = seen.get(path);
    const id = ids.get(path);
    if (!blob || !id) return true;
    return blob === "deleted" ? !id.startsWith("000000 ") : id !== "100644 " + blob && id !== "100755 " + blob;
  });
}

/** A leitura com os arquivos escolhidos já conhecidos que não entram mais no commit (id vazio). */
export const selectedFiles = (known: ReadonlyMap<string, string>, files: SnapshotFile[], selected: string[]): SnapshotFile[] => {
  const read = new Set(files.map(f => f.path));
  return [...files, ...selected.filter(path => known.has(path) && !read.has(path)).map(path => ({ path, id: "" }))];
};

export type CommitCheck = {
  /** O que o Git mostra agora. */
  changes: Change[];
  /** A lista que a pessoa conferiu (null = precisa conferir de novo). */
  reviewed: Change[] | null;
  /** Só estes arquivos (null = todos). */
  picked: string[] | null;
  snapshot: Snapshot;
  /** O Git não respondeu. */
  unavailable?: boolean;
};

export type CommitBlock = { kind: "unavailable" | "stale" | "empty" | "loading" | "failed"; text: string };

/** Por que ainda não dá para commitar (null = lista e conteúdo conferidos). */
export function commitBlock({ changes, reviewed, picked, snapshot, unavailable }: CommitCheck): CommitBlock | null {
  if (unavailable) return { kind: "unavailable", text: "Não foi possível conferir os arquivos no Git." };
  if (!reviewed || !sameChanges(reviewed, changes)) {
    return { kind: "stale", text: changes.length ? "Os arquivos ou o conteúdo deles mudaram. Confira antes de continuar." : "Não há mais alterações para commitar." };
  }
  if (!changes.length) return { kind: "empty", text: "Não há alterações para commitar." };
  if (picked && !picked.length) return { kind: "empty", text: "Marque pelo menos um arquivo." };
  if (snapshot.state === "loading") return { kind: "loading", text: "Conferindo os arquivos…" };
  if (snapshot.state === "failed") return { kind: "failed", text: `Não foi possível conferir os arquivos: ${snapshot.error}` };
  return null;
}

/** A lista conferida quando o Git mostra outra. `null` = o commit recusou: só a pessoa confirma a próxima. */
export function followList(reviewed: Change[] | null, changes: Change[], follow: boolean): Change[] | null {
  if (!reviewed) return changes.length ? null : changes;
  return follow && !sameChanges(reviewed, changes) ? changes : reviewed;
}

/** Commit feito cujo envio falhou, à espera de "Tentar enviar de novo". */
export type PendingPush = { sha: string; root: string; branch: string | null };

/** O envio só pode ser repetido onde o commit foi feito. */
export const retryPush = (pending: PendingPush | null, root: string, branch: string | null) =>
  pending && pending.root === root && pending.branch === branch ? pending : null;

/** Só a leitura atual pode confirmar o destino autorizado no primeiro envio. */
export function retryDestination(saved: string | null, current: string | null): "ready" | "unread" | "changed" {
  if (!current) return "unread";
  return current === saved ? "ready" : "changed";
}

/** Os totais exibidos ainda são os de agora? `files` foi lido depois da árvore. */
export function sameTotals(shown: FileStat[], files: FileStat[]) {
  const now = new Map(files.map(f => [f.path, f]));
  return shown.every(({ path, status, added, removed }) => {
    const f = now.get(path);
    // Sem contagem para esta mudança, a lista também a mostra sem totais.
    return f?.status === status ? f.added === added && f.removed === removed : added === null && removed === null;
  });
}

export function commitPaths(changes: Change[], picked: string[] | null) {
  if (!picked) return null;
  const paths = new Set(changes.map(c => c.path));
  if (!picked.length || new Set(picked).size !== picked.length || picked.some(path => !paths.has(path))) {
    throw new Error("Confira a seleção de arquivos.");
  }
  return picked.length === changes.length ? null : picked;
}

/** Argumentos do commit. Sem a conferência completa, falha em vez de commitar às cegas. */
export function commitArgs(check: CommitCheck): { expected: string[]; tree: string; paths: string[] | null } {
  const block = commitBlock(check);
  if (block || check.snapshot.state !== "ready") throw new Error(block?.text ?? "Confira a lista de arquivos.");
  const expected = check.reviewed!.map((c) => c.path);
  return { expected, tree: check.snapshot.tree, paths: commitPaths(check.changes, check.picked) };
}
