import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { knownStop, opinionOf, type Cause, type Consultation, type ConsultationPage, type OpinionRound, type Refused } from "../lib/consultations";
import { renderOpinion } from "../lib/markdown";
import { OpinionBox, OpinionCard, PrivateRead, blockRepeat, RecordNotice, Terms, reviewNames, tabName, useOpinionAccess, type OpinionProps, type OpinionTabs } from "./OpinionCard";

const failure: Record<Cause, string> = {
  unsupported: "O isolamento está indisponível neste sistema. Confira a versão do app e do Windows.",
  missing: "O agente não foi encontrado. Confira a instalação antes de pedir outra opinião.",
  login: "Não foi possível confirmar o login. Confira a conta do agente no terminal antes de pedir outra opinião.",
  policy: "Não foi possível comprovar o acesso só para leitura. Confira as permissões do agente.",
  target: "O destino não corresponde ao autorizado. Confira o agente e o projeto.",
  folder: "Não foi possível proteger a pasta. Confira se ela ainda existe e está acessível.",
  moved: "A pasta mudou de lugar. Confira a tarefa antes de pedir outra opinião.",
  material: "Não foi possível preparar a cópia. Confira os arquivos e o acesso à pasta.",
  large: "O projeto excede o limite da cópia. Confira os arquivos grandes e os gerados.",
  start: "Não foi possível iniciar o agente com isolamento. Confira a instalação.",
  input: "O agente pode ter recebido só parte da pergunta. Confira antes de repetir.",
  output: "A resposta ultrapassou o limite. Peça uma análise mais curta.",
  exit: "O agente terminou com erro. Confira a instalação e a conta.",
  quota: "A cota da conta acabou. Aguarde a renovação antes de pedir outra opinião.",
  unproven: "Não houve evidência suficiente para conferir a análise. Peça trechos exatos ao agente.",
  stopped: "A execução foi interrompida. Confira o estado da tarefa.",
};
const reasons: Partial<Record<Refused, string>> = {
  invalid: "Não foi possível comprovar a avaliação da origem. Confira o parecer antes de decidir.",
  rounds: "Sem outro ponto verificável ou sem rodadas disponíveis. A decisão fica com você.",
  taskBusy: "Outra consulta já está usando esta pasta.",
  full: "Todas as vagas de consulta estão ocupadas.",
  inUse: "Outra janela está usando o registro de consultas.",
  paused: "As automações estavam pausadas.",
  revoked: "A sessão de origem foi encerrada ou reaberta.",
  cancelled: "A chamada foi cancelada.",
  originTurn: "O turno da aba de origem terminou. Para continuar, peça outra consulta ao agente.",
  turn: "A outra aba terminou o turno sem responder. Para tentar de novo, peça outra consulta ao agente.",
  expired: "O prazo da consulta terminou.",
  changed: "A pasta, os arquivos ou as configurações mudaram.",
  unconfirmed: "Não foi possível confirmar os acessos da aba.",
  limit: "O limite de hoje foi atingido. Aguarde até amanhã.",
  storage: "Confira o registro de consultas antes de pedir outra opinião.",
  newer: "Atualize o app antes de pedir outra opinião.",
};
const status = {
  done: "Concluída", failed: "Não conseguiu analisar", uncertain: "Resultado incerto",
  interrupted: "Interrompida", cancelled: "Cancelada", running: "Em andamento",
};
/** An open tab has two sides that can close or change conversation. */
const reasonOf = (item: Consultation, reason: Refused) => item.tab && reason === "revoked"
  ? "Uma das duas abas foi encerrada, reaberta ou mudou de conversa." : reasons[reason];
const unproven = "O fim do processo não foi comprovado.";

function Report({ item, tabs, hidden }: { item: Consultation; tabs?: OpinionTabs; hidden?: boolean }) {
  const c = item.content!;
  const html = useMemo(() => renderOpinion(c.answer!), [c.answer]);
  // The same element stays, so the keyboard does not lose its place.
  if (hidden) return <article className="opinion-report" tabIndex={-1}><p role="status">Conferindo acesso à consulta…</p></article>;
  const kept = item.delivery && typeof item.delivery === "object" ? item.delivery.kept : null;
  const delivery = item.delivery === "returned" ? "Devolvido na chamada da aba de origem."
    : item.delivery === "uncertain" ? "Entrega incerta. A aba pode ter recebido o parecer."
    : kept ? "Não devolvido. " + (reasonOf(item, kept) ?? "O parecer ficou só com você.") : "Repasse sem confirmação.";
  return (
    <article className="opinion-report" tabIndex={-1}>
      <header role="status"><h3>Parecer disponível</h3><span>{item.agent}{item.tab && ", na aba " + tabName(tabs, item.tab, item.agent)} · {delivery}</span></header>
      {!!c.gaps.length && <OpinionBox title="Parcial, só para você" tone="attention">
        <p>Faltou confirmar parte da análise.</p>
        <ul>{c.gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul>
        <p>Repetir a pergunta mantém este parecer{c.review && " enquanto esta versão não mudar"}. Para outra consulta, combine uma pergunta diferente com o agente e autorize o novo pedido.</p>
      </OpinionBox>}
      {c.review && <p>{reviewNames[c.review.kind]} · {c.branch} · {c.review.base || "Sem commit"}{!!c.review.omitted.length && ". " + (c.review.omitted.length === 1 ? "1 arquivo citado ficou" : c.review.omitted.length + " arquivos citados ficaram") + " fora desta revisão."}</p>}
      {!c.current && <p className="warning">Feito sobre uma versão anterior. Confira o que mudou antes de usar o parecer.</p>}
      <p className="muted">{item.tab ? "O Maestro não conferiu esta resposta. Ela veio da conversa da outra aba." : "Apenas a existência dos trechos citados na cópia pode ser conferida. A opinião e a gravidade indicadas pelo agente não foram conferidas."}</p>
      <div className="chat-md" dangerouslySetInnerHTML={{ __html: html }} />
      <details><summary>O que foi enviado</summary><Terms item={item} tabs={tabs} /></details>
    </article>
  );
}

const findings = {
  agree: "A origem concorda", disagree: "Há divergência. Cabe a você decidir", unclear: "A análise é inconclusiva. Cabe a você decidir",
  rounding: "Dúvida sobre arredondamento", boundary: "Dúvida sobre um caso limite", missingValue: "Dúvida sobre valor ausente",
  failure: "Dúvida sobre tratamento de erro", concurrency: "Dúvida sobre acesso simultâneo",
};

function Timeline({ item, steps, props }: { item: Consultation; steps: OpinionRound[]; props: OpinionProps }) {
  const { tab, tabs, entry, book } = props;
  const c = item.content!;
  const here = tabName(tabs, tab, item.from);
  const there = item.tab ? tabName(tabs, item.tab, item.agent) : "em segundo plano";
  return <>
    {item.pending && <div className="opinion-actions" onKeyDown={blockRepeat}>
      <p role="status">Aguardando a avaliação ou o fim da primeira execução.</p>
      <button type="button" className="btn btn-small btn-primary" disabled={!!entry.cancelling || entry.ended === item.id}
        onClick={event => { if (event.detail <= 1) void book.act(tab, item.id, "cancel"); }}>Parar consulta</button>
    </div>}
    {steps.map(step => {
      const { number, question, answer, gaps, assessment, delivery, reason, cause, ended } = step;
      const round = { ...item, delivery, content: { ...c, question, answer, gaps, cause } };
      return <section className="opinion-round" key={number} aria-label={"Rodada " + number}>
        {!entry.hidden && <>
        <h4>Rodada {number}</h4>
        <p className="small muted">Origem · {item.from}, {here} · {c.roles[0]}<br />Resposta · {item.agent}, {there} · {c.roles[1]}</p>
        <div className="opinion-question"><p>{question}</p></div>
        </>}
        {answer ? <Report item={round} tabs={tabs} hidden={entry.hidden} /> : <p>Sem resposta confirmada.</p>}
        {!entry.hidden && <>
        {assessment ? <div className="opinion-question">
          <span>{findings[assessment.decision]} · {item.from} na origem</span>
          <p>{assessment.conclusion}</p>
          <p className="mono">{assessment.citation}</p>
        </div> : answer && <p>Avaliação pendente de comprovação pela origem.</p>}
        {(cause || reason) && <p className="warning">{cause ? failure[cause] : reason && (reasonOf(item, reason) ?? "Não foi possível continuar a consulta.")}</p>}
        {!ended && <p className="warning" role="status">{item.tab ? "O encerramento do pedido na aba ainda não foi comprovado." : unproven}</p>}
        </>}
      </section>;
    })}
  </>;
}

function Closed({ item, tabs, onTerminal }: { item: Consultation; tabs?: OpinionTabs; onTerminal: () => void }) {
  const cause = item.content?.cause;
  const discarded = item.stage === "discarded";
  const title = cause && cause !== "stopped" ? "O " + item.agent + " não conseguiu analisar"
    : typeof item.stage === "object" ? status[item.stage.closed]
    : item.reason === "expired" ? "Pedido expirado" : item.reason === "cancelled" ? "Consulta recusada" : "Consulta não iniciada";
  return (
    <OpinionBox title={title} tone={cause || item.reason === "storage" ? "danger" : undefined}>
      <p>{(cause && failure[cause]) || (item.reason && reasonOf(item, item.reason)) || "Confira a tarefa antes de pedir outra opinião."}</p>
      {item.tab && <p className="muted">Destino: {item.agent}, na aba {tabName(tabs, item.tab, item.agent)}.</p>}
      <p>{discarded ? "Nada foi enviado e nenhuma consulta foi gasta." : "A consulta já reservada conta no limite de hoje."}</p>
      {(cause === "login" || cause === "missing") && <button type="button" className="btn btn-small btn-primary" onClick={onTerminal}>Abrir um terminal</button>}
    </OpinionBox>
  );
}

function History({ page }: { page: ConsultationPage }) {
  const rows = page.history.filter(row => !page.requests.some(r => r.id === row.id)).reverse();
  if (!rows.length) return null;
  return (
    <section className="opinion-history">
      <h4>Consultas anteriores desta tarefa</h4>
      {rows.map(row => <div key={row.id + ":" + row.round}>
        <time>{new Date(row.at * 1000).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</time>
        <span>{status[row.state]} · Rodada {row.round}{!row.ended && ". " + unproven}</span>
      </div>)}
      <p>O texto não fica guardado depois de fechar o app.</p>
    </section>
  );
}

export function OpinionPanel(props: OpinionProps & { onTerminal: () => void; details?: boolean; reveal?: string; onReveal?: () => void }) {
  const { book, tab, entry, onTerminal } = props;
  const { page } = entry;
  const { running, result } = opinionOf(entry);
  const resultId = result?.id;
  const pane = useRef<HTMLElement>(null);
  const [covered, setCovered] = useState(false);
  const ready = useOpinionAccess(pane, props, covered);
  useLayoutEffect(() => {
    const workspace = pane.current!.parentElement!;
    const measure = () => {
      const side = workspace.querySelector(".details");
      setCovered(!!side && getComputedStyle(side).position === "absolute");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [props.details]);
  useEffect(() => {
    if (!resultId || !ready || entry.hidden) return;
    const report = pane.current!.querySelector<HTMLElement>(".opinion-report");
    if (!report) return;
    if (props.reveal === "kept:" + resultId) {
      report.scrollIntoView({ block: "start" });
      report.focus({ preventScroll: true });
      props.onReveal?.();
    }
    let visible = false;
    const seen = () => {
      if (visible && document.hasFocus() && !report.closest("[inert]")) book.seen(tab, resultId);
    };
    const observer = new IntersectionObserver(([box]) => {
      visible = box.isIntersecting && box.intersectionRect.height > 0;
      seen();
    }, { root: pane.current });
    observer.observe(report);
    window.addEventListener("focus", seen);
    return () => { observer.disconnect(); window.removeEventListener("focus", seen); };
  }, [book, tab, resultId, ready, entry.hidden, props.reveal]);
  // An external edit after the answer produces no consultation event. Schedule the next check
  // only after the previous page arrived, while this panel still shows a current review. One that
  // could not be read this time is checked again too.
  const reviewed = useRef<string>(undefined);
  useEffect(() => {
    if (!ready || entry.hidden || !page) return;
    const current = page.requests.find(r => r.content?.review && r.content.answer && r.content.current);
    if (current) reviewed.current = current.id;
    else if (!page.requests.some(r => r.id === reviewed.current && !r.content)) return;
    const timer = window.setTimeout(() => void book.refresh(tab), 5000);
    return () => window.clearTimeout(timer);
  }, [book, tab, page, ready, entry.hidden]);
  const main = running ?? page?.requests[0];
  const items = main && page ? [main, ...page.requests.filter(r => r !== main)] : [];
  return (
    <section ref={pane} className="opinion-panel" role="tabpanel" tabIndex={0} aria-label="Opinião" inert={covered}>
      <div className="opinion-content">
        {!ready || !page ? <PrivateRead key={knownStop(entry)} {...props} /> : <>
          <RecordNotice {...props} />
          {items.map(item => <div className="opinion-item" key={item.id}>
            {item.running && typeof item.stage === "object" && !item.content?.timeline && <p className="warning" role="status">{unproven}</p>}
            {item.stage === "proposed" || item.stage === "approved" || (item.running && item.stage === "running")
              ? <>
                <OpinionCard {...props} item={item} />
                {item.round === 2 && item.content?.timeline && <Timeline item={item} steps={item.content.timeline.slice(0, 1)} props={props} />}
              </>
              : item.content?.timeline && (item.content.answer || item.round === 2)
                ? <Timeline item={item} steps={item.content.timeline} props={props} />
              : item.content?.answer ? <Report item={item} tabs={props.tabs} hidden={entry.hidden} />
              : !item.content && item.pending ? <PrivateRead {...props} />
              : !item.content ? <p role="alert">O conteúdo não está disponível com o acesso atual.</p>
              : <Closed item={item} tabs={props.tabs} onTerminal={onTerminal} />}
          </div>)}
          <History page={page} />
        </>}
      </div>
    </section>
  );
}
