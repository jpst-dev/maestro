export type WorktreeInput = { id: string; root: string; base: string | null };
export type WorktreeSnapshot = WorktreeInput & {
  repo: string; head: string; paths: string[]; ignoreCase: boolean; complete: boolean;
};
export type Overlap = { left: string; right: string; shared: boolean; paths: string[] };

export function findOverlaps(snapshots: WorktreeSnapshot[]): Overlap[] {
  const pairs = new Map<string, Overlap>();
  const index = new Map<string, WorktreeSnapshot[]>();
  const seen = new Set<string>();
  for (const snapshot of snapshots) {
    const { id, repo, root, paths, ignoreCase } = snapshot;
    if (seen.has(id)) continue;
    seen.add(id);
    const register = (key: string, path?: string) => {
      const previous = index.get(key) ?? [];
      for (const other of previous) {
        if (other === snapshot) continue;
        const pair = JSON.stringify([other.id, id]);
        const match = pairs.get(pair) ?? { left: other.id, right: id, shared: !path, paths: [] as string[] };
        if (path && !match.shared) match.paths.push(path);
        pairs.set(pair, match);
      }
      previous.push(snapshot);
      index.set(key, previous);
    };
    register(JSON.stringify(["folder", root]));
    if (!repo) continue;
    const names = new Set<string>();
    for (const raw of paths) {
      const path = raw.replace(/\\/g, "/");
      const name = ignoreCase ? path.toLowerCase() : path;
      if (names.has(name)) continue;
      names.add(name);
      register(JSON.stringify(["file", repo, name]), path);
    }
  }
  return [...pairs.values()];
}

export async function collectSnapshots(
  inputs: WorktreeInput[],
  read: (input: WorktreeInput) => Promise<Omit<WorktreeSnapshot, "id">>,
  valid = () => true,
): Promise<WorktreeSnapshot[]> {
  const folderKey = (root: string) => root.replace(/\\/g, "/").replace(/\/+$/, "");
  const folders = new Map<string, WorktreeInput>();
  for (const input of inputs) {
    const key = folderKey(input.root);
    if (!folders.get(key)?.base) folders.set(key, input);
  }
  const queue = folders.entries();
  const results = new Map<string, Omit<WorktreeSnapshot, "id">>();
  async function worker() {
    for (const [key, input] of queue) {
      if (!valid()) return;
      try {
        results.set(key, await read(input));
      } catch {
        results.set(key, { root: input.root, repo: "", head: "", base: null, ignoreCase: false, paths: [], complete: false });
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (!valid()) return [];
  return inputs.map(({ id, root, base }) => {
    const result = results.get(folderKey(root))!;
    return { ...result, id, complete: result.complete && (!base || result.base === base) };
  });
}
