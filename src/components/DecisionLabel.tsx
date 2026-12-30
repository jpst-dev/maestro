import type { ReactNode } from "react";
import type { DecisionRow } from "../lib/decisionQueue";
import { reasonTone } from "../lib/reviewInbox";

/** As duas primeiras causas, na ordem da fila. A resposta continua vinculada só à primeira. */
export function DecisionLabel({ label, row, compact }: { label: string; row?: DecisionRow | null; compact?: ReactNode }) {
  const second = row?.reasons[1];
  if (!row || !second) return label;
  const rest = row.reasons.slice(2);
  const text = second.label.replace(" a resolver", "");
  return (
    <>
      {label.replace(" a resolver", "")}
      <span className="decision-extra" data-tone={reasonTone(second.kind)}>
        <span aria-hidden="true"> · </span>
        {compact ? <>
          <span className="inbox-full">{text}</span>
          <span className="inbox-short"><span className="sr-only">{second.label}</span><span aria-hidden="true">{compact}</span></span>
        </> : text}
      </span>
      {rest.length > 0 && <span className="muted" title={rest.map((r) => r.label).join(" · ")}> · +{rest.length}</span>}
    </>
  );
}
