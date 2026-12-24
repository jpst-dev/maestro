import type { Change } from "./code";
import { sameChanges } from "./ship";

/** Leitura do conteúdo exato que entraria no commit (`ship_snapshot`). */
export type Snapshot = { state: "loading" } | { state: "failed"; error: string } | { state: "ready"; tree: string };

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
export type PendingPush = { sha: string; root: string; branch: string | null; error: string };

/** O envio só pode ser repetido onde o commit foi feito. */
export const retryPush = (pending: PendingPush | null, root: string, branch: string | null) =>
  pending && pending.root === root && pending.branch === branch ? pending : null;

/** Argumentos do commit. Sem a conferência completa, falha em vez de commitar às cegas. */
export function commitArgs(check: CommitCheck): { expected: string[]; tree: string; paths: string[] | null } {
  const block = commitBlock(check);
  if (block || check.snapshot.state !== "ready") throw new Error(block?.text ?? "Confira a lista de arquivos.");
  const expected = check.reviewed!.map((c) => c.path);
  return { expected, tree: check.snapshot.tree, paths: check.picked && check.picked.length < expected.length ? check.picked : null };
}
