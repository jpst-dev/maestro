import { useEffect, useState } from "react";
import type { Change } from "../../lib/code";
import { commitArgs, commitBlock, followList, type CommitCheck, type Snapshot } from "../../lib/commitCheck";
import { invoke } from "../../lib/diagnostics";

type Options = {
  root: string;
  changes: Change[];
  /** Só estes arquivos (null = todos). */
  picked: string[] | null;
  unavailable?: boolean;
  /** Ninguém está entregando agora (aba escondida, agente trabalhando): não lê o conteúdo. */
  paused?: boolean;
  /**
   * A lista nova vale sozinha enquanto a pessoa não começou a entregar. No
   * diálogo, e depois que ela mexe no rodapé, só ela confirma a lista.
   */
  follow?: boolean;
  /** O commit recusou esta lista antes de a pessoa sair da tarefa: ela volta pedindo conferência. */
  refused?: boolean;
  onRefused?: (refused: boolean) => void;
};

/**
 * Conferência do que entra no commit: a lista que a pessoa viu e o conteúdo
 * exato dela (`ship_snapshot`). Sem os dois, `args()` falha e nada é commitado.
 */
export function useCommitCheck({ root, changes, picked, unavailable, paused, follow, refused, onRefused }: Options) {
  const [reviewed, setReviewed] = useState<Change[] | null>(refused ? null : changes);
  const [snapshot, setSnapshot] = useState<Snapshot>({ state: "loading" });
  const [round, setRound] = useState(0);
  const pick = picked && JSON.stringify(picked);

  useEffect(() => {
    if (unavailable) return;
    const next = followList(reviewed, changes, !!(follow || paused));
    if (next === reviewed) return;
    setReviewed(next);
    if (!reviewed) onRefused?.(false);
  }, [follow, paused, unavailable, changes, reviewed]);

  // A cada conferência (lista nova, arquivos marcados, "Conferir"), guarda o conteúdo visto.
  useEffect(() => {
    setSnapshot({ state: "loading" });
    if (paused || !reviewed?.length || pick === "[]") return;
    let live = true;
    invoke<string>("ship_snapshot", { root, paths: pick && JSON.parse(pick) })
      .then((tree) => live && setSnapshot(tree ? { state: "ready", tree } : { state: "failed", error: "o Git não respondeu" }))
      .catch((e) => live && setSnapshot({ state: "failed", error: String(e).replace(/^Error: /, "") }));
    return () => {
      live = false;
    };
  }, [root, reviewed, pick, paused, round]);

  const check: CommitCheck = { changes, reviewed, picked, snapshot, unavailable };
  return {
    block: commitBlock(check),
    args: () => commitArgs(check),
    /** "Conferi a nova lista". */
    accept: () => {
      setReviewed(changes);
      onRefused?.(false);
    },
    /** O commit recusou: a lista precisa ser conferida de novo. */
    reject: () => {
      setReviewed(null);
      onRefused?.(true);
    },
    /** Lê o conteúdo de novo. */
    retry: () => setRound((n) => n + 1),
  };
}
