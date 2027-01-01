import { useEffect, useMemo, useState } from "react";
import type { FileStat, LocalStats } from "../../lib/changes";
import type { Change } from "../../lib/code";
import { commitArgs, commitBlock, commitPaths, contentChanged, displayedChanged, followList, sameTotals, selectedFiles, type Snapshot, type SnapshotFile, type SnapshotReading } from "../../lib/commitCheck";
import { invoke } from "../../lib/diagnostics";

export type CheckMemory = {
  touched?: boolean;
  refused?: boolean;
  /** A abertura e a recusa esperam uma leitura da lista e dos totais iniciada depois delas. */
  awaiting?: object;
  reviewed?: Change[];
  baseline?: { selection: string; tree: string };
  /** Última leitura válida de cada arquivo, preservada durante uma recusa. */
  contents?: Map<string, string>;
  /** Caminhos do repositório cujo diff local a pessoa já viu, mesmo sem mexer na seleção. */
  presented?: Map<string, string | null>;
};

function remember(memory: CheckMemory, files: SnapshotFile[]) {
  memory.contents ??= new Map();
  for (const { path, id } of files) memory.contents.set(path, id);
}

/** Os arquivos que entraram no commit recomeçam. Os que ficaram de fora mantêm a referência. */
function forget(memory: CheckMemory, files: SnapshotFile[]) {
  const done = new Set(files.map(f => f.path));
  for (const path of done) memory.presented?.delete(path);
  // Um mapa novo: uma leitura iniciada antes do commit não devolve o que saiu.
  memory.contents = new Map([...memory.contents ?? []].filter(([path]) => !done.has(path)));
}

type Options = {
  memory: CheckMemory;
  root: string;
  changes: Change[];
  picked: string[] | null;
  unavailable: boolean;
  paused: boolean;
  revision: number;
  /** Totais na janela aberta (null = fechada). */
  shown: FileStat[] | null;
  onRefresh: () => Promise<void>;
};

/** Só uma leitura válida, iniciada a partir de agora, libera a conferência. */
export function reread(memory: CheckMemory) {
  memory.awaiting = {};
}

export function refuse(memory: CheckMemory) {
  memory.refused = true;
  reread(memory);
}

/** A conferência acompanha a sessão mesmo quando o painel é desmontado. */
export function useCommitCheck({ memory, root, changes, picked, unavailable, paused, revision, shown, onRefresh }: Options) {
  const [round, next] = useState(0);
  const reviewed = memory.refused ? null : followList(memory.reviewed ?? changes, changes, !memory.touched);
  const paths = picked?.length ? commitPaths(changes, picked) : picked;
  const selection = JSON.stringify([root, paths]);
  // Mesmo A → B → A precisa de uma leitura nova antes do primeiro efeito.
  const read = useMemo(() => ({ root, paths }), [selection, changes, paused, unavailable, revision, round]);
  const [result, setResult] = useState<{ read: typeof read; snapshot: Snapshot; files?: SnapshotFile[] }>();
  const snapshot: Snapshot = !memory.awaiting && result?.read === read ? result.snapshot : { state: "loading" };
  const check = { changes, reviewed, picked, snapshot, unavailable };
  const block = commitBlock(check);

  useEffect(() => {
    if (paused || unavailable || !changes.length || read.paths?.length === 0 || memory.awaiting) return;
    if (block?.kind === "stale" && !memory.refused) {
      refuse(memory);
      void onRefresh();
      return;
    }
    if (!memory.refused) memory.reviewed = changes;
    let live = true;
    const known = memory.contents ??= new Map();
    // Uma leitura descartada ainda serve de primeira referência para os arquivos que ninguém leu.
    const discard = (files: SnapshotFile[] = []) => {
      if (memory.contents === known) remember(memory, files.filter(f => !known.has(f.path)));
    };
    const load = async () => {
      const reading = await invoke<SnapshotReading>("ship_snapshot", read);
      if (!live) return discard(reading?.files);
      if (!reading?.tree) throw new Error("o Git não respondeu");
      const { tree } = reading;
      const selected = read.paths ?? changes.map(c => c.path);
      const files = selectedFiles(known, reading.files, selected);
      // Lidos antes da árvore, os totais da janela só servem se ainda forem os mesmos depois dela.
      const same = !shown || sameTotals(shown, (await invoke<LocalStats>("git_local_stats", { root })).files);
      if (!live) return discard(reading.files);
      if (!same && memory.refused) throw new Error("os arquivos mudaram durante a leitura");
      const previous = memory.baseline;
      // Depois de uma recusa, a árvore lida só vale quando a pessoa a aceitar.
      if (!memory.refused) {
        const moved = memory.touched
          ? (previous && (previous.selection !== selection || tree !== previous.tree)) || contentChanged(known, files)
          : memory.presented && contentChanged(known, files, memory.presented);
        if (!same || moved || displayedChanged(memory.presented, files, selected)) {
          refuse(memory);
          void onRefresh();
        } else {
          memory.baseline = { selection, tree };
          remember(memory, files);
        }
      }
      setResult({ read, snapshot: { state: "ready", tree }, files });
    };
    load().catch(e => {
      if (live) setResult({ read, snapshot: { state: "failed", error: String(e).replace(/^Error: /, "") } });
    });
    return () => { live = false; };
  }, [read]);

  return {
    block,
    /** A nova versão recusada: em leitura, sem resposta, sem seleção ou pronta para conferir. */
    review: !memory.refused || !changes.length ? null : unavailable ? "failed" : memory.awaiting ? "loading" : !paths || paths.length ? snapshot.state : "empty",
    args: () => {
      if (displayedChanged(memory.presented, result?.files ?? [], paths ?? changes.map(c => c.path))) {
        throw new Error("Os arquivos mudaram desde que você conferiu.");
      }
      return commitArgs(check);
    },
    accept: () => {
      if (!memory.refused || memory.awaiting || unavailable || snapshot.state !== "ready") return;
      memory.reviewed = changes;
      // O aceite vale para a árvore lida com os totais exibidos. Outra volta a ser recusada.
      memory.baseline = { selection, tree: snapshot.tree };
      for (const path of paths ?? changes.map(c => c.path)) memory.presented?.delete(path);
      remember(memory, result?.files ?? []);
      memory.refused = false;
      next(n => n + 1);
    },
    retry: () => next(n => n + 1),
    committed: () => forget(memory, result?.files ?? []),
  };
}
