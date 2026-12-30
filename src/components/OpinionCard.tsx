import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { canStart, knownStop, pickedTarget, secondsLeft, stops, type Consultation, type ConsultationBook, type ExactReview, type ReviewKind, type OpinionAction, type OpinionEntry, type Pick as Choice } from "../lib/consultations";
import { InboxActions } from "./InboxActions";
import { isArmed } from "../lib/permissions";
import { useNow } from "../lib/useNow";
import { ChatIcon } from "./Icons";

/** The other open tabs, by the name that the person sees and by where they work. */
export type OpinionTabs = {
  title: (tab: string) => string | undefined;
  place?: (tab: string) => { where: string; mark: string; last: string } | undefined;
  open: (tab: string) => void;
};
export type OpinionProps = {
  tab: string;
  book: ConsultationBook;
  entry: OpinionEntry;
  paused: boolean;
  broad?: boolean;
  tabs?: OpinionTabs;
};

type Item = OpinionProps & { item: Consultation; inbox?: boolean };
const REQUEST = "Atenda a consulta do Maestro.";
export const tabName = (tabs: OpinionTabs | undefined, tab: string, agent: string) => {
  const title = tabs?.title(tab);
  const mark = tabs?.place?.(tab)?.mark;
  return title ? "“" + title + "”" + (mark ? " (" + mark + ")" : "") : "Aba do " + agent;
};
const duration = (seconds: number) => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");

export function blockRepeat(event: KeyboardEvent) {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}

/** A closed request no longer emits events. Never reveal a previous snapshot on return. */
export function useOpinionAccess(ref: RefObject<HTMLElement | null>, { tab, book, entry }: OpinionProps, covered = false) {
  const [since, setSince] = useState(() => typeof window === "undefined" ? 0 : Infinity);
  useLayoutEffect(() => {
    const node = ref.current!;
    let visible = false;
    const measure = () => {
      const show = !covered && node.getClientRects().length > 0;
      if (show === visible) return;
      visible = show;
      setSince(show ? performance.now() : Infinity);
      if (show) void book.refresh(tab, true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, tab, book, covered]);
  return !covered && !entry.checking && (entry.problem || entry.readAt >= since);
}

/** Before the access is confirmed, only what is known to be running can be stopped. */
export function PrivateRead({ entry, tab, book }: OpinionProps) {
  const mountedAt = useRef(performance.now());
  const id = knownStop(entry);
  const asking = !!id && book.asksTab(tab, id);
  const failed = entry.problem && !entry.checking;
  return <div className={failed ? "warning opinion-record" : "opinion-record"} onKeyDown={blockRepeat}>
    {failed ? <>
      <p role="alert">Não foi possível conferir esta tarefa. O conteúdo foi ocultado.</p>
      <button type="button" className="btn btn-small btn-primary" onClick={() => void book.refresh(tab)}>Ler de novo</button>
    </> : <p role="status">Conferindo acesso à consulta…</p>}
    {id && <button type="button" className="btn btn-small btn-primary" disabled={!!entry.cancelling} onClick={event => {
      if (stops(event.detail, asking, mountedAt.current, performance.now())) void book.act(tab, id, "cancel");
    }}>Parar consulta</button>}
  </div>;
}

/** Without the request, only the stop is left. */
export function InboxOpinion({ item, covered, ...props }: Omit<Item, "item"> & { item?: Consultation; covered?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = useOpinionAccess(ref, props, covered);
  return <div className="opinion-inbox" ref={ref}>
    {ready && item ? <>
      <RecordNotice {...props} />
      <OpinionCard {...props} item={item} inbox />
    </> : <PrivateRead key={knownStop(props.entry)} {...props} />}
  </div>;
}

export function OpinionBox({ title, children, tone, timer }: {
  title: string; children: ReactNode; tone?: "attention" | "danger"; timer?: string;
}) {
  return (
    <section className="opinion-box" data-tone={tone} aria-label={title} onKeyDown={blockRepeat}>
      <header><span className="inbox-tile"><ChatIcon /></span><h3 aria-live="polite">{title}</h3>{timer && <span className="opinion-time">{timer}</span>}</header>
      {children}
    </section>
  );
}

export function RecordNotice({ entry, tab, book }: OpinionProps) {
  const [busy, setBusy] = useState(false);
  const record = entry.page?.record;
  if (!record) return entry.recovery ? <p role="status">{entry.recovery}</p> : null;
  if (record === "newer") return <p className="warning" role="alert">O registro é de uma versão mais nova. Atualize o app para consultá-lo.</p>;
  const recover = async () => {
    if (busy) return;
    setBusy(true);
    const approved = await ask("A contagem de consultas de hoje recomeça. Se o registro estiver danificado, o arquivo anterior será preservado. A consulta não será repetida.", {
      title: "Recuperar registro de consultas?", kind: "warning", okLabel: "Recuperar registro", cancelLabel: "Cancelar",
    }).catch(() => false);
    if (approved) await book.recover(tab);
    setBusy(false);
  };
  return (
    <div className="warning opinion-record" onKeyDown={blockRepeat}>
      <p role="alert">{entry.recovery ?? "Não foi possível ler o registro de consultas. Confira de novo antes de autorizar."}</p>
      <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void book.refresh(tab)}>Ler de novo</button>
      {record === "storage" && <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => void recover()}>Recuperar registro…</button>}
    </div>
  );
}

function Question({ item }: { item: Consultation }) {
  return item.content && (
    <div className="opinion-question">
      <span>Pergunta do {item.from} · Texto do agente, não conferido</span>
      <p>{item.content.question}</p>
    </div>
  );
}

const Checking = () => <p role="status">Conferindo acesso à consulta…</p>;

export const reviewNames: Record<ReviewKind, string> = {
  staged: "Preparado para commit",
  local: "Alteração local",
};
const sides = {
  staged: ["Base Git", "Índice"], local: ["Índice", "Arquivo salvo"],
};

function ReviewFiles({ review }: { review: ExactReview }) {
  const [before, after] = sides[review.kind];
  const paths = Object.keys(review.files).filter(key => key.startsWith("after/")).map(key => key.slice(6));
  return <>
    <dt>Base Git</dt><dd className="mono">{review.base || "Sem commit"}</dd>
    <dt>Versão</dt><dd>{reviewNames[review.kind]} · {before} → {after}</dd>
    <dt>Arquivos inteiros</dt><dd className="opinion-files">
      {paths.map((path, i) => <details key={path} open={i === 0}>
        <summary><bdi>{path}</bdi>{review.files["before/" + path] == null && " · arquivo novo"}</summary>
        {(["before", "after"] as const).map(side => {
          const text = review.files[side + "/" + path];
          return text != null && <div key={side}>
            <strong>{side === "before" ? before : after}</strong>
            <pre tabIndex={0}>{text || "(arquivo vazio)"}</pre>
          </div>;
        })}
      </details>)}
      {!paths.length && <p role="status">Nenhum dos arquivos citados entra nesta versão. Escolha outra versão.</p>}
    </dd>
    <dt>Ficam de fora</dt><dd>
      {review.omitted.map(line => <div key={line}><bdi>{line}</bdi></div>)}
      <span>{review.kind === "staged" ? "Alterações só no disco, " : "Outros arquivos, "}trechos, renomeações, remoções, conflitos e binários.</span>
    </dd>
  </>;
}

export function Terms({ item, tabs, target = item, hidden, children }: { item: Consultation; tabs?: OpinionTabs; target?: Pick<Consultation, "agent" | "tab"> | null; hidden?: boolean; children?: ReactNode }) {
  const c = item.content;
  if (!c) return null;
  // Only the choice is left, in the same place, so the keyboard stays on it.
  if (hidden) return <><Checking />{children}{item.tab && <p className="muted">Quem responde: {item.agent}, na aba {tabName(tabs, item.tab, item.agent)}.</p>}</>;
  if (!target) return <><Question item={item} />{children}</>;
  const { agent, tab } = target;
  return (
    <>
      <Question item={item} />
      {children}
      <dl className="opinion-terms">
        <dt>Objetivo</dt><dd>{c.goal}</dd>
        <dt>Quem responde</dt>{tab ? <dd>{agent}, na aba {tabName(tabs, tab, agent)}, com o contexto da conversa dela <span>· modelo e esforço que ela já usa</span></dd>
          : <dd>{agent}, em segundo plano <span>· {!c.model && !c.effort
          ? "modelo e esforço padrão do agente" : (c.model || "modelo padrão") + " · " + (c.effort || "esforço padrão")}</span></dd>}
        <dt>Funções</dt><dd>Origem · {item.from} · {c.roles[0]}<br />Resposta · {agent} · {c.roles[1]}</dd>
        <dt>Pasta</dt><dd className="mono">{c.folder}{c.branch && <span> · {c.branch}</span>}</dd>
        {c.review && <ReviewFiles review={c.review} />}
        {tab ? <>
          {c.review ? <><dt>Material</dt><dd>A pergunta, o objetivo, a pasta e o conteúdo acima vão para a outra conversa.</dd></> : <><dt>Material</dt><dd>A pergunta, o objetivo, a pasta{c.files.length ? <> e os nomes {c.files.map((file, i) => <span key={file}>{i > 0 && ", "}<bdi>{file}</bdi></span>)}</> : " e nenhum arquivo citado"}. A conversa desta aba fica de fora.</dd></>}
          <dt>Pedido</dt><dd>{agent === "Claude" ? "Ao autorizar, o Maestro envia nessa aba: " + REQUEST.slice(0, -1) + ", com um código de uso único." : "Depois de autorizar, você envia nessa aba: " + REQUEST}
            <span> A pergunta não vai para o terminal. Aquela conversa trabalha para responder e usa a cota da conta dela.</span></dd>
          <dt>Acessos</dt><dd>Os da outra aba. Conforme as permissões dela, o {agent} pode editar arquivos e rodar comandos para responder.</dd>
        </> : c.review ? <>
          <dt>Acessos</dt><dd>Só lê a cópia dos arquivos acima. A conversa fica de fora. O código pode conter segredos.</dd>
        </> : <>
        <dt>Material</dt><dd>Cópia do projeto, inclusive arquivos novos e alterações salvas sem commit. A conversa fica de fora.
          {!!c.files.length && <span> Ler ao menos {c.files.map((file, i) => <span key={file}>{i > 0 && ", "}<bdi>{file}</bdi></span>)}.</span>}
        </dd>
        <dt>Acessos</dt><dd>Pode ler outros arquivos da cópia. Não edita nem roda o projeto. <span>Ficam fora .env, chaves reconhecidas, pastas dos agentes e ignorados pelo Git. O código ainda pode conter segredos.</span></dd>
        </>}
        <dt>Vai para</dt><dd>{agent === "Codex" ? "OpenAI, pela conta do ChatGPT" : "Anthropic, pela conta do Claude"}. <span>A pergunta e os arquivos lidos podem consumir tokens.</span></dd>
      </dl>
    </>
  );
}

/** Why Maestro wrote nothing in the other tab. */
const uncalled: Record<string, string> = {
  away: "O terminal da aba não está aberto nesta janela.",
  dialog: "A aba espera uma resposta sua.",
  draft: "Há um texto não enviado na aba, que você precisa enviar ou apagar antes.",
  unreadable: "Não foi possível confirmar que a caixa de mensagem da aba está vazia.",
  tabBusy: "A aba está trabalhando em outro pedido.",
  unconfirmed: "Não foi possível confirmar agora o acesso ao projeto das duas abas.",
  notReady: "O agente da aba não está pronto.",
};

/** What the person sees until the other tab takes the question. `alone` needs nothing from the person. `ask` waits for a
 * click that lets the person ask there. */
function calling(item: Consultation, other: string, sending: boolean, why = ""): { title: string; text: string; alone?: boolean; ask?: boolean } {
  const goOn = " Você pode continuar aqui. A resposta volta sozinha.";
  if (sending) return { title: "Chamando a outra aba", text: "Chamando a aba " + other + "…", alone: true };
  if (item.call === "sent") return { title: "Pedido enviado à outra aba", text: "O Maestro enviou o pedido na aba " + other + "." + goOn, alone: true };
  if (item.call === "heard") return { title: "A outra aba começou a atender", text: "A aba " + other + " recebeu o pedido." + goOn, alone: true };
  if (item.call === "typed") return { title: "Falta enviar na outra aba", text: "A mensagem ficou na aba " + other + ", sem o Enter, porque o Maestro não confirmou que ela estava sozinha na caixa. Deixe só a mensagem lá e pressione Enter." };
  if (item.call === "missed") return { title: "A outra aba não leu a pergunta", text: "O pedido foi enviado na aba " + other + ", e o Maestro não envia de novo. Veja o que aconteceu lá, ou pare a consulta e peça outra." };
  if (item.calls) return { title: "A outra aba não foi chamada", ask: true,
    text: (why ? uncalled[why] ?? "A aba mudou no momento do envio." : "O Maestro não chamou a aba.") + " Nada foi escrito lá. Se quiser pedir você mesmo, clique em Pedir na aba e, na aba " + other + ", envie: " + REQUEST };
  return { title: "Peça a resposta na outra aba", text: (item.agent === "Codex" ? "O Maestro ainda não envia mensagens ao Codex. " : "") + "Vá até a aba " + other + " e envie: " + REQUEST };
}

const occupied: Record<string, string> = {
  taskBusy: "Já há uma consulta nesta pasta.",
  full: "Todas as vagas de consulta estão ocupadas.",
  inUse: "Outra instância do app está usando o registro.",
};

/** The person chooses who answers. The agent that asks never does. */
function Targets({ item, tabs, pick, onPick }: { item: Consultation; tabs?: OpinionTabs; pick?: Choice; onPick: (opening: number | null) => void }) {
  const name = useId();
  const others = item.tabs ?? [];
  // A lost choice leaves none marked, so the next one is explicit.
  const opening = pick?.lost ? undefined : pick?.opening ?? null;
  const large = item.content?.review?.fits === false;
  const tiny = item.content?.review?.quotable === false;
  return (
    <fieldset className="choices">
      <legend>Quem responde</legend>
      <label className="choice">
        <input type="radio" name={name} checked={opening === null} disabled={tiny} onChange={() => onPick(null)} />
        <span>Novo {item.agent} em segundo plano<span className="muted small block">Só lê uma cópia do projeto. Não conhece nenhuma conversa.</span></span>
      </label>
      {others.map(choice => {
        const place = tabs?.place?.(choice.tab);
        return <label key={choice.tab} className="choice">
          <input type="radio" name={name} checked={opening === choice.opening} disabled={choice.busy || large} onChange={() => onPick(choice.opening)} />
          <span>{tabName(tabs, choice.tab, choice.agent)}<span className="muted small block">{choice.agent}, aba aberta. {choice.busy
            ? "Ocupada com outra consulta." : choice.agent === "Claude" ? "Responde com o contexto da conversa dela. O Maestro faz o pedido lá." : "Responde com o contexto da conversa dela, quando você pedir lá."}</span>
            {place && <span className="muted small block opinion-place">{place.where}{place.last && <span className="block">Último pedido: {place.last}</span>}</span>}</span>
        </label>;
      })}
      {tiny && <p className="muted small">Os arquivos desta versão são curtos demais para o Maestro conferir se o agente em segundo plano os leu. Só uma aba aberta pode responder.</p>}
      {large && !!others.length && <p className="muted small">Esta versão é grande demais para uma aba aberta.</p>}
      {!others.length && <p className="muted small">{item.tabs
        ? "Nenhuma outra aba deste projeto está pronta para responder. Uma aba aparece aqui depois que você envia uma mensagem nela."
        : "O Maestro ainda não reconheceu a conversa desta aba, então não oferece as outras. Envie uma mensagem aqui e peça a consulta de novo."}</p>}
    </fieldset>
  );
}

/** Keyed by request and kind of action. The inbox and the tab call the same guarded handler. */
export function OpinionCard({ tab, book, item, entry, paused, broad, inbox, tabs }: Item) {
  const mountedAt = useRef(performance.now());
  const notice = useId();
  const warning = useRef<HTMLElement>(null);
  // Pointer focus scrolls the notice before click. Keep the start of that gesture.
  const approval = useRef<{ input: "pointer" | "key"; revealOnly: boolean; stale: boolean } | null>(null);
  const noticeVisible = () => {
    const rect = warning.current?.getBoundingClientRect();
    const pane = warning.current?.closest(".inbox-focus-in")?.getBoundingClientRect();
    return !!(rect && rect.height && pane && rect.top >= pane.top - 1 && rect.bottom <= pane.bottom + 1);
  };
  const beginApproval = (input: "pointer" | "key") => {
    approval.current = { input, revealOnly: !!inbox && !noticeVisible(), stale: false };
  };
  const running = item.running && item.stage === "running";
  const checking = item.stage === "approved" && !item.waiting;
  const waiting = item.stage === "approved" && item.waiting;
  const cancelling = entry.cancelling === item.id || entry.ended === item.id || item.reason === "cancelled";
  const sending = entry.sending === item.id;
  const hidden = entry.hidden;
  const reply = entry.reply?.id === item.id ? entry.reply.value : undefined;
  const { content: c } = item;
  const selection = entry.selection?.id === item.id ? entry.selection : undefined;
  const pick = book.picked(tab, item.id);
  const target = pickedTarget(item, pick);
  const { agent } = target;
  // A pause ends what goes to an open tab, so the click would be lost.
  const choice = item.stage === "proposed" && entry.duo?.id === item.id ? entry.duo : undefined;
  const reverse = !!choice?.reverse;
  const two = (choice?.rounds ?? c?.rounds) === 2;
  const held = paused && (!!target.tab || two);
  const next = item.round === 2;
  const choose = (reverse: boolean, two: boolean) => book.chooseDuo(tab, item.id, { reverse, rounds: two ? 2 : 1 });
  const preview = c && reverse ? { ...item, content: { ...c, roles: [c.roles[1], c.roles[0]] as [string, string] } } : item;
  const page = entry.page!;
  useNow(1000);
  const now = performance.now();
  const left = secondsLeft(item, entry.readAt, now);
  useLayoutEffect(() => {
    const reset = () => {
      mountedAt.current = performance.now();
      // Re-arming the button must never re-arm a press from before this check.
      if (approval.current) approval.current.stale = true;
    };
    reset();
    window.addEventListener("focus", reset);
    return () => window.removeEventListener("focus", reset);
  }, [item.id, item.stage, item.waiting, sending, cancelling, hidden, broad, paused, c?.current, page.record, page.used, pick?.opening, pick?.lost, target.open, selection, c?.review?.key, two, reverse]);

  // The other tab is about to get the message, or already has it.
  const asking = !!target.tab && (sending || item.stage !== "proposed");
  const act = (action: OpinionAction) => (event: MouseEvent<HTMLButtonElement>) => {
    if (action === "cancel" && asking) {
      if (stops(event.detail, true, mountedAt.current, performance.now())) void book.act(tab, item.id, action);
      return;
    }
    const press = action === "cancel" ? null : approval.current;
    approval.current = null;
    // A shortcut can consume a pending press. Its later release is not a new click.
    if (action !== "cancel" && event.detail > 0 && press?.input !== "pointer") return;
    if (press?.stale || !isArmed(mountedAt.current, performance.now()) || event.detail > 1 || (hidden && action !== "cancel")) return;
    if (inbox && (action !== "cancel" || !event.detail)) {
      if (warning.current && (press?.revealOnly || !noticeVisible())) {
        warning.current.scrollIntoView({ block: "nearest" });
        mountedAt.current = performance.now();
        return;
      }
      if (!warning.current && action !== "cancel") return;
    }
    void book.act(tab, item.id, action);
  };
  const askThere = async (event: MouseEvent<HTMLButtonElement>) => {
    if (!isArmed(mountedAt.current, performance.now()) || event.detail > 1) return;
    if (await book.byHand(tab, item.id)) tabs!.open(item.tab!);
  };
  const other = item.tab && tabName(tabs, item.tab, agent);
  const call = running && !next && other && !item.read && !item.reading ? calling(item, other, sending, entry.uncalled?.id === item.id ? entry.uncalled.why : undefined) : undefined;
  const alone = next || !other || item.read || !!call?.alone;
  const title = next ? "Rodada 2 · Esclarecimento" : call ? call.title : running && other ? (item.read ? "O " + agent + " está respondendo" : "Conferindo antes de entregar")
    : running ? "O " + agent + " está analisando" : checking ? "Conferindo a consulta"
    : "O " + item.from + " pede uma segunda opinião do " + agent;
  const time = left ? (running ? "Restam " : "Vale por ") + duration(left) : "Conferindo o prazo…";
  const stop = running || asking ? "Parar consulta" : waiting || checking || sending ? "Desistir" : "Recusar";
  const choosing = !running && !checking && !sending;
  const targets = item.stage === "proposed" && <>
    {!!c?.files.length && <label className="opinion-version">Versão para revisar
      <select value={selection?.kind ?? c.review?.kind ?? ""} aria-disabled={hidden || (!!selection && !selection.failed) || undefined}
        onChange={event => void book.selectReview(tab, item.id, event.target.value as ReviewKind | "")}>
        <option value="">Pergunta aberta</option>
        {Object.entries(reviewNames).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}
      </select>
    </label>}
    {selection && (selection.failed ? <div role="alert">Não foi possível ler essa versão no Git. Nenhum arquivo foi enviado.{" "}
      <button type="button" className="btn btn-small btn-ghost" onClick={() => void book.selectReview(tab, item.id, selection.kind)}>Tentar ler de novo</button>
    </div> : <p role="status">Lendo a versão escolhida…</p>)}
    <Targets item={item} tabs={tabs} pick={pick} onPick={opening => book.pick(tab, item.id, opening)} />
    <fieldset className="choices">
      <legend>Dupla</legend>
      <label className="choice">
        <input type="checkbox" checked={reverse} disabled={!c?.canReverse || !!selection} onChange={event => choose(event.target.checked, two)} />
        <span>Inverter funções<span className="muted small block">{c?.canReverse
          ? "A origem revisa e quem responde avalia a revisão."
          : "Para inverter, a pergunta precisa incluir a análise da origem."}</span></span>
      </label>
      <label className="choice">
        <input type="checkbox" checked={two} disabled={!c?.review || !!selection} onChange={event => choose(reverse, event.target.checked)} />
        <span>Permitir até duas rodadas<span className="muted small block">{c?.review
          ? "A segunda só esclarece um ponto novo sobre uma linha citada, na mesma versão. O Maestro não envia o histórico nem outro Enter."
          : "Escolha uma versão exata para permitir um esclarecimento."}</span></span>
      </label>
    </fieldset>
  </>;
  return (
    <div data-opinion={item.id}>
      <OpinionBox title={title} timer={time} tone={checking || (running && alone) ? undefined : "attention"}>
        {(running || checking) && <div className="opinion-progress" role="status">
          {alone && <span className="meter" aria-hidden="true"><i /><i /><i /></span>}
          {cancelling ? "Aguardando o fim da consulta…" : next ? "Conferindo o ponto citado na mesma versão, sem outro pedido no terminal." : call ? call.text : running && other ? (item.read
            ? "A aba " + other + " leu a pergunta. A resposta volta sozinha se vier neste mesmo turno."
            : "A aba " + other + " pediu a pergunta. O Maestro confere os acessos antes de entregar.") : running ? "Analisando a cópia do projeto. Você pode continuar em outra tarefa." : other ? "Verificando os acessos e a pasta. Quem responde é a aba " + other + "." : "Verificando os acessos e a pasta…"}
        </div>}
        {!hidden && c?.review && (running || checking) && <p>{reviewNames[c.review.kind]} · {c.review.base || "Sem commit"}</p>}
        {!c ? <p role="alert">Não foi possível confirmar o acesso a esta consulta.</p> : running || checking ? (hidden ? <Checking /> : <Question item={item} />) : <>
          <Terms item={preview} tabs={tabs} target={!selection && (target.open || target.tab) ? target : null} hidden={hidden}>{targets}</Terms>
          {!hidden && <dl className="opinion-terms">
            <dt>Limites</dt><dd>{two ? "Até 2 rodadas" : "1 rodada"} · até {c.seconds / 60} minutos por rodada
              <span> · {page.used == null ? "Uso indisponível" : page.used + " de " + page.limit + " consultas usadas hoje"}</span></dd>
            <dt>Consumo</dt><dd>Cada rodada usa uma consulta do dia. A resposta e a avaliação podem consumir tokens e cota nas duas contas.{two && <span> A origem tem até 5 minutos para avaliar o parecer. Sem confirmação, a dupla para.</span>}</dd>
            <dt>O parecer</dt><dd id={notice} ref={inbox ? warning : undefined} className={broad ? "warning-text" : undefined}>
              {c.returns ? <>Pode voltar ao {item.from} nesta mesma chamada. {broad ? "Esta aba tem acesso amplo e pode agir" : "Conforme as permissões da aba, ele pode agir"} sem pedir outra confirmação.</> : "Fica só com você."}
              {paused && !target.tab && !two && c.returns && " Você ainda pode autorizar. Enquanto as automações estiverem pausadas, o parecer fica só com você."}
            </dd>
          </dl>}
        </>}
        {waiting && <p className="warning" role="status">{occupied[reply?.reason ?? ""] ?? "A consulta está ocupada."} Nada foi enviado. Sua autorização vale pelo tempo restante.</p>}
        {choosing && !target.open && <p role="alert">{c?.review?.fits === false ? "A versão não cabe em uma aba aberta." : c?.review?.quotable === false && !pick?.lost && pick?.opening == null ? "O agente em segundo plano não pode responder sobre esta versão." : "A aba escolhida fechou, mudou de conversa ou entrou em outra consulta."} Escolha de novo quem responde.</p>}
        {choosing && held && <p role="alert">{two ? "As automações estão pausadas. Retome antes de autorizar duas rodadas." : "As automações estão pausadas, e uma aba aberta só responde com elas ligadas."}</p>}
        {choosing && c && !c.current && <p role="alert">Os dados da tarefa mudaram. Confira de novo antes de decidir.</p>}
        {reply?.reason === "unknown" && <p role="alert">Não foi possível confirmar a ação. Confira o estado antes de tentar novamente.</p>}
        {choosing && page.used != null && page.used >= page.limit && <p role="alert">O limite de consultas de hoje acabou.</p>}
        <InboxActions><div className={inbox ? "inbox-actions" : "opinion-actions"}
          onFocus={() => warning.current?.scrollIntoView({ block: "nearest" })}>
          {choosing && c && <button type="button" className="btn btn-small btn-attention" data-act={inbox || undefined}
            // While the access is checked it does nothing, but a native `disabled` would drop the keyboard focus.
            onPointerDown={() => beginApproval("pointer")}
            onPointerCancel={() => { approval.current = null; }}
            onKeyDown={e => {
              if (!e.repeat && (e.key === "Enter" || e.key === " ")) beginApproval("key");
            }}
            onKeyUp={e => {
              if (e.key === " " && approval.current?.input !== "key") e.preventDefault();
            }}
            aria-describedby={notice} aria-disabled={hidden || undefined} disabled={held || !target.open || (!hidden && !canStart(entry, item, now))} onClick={act(waiting ? "retry" : "confirm")}>
            {waiting ? "Tentar de novo" : two ? target.tab && agent === "Claude" ? "Autorizar até duas rodadas e chamar a aba" : "Autorizar até duas rodadas" : target.tab && agent === "Claude" ? "Autorizar e chamar a aba" : "Autorizar uma consulta"}
          </button>}
          {call && !sending && !cancelling && tabs && <button type="button" className={"btn btn-small " + (call.alone ? "btn-ghost" : "btn-attention")} data-act={inbox || undefined}
            onClick={call.ask ? askThere : () => tabs.open(item.tab!)}>{call.ask ? "Pedir na aba" : "Ir para a aba"}</button>}
          <button type="button" className="btn btn-small btn-primary" data-act={inbox && choosing && !!c || undefined}
            disabled={cancelling} onClick={act("cancel")}>{stop}</button>
          {(!c || (choosing && !c.current)) && <button type="button" className="btn btn-small btn-ghost" onClick={() => void book.refresh(tab)}>Ler de novo</button>}
          <span>{running ? "Parar não devolve a consulta já reservada." : sending ? "Conferindo a consulta…" : two ? "Um clique autoriza até duas respostas." : target.tab ? "Um clique vale por uma resposta." : "Um clique vale por uma execução."}</span>
        </div></InboxActions>
      </OpinionBox>
    </div>
  );
}
