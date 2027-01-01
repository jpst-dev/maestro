import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useKept, type KeptStore } from "../lib/kept";
import { columnsFor, filterPdd, marksOf, nextSteps, taskText, trackOf, type PddFilter, type PddPage, type PddStory } from "../lib/pddPage";
import { openRequests, useRequests } from "../lib/permissions";
import { splitTags } from "../lib/projects";
import { isMac } from "../lib/shortcuts";
import type { TaskItem } from "../lib/taskList";
import { CheckIcon, ChevronIcon, NestIcon, OpenCenterIcon, PddIcon, PlusIcon, SearchIcon, StoryIcon, TaskActivityIcon } from "./Icons";
import { Ponto } from "./Ponto";
import { TaskGlyph } from "./TaskGlyph";
import { WindowControls } from "./WindowControls";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Cabeçalho do PDD. Também é a barra da janela: arrasta, e guarda os botões de minimizar e fechar. */
export function PddHeader({ pdd, title, status, railOnly, onOpen }: { pdd: string; title: string; status: string | null; /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */ railOnly: boolean; /** Detalhes do PDD. Ausente: esta edição está sem ME.PRO. */ onOpen?: () => void }) {
  return (
    <header className="task-header pdd-header" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      <span className="pdd-mark" aria-hidden="true" data-tauri-drag-region><PddIcon /></span>
      <div className="task-header-text" data-tauri-drag-region>
        <h1 title={title} data-tauri-drag-region>{title}</h1>
        <p data-tauri-drag-region>
          {onOpen ? <button type="button" className="link-btn pdd-crumb" aria-haspopup="dialog" data-tip="Descrição e histórias do PDD" onClick={onOpen}>PDD {pdd}<OpenCenterIcon /></button> : <span data-tauri-drag-region>PDD {pdd}</span>}
          {status && <span className="pdd-status" data-tauri-drag-region>{status}</span>}
        </p>
      </div>
      {!isMac && <WindowControls />}
    </header>
  );
}

/** Como está a leitura das histórias no ME.PRO. null: o que se vê é o que há. `off`: esta edição está sem ME.PRO. */
export type Reading = "loading" | "failed" | "off" | null;
export const FAILED = "Não foi possível ler as histórias no ME.PRO agora. O que falta abrir pode não aparecer.";
const nothing = (reading: Reading) => reading === "loading" ? "Lendo as histórias no ME.PRO…" : reading === "failed" ? FAILED : reading === "off" ? "Nenhuma tarefa aberta neste PDD." : "Nenhuma história no ME.PRO ainda. Peça um plano ao Maestro.";

export const Named = ({ title }: { title: string }) => { const { name, tags } = splitTags(title); return <b>{name}{tags && <em>{tags}</em>}</b>; };
/** O MR (ou PR) da tarefa, como a etapa o chama: "MR !418". */
export const requestOf = (t: TaskItem) => t.steps.find((s) => s.id === "mr" && s.label.includes(" "))?.label ?? null;
export const placeOf = (t: TaskItem) => [t.key, t.project?.name].filter(Boolean).join(" · ");

type List = { page: PddPage; reading: Reading; /** Detalhes de uma tarefa. */ onTask: (id: string) => void };

/** Onde a pessoa estava no Andamento. Muda sem redesenhar. */
type Spot = { top: number; task: string | null; /** A pessoa deixou a lista vazia com o filtro ou a busca: não é para mexer neles. */ none: boolean };
export const spotOf = (kept: KeptStore): Spot => kept.first("spot", () => ({ top: 0, task: null, none: false }));

const FILTERS: [PddFilter, string, "tasks" | "you" | "work"][] = [["all", "Todas", "tasks"], ["you", "Precisa de você", "you"], ["work", "Trabalhando", "work"]];

/** Aba Andamento: uma linha por tarefa, com o que já passou, a etapa atual e a situação. */
export function PddProgress({ page, reading, kept, qa, request, onTask, onStory }: List & { kept: KeptStore; qa: boolean; request: "MR" | "PR"; /** Leva à conversa com o pedido desta história escrito. */ onStory: (story: PddStory) => void }) {
  const columns = columnsFor(qa, request);
  const [filter, setFilter] = useKept<PddFilter>(kept, "filter", () => "all");
  const [query, setQuery] = useKept(kept, "query", () => "");
  const [shut, setShut] = useKept<Record<string, boolean>>(kept, "shut", () => ({}));
  const box = useRef<HTMLDivElement>(null);
  const spot = spotOf(kept);
  const stories = filterPdd(page, filter, query);
  const narrowed = filter !== "all" || !!query.trim();
  useLayoutEffect(() => { box.current!.scrollTop = spot.top; }, [spot]);
  // O que estava no filtro foi resolvido enquanto a pessoa estava fora: volta a mostrar todas as situações, com a mesma busca.
  useEffect(() => { if (filter !== "all" && !stories.length && !spot.none && filterPdd(page, "all", query).some((h) => h.items.length)) setFilter("all"); }, []);
  useEffect(() => { if (stories.length) spot.none = false; });
  const restart = (next: PddFilter, text: string) => { spot.none = !filterPdd(page, next, text).length; spot.top = 0; box.current!.scrollTop = 0; };
  const clear = () => { setFilter("all"); setQuery(""); restart("all", ""); };
  return (
    <div className="pdd-progress" style={{ "--columns": columns.length } as CSSProperties}>
      <div className="list-tools pdd-filters">
        <div role="group" aria-label="Filtrar as tarefas do PDD">
          {FILTERS.map(([id, name, n]) => <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={filter === id} onClick={() => { setFilter(id); restart(id, query); }}>{name} <span>{page[n]}</span></button>)}
        </div>
        <span className="spacer" />
        <label className="board-search" data-filled={!!query || undefined}>
          <SearchIcon />
          <input type="search" value={query} placeholder="Filtrar por nome ou chave" aria-label="Filtrar histórias e tarefas por nome, chave ou projeto"
            onChange={(e) => { setQuery(e.target.value); restart(filter, e.target.value); }} onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                if (query) setQuery("");
                else e.currentTarget.blur();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                box.current?.querySelector<HTMLElement>(".pdd-track")?.focus();
              }
            }} />
        </label>
      </div>
      <div className="pdd-list" ref={box} onScroll={(e) => { spot.top = e.currentTarget.scrollTop; }}>
        {page.stories.length > 0 && <div className="pdd-row pdd-columns" aria-hidden="true">
          <span>Histórias e tarefas</span>
          <span className="pdd-stages">{columns.map((c) => <span key={c.id}>{c.label}</span>)}</span>
          <span>Situação</span>
        </div>}
        {!page.stories.length ? <p className="pdd-empty" role="status">{nothing(reading)}</p> : reading === "failed" && <p className="pdd-empty" role="status">{FAILED}</p>}
        {page.stories.length > 0 && !stories.length && (
          <p className="pdd-empty" role="status">Nenhuma tarefa encontrada. <button type="button" className="link-btn" onClick={clear}>Limpar filtros</button></p>
        )}
        {stories.map((h) => {
          const id = h.key ?? "direct";
          const open = narrowed || !shut[id];
          const all = page.stories.find((x) => x.key === h.key)!;
          const count = [h.items.length && plural(h.items.length, "sessão", "sessões"), !narrowed && h.done && `${h.done} com dev concluído`].filter(Boolean).join(" · ");
          return (
            <section key={id} className="pdd-act" aria-label={[h.key, h.title].filter(Boolean).join(" · ")}>
              <header>
                <h2><button type="button" className="pdd-toggle" aria-expanded={open} disabled={narrowed} title={h.title} onClick={() => setShut((was) => ({ ...was, [id]: open }))}>
                  <ChevronIcon open={open} />{h.key && <span>{h.key}</span>}<b>{h.title}</b>
                </button></h2>
                {count && <small title={h.total ? `${h.done} de ${h.total} tarefas com o dev concluído no ME.PRO` : undefined}>{count}</small>}
                {!narrowed && (h.split || h.todo.length > 0) && (
                  <button type="button" className="btn btn-small btn-ghost" onClick={() => onStory(all)} data-tip="Escreve o pedido na conversa do Maestro">
                    <PlusIcon />{h.split ? "Dividir em tarefas" : `Abrir ${plural(h.todo.length, "tarefa", "tarefas")}`}
                  </button>
                )}
              </header>
              {open && <>
                {h.items.map((t) => <TrackRow key={t.id} task={t} columns={columns} onTask={(x) => { spot.task = x; onTask(x); }} />)}
                {h.todo.map((c) => <p key={c.key} className="pdd-todo" title={`${c.key} · ${c.title}`}><NestIcon /><span>{c.key} · <Named title={c.title} /></span><small>sem sessão</small></p>)}
                {!h.items.length && !h.todo.length && <p className="pdd-todo"><NestIcon /><span>{h.split ? "Ainda sem tarefas" : "Nenhuma tarefa aberta aqui"}</span></p>}
              </>}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TrackRow({ task, columns, onTask }: { task: TaskItem; columns: ReturnType<typeof columnsFor>; onTask: (id: string) => void }) {
  const { id, title, project, state } = task;
  const { at, said } = trackOf(task, columns.length);
  return (
    <button type="button" className="pdd-row pdd-track" data-pdd-task={id} data-tone={state.tone} aria-haspopup="dialog" onClick={() => onTask(id)}
      aria-label={`${title}${project ? `, ${project.name}` : ""}. ${columns[at].label}: ${said}`}>
      <span className="pdd-who" title={title}>
        <Named title={title} />
        <small>{[!task.key && "Sem card", placeOf(task), requestOf(task)].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="pdd-stages">
        {marksOf(task, columns).map(({ id: step, look }) => <span key={step} data-look={look}><i>{look === "done" ? <CheckIcon /> : look === "now" && <TaskGlyph state={state} />}</i></span>)}
      </span>
      <span className="pdd-state" title={said}>{state.brief}</span>
      <ChevronIcon open={false} />
    </button>
  );
}

/** Rosto do maestro ao lado da fala dele. */
export const MaestroFace = ({ children }: { children: ReactNode }) => <div className="chat-said"><Ponto size={26} />{children}</div>;

/** O que a tarefa pede, com o texto da pergunta ou do comando quando ele já chegou. */
function Ask({ task, onTask }: { task: TaskItem; onTask: (id: string) => void }) {
  useRequests(task.id);
  const said = taskText(task, openRequests(task.id)).split("\n")[0];
  return (
    <button type="button" className="pdd-issue" data-pdd-task={task.id} data-tone={task.state.tone} aria-haspopup="dialog" title={task.title} onClick={() => onTask(task.id)}>
      <TaskGlyph state={task.state} /><span><b>{said}</b><small>{placeOf(task)}</small></span><ChevronIcon open={false} />
    </button>
  );
}

/**
 * Resumo ao lado da conversa: o que precisa da pessoa, o próximo passo e o plano
 * da sessão do maestro (`children`). Numa tarefa, só o Resumo dela.
 */
export function PddSide({ page, reading, context, onTask, onStory, onFilter, children }: Omit<List, "page"> & { page: PddPage | null; /** Quanto do contexto a conversa já usa, em %. */ context?: number | null; /** Detalhes de uma história. */ onStory: (key: string) => void; /** Andamento já com o filtro. */ onFilter: (filter: PddFilter) => void; children: ReactNode }) {
  if (!page) return children;
  const next = nextSteps(page);
  return (
    <div className="pdd-side">
      <div className="pdd-side-scroll">
        {page.asks.length > 0 && <section className="pdd-block">
          <header><h3>Precisa de você <span>{page.you}</span></h3><button type="button" className="link-btn" onClick={() => onFilter("you")}>Ver no andamento<OpenCenterIcon /></button></header>
          {page.asks.map((t) => <Ask key={t.id} task={t} onTask={onTask} />)}
        </section>}
        {next.length > 0 && <section className="pdd-block">
          <header><h3>Próximos passos</h3></header>
          {next.map(({ story: h, said, action }) => (
            <button key={h.key} type="button" className="pdd-issue" data-pdd-story={h.key} aria-haspopup="dialog" title={h.title} onClick={() => onStory(h.key!)}>
              <StoryIcon /><span><b>{h.title}</b><small>{h.key} · {said}</small></span><span className="pdd-go">{action}<ChevronIcon open={false} /></span>
            </button>
          ))}
        </section>}
        {((reading && reading !== "off") || !page.stories.length) && <p className="pdd-empty" role="status">{nothing(reading)}</p>}
        {children}
      </div>
      <footer className="pdd-foot">
        {page.work ? <button type="button" className="link-btn" onClick={() => onFilter("work")}><TaskActivityIcon />{page.work} em execução no PDD<OpenCenterIcon /></button> : <span>Nada em execução</span>}
        {context != null && <span className="pdd-context">Contexto <b>{Math.round(context)}%</b></span>}
      </footer>
    </div>
  );
}
