import { openUrl } from "@tauri-apps/plugin-opener";
import type { TaskPoint } from "./taskDelivery";
import { CheckIcon, CloseIcon, StageTodoIcon, ThreadIcon } from "./Icons";

const symbol = ({ state, count }: TaskPoint) =>
  count ? count > 99 ? "99+" : count : state === "run" ? <StageTodoIcon /> : state === "done" ? <CheckIcon /> : state === "fail" ? <CloseIcon /> : state === "warn" ? "!" : state === "talk" ? <ThreadIcon /> : null;

/** Linha do tempo do MR: um ponto por etapa, sempre com o nome embaixo. A dica identifica o destino de cada controle. */
export function CrTrack({ points, onMr, request }: { points: TaskPoint[]; onMr?: () => void; request: "MR" | "PR" }) {
  if (!points.length) return null;
  return (
    <span className="cr-track" role="list" aria-label="Acompanhamento">
      {points.map((x) => {
        const inside = <><i aria-hidden="true">{symbol(x)}</i><span>{x.label}</span></>;
        const said = `${x.label}: ${x.tip}`;
        const open = x.destination?.run ?? (x.url ? () => void openUrl(x.url!) : onMr);
        const target = x.destination?.label ?? (x.url ? "Abrir o build" : `Abrir o ${request}`);
        return (
          <span key={x.buildKey ?? x.id} role="listitem" className="cr-point" data-state={x.state}>
            {open ? <button type="button" aria-label={said} aria-description={target} data-tip={`${x.tip} · ${target}`} onClick={open}>{inside}</button> : <span role="img" aria-label={said} data-tip={x.tip}>{inside}</span>}
          </span>
        );
      })}
    </span>
  );
}
