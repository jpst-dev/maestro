import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crKind } from "../lib/board";
import type { CardOrigin } from "../lib/cardBoard";
import type { CardRow } from "../lib/cardList";
import type { HistoryRead } from "../lib/cardHistory";
import { cardKeyIn, cardTabs, changeLines, devLines, initials, returnOf, sprintName, type CardComment, type CardPage, type CardTab } from "../lib/cardPage";
import { canEdit, plainText, saveField, sortSprints, valueOf, type CardField, type Edit } from "../lib/cardEdit";
import { scopeOf } from "../lib/cardScope";
import { useKept, type KeptStore } from "../lib/kept";
import { ago } from "../lib/glance";
import type { MeproCard, MeproEvent } from "../lib/mepro";
import type { Project } from "../types";
import { MeMark } from "./Brand";
import { FieldPick, TextEdit, type TextDraft } from "./CardEdit";
import { CardType, CrChip } from "./CardParts";
import { AttachIcon, BackIcon, ChainIcon, ChevronIcon, ClaudeIcon, CloseIcon, EditIcon, EvidenceIcon, ForwardIcon, OpenCenterIcon, ReplyIcon, StageBackIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { MrTitle, TaskCell } from "./MrRow";
import { StatusMenu } from "./StatusMenu";

/** O que só é lido ao abrir o card. */
export type CardDetails = {
  description?: string | null; status?: string | null;
  /** Campos, anexos, ligações e desenvolvimento; só no ME.PRO. */
  page?: CardPage;
  comments?: { list: CardComment[]; more: boolean };
  /** Por que não deu para ler. */
  error?: string | null;
  /** O ME.PRO recusou o acesso: nada do que foi lido antes continua à mostra. */
  denied?: boolean;
};

export type CardActions = {
  /** Abre a tarefa (ou o maestro) deste card. */
  onOpen: (sessionId: string) => void;
  /** Abre a tarefa na Conversa, onde o retorno é tratado. */
  onAgent: (sessionId: string) => void;
  /** Nova tarefa já com o card. */
  onStart: (key: string) => void;
  /** Leva o card para onde o MR já chegou. */
  onMove: (sessionId: string, event: MeproEvent) => void;
  /** Muda o status do card. Diz se o ME.PRO confirmou. */
  onStatus: (key: string, status: string) => Promise<boolean>;
  /** Pede ao agente o comentário de evidência; ele só vai ao card com o ok da pessoa. */
  onEvidence: (sessionId: string) => void;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  /** Abre o MR da tarefa na página de MRs. */
  onMr?: (sessionId: string) => void;
  /** Abre um anexo no navegador. */
  openFile: (key: string, id: string) => Promise<void>;
  /** Liga o card a outro. O ME.PRO não deixa desfazer pela API. */
  linkCard: (key: string, other: string) => Promise<void>;
  /** Grava um campo se o card ainda estiver na versão lida; recusa com "conflict". Devolve o aviso do ME.PRO. */
  editCard: (key: string, version: number, field: CardField, value: string) => Promise<string | null>;
  /** Nomes de quem usa o ME.PRO. */
  findPeople: (term: string) => Promise<string[]>;
  /** As sprints em uso no projeto do card. */
  readSprints: (project: string | null) => Promise<string[]>;
  /** Escolhe um arquivo e anexa. `undefined` quando a pessoa desiste. */
  attachFile: (key: string) => Promise<string | null | undefined>;
};

export type CardPaneProps = CardActions & {
  kept: KeptStore;
  /** Falta o ME.PRO confirmar o acesso: nada lido ou escrito antes aparece, e nada é gravado. */
  blocked?: boolean;
  /** As mudanças lidas com o status de agora; nenhuma até a aba pedir. */
  history?: HistoryRead | null;
  onHistory?: () => void;
  row: CardRow;
  title: string;
  /** PDD ou Bug, no caminho do topo, e a história, antes do título. */
  origin: CardOrigin | null;
  /** Quem usa o app, para não chamar o próprio comentário de retorno. */
  me: string | null;
  now: number;
  project?: Project;
  tracker: "ME.PRO" | "Jira";
  request: "MR" | "PR";
  url: string;
  details: CardDetails;
  reading: boolean;
  error: string | null;
  /** A parte aberta. Só um clique muda: uma leitura nova não tira a pessoa de onde ela está. */
  tab: CardTab;
  onTab: (tab: CardTab) => void;
  /** O comentário não publicado. */
  draft: { text: string } | null;
  onDraft: (text: string) => void;
  /** O título ou a descrição não salvos. */
  edit: TextDraft | null;
  onEdit: (next: TextDraft | null, sent?: TextDraft) => void;
  /** Leva o comentário e o pedido ao Chat da tarefa, sem enviar. Ausente quando o Chat não pode receber. */
  onAnalyze?: (shown: CardComment) => void;
  /** Lê o card de novo. `null` quando não deu. */
  onRetry: () => Promise<CardPage | null>;
  /** Abre outro card aqui: o PDD, a história ou um ligado. */
  onCard: (key: string) => void;
  onUp?: () => void;
  onDown?: () => void;
  onClose: () => void;
  publish: (key: string, text: string) => Promise<void>;
};

const moment = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const Face = ({ name }: { name: string }) => <span className="card-face" aria-hidden="true">{initials(name)}</span>;
const Person = ({ name }: { name: string }) => <><Face name={name} /><span title={name}>{name}</span></>;
const said = (list: { author: string; at: string; body: ReactNode }[]) => list.map((c, i) => (
  <article key={i} className="card-said"><Face name={c.author} /><div><header><b>{c.author || "Alguém"}</b> <time dateTime={c.at || undefined}>{moment(c.at)}</time></header><p className="card-text">{c.body}</p></div></article>
));

const TAB_NAME: Record<CardTab, string> = { summary: "Resumo", talk: "Comentários", history: "Histórico", details: "Detalhes" };
/** O que saiu de uma ação, dito perto dela. */
type Said = { at: string; text: string; bad: boolean };
type Writes = {
  sending?: boolean;
  failed?: { sent: NonNullable<CardPaneProps["draft"]>; text: string };
  busy?: string;
  editError?: { sent: TextDraft; text: string };
};
const noWrites = (): Record<string, Writes> => ({});

/** O card inteiro ao lado da lista: no topo, onde ele está e o próximo passo; nas abas, o que pede, o que disseram, o que mudou e os dados. */
export function CardPane(p: CardPaneProps) {
  const { row, now } = p;
  const details: CardDetails = p.blocked ? {} : p.details;
  const { key, card, session: s, late, back } = row;
  const { page, comments } = details;
  // A recusa limpa as operações e os avisos. A resposta antiga não pode liberar o próximo envio.
  const epoch = scopeOf(p.kept).epoch;
  const [writes, setWrites] = useKept(p.kept, "writes", noWrites);
  const { sending, failed, busy, editError } = writes[key] ?? {};
  const current = () => scopeOf(p.kept).epoch === epoch;
  const latest = () => p.kept.first("writes", noWrites)[key];
  const update = (change: Writes) => {
    if (current()) setWrites((all) => ({ ...all, [key]: { ...all[key], ...change } }));
  };
  const [linking, setLinking] = useState<string | null>(null);
  const [told, setTold] = useState<Said | null>(null);
  const draft = p.blocked ? null : p.edit, write = p.onEdit;
  const sprints = useRef<Promise<string[]> | null>(null);
  const pane = useRef<HTMLElement>(null);
  const say = useRef<HTMLTextAreaElement>(null);
  const mepro = p.tracker === "ME.PRO" && s?.card?.tracker !== "jira";
  const site = mepro ? "ME.PRO" : "Jira";
  const noun = mepro ? "Card" : "Issue";
  const tabs = cardTabs(mepro);
  const tab = tabs.includes(p.tab) ? p.tab : "summary";
  /** A aba de quando uma ação termina, não a de quando ela começou. */
  const tabNow = useRef(tab);
  tabNow.current = tab;
  const heading = useRef<HTMLHeadingElement>(null);
  const status = card?.status ?? details.status;
  useEffect(() => {
    const el = pane.current;
    if (!el || el.closest("[inert]") || document.querySelector("dialog[open], .popover")) return;
    // Aberto pela lista, a linha clicada saiu da tela. Em janela estreita, o card cobre tudo.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost || getComputedStyle(el).position === "absolute") el.focus({ preventScroll: true });
  }, []);
  const send = async () => {
    const sent = p.draft;
    if (!sent?.text.trim() || p.blocked || !current() || latest()?.sending) return;
    update({ sending: true, failed: undefined });
    try {
      await p.publish(key, sent.text.trim());
      update({ sending: false });
    } catch (e) {
      update({ sending: false, failed: { sent, text: `${reason(e)}. Confira no ${p.tracker} se ele chegou antes de publicar de novo.` } });
    }
  };
  /** Uma ação do card por vez. O que ela devolve, ou o erro, fica perto de onde a pessoa clicou. */
  const act = async (id: string, run: () => Promise<string | null | void>, sent?: TextDraft) => {
    if (p.blocked || !current() || latest()?.busy) return;
    update(sent ? { busy: id, editError: undefined } : { busy: id });
    setTold(null);
    try {
      const text = await run();
      if (text) setTold({ at: id, text, bad: false });
    } catch (e) {
      if (sent) update({ editError: { sent, text: reason(e) } });
      else setTold({ at: id, text: reason(e), bad: true });
    } finally {
      update({ busy: undefined });
    }
  };
  const other = linking && cardKeyIn(linking);
  const link = () => void act("link", async () => {
    if (!other) return;
    await p.linkCard(key, other);
    setLinking(null);
    void p.onRetry();
    return tabNow.current === "summary" ? null : `Ligado a ${other}. Veja no Resumo.`;
  });
  const can = canEdit(mepro ? page : undefined);
  const begin = (field: CardField) => {
    const from = valueOf(page!, field);
    setTold(null);
    write({ field, value: from, from, version: page!.version! });
  };
  const store = (e: Edit) => saveField(e, (version) => p.editCard(key, version, e.field, e.value), p.onRetry);
  const saveText = () => void act(draft!.field, async () => {
    const { clash, notice } = await store(draft!);
    write(clash ? { ...draft!, from: valueOf(clash, draft!.field), version: clash.version!, now: valueOf(clash, draft!.field) } : null, draft!);
    return notice;
  }, draft!);
  const choose = (field: "assignee" | "sprint", value: string) => void act(field, async () => {
    const { clash, notice } = await store({ field, value, from: valueOf(page!, field), version: page!.version! });
    return clash ? `Nada foi salvo: alguém acabou de mudar ${field === "sprint" ? "a sprint" : "o responsável"} para ${valueOf(clash, field) || "vazio"}. Escolha de novo se ainda quiser trocar.` : notice;
  });
  const attach = () => void act("attach", async () => {
    const notice = await p.attachFile(key);
    if (notice === undefined) return null;
    await p.onRetry();
    return notice ?? (tabNow.current === "summary" ? null : "Anexado. Veja no Resumo.");
  });
  const findPeople = async (term: string) => (term ? p.findPeople(term) : p.me && p.me !== assignee ? [p.me] : []);
  const findSprints = async (term: string) => {
    sprints.current ??= p.readSprints(page?.card.macro ?? card?.macro ?? null);
    const all = await sprints.current.catch((e) => { sprints.current = null; throw e; });
    return sortSprints(all, sprint || null, page?.fields?.team ?? null).filter((s) => s.toLowerCase().includes(term.toLowerCase()));
  };
  const saying = (...places: string[]) => told && places.includes(told.at) && <p className={told.bad ? "card-failed" : "card-told"} role={told.bad ? "alert" : "status"}>{told.text}</p>;
  const error = editError && editError.sent.field === draft?.field
    ? (editError.sent === draft ? "" : "O erro é da versão anterior. ") + editError.text : undefined;
  const editor = (field: CardField) => draft?.field === field && <TextEdit draft={draft} saving={busy === field} busy={!!busy} error={error} onChange={(value) => write({ ...draft, value })} onSave={saveText} onCancel={() => { update({ editError: undefined }); setTold(null); write(null); }} />;
  const onTabs = (e: KeyboardEvent<HTMLElement>) => {
    const last = tabs.length - 1, from = tabs.indexOf(tab);
    const to = e.key === "ArrowRight" ? (from + 1) % tabs.length : e.key === "ArrowLeft" ? (from + last) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (to < 0) return;
    e.preventDefault();
    p.onTab(tabs[to]);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };

  const crumb = (of: { key: string; title: string | null }, type: string) => <><button type="button" className="card-crumb" title={of.title ?? undefined} onClick={() => p.onCard(of.key)}><CardType type={type} /><span className="muted">{type} </span><span className="mono">{of.key}</span>{of.title && <span className="card-crumb-name">{of.title}</span>}</button><span className="muted" aria-hidden="true">/</span></>;
  const { work, story } = p.origin ?? {};
  const returned = back && comments ? returnOf(comments.list, p.me) : null;
  // O que já está no aviso do QA não se repete embaixo.
  const talk = comments?.list.filter((c) => c !== returned) ?? [];
  const files = page?.files, links = page?.links;
  const dev = devLines(page?.dev ?? null, row.cr, s?.branch ?? null);
  const at = card?.updatedAt ?? page?.card.updatedAt;
  const sprint = page?.fields?.sprint ?? card?.sprint;
  const assignee = (page ? page.card : card)?.responsavelNome ?? "";
  const who = assignee ? <Person name={assignee} /> : <span className="muted">Ninguém</span>;
  const when = sprint ? <span title={sprint}>{sprintName(sprint)}</span> : <span className="muted">Sem sprint</span>;
  const chip = row.cr && <CrChip cr={row.cr} said onOpen={p.onMr && s ? () => p.onMr!(s.id) : undefined} />;
  const retry = <button type="button" className="link-btn" disabled={p.reading} onClick={() => void p.onRetry()}>{p.reading ? "Conferindo…" : "Tentar de novo"}</button>;
  const missing = page && [!page.fields && "os detalhes", !page.comments && "os comentários", !files && "os anexos", !links && "os cards ligados", !page.dev && "o desenvolvimento"].filter(Boolean);

  const summary = () => (
    <>
      {back && (
        <section className="card-back">
          <header><StageBackIcon /><h3 ref={heading} tabIndex={-1}>{back === "qa" ? "Retorno do QA" : "Card reaberto"}</h3>{returned && <time dateTime={returned.at || undefined}>{moment(returned.at)}</time>}</header>
          {returned ? <div className="card-said"><Face name={returned.author} /><div><b>{returned.author || "Alguém"}</b> <small>Último comentário de outra pessoa</small><p className="card-text">{returned.body}</p></div></div>
            : p.reading && !comments ? <p className="muted" role="status">Lendo o que disseram…</p>
            : comments && (p.me || !comments.list.length ? <p className="muted">Ninguém comentou o motivo.</p> : <p className="muted">Veja em Comentários o que disseram.</p>)}
          <div className="mr-acts">
            {s && (returned && p.onAnalyze ? <button type="button" className="btn btn-small btn-accent" data-tip="Prepara o pedido no Chat. Nada é enviado" onClick={() => p.onAnalyze!(returned)}><ClaudeIcon />Analisar com Claude</button>
              : <button type="button" className="btn btn-small btn-accent" onClick={() => p.onAgent(s.id)}>Abrir conversa</button>)}
            {mepro && !p.blocked && <button type="button" className="btn btn-small btn-ghost" onClick={() => { p.onTab("talk"); requestAnimationFrame(() => say.current?.focus()); }}><ReplyIcon />Responder</button>}
          </div>
        </section>
      )}
      {late && s && !back && !p.blocked && (
        <section className="card-late">
          <ForwardIcon />
          <div><h3>Status a atualizar</h3><p>{late.why}.{status && <> O card continua em <b>{status}</b>.</>}</p></div>
          <button type="button" className="btn btn-small btn-ghost" onClick={() => p.onMove(s.id, late.event)}>Mover para {late.to}</button>
        </section>
      )}
      {(details.description !== undefined || p.reading) && (
        <section>
          <div className="card-title"><h3>Descrição</h3>{can.description && draft?.field !== "description" && <button type="button" className="icon-btn" aria-label="Editar a descrição" data-tip="Editar a descrição" disabled={!!busy || !!draft} onClick={() => begin("description")}><EditIcon /></button>}</div>
          {editor("description") || (details.description ? <p className="card-text">{plainText(details.description, page?.mentions ?? [])}</p>
            : details.description === undefined ? <p className="muted" role="status">Lendo {mepro ? "o card" : "a issue"}…</p>
            : <p className="muted">Sem descrição.</p>)}
        </section>
      )}
      {!!files?.list.length && (
        <section>
          <h3>Anexos <span>{files.list.length}{files.more && "+"}</span></h3>
          <div className="card-files">
            {files.list.map((f) => <button key={f.id || f.name} type="button" disabled={!f.id || !!busy} title={[f.name, f.author, moment(f.at)].filter(Boolean).join(" · ")} aria-label={`Abrir o anexo ${f.name}`} onClick={() => void act(f.id, () => p.openFile(key, f.id))}><AttachIcon /><span>{busy === f.id ? "Abrindo…" : f.name}</span></button>)}
          </div>
          {files.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver os outros no ME.PRO</button>}
        </section>
      )}
      {!!links?.length && (
        <section>
          <h3>Cards ligados <span>{links.length}</span></h3>
          <ul className="card-links">
            {links.map((l) => (
              <li key={l.key}><button type="button" onClick={() => p.onCard(l.key)}><CardType type={l.card?.tipo} /><span className="mono">{l.key}</span><span className="card-link-title">{l.title || l.card?.titulo}</span></button>{l.card?.status && <StatusMenu card={l.card} read={p.readStatuses} />}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
  const conversation = () => (
    <>
      {returned && <p className="card-note"><StageBackIcon />O retorno de {returned.author || "outra pessoa"} está no Resumo.<button type="button" className="link-btn" onClick={() => { p.onTab("summary"); requestAnimationFrame(() => heading.current?.focus()); }}>Ver retorno</button></p>}
      {said(talk)}
      {comments && !talk.length && <p className="muted">{returned ? "Nenhum outro comentário." : "Nenhum comentário."}</p>}
      {comments?.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver os mais antigos no ME.PRO</button>}
      {!comments && p.reading && <p className="muted" role="status">Lendo os comentários…</p>}
      <form className="card-say" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea ref={say} rows={2} value={p.draft?.text ?? ""} placeholder="Comentar no card" aria-label={`Comentar no card ${key}`} aria-describedby="card-say-note" onChange={(e) => p.onDraft(e.target.value)} />
        {failed && <p className="card-failed" role="alert">{failed.sent !== p.draft && "O aviso é sobre a versão anterior do comentário. "}{failed.text}</p>}
        <div>
          <p id="card-say-note" className="muted">Todos com acesso ao card veem. Depois de publicado, não dá para editar nem apagar.</p>
          <button type="submit" className="btn btn-ghost btn-small" disabled={!p.draft?.text.trim() || sending}>{sending ? "Publicando…" : "Publicar"}</button>
        </div>
      </form>
    </>
  );
  const changes = () => {
    const got = p.history?.got;
    if (!got) return <p className="muted" role="status">Lendo o histórico…</p>;
    if (typeof got === "string") return <p className="card-failed" role="alert">{got} <button type="button" className="link-btn" onClick={p.onHistory}>Tentar de novo</button></p>;
    return (
      <>
        <ul className="card-changes">{changeLines(got.list).map((c, i) => <li key={i}><Face name={c.author} /><p><b>{c.author || "O ME.PRO"}</b> {c.text}</p><time dateTime={c.at || undefined}>{moment(c.at)}</time></li>)}</ul>
        {!got.list.length && <p className="muted">Nenhuma mudança registrada.</p>}
        {got.more && <button type="button" className="link-btn" onClick={() => void openUrl(p.url)}>Ver as mais antigas no ME.PRO</button>}
      </>
    );
  };
  const facts = () => (
    <div className="card-facts">
      {card && (
        <section>
          <h3>Card</h3>
          <dl>
            {card.tipo && <><dt>Tipo</dt><dd>{card.tipo}</dd></>}
            <dt>Responsável</dt><dd>{can.assignee ? <FieldPick label="Trocar o responsável" placeholder="Buscar pelo nome" current={assignee} find={findPeople} none={(term) => (term ? "Ninguém com esse nome." : "Digite um nome para buscar.")} saving={busy === "assignee"} disabled={!!busy} onPick={(name) => choose("assignee", name)}>{who}</FieldPick> : who}</dd>
            {page?.fields?.reporter && <><dt>Relator</dt><dd><Person name={page.fields.reporter} /></dd></>}
            {page?.fields?.team && <><dt>Time</dt><dd><span title={page.fields.team}>{page.fields.team}</span></dd></>}
            {(sprint || can.sprint) && <><dt>Sprint</dt><dd>{can.sprint ? <FieldPick label="Trocar a sprint" placeholder="Filtrar as sprints" current={sprint ?? ""} find={findSprints} none={(term) => (term ? "Nenhuma sprint com esse nome." : "Nenhuma sprint em uso no último mês.")} saving={busy === "sprint"} disabled={!!busy} onPick={(name) => choose("sprint", name)}>{when}</FieldPick> : when}</dd></>}
            {at && <><dt>Mudou</dt><dd>{ago(Date.parse(at), now).replace(/^(?=\d)/, "há ")}</dd></>}
          </dl>
          {saying("assignee", "sprint")}
        </section>
      )}
      <section>
        {(row.cr || dev.length > 0) && (
          <>
            <h3>Desenvolvimento</h3>
            <dl>
              {row.cr && <><dt>{crKind(row.cr.provider)}</dt><dd>{chip}</dd></>}
              {dev.map((d) => <div key={d.id}><dt>{d.label}</dt><dd>{d.url ? <button type="button" className="card-dev" data-tone={d.tone} title={d.text} onClick={() => void openUrl(d.url!)}>{d.text}</button> : <span className={d.id === "branch" ? "mono" : undefined} data-tone={d.tone} title={d.text}>{d.text}</span>}{d.where && <small title={d.where}>{d.where}</small>}</dd></div>)}
            </dl>
          </>
        )}
        <h3>No Maestro</h3>
        <dl>
          <dt>Projeto</dt><dd>{p.project ? <><Monogram project={p.project} size={16} /><span title={p.project.name}>{p.project.name}</span></> : <span className="muted">Não identificado</span>}</dd>
          <dt>{s?.kind === "maestro" ? "Maestro" : "Tarefa"}</dt><dd>{row.here ? <TaskCell state={row.here.icon === "ready" ? { ...row.here, label: "Aberta, parada", brief: "Aberta, parada" } : row.here} /> : <span className="muted">Ainda não aberta</span>}</dd>
        </dl>
      </section>
    </div>
  );

  return (
    <aside ref={pane} className="mr-pane card-pane" aria-label={`${noun} ${key}`} tabIndex={-1}>
      <header className="mr-bar">
        <button type="button" className="mr-back" data-tip="Voltar à lista (Esc)" onClick={p.onClose}><BackIcon />Lista</button>
        <nav className="card-crumbs" aria-label="Onde o card está">
          {work && work.key !== key && crumb({ key: work.key, title: p.origin!.title }, work.kind === "bug" ? "Bug" : "PDD")}
          <span className="card-crumb"><CardType type={card?.tipo} /><span className="mono">{key}</span></span>
        </nav>
        <span className="spacer" />
        <button type="button" className="icon-btn mr-up" aria-label={`${noun} de cima`} data-tip={`${noun} de cima`} disabled={!p.onUp} onClick={p.onUp}><ChevronIcon open /></button>
        <button type="button" className="icon-btn" aria-label={`${noun} de baixo`} data-tip={`${noun} de baixo`} disabled={!p.onDown} onClick={p.onDown}><ChevronIcon open /></button>
        <button type="button" className="btn btn-small btn-ghost" aria-label={`Abrir no ${site}`} onClick={() => void openUrl(p.url)}>{mepro && <MeMark size={14} />}{site}<OpenCenterIcon /></button>
        <button type="button" className="icon-btn" aria-label={`Fechar ${mepro ? "o card" : "a issue"}`} data-tip="Fechar (Esc)" data-tip-side="left" onClick={p.onClose}><CloseIcon /></button>
      </header>
      <div className="mr-scroll">
        <div className="mr-top">
          {story && story.key !== key && <button type="button" className="card-story" title={story.title ?? undefined} onClick={() => p.onCard(story.key)}><CardType type="História" /><span>História <span className="mono">{story.key}</span>{story.title && ` · ${story.title}`}</span></button>}
          <div className="card-head">
            {editor("title") || <div className="card-title"><h2><MrTitle title={p.title} /></h2>{can.title && <button type="button" className="icon-btn" aria-label="Editar o título" data-tip="Editar o título" disabled={!!busy || !!draft} onClick={() => begin("title")}><EditIcon /></button>}</div>}
            {status && (card ? <StatusMenu card={card} read={p.readStatuses} onPick={row.movable && !p.blocked ? (to) => void p.onStatus(key, to) : undefined} /> : <span className="card-status">{status}</span>)}
          </div>
          <div className="card-info">
            {assignee && <span className="card-person"><Person name={assignee} /></span>}
            {sprint && <span title={sprint}>{sprintName(sprint)}</span>}
            {chip}
            <span className="spacer" />
            {s ? <button type="button" className="card-task" onClick={() => p.onOpen(s.id)}>{s.kind === "maestro" ? "Abrir maestro" : "Abrir tarefa"}<OpenCenterIcon /></button>
              : mepro && !p.blocked && row.group !== "done" && <button type="button" className="btn btn-small btn-accent" onClick={() => p.onStart(key)}>{row.group === "ready" ? "Começar a tarefa" : "Criar tarefa"}</button>}
          </div>
          {linking !== null && !p.blocked && (
            <form className="card-link" onSubmit={(e) => { e.preventDefault(); link(); }}>
              <input autoFocus value={linking} disabled={busy === "link"} placeholder="Número ou endereço do outro card" aria-label="Número ou endereço do outro card" aria-describedby="card-link-note" onChange={(e) => setLinking(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setLinking(null); } }} />
              <button type="submit" className="btn btn-small btn-primary" disabled={!other || other === key || !!busy}>{busy === "link" ? "Ligando…" : other && other !== key ? `Ligar a ${other}` : "Ligar"}</button>
              <p id="card-link-note" className="muted">Depois de ligado, só dá para desfazer no ME.PRO.</p>
            </form>
          )}
          {told && !["assignee", "sprint", draft?.field].includes(told.at) && saying(told.at)}
          {(p.error || p.blocked) && <p className="card-failed" role="status">{p.error ?? "Falta confirmar o acesso ao ME.PRO."} {retry}</p>}
          {!!missing?.length && <p className="card-failed" role="status">Não consegui ler {missing.join(", ").replace(/, ([^,]+)$/, " e $1")}. {retry}</p>}
        </div>
        <div className="card-tabs">
          <div className="mr-tabs" role="tablist" aria-label={`Partes ${mepro ? "do card" : "da issue"}`} onKeyDown={onTabs}>
            {tabs.map((x) => <button key={x} id={`card-tab-${x}`} type="button" role="tab" aria-controls="card-part" aria-selected={tab === x} tabIndex={tab === x ? 0 : -1} onClick={() => p.onTab(x)}>{TAB_NAME[x]}{x === "talk" && !!talk.length && <> <span>{talk.length}{comments!.more && "+"}</span></>}</button>)}
          </div>
          {mepro && !p.blocked && (
            <div className="card-tools">
              {can.files && <button type="button" className="icon-btn" aria-label={busy === "attach" ? "Anexando…" : "Anexar"} data-tip="Anexar um arquivo de até 10 MB" data-tip-side="left" disabled={!!busy} onClick={attach}><AttachIcon /></button>}
              <button type="button" className="icon-btn" aria-label="Ligar card" data-tip="Ligar a outro card" data-tip-side="left" aria-expanded={linking !== null} onClick={() => setLinking(linking === null ? "" : null)}><ChainIcon /></button>
              {s && row.movable && <button type="button" className="icon-btn" aria-label="Evidência para o QA" data-tip="Evidência para o QA. O agente monta o texto, que só vai ao card com o seu ok" data-tip-side="left" onClick={() => p.onEvidence(s.id)}><EvidenceIcon /></button>}
            </div>
          )}
        </div>
        <div className="mr-main" id="card-part" role="tabpanel" aria-labelledby={`card-tab-${tab}`}>{p.blocked && (tab === "talk" || tab === "history") ? <p className="muted">O que foi lido antes saiu da tela. Volta quando o ME.PRO confirmar o acesso.</p> : { summary, talk: conversation, history: changes, details: facts }[tab]()}</div>
      </div>
    </aside>
  );
}
