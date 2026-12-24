import { openUrl } from "@tauri-apps/plugin-opener";
import type { TrackPoint } from "../lib/mrList";
import { CheckIcon, CloseIcon, ThreadIcon } from "./Icons";

const symbol = ({ state, count }: TrackPoint) =>
  count ? count > 99 ? "99+" : count : state === "done" ? <CheckIcon /> : state === "fail" ? <CloseIcon /> : state === "warn" ? "!" : state === "talk" ? <ThreadIcon /> : null;

/** Linha do tempo do MR: um ponto por etapa, sempre com o nome embaixo. A dica diz por extenso; o CI abre o build. */
export function CrTrack({ points }: { points: TrackPoint[] }) {
  if (!points.length) return null;
  return (
    <span className="cr-track" role="list" aria-label="Acompanhamento">
      {points.map((x) => {
        const inside = <><i aria-hidden="true">{symbol(x)}</i><span>{x.label}</span></>;
        const said = `${x.label}: ${x.tip}`;
        return (
          <span key={x.id} role="listitem" className="cr-point" data-state={x.state}>
            {x.url ? <button type="button" aria-label={said} data-tip={x.tip} onClick={() => void openUrl(x.url!)}>{inside}</button> : <span role="img" aria-label={said} data-tip={x.tip}>{inside}</span>}
          </span>
        );
      })}
    </span>
  );
}
