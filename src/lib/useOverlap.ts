import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../types";
import { crOf, type ChangeState } from "./board";
import { invoke } from "./diagnostics";
import { collectSnapshots, findOverlaps, type Overlap, type WorktreeSnapshot } from "./overlap";

type Comparison = {
  at: number;
  signature: string;
  pairs: Overlap[];
  partial: number;
  estimated: boolean;
  bases: Map<string, string | null>;
  /** HEAD local lido em cada pasta, para o histórico. */
  heads: Map<string, string>;
};

export function useOverlap(sessions: Session[], mrs: Record<string, ChangeState>) {
  const inputs = useMemo(() => sessions.filter(s => s.cwd && !s.kind && !s.opening).map(s => {
    const cr = crOf(mrs[s.id]);
    return { id: s.id, root: s.cwd, branch: s.branch, base: cr?.targetBranch || null, revision: cr?.headSha };
  }), [sessions, mrs]);
  const signature = JSON.stringify(inputs);
  const generation = useRef(0);
  const [last, setLast] = useState<Comparison>();
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  useLayoutEffect(() => {
    if (last && last.signature !== signature) {
      setLast(undefined);
      setStale(true);
    }
    return () => { generation.current++; };
  }, [signature]);

  async function compare() {
    if (busy) return;
    const token = generation.current;
    setBusy(true);
    setStale(false);
    const snapshots = await collectSnapshots(inputs, ({ root, base }) => invoke<Omit<WorktreeSnapshot, "id">>("git_overlap", { root, base }),
      () => generation.current === token);
    setBusy(false);
    if (generation.current !== token) {
      setLast(undefined);
      setStale(true);
      return;
    }
    setLast({
      at: Date.now(), signature, pairs: findOverlaps(snapshots),
      partial: snapshots.filter(s => !s.complete).length,
      estimated: inputs.some((input, i) => !input.base && snapshots[i].base),
      bases: new Map(snapshots.map(s => [s.id, s.base])),
      heads: new Map(snapshots.map(s => [s.id, s.head])),
    });
  }

  return { comparison: last?.signature === signature ? last : undefined, busy, stale, compare, count: inputs.length };
}
export type OverlapState = ReturnType<typeof useOverlap>;
