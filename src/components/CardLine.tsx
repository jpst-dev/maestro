import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardRow } from "../lib/cardList";
import { BACK_LABEL } from "../lib/mepro";
import type { Project } from "../types";
import { Brand } from "./Brand";
import type { CardActions } from "./CardPane";
import { LinkIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { TaskCell } from "./MrRow";
import { StatusMenu } from "./StatusMenu";

/** Link para o MR (ou PR), com a cor de como ele está. */
export function CrChip({ cr }: { cr: ChangeRequest }) {
  const { tone, text } = crState(cr);
  const host = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  return (
    <button type="button" className="cr-chip mono" aria-label={`Abrir ${crRef(cr)} no ${host}. ${text}`} data-tip={`${text}. Abrir no ${host}`} onClick={() => void openUrl(cr.webUrl)}>
      <Brand of={cr.provider} size={14} />{crRef(cr)}<i data-tone={tone} aria-hidden="true" />
    </button>
  );
}

type Props = CardActions & {
  row: CardRow;
  title: string;
  project?: Project;
  /** Projeto, tipo e onde o card está. */
  context: string;
  selected: boolean;
  url: string;
  onSelect: () => void;
  /** O primeiro da página que pede ação: só ele tem o botão cheio. */
  lead?: boolean;
};

/** Uma linha da página de Cards. O clique abre o card ao lado; o que tem ação própria fica por cima. */
export function CardLine({ row, title, project, context, selected, url, onSelect, lead, ...p }: Props) {
  const { key, card, session: s, late, back } = row;
  // Return QA já está no status, na etapa e no estado da tarefa.
  const said: ReactNode = back === "reopened" ? <span className="card-back">{BACK_LABEL[back]}{context && ` · ${context}`}</span> : late ? <span className="card-behind">{late.why}</span> : <span>{context}</span>;
  return (
    <div className="card-row" data-selected={selected || undefined}>
      <span className="mono mr-ref" aria-hidden="true">{key}</span>
      <div className="mr-what">
        <button type="button" className="mr-open" data-card={key} title={title} aria-expanded={selected} onClick={onSelect}>
          <span className="sr-only">{key} · </span>{title}<span className="sr-only">{card?.status ? ` · ${card.status}` : ""}</span>
        </button>
        <span className="mr-said" title={late ? `${late.why}. Mover para ${late.to}` : context || undefined}>{project && <Monogram project={project} size={18} />}{said}</span>
      </div>
      <span className="card-stage">{card?.status && <StatusMenu card={card} read={p.readStatuses} onPick={row.movable && s ? (to) => p.onStatus(s.id, to) : undefined} />}</span>
      <span className="card-here">{row.here ? <TaskCell state={row.here} /> : row.group !== "ready" && <span className="mr-cell">Sem tarefa aqui</span>}</span>
      <span className="card-cr">{row.cr && <CrChip cr={row.cr} />}</span>
      <span className="mr-end">
        {s && back ? <button type="button" className={`btn btn-small ${lead ? "btn-accent" : "btn-primary"}`} onClick={() => p.onAgent(s.id)}>Tratar retorno</button>
          : s && late ? <button type="button" className="btn btn-ghost btn-small" data-tip={`Mover para ${late.to}`} onClick={() => p.onMove(s.id, late.event)}>Mover card</button>
          : !s && row.group === "ready" ? <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Começar</button>
          : !s && ["back", "dev", "review"].includes(row.group) && <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Abrir aqui</button>}
        <button type="button" className="icon-btn" aria-label={`Abrir ${key} no ${s?.card?.tracker === "jira" ? "Jira" : "ME.PRO"}`} data-tip={`Abrir no ${s?.card?.tracker === "jira" ? "Jira" : "ME.PRO"}`} onClick={() => void openUrl(url)}><LinkIcon /></button>
      </span>
    </div>
  );
}
