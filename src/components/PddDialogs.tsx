import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChangeRequest, ReviewThread } from "../lib/board";
import { invoke } from "../lib/diagnostics";
import { meproReadError, type MeproCard } from "../lib/mepro";
import { confirmsStory, type PddReads } from "../lib/pddAccess";
import { stageText, taskText, trackOf, type columnsFor, type PddPage, type PddStory } from "../lib/pddPage";
import { openRequests, useRequests } from "../lib/permissions";
import { splitTags } from "../lib/projects";
import type { TaskItem } from "../lib/taskList";
import { ChevronIcon, CloseIcon, InboxNavIcon, LinkIcon, OpenCenterIcon, PddIcon, QuoteIcon, StoryIcon } from "./Icons";
import { FAILED, Named, placeOf, requestOf, type Reading } from "./PddPage";
import { TaskGlyph } from "./TaskGlyph";

export type PddOpen = { kind: "task"; id: string } | { kind: "story"; key: string } | { kind: "pdd" };
/** O que estava na tela quando a pessoa pediu para citar. */
export type Shown = { task: string; text: string; thread?: { cr: ChangeRequest; thread: ReviewThread } };

type Shell = { icon: ReactNode; title: string; /** De quem é a janela, quando o título dela pode mudar sozinho: o foco fica onde está. */ about?: string; sub: ReactNode; className?: string; /** Sem rodapé, o conteúdo traz o próprio corpo. */ footer?: ReactNode; children: ReactNode; onClose: () => void; /** Quem abriu a janela: recebe o foco de volta. */ opener: HTMLElement | null; /** A ação escolhida já levou o foco a outro lugar. */ leaving: () => boolean };

/** Sem para onde devolver o foco, o teclado fica na lista. O contorno some ao sair dela. */
export function restOnPdd() {
  const list = document.querySelector<HTMLElement>(".pdd-list");
  if (!list) return document.querySelector<HTMLElement>(".pdd-side button")?.focus({ preventScroll: true });
  list.tabIndex = -1;
  list.addEventListener("blur", () => list.removeAttribute("tabindex"), { once: true });
  list.focus({ preventScroll: true });
}

/** Janela da página do PDD. Devolve o foco a quem a abriu ou, se ele saiu da tela, à lista. */
export function PddDialog({ icon, title, about = title, sub, className, footer, children, onClose, opener, leaving }: Shell) {
  const ref = useRef<HTMLDialogElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (leaving()) return;
      dialog.close();
      // Com outra janela por cima, nada aqui aceita foco: a página cuida dele quando ela sair.
      if (document.querySelector("dialog[open]")) return;
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
      else restOnPdd();
    };
  }, []);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, [about]);
  return (
    <dialog ref={ref} className={`dialog pdd-dialog ${className ?? ""}`.trim()} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        {icon}<h2 ref={head} tabIndex={-1}>{title}</h2>
        <button type="button" className="icon-btn" aria-label="Fechar" onClick={onClose}><CloseIcon /></button>
      </header>
      <p className="pdd-sub">{sub}</p>
      {footer ? <><div className="pdd-body">{children}</div><footer>{footer}</footer></> : children}
    </dialog>
  );
}

type Reads = Map<string, Promise<string>>;
/**
 * Acesso ao ME.PRO: a conexão confirmada pela leitura dos cards, ou por que não há uma.
 * `off`: esta edição está sem ME.PRO. `waiting`: a primeira leitura ainda não voltou.
 */
export type PddAccess = number | "off" | "denied" | "waiting" | "failed";

/** Descrição do card, lida uma vez, só com a conexão confirmada. Some ao fechar a janela ou perder o acesso. */
function Description({ root, cardKey, access, reads, descriptions, storyOf, onRetry }: Pick<Props, "access" | "descriptions" | "storyOf" | "onRetry"> & { root: string; cardKey: string; reads: Reads }) {
  const id = `${access}:${cardKey}`;
  const [read, setRead] = useState<{ id: string; text?: string; error?: string }>({ id });
  const [tries, setTries] = useState(0);
  const blocked = descriptions.snapshot()?.has(cardKey);
  useEffect(() => {
    if (typeof access !== "number" || (blocked && !tries)) return;
    let here = true;
    const pending = reads.get(cardKey) ?? descriptions.read(cardKey, async () => {
      const card = await invoke<MeproCard>("mepro_issue", { key: cardKey, connection: access });
      if (card.key !== cardKey) throw "O ME.PRO respondeu com outro card.";
      if (blocked && cardKey !== root && !confirmsStory(root, storyOf(cardKey), card)) {
        throw "A história mudou. Confira a lista do PDD e tente de novo.";
      }
      return card.descricao?.trim() ?? "";
    }, root);
    reads.set(cardKey, pending);
    setRead({ id });
    pending.then((text) => here && setRead({ id, text }), (e) => {
      // Uma recusa derruba também o que já foi lido dos outros cards.
      if (meproReadError(e).denied) reads.clear();
      else reads.delete(cardKey);
      if (here) setRead({ id, error: String(e) });
    });
    return () => { here = false; };
  }, [root, id, tries, descriptions]);
  if (access === "off") return null;
  if (access === "denied") return <p className="pdd-empty" role="status">Sem acesso ao ME.PRO. Confira a conexão em Configurações.</p>;
  if (access === "waiting") return <p className="pdd-empty" role="status">Confirmando a conexão com o ME.PRO…</p>;
  if (access === "failed") return <p className="pdd-empty" role="status">Não foi possível confirmar a conexão com o ME.PRO. <button type="button" className="link-btn" onClick={onRetry}>Tentar de novo</button></p>;
  if (blocked && !tries) return <p className="pdd-empty" role="status">Sem acesso a este card. <button type="button" className="link-btn" onClick={() => setTries(1)}>Tentar de novo</button></p>;
  if (read.id !== id || (read.text === undefined && !read.error)) return <p className="pdd-empty" role="status">Lendo a descrição no ME.PRO…</p>;
  if (read.error) return <p className="pdd-empty" role="status">Não foi possível ler a descrição: {read.error} <button type="button" className="link-btn" onClick={() => setTries((n) => n + 1)}>Tentar de novo</button></p>;
  return read.text ? <div className="pdd-description">{read.text}</div> : <p className="pdd-empty">Sem descrição no ME.PRO.</p>;
}

type Props = {
  open: PddOpen;
  onShow: (next: PddOpen | null) => void;
  page: PddPage;
  pdd: { key: string; title: string; status: string | null };
  /** Consulta a árvore vigente, inclusive ao receber uma resposta assíncrona. */
  storyOf: (key: string) => MeproCard | undefined;
  retryTree?: () => Promise<MeproCard[]>;
  cardUrl: (key: string) => string;
  access: PddAccess;
  descriptions: PddReads;
  /** Como está a leitura das histórias. */
  reading: Reading;
  /** Lê o ME.PRO de novo. */
  onRetry: () => void;
  /** Conta e acesso do GitLab em uso. undefined: ainda não se sabe. */
  gitlab: string | null | undefined;
  refusals: number;
  changeOf: (id: string) => ChangeRequest | null;
  columns: ReturnType<typeof columnsFor>;
  /** Inclui no campo do Maestro. false: nada mudou, e o motivo já foi mostrado. */
  onCite: (shown: Shown) => boolean;
  onSession: (id: string) => void;
  onInbox: (id: string) => void;
  onStory: (story: PddStory) => void;
  onProgress: () => void;
};

/** Detalhes de uma tarefa, de uma história ou do PDD, sem sair da página. */
export function PddDialogs(p: Props) {
  const { open, onShow, page } = p;
  const [checkingTree, setCheckingTree] = useState(false);
  // O mesmo ao passar de uma janela para outra.
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement as HTMLElement | null));
  // O que foi lido vale para uma conexão só. Ao perdê-la, nada fica guardado, nem se ela voltar.
  const reads = useRef<{ access: PddAccess; of: Reads }>({ access: p.access, of: new Map() });
  if (reads.current.access !== p.access) reads.current = { access: p.access, of: new Map() };
  const left = useRef(false);
  const close = () => onShow(null);
  const go = (run: () => void) => () => { left.current = true; onShow(null); run(); };
  const leaving = () => left.current;
  const task = open.kind === "task" ? page.stories.flatMap((h) => h.items).find((t) => t.id === open.id) : undefined;
  const story = open.kind === "story" ? page.stories.find((h) => h.key === open.key) : undefined;
  const refused = p.descriptions.snapshot();
  const rootBlocked = refused?.has(p.pdd.key);
  const blocked = open.kind === "story" && (rootBlocked || p.access === "denied" || refused?.has(open.key));
  const gone = (open.kind === "task" && !task) || (open.kind === "story" && !story && !blocked);
  useEffect(() => { if (gone) onShow(null); }, [gone]);
  const description = (key: string) => <Description key={key} root={p.pdd.key} storyOf={p.storyOf} cardKey={key} access={p.access} descriptions={p.descriptions} reads={reads.current.of} onRetry={p.onRetry} />;
  const link = (key: string, label = "Abrir no ME.PRO") => p.access !== "off" && <button type="button" className="btn btn-quiet" onClick={() => void openUrl(p.cardUrl(key))}><LinkIcon />{label}</button>;
  const progress = <button type="button" className="btn btn-accent" onClick={go(p.onProgress)}>Ver andamento</button>;

  if (task) {
    const home = page.stories.find((h) => h.items.includes(task))!;
    return <TaskDialog key={task.id} {...p} task={task} story={home} opener={opener} leaving={leaving} onClose={close} onLeave={() => { left.current = true; onShow(null); }} />;
  }
  if (p.retryTree) {
    const retry = p.retryTree;
    return <PddDialog icon={<PddIcon />} title="Maestro do PDD" sub={`PDD ${p.pdd.key}`} onClose={close} opener={opener} leaving={leaving} footer={progress}>
      <p className="pdd-empty" role="status">Sem acesso às histórias deste PDD. <button type="button" className="link-btn" disabled={checkingTree}
        onClick={() => { setCheckingTree(true); void retry().then(() => setCheckingTree(false), () => setCheckingTree(false)); }}>Tentar de novo</button></p>
    </PddDialog>;
  }
  if (rootBlocked) {
    return <PddDialog icon={<PddIcon />} title="Maestro do PDD" sub={`PDD ${p.pdd.key}`} onClose={close} opener={opener} leaving={leaving} footer={progress}>
      {description(p.pdd.key)}
    </PddDialog>;
  }
  if (open.kind === "story" && blocked) {
    return <PddDialog icon={<StoryIcon />} title="História" sub={`PDD ${p.pdd.key}`} onClose={close} opener={opener} leaving={leaving} footer={progress}>
      {description(open.key)}
    </PddDialog>;
  }
  if (story) {
    const key = story.key!;
    const status = p.storyOf(key)?.status;
    return (
      <PddDialog icon={<StoryIcon />} title={story.title} sub={[`História ${key}`, `PDD ${p.pdd.key}`, status].filter(Boolean).join(" · ")} onClose={close} opener={opener} leaving={leaving}
        footer={<>{link(key)}{story.split || story.todo.length ? <button type="button" className="btn btn-accent" onClick={go(() => p.onStory(story))}>{story.split ? "Dividir em tarefas" : "Preparar pedido de abertura"}</button> : progress}</>}>
        {description(key)}
        <h3>Tarefas</h3>
        {story.items.map((t) => <button key={t.id} type="button" className="pdd-issue" data-tone={t.state.tone} onClick={() => onShow({ kind: "task", id: t.id })}><TaskGlyph state={t.state} /><span><b>{splitTags(t.title).name}</b><small>{[placeOf(t), t.state.brief].join(" · ")}</small></span><ChevronIcon open={false} /></button>)}
        {story.todo.map((c) => <p key={c.key} className="pdd-quote pdd-apart"><span title={c.title}>{c.key} · <Named title={c.title} /></span>Card no ME.PRO, sem sessão aberta.</p>)}
        {p.reading === "failed" && <p className="pdd-empty" role="status">{FAILED}</p>}
        {!story.items.length && !story.todo.length && <p className={story.split ? "pdd-quote" : "pdd-empty"}>{story.split ? "Ainda sem tarefas. Peça a divisão e confira a tabela antes de criar os cards." : "Nenhuma tarefa aberta aqui."}</p>}
      </PddDialog>
    );
  }
  if (open.kind !== "pdd") return null;
  const stories = page.stories.filter((h) => h.key && !refused?.has(h.key));
  // Uma história sem sessão some da árvore filtrada. Só a chave dá acesso à tentativa explícita.
  const retry = typeof p.access === "number" ? p.descriptions.refusedStories(p.pdd.key) : [];
  return (
    <PddDialog icon={<PddIcon />} title={p.pdd.title} sub={[`PDD ${p.pdd.key}`, p.pdd.status].filter(Boolean).join(" · ")} onClose={close} opener={opener} leaving={leaving} footer={<>{link(p.pdd.key)}{progress}</>}>
      {description(p.pdd.key)}
      {stories.length + retry.length > 0 && <h3>Histórias</h3>}
      {stories.map((h) => <button key={h.key} type="button" className="pdd-issue" onClick={() => onShow({ kind: "story", key: h.key! })}><StoryIcon /><span><b>{h.title}</b><small>{h.key}</small></span><ChevronIcon open={false} /></button>)}
      {retry.map(key => <button key={key} type="button" className="pdd-issue" onClick={() => onShow({ kind: "story", key })}><StoryIcon /><span><b>História sem acesso</b><small>{key}</small></span><ChevronIcon open={false} /></button>)}
      {p.reading === "failed" && <p className="pdd-empty" role="status">{FAILED}</p>}
    </PddDialog>
  );
}

type Seen = { text: string; /** A primeira linha é a pergunta ou o comando: vira o título. */ ask: boolean; thread?: { cr: ChangeRequest; thread: ReviewThread }; /** O que pede algo da pessoa não troca sozinho enquanto ela lê. */ held: boolean };
/** Uma pergunta maior que isto fica só na citação. */
const TITLE_MAX = 140;
const same = (a: Seen, b: Seen) => a.text === b.text && a.thread?.thread.id === b.thread?.thread.id && a.thread?.thread.body === b.thread?.thread.body;

function TaskDialog({ task, story, columns, changeOf, cardUrl, onShow, onCite, onSession, onInbox, onClose, onLeave, opener, leaving, gitlab, refusals, access }: Props & { task: TaskItem; story: PddStory; onClose: () => void; /** Fecha sem devolver o foco: a ação leva a outro lugar. */ onLeave: () => void; opener: HTMLElement | null; leaving: () => boolean }) {
  useRequests(task.id);
  const { name, tags } = splitTags(task.title);
  const kind = task.row?.reasons[0].kind;
  const cr = changeOf(task.id);
  const first = kind === "review" && cr?.state === "open" ? cr.threads?.[0] : undefined;
  const requests = openRequests(task.id);
  const ask = kind === "input" && requests.length > 0;
  const live: Seen = { text: taskText(task, requests), ask, thread: first && { cr: cr!, thread: first }, held: kind === "input" ? ask : !!task.row };
  const [kept, setKept] = useState(live);
  // O comentário guardado sai na hora quando a conta ou o acesso muda. Falha passageira não mexe nele.
  const [account, setAccount] = useState({ gitlab, refusals });
  const [lost, setLost] = useState(false);
  if (refusals !== account.refusals || (gitlab !== undefined && gitlab !== account.gitlab)) {
    setAccount({ gitlab, refusals });
    if (kept.thread && (refusals !== account.refusals || account.gitlab !== undefined || gitlab === null)) {
      setKept(live);
      setLost(true);
    }
  }
  useEffect(() => { if (live.held && !kept.held) setKept(live); }, [live.held, kept.held]);
  const seen = kept.held ? kept : live;
  const changed = kept.held && !same(kept, live);
  const more = (cr?.threads?.length ?? 0) - 1;
  const { at } = trackOf(task, columns.length);
  const [head, ...rest] = seen.text.split("\n");
  const asked = seen.ask && head.length <= TITLE_MAX;
  const quote = asked ? rest.join("\n") : seen.text;
  return (
    <PddDialog icon={<span className="pdd-tone" data-tone={task.state.tone}><TaskGlyph state={task.state} /></span>} title={asked ? head : name} about={task.id} sub={[task.key, asked && name, tags, task.project?.name].filter(Boolean).join(" · ")} onClose={onClose} opener={opener} leaving={leaving}
      footer={<>
        <button type="button" className="btn btn-quiet" data-tip="Inclui no campo do Maestro, sem enviar" onClick={() => { if (onCite({ task: task.id, text: seen.text, thread: seen.thread })) onLeave(); }}><QuoteIcon />Citar no Maestro</button>
        <button type="button" className="btn btn-accent" onClick={() => { onLeave(); onSession(task.id); }}>Abrir sessão<OpenCenterIcon /></button>
      </>}>
      <p className="pdd-meta"><span className="pdd-tone" data-tone={task.state.tone}>{task.state.brief}</span><span>{stageText(columns[at].label, requestOf(task))}</span></p>
      {lost && !seen.thread && <p className="pdd-changed" role="status">O comentário saiu da janela porque a conta ou o acesso ao GitLab mudou.</p>}
      {(seen.thread || (quote && quote !== task.state.label)) && <blockquote className="pdd-quote">
        {seen.thread && <b>{[seen.thread.thread.author, seen.thread.thread.path && `${seen.thread.thread.path}${seen.thread.thread.line ? `:${seen.thread.thread.line}` : ""}`].filter(Boolean).join(" · ")}</b>}
        {seen.thread ? seen.thread.thread.body : quote}
      </blockquote>}
      {changed && <p className="pdd-changed" role="status">Isto mudou desde que a janela abriu. <button type="button" className="link-btn" onClick={() => setKept(live)}>Atualizar</button></p>}
      {seen.thread && more > 0 && <p className="pdd-empty">E mais {more} {more === 1 ? "comentário" : "comentários"} no {requestOf(task)?.split(" ")[0] ?? "MR"}.</p>}
      {kind === "qa" && <p className="pdd-empty">O motivo está nos comentários do card.</p>}
      <div className="pdd-links">
        {task.row && <button type="button" className="link-btn" onClick={() => { onLeave(); onInbox(task.id); }}><InboxNavIcon />Ver em Precisa de você</button>}
        {kind === "qa" && task.key && access !== "off" && <button type="button" className="link-btn" onClick={() => void openUrl(cardUrl(task.key!))}><LinkIcon />Abrir {task.key} no ME.PRO</button>}
        {cr && <button type="button" className="link-btn" onClick={() => void openUrl(cr.webUrl)}><LinkIcon />Abrir o {requestOf(task)?.split(" ")[0] ?? "MR"}</button>}
        {story.key && <button type="button" className="link-btn" onClick={() => onShow({ kind: "story", key: story.key! })}><StoryIcon />{story.key} · {story.title}</button>}
      </div>
    </PddDialog>
  );
}
