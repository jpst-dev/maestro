import type { Change } from "./code";
import type { ReviewComment } from "./ship";

export type Reading = { source: "local" | "committed"; path: string };
export type DiffTab = `diff:${Reading["source"]}:${string}`;
export const diffTab = (r: Reading): DiffTab => `diff:${r.source}:${r.path}`;
export type Revision = {
  headSha: string; baseSha: string; mergeBaseSha: string; baseRef: string; base: string; branch: string;
};
export function revisionKey(revision: Revision) {
  const { branch, base, baseRef, headSha, baseSha, mergeBaseSha } = revision;
  return JSON.stringify([branch, base, baseRef, headSha, baseSha, mergeBaseSha]);
}

export type Counts = { added: number | null; removed: number | null };
export type FileStat = { path: string; status: Change["status"] | "T" } & Counts;
export type LocalStats = { prefix: string; files: FileStat[] };
export type CommittedList = { revision: Revision; files: FileStat[] };
export type CommittedFile = { kind: "text"; before: string; after: string } | { kind: "binary" | "tooLarge" | "unsupported" };

export function sessionChanges(changes: Change[], prefix: string) {
  if (!prefix) return changes;
  return changes.filter(c => c.path.startsWith(prefix)).map(c => ({...c, path: c.path.slice(prefix.length)}));
}

export function pickedPaths(changes: Change[], off: ReadonlySet<string>, prefix = "") {
  return prefix || off.size ? changes.filter(c => !off.has(c.path)).map(c => prefix + c.path) : null;
}

export function totals(files: Counts[]) {
  let added = 0, removed = 0;
  for (const f of files) {
    if (f.added === null || f.removed === null) return null;
    added += f.added;
    removed += f.removed;
  }
  return { added, removed };
}

export type LocalNote = ReviewComment & { version: number; draft?: boolean; fromDiff: boolean; previous?: {text:string; version:number; confirmed?:boolean}; stale?: boolean };
type Batch = { session: string; notes: LocalNote[] };
export type ReviewState = { comments: LocalNote[]; sending?: Batch };

export function cancelDraft(note: LocalNote): LocalNote | null {
  const saved = note.previous;
  if (!saved || saved.confirmed) return null;
  return { ...note, draft:false, text:saved.text, previous:undefined, version:saved.version };
}

export function keepDraft(note: LocalNote, text: string): LocalNote | null {
  const trimmed = text.trim();
  if (trimmed === note.previous?.text) return cancelDraft(note);
  return { ...note, draft:false, text:trimmed, previous:undefined, version:note.version + 1 };
}

export function leaveBlankDrafts(notes: LocalNote[]): LocalNote[] {
  return notes.flatMap(note => {
    if (!note.draft || note.text.trim()) return note;
    return cancelDraft(note) ?? [];
  });
}

// One synchronous gate per session, shared by the gutter, shortcut and footer.
export function beginReview(panel: ReviewState, session: string, list: LocalNote[]): Batch | null {
  if (panel.sending) return null;
  const notes = list.filter(note => !note.draft).map(note => ({ ...note }));
  if (!notes.length) return null;
  return panel.sending = { session, notes };
}

export function finishReview(panel: ReviewState, batch: Batch, success: boolean) {
  if (panel.sending !== batch) return;
  panel.sending = undefined;
  if (!success) return;
  panel.comments = panel.comments.filter(note => {
    const sent = batch.notes.find(n => n.id === note.id);
    if (!sent) return true;
    if (!note.draft) return note.version !== sent.version;
    // The open draft survives. Its confirmed original cannot return to the queue.
    if (note.previous?.version === sent.version) note.previous.confirmed = true;
    return true;
  });
}
