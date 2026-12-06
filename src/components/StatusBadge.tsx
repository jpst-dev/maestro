import { STATUS_LABEL } from "../lib/projects";
import type { SessionStatus } from "../types";

export function StatusBadge({ status }: { status: SessionStatus }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function StatusDot({ status }: { status: SessionStatus }) {
  return <span className={`dot dot-${status}`} aria-label={STATUS_LABEL[status]} role="img" />;
}
