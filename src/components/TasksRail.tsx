import { useState, type ReactNode } from "react";
import { startNext } from "../lib/cardBoard";
import type { CardRow } from "../lib/cardList";
import { ago } from "../lib/glance";
import { cardProject } from "../lib/newTask";
import { displayTitle } from "../lib/projects";
import type { ReviewItem } from "../lib/reviewInbox";
import type { Project } from "../types";
import { ForwardIcon } from "./Icons";

/** Uma linha ao lado do quadro: título e tempo; embaixo, o número, o que falta e um botão. */
export function RailItem({ id, anchor = `rail:${id}`, title, when, more, code, said, tone, action, children }: { id: string; anchor?: string; title: ReactNode; when?: string | null; more?: ReactNode; code?: string; said?: string; tone?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="rail-item" data-task={id} data-anchor={anchor}>
      <span className="rail-title">{title}</span>
      <span className="rail-when">{when && <span className="task-when">{when}</span>}{more}</span>
      <span className="rail-said">{code && <span className="mono">{code}</span>}{said && <span data-tone={tone} title={said}>{said}</span>}</span>
      {action}
      {children}
    </li>
  );
}

const SHOWN = 5;
/** Um bloco com título, conta e o caminho para a página inteira. Sem nada, não aparece. */
export function RailBlock({ name, items, link }: { name: string; items: ReactNode[]; link?: { mark: ReactNode; label: string; title: string; onClick: () => void } }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const rest = items.length - SHOWN;
  return (
    <section className="rail-block" aria-label={name}>
      <header>
        <h2>{name} <span>{items.length}</span></h2>
        {link && <button type="button" className="btn btn-quiet btn-small" aria-label={`Abrir ${link.title}`} onClick={link.onClick}>{link.mark}{link.label}<ForwardIcon /></button>}
      </header>
      <ul>{all ? items : items.slice(0, SHOWN)}</ul>
      {rest > 0 && <button type="button" className="btn btn-quiet btn-small" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Mostrar menos" : `Mostrar mais ${rest}`}</button>}
    </section>
  );
}

const Title = ({ text, onClick }: { text: string; onClick: () => void }) => <button type="button" className="task-open" title={text} onClick={onClick}>{text}</button>;
const Act = ({ label, of, onClick }: { label: string; of: string; onClick: () => void }) => <button type="button" className="btn btn-quiet btn-small" aria-label={`${label}: ${of}`} onClick={onClick}>{label}</button>;

export const reviewItems = (reviews: ReviewItem[], onReview: (id: string) => void) => reviews.map((mr) => (
  <RailItem key={mr.id} id={mr.id} title={<Title text={mr.title} onClick={() => onReview(mr.id)} />} code={`!${mr.iid}`} said={`de ${mr.author}`} action={<Act label="Revisar" of={mr.title} onClick={() => onReview(mr.id)} />} />
));

/** Os cards da sprint que ainda não viraram tarefa aqui. O que já está em desenvolvimento só falta criar a tarefa. */
export const startItems = (rows: CardRow[], projects: Project[], now: number, onCards: (key: string) => void, onStart: (key: string) => void) => startNext(rows, now).map(({ key, card, group }) => {
  const project = projects.find((x) => x.id === cardProject(card!.titulo ?? null, projects));
  const title = displayTitle(card!.titulo ?? key, key, project?.name);
  const at = Date.parse(card!.updatedAt ?? "");
  return (
    <RailItem key={key} id={key} title={<Title text={title} onClick={() => onCards(key)} />} when={at ? ago(at, now) : null} code={key}
      said={group === "back" ? "Voltou do QA" : group === "dev" ? "Já em desenvolvimento" : card!.tipo ?? undefined}
      action={<Act label={group === "ready" ? "Começar" : "Criar tarefa"} of={title} onClick={() => onStart(key)} />} />
  );
});
