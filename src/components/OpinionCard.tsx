import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { canStart, secondsLeft, type Consultation, type ConsultationBook, type OpinionAction, type OpinionEntry } from "../lib/consultations";
import { isArmed } from "../lib/permissions";
import { useNow } from "../lib/useNow";
import { ChatIcon } from "./Icons";

export type OpinionProps = {
  tab: string;
  book: ConsultationBook;
  entry: OpinionEntry;
  paused: boolean;
  broad?: boolean;
};

type Item = OpinionProps & { item: Consultation; inbox?: boolean };
const nameOf = (item: Consultation) => item.agent === "Codex" ? "Claude" : "Codex";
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

export function InboxOpinion(props: Item) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = useOpinionAccess(ref, props);
  return <div className="opinion-inbox" ref={ref}>
    {ready ? <>
      <RecordNotice {...props} />
      <OpinionCard {...props} inbox />
    </> : <p role="status">Conferindo acesso à consulta…</p>}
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
      <span>Pergunta do {nameOf(item)} · Texto do agente, não conferido</span>
      <p>{item.content.question}</p>
    </div>
  );
}

export function Terms({ item }: { item: Consultation }) {
  const c = item.content;
  if (!c) return null;
  return (
    <>
      <Question item={item} />
      <dl className="opinion-terms">
        <dt>Objetivo</dt><dd>{c.goal}</dd>
        <dt>Quem responde</dt><dd>{item.agent}, em segundo plano <span>· {!c.model && !c.effort
          ? "modelo e esforço padrão do agente" : (c.model || "modelo padrão") + " · " + (c.effort || "esforço padrão")}</span></dd>
        <dt>Funções</dt><dd>{nameOf(item)} · {c.roles[0]}<span> / </span>{item.agent} · {c.roles[1]}</dd>
        <dt>Pasta</dt><dd className="mono">{c.folder}{c.branch && <span> · {c.branch}</span>}</dd>
        <dt>Material</dt><dd>Cópia do projeto, inclusive arquivos novos e alterações salvas sem commit. A conversa fica de fora.
          {!!c.files.length && <span> Ler ao menos {c.files.map((file, i) => <span key={file}>{i > 0 && ", "}<bdi>{file}</bdi></span>)}.</span>}
        </dd>
        <dt>Acessos</dt><dd>Pode ler outros arquivos da cópia. Não edita nem roda o projeto. <span>Ficam fora .env, chaves reconhecidas, pastas dos agentes e ignorados pelo Git. O código ainda pode conter segredos.</span></dd>
        <dt>Vai para</dt><dd>{item.agent === "Codex" ? "OpenAI, pela conta do ChatGPT" : "Anthropic, pela conta do Claude"}. <span>A pergunta e os arquivos lidos podem consumir tokens.</span></dd>
      </dl>
    </>
  );
}

const occupied: Record<string, string> = {
  taskBusy: "Já há uma consulta nesta pasta.",
  full: "Todas as vagas de consulta estão ocupadas.",
  inUse: "Outra instância do app está usando o registro.",
};

/** Keyed by request and kind of action. The inbox and the tab call the same guarded handler. */
export function OpinionCard({ tab, book, item, entry, paused, broad, inbox }: Item) {
  const mountedAt = useRef(performance.now());
  const notice = useId();
  const running = item.running && item.stage === "running";
  const checking = item.stage === "approved" && !item.waiting;
  const waiting = item.stage === "approved" && item.waiting;
  const cancelling = entry.cancelling === item.id || item.reason === "cancelled";
  const sending = entry.sending === item.id;
  const reply = entry.reply?.id === item.id ? entry.reply.value : undefined;
  const { content: c, agent } = item;
  const page = entry.page!;
  useNow(1000);
  const now = performance.now();
  const left = secondsLeft(item, entry.readAt, now);
  useLayoutEffect(() => {
    const reset = () => { mountedAt.current = performance.now(); };
    reset();
    window.addEventListener("focus", reset);
    return () => window.removeEventListener("focus", reset);
  }, [item.id, item.stage, item.waiting, sending, cancelling, broad, paused, c?.current, page.record, page.used]);

  const act = (action: OpinionAction) => (event: MouseEvent<HTMLButtonElement>) => {
    if (!isArmed(mountedAt.current, performance.now()) || event.detail > 1) return;
    // A numeric shortcut on a long request must first reveal the warning and actions.
    const button = event.currentTarget;
    const pane = button.closest(".inbox-focus")?.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    if (pane && !event.detail && (rect.bottom > pane.bottom || rect.top < pane.top)) {
      button.scrollIntoView({ block: "center" });
      mountedAt.current = performance.now();
      return;
    }
    void book.act(tab, item.id, action);
  };
  const title = running ? "O " + agent + " está analisando" : checking ? "Conferindo a consulta"
    : "O " + nameOf(item) + " pede uma segunda opinião do " + agent;
  const time = left ? (running ? "Restam " : "Vale por ") + duration(left) : "Conferindo o prazo…";
  const stop = running ? "Parar consulta" : waiting || checking || sending ? "Desistir" : "Recusar";
  const choosing = !running && !checking && !sending;
  return (
    <div data-opinion={item.id}>
      <OpinionBox title={title} timer={time} tone={running || checking ? undefined : "attention"}>
        {(running || checking) && <div className="opinion-progress" role="status">
          <span className="meter" aria-hidden="true"><i /><i /><i /></span>
          {cancelling ? "Aguardando o fim da consulta…" : running ? "Analisando a cópia do projeto. Você pode continuar em outra tarefa." : "Verificando os acessos e a pasta…"}
        </div>}
        {!c ? <p role="alert">Não foi possível confirmar o acesso a esta consulta.</p> : running || checking ? <Question item={item} /> : <>
          <Terms item={item} />
          <dl className="opinion-terms">
            <dt>Limites</dt><dd>Até {c.seconds / 60} minutos, {c.rounds} {c.rounds === 1 ? "rodada" : "rodadas"}
              <span> · {page.used == null ? "Uso indisponível" : page.used + " de " + page.limit + " consultas usadas hoje"}</span></dd>
            <dt>O parecer</dt><dd id={notice} className={broad ? "warning-text" : undefined}>
              {c.returns ? <>Pode voltar ao {nameOf(item)} nesta mesma chamada. {broad ? "Esta aba tem acesso amplo e pode agir" : "Conforme as permissões da aba, ele pode agir"} sem pedir outra confirmação.</> : "Fica só com você."}
              {paused && c.returns && " Você ainda pode autorizar. Enquanto as automações estiverem pausadas, o parecer fica só com você."}
            </dd>
          </dl>
        </>}
        {waiting && <p className="warning" role="status">{occupied[reply?.reason ?? ""] ?? "A consulta está ocupada."} Nada foi enviado. Sua autorização vale pelo tempo restante.</p>}
        {choosing && c && !c.current && <p role="alert">Os dados da tarefa mudaram. Confira de novo antes de decidir.</p>}
        {reply?.reason === "unknown" && <p role="alert">Não foi possível confirmar a ação. Confira o estado antes de tentar novamente.</p>}
        {choosing && page.used != null && page.used >= page.limit && <p role="alert">O limite de consultas de hoje acabou.</p>}
        <div className={inbox ? "inbox-actions" : "opinion-actions"}>
          {choosing && c && <button type="button" className="btn btn-small btn-attention" data-act={inbox || undefined}
            aria-describedby={notice} disabled={!canStart(entry, item, now)} onClick={act(waiting ? "retry" : "confirm")}>
            {waiting ? "Tentar de novo" : "Autorizar uma consulta"}
          </button>}
          <button type="button" className="btn btn-small btn-primary" data-act={inbox && choosing && !!c || undefined}
            disabled={cancelling} onClick={act("cancel")}>{stop}</button>
          {(!c || (choosing && !c.current)) && <button type="button" className="btn btn-small btn-ghost" onClick={() => void book.refresh(tab)}>Ler de novo</button>}
          <span>{running ? "Parar não devolve a consulta já reservada." : sending ? "Conferindo a consulta…" : "Um clique vale por uma execução."}</span>
        </div>
      </OpinionBox>
    </div>
  );
}
