import { useEffect, useLayoutEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { Project, Session } from "../types";
import type { ReviewLookup, ChangeState } from "./board";
import { invoke } from "./diagnostics";
import { createReviewPoll, planReviews, readBuilds, visibleReviews, type ReviewRow, type ReviewSource, type ReviewTarget } from "./reviewPoll";

async function readStatus({ cwd, jobs, source }: ReviewTarget, branch: string) {
  const { githubUrl, gitlabUrl, teamcityUrl, jenkinsUrl } = source;
  const [change, build] = await Promise.all([
    source.connected
      ? invoke<ReviewLookup>("review_status", { githubUrl, gitlabUrl, path: cwd, branch, polling: true })
          .then((cr): ChangeState => cr && "unsupported" in cr ? cr : { cr })
          .catch((e): ChangeState => ({ error: String(e) }))
      : null,
    readBuilds(jobs, source.teamcity, source.jenkins, (selected) =>
      invoke("build_status", { teamcityUrl, jenkinsUrl, ...selected, branch })),
  ]);
  return { change, build };
}

export function useReviewPoll(
  sessions: Session[], projects: Project[], source: ReviewSource, selected: string | null,
  setSessions: Dispatch<SetStateAction<Session[]>>,
) {
  const sessionKey = JSON.stringify(sessions.map(s => [s.id, s.projectId, s.cwd, s.branch, s.restarts, s.kind, !!s.opening]));
  const buildsKey = JSON.stringify(projects.map(p => [p.id, p.builds]));
  const plan = useMemo(() => planReviews(sessions, projects, source), [sessionKey, buildsKey, source]);
  const [rows, setRows] = useState(new Map<string, ReviewRow>());
  const [refreshing, setRefreshing] = useState(false);
  const [poll] = useState(() => createReviewPoll(
    path => invoke<string | null>("git_branch", { path }),
    readStatus,
    (next, branches) => {
      if (branches.size) setSessions(prev => prev.map(s => {
        const update = branches.get(s.id);
        return update && !s.opening && s.cwd === update.previous.cwd && s.branch === update.previous.branch
          ? { ...s, branch: update.branch } : s;
      }));
      setRows(next);
    },
    setRefreshing,
  ));

  useLayoutEffect(() => {
    void poll.sync(plan, sessions, selected);
  }, [poll, plan, sessions, selected]);
  useEffect(() => {
    const timer = window.setInterval(() => void poll.tick(), 60_000);
    return () => {
      poll.cancel();
      window.clearInterval(timer);
    };
  }, [poll]);

  const visible = useMemo(() => visibleReviews(plan, rows), [plan, rows]);
  return { ...visible, refreshing, refreshMrs: poll.refresh };
}
