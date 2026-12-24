import type { DecisionRow } from "../lib/decisionQueue";
import { reasonTone } from "../lib/reviewInbox";

/** As duas primeiras causas, na ordem da fila. A resposta continua vinculada só à primeira. */
export function DecisionLabel({ label, row }: { label: string; row?: DecisionRow | null }) {
  const second = row?.reasons[1];
  if (!row || !second) return label;
  const rest = row.reasons.slice(2);
  return (
    <>
      {label.replace(" a resolver", "")}
      <span className="decision-extra" data-tone={reasonTone(second.kind)}><span aria-hidden="true"> · </span>{second.label.replace(" a resolver", "")}</span>
      {rest.length > 0 && <span className="muted" title={rest.map((r) => r.label).join(" · ")}> · +{rest.length}</span>}
    </>
  );
}
