import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { saveFlag, storedFlag } from "../lib/layout";
import { columnsFor, trackOf, type PddPage, type PddStory } from "../lib/pddPage";
import { isMac } from "../lib/shortcuts";
import { STAGE_NAME, type TaskItem } from "../lib/taskList";
import { DropdownIcon, PddIcon, StoryIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { Ponto } from "./Ponto";
import { TaskGlyph } from "./TaskGlyph";
import { WindowControls } from "./WindowControls";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Cabeçalho do PDD. Também é a barra da janela: arrasta, e guarda os botões de minimizar e fechar. */
export function PddHeader({ pdd, title, status, railOnly }: { pdd: string; title: string; status: string | null; /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */ railOnly: boolean }) {
  return (
    <header className="task-header pdd-header" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      <span className="pdd-mark" aria-hidden="true" data-tauri-drag-region><PddIcon /></span>
      <div className="task-header-text" data-tauri-drag-region>
        <h1 title={title} data-tauri-drag-region>{title}</h1>
        <p data-tauri-drag-region>
          <span className="pdd-crumb" data-tauri-drag-region>PDD {pdd}</span>
          {status && <span className="pdd-status" data-tauri-drag-region>{status}</span>}
        </p>
      </div>
      {!isMac && <WindowControls />}
    </header>
  );
}

/** Topo da conversa: quem é o maestro e como o PDD está agora. */
export function PddPodium({ page, asking }: { page: PddPage; asking: boolean }) {
  const { tasks, you, work, qa } = page;
  const numbers: [number, string, string, string?][] = [
    [tasks, "tarefa", "tarefas"], [you, "espera você", "esperam você", "attention"], [work, "trabalhando", "trabalhando", "run"], [qa, "com o QA", "com o QA"],
  ];
  return (
    <header className="podium">
      <Ponto size={58} calm={!asking && !you} />
      <div>
        <h2>Maestro</h2>
        <p>Planeja o PDD, abre as tarefas e leva o contexto de uma para a outra.</p>
        {tasks > 0 && (
          <p className="podium-numbers">
            {numbers.filter(([n]) => n).map(([n, one, many, tone]) => <span key={one} data-tone={tone}><b>{n}</b> {n === 1 ? one : many}</span>)}
          </p>
        )}
      </div>
    </header>
  );
}

const Empty = ({ loading }: { loading: boolean }) => <p className="pdd-empty">{loading ? "Lendo as histórias no ME.PRO…" : "Nenhuma história no ME.PRO ainda. Peça um plano ao maestro."}</p>;

/** O que falta abrir numa história, ou por que ela está vazia. */
function Pending({ story }: { story: PddStory }) {
  if (story.todo.length) return <>{story.todo.map((c) => <p key={c.key} className="pdd-todo" title={`${c.key} · ${c.title}\nNinguém abriu ainda`}><i aria-hidden="true" /><span className="mono">{c.key}</span><span>{c.title}</span></p>)}</>;
  if (story.items.length) return null;
  return <p className="pdd-none">{story.split ? "Ainda sem tarefas" : "Nenhuma tarefa aberta aqui"}</p>;
}

const Done = ({ story: { done, total } }: { story: PddStory }) => total > 0 ? <span className="pdd-done" title={`${done} de ${total} tarefas com o dev concluído`}>dev {done}/{total}</span> : null;

type List = { page: PddPage; /** A árvore do PDD ainda não chegou do ME.PRO. */ loading: boolean; onOpen: (id: string) => void };

/** Histórias do PDD ao lado da conversa, com as tarefas de cada uma. */
export function PddStories({ page, loading, onOpen }: List) {
  if (!page.stories.length) return <Empty loading={loading} />;
  return (
    <>
      {page.stories.map((h) => (
        <section key={h.key ?? "direct"} className="pdd-story">
          <h3 title={[h.key, h.title].filter(Boolean).join(" · ")}>{h.key && <><StoryIcon /><span className="mono">{h.key}</span></>}<span>{h.title}</span><Done story={h} /></h3>
          {h.items.map((t) => <StoryTask key={t.id} task={t} onOpen={onOpen} />)}
          <Pending story={h} />
        </section>
      ))}
    </>
  );
}

function StoryTask({ task: { id, title, project, state, stage }, onOpen }: { task: TaskItem; onOpen: (id: string) => void }) {
  return (
    <article className="pdd-task" data-tone={state.tone}>
      <button type="button" className="task-open" title={title} onClick={() => onOpen(id)}>{title}</button>
      {project && <span title={project.name}><Monogram project={project} size={20} /></span>}
      <span className="pdd-state"><TaskGlyph state={state} /><span title={state.label}>{state.brief}</span></span>
      {state.label !== STAGE_NAME[stage] && <span className="pdd-stage">{STAGE_NAME[stage]}</span>}
    </article>
  );
}

/** Aba Andamento: uma linha por tarefa, com a nota na etapa em que ela está. */
export function PddProgress({ page, loading, qa, request, onOpen, onStory }: List & { qa: boolean; request: "MR" | "PR"; /** Leva à conversa com o pedido desta história escrito. */ onStory: (story: PddStory) => void }) {
  const columns = columnsFor(qa, request);
  return (
    <div className="pdd-progress" style={{ "--columns": columns.length } as CSSProperties}>
      {!page.stories.length ? <Empty loading={loading} /> : (
        <div className="pdd-row pdd-columns">
          <span>{plural(page.tasks, "tarefa", "tarefas")}{page.open > 0 && ` em ${plural(page.open, "história aberta", "histórias abertas")}`}</span>
          <span className="pdd-stages">{columns.map((c) => <span key={c.id}>{c.label}</span>)}</span>
        </div>
      )}
      {page.stories.map((h) => (
        <section key={h.key ?? "direct"} className="pdd-act">
          <header>
            {h.key && <><StoryIcon /><span className="pdd-kind">História</span><span className="mono">{h.key}</span></>}
            <h2 title={h.title}>{h.title}</h2>
            <Done story={h} />
            {(h.split || h.todo.length > 0) && (
              <button type="button" className="btn btn-small btn-primary" onClick={() => onStory(h)} data-tip="Escreve o pedido na conversa do maestro">
                {h.split ? "Dividir em tarefas" : `Abrir ${plural(h.todo.length, "tarefa", "tarefas")}`}
              </button>
            )}
          </header>
          {h.items.map((t) => <TrackRow key={t.id} task={t} columns={columns.length} onOpen={onOpen} />)}
          <Pending story={h} />
        </section>
      ))}
    </div>
  );
}

function TrackRow({ task, columns, onOpen }: { task: TaskItem; columns: number; onOpen: (id: string) => void }) {
  const { id, title, key, project, state } = task;
  const { at, left, state: note, tone, said } = trackOf(task, columns);
  return (
    <article className="pdd-row pdd-track" data-tone={state.tone} style={{ "--at": `${Math.round(((at + 0.5) / columns) * 1000) / 10}%` } as CSSProperties}>
      <span className="pdd-who">
        {project && <Monogram project={project} size={24} />}
        <span>
          <button type="button" className="task-open" title={title} aria-label={`${title}${project ? `, ${project.name}` : ""}: ${said}`} onClick={() => onOpen(id)}>{title}</button>
          <small>{key && <span className="mono">{key}</span>}{project && <span>{project.name}</span>}</small>
        </span>
      </span>
      <span className="pdd-line" aria-hidden="true">
        <i className="pdd-note" data-state={note} data-tone={tone} />
        <span className="pdd-said" data-left={left || undefined} title={said}>{said}</span>
      </span>
    </article>
  );
}

/** Rosto do maestro ao lado da fala dele. */
export const MaestroFace = ({ children }: { children: ReactNode }) => <div className="chat-said"><Ponto size={26} />{children}</div>;

/**
 * Coluna ao lado: no PDD, as histórias e, embaixo, os detalhes da sessão do maestro
 * (contexto, plano, atividade e histórico); numa tarefa, só os Detalhes dela.
 */
export function PddSide({ page, reveal, context, children, ...list }: Omit<List, "page"> & { page: PddPage | null; /** Quanto do contexto a conversa já usa, em %. */ context?: number | null; /** Alguém pediu uma seção dos detalhes. */ reveal: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => storedFlag("maestroDetails") === true);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  if (!page) return children;
  return (
    <div className="pdd-side">
      <PddStories page={page} {...list} />
      <section className="summary-fold pdd-more" data-open={open}>
        <button type="button" className="summary-fold-h" aria-expanded={open} onClick={() => { setOpen(!open); saveFlag("maestroDetails", !open); }}><DropdownIcon /><h3 className="summary-h">Detalhes do maestro</h3>{context != null && <span className="summary-fold-meta">Contexto {Math.round(context)}%</span>}</button>
        {open && children}
      </section>
    </div>
  );
}
