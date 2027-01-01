import { useEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ago } from "../lib/glance";
import { lastRead, lineTarget, listed, sameNote, splitNotes, type MrPage, type ReadNote, type Talk } from "../lib/mrPage";
import type { Position } from "../lib/reviewSession";
import { ChatIcon, CodeIcon, LinkIcon, OpenCenterIcon, ReplyIcon } from "./Icons";
import { Markdown } from "./Markdown";
import { Face } from "./MrRow";

/** A resposta em escrita. Fica com a página, por conta e MR, só em memória. */
export type Reply = { body: string; resolve: boolean; seen: ReadNote; sending?: boolean; failed?: string | null };
export type Replies = Record<string, Reply>;
export const replyKey = (row: string, talk: string) => `${row}|${talk}`;

export const since = (at: string | number | null | undefined, now: number) => {
  const ms = typeof at === "number" ? at : Date.parse(at ?? "");
  if (!ms) return "";
  const said = ago(ms, now);
  return said === "agora" || said === "ontem" ? said : `há ${said}`;
};

type TalkProps = {
  talk: Talk;
  diff: MrPage["diff"];
  now: number;
  where: string;
  /** Sem ele, a resposta é no site. */
  reply?: { draft?: Reply; onChange: (next: Reply | null) => void; onSend: () => void };
  onLine: (to: Position) => void;
};

function TalkCard({ talk, diff, now, where, reply, onLine }: TalkProps) {
  const [first] = talk.notes;
  const { earlier, recent } = splitNotes(talk);
  const last = talk.notes[talk.notes.length - 1];
  const draft = reply?.draft;
  const [writing, setWriting] = useState(!!draft?.sending || !!draft?.failed);
  const current = lastRead(talk);
  const [started, setStarted] = useState(current);
  const [replies, setReplies] = useState(false);
  const root = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const was = useRef(draft);
  const to = lineTarget(diff, talk);
  const open = talk.resolvable && !talk.resolved;
  const place = talk.path && `${talk.path.split("/").pop()}${talk.line ? `:${talk.line}` : ""}`;
  useEffect(() => {
    // Enviada: o campo sai e o foco fica na conversa.
    if (was.current?.sending && !draft) {
      setWriting(false);
      if (!document.activeElement || document.activeElement === document.body || root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true });
    }
    was.current = draft;
  }, [draft]);
  const seen = draft?.seen ?? started;
  const change = (next: Partial<Reply>) => {
    const { body, resolve, seen: read } = { body: "", resolve: false, seen, ...draft, ...next };
    reply?.onChange(body || resolve ? { body, resolve, seen: read } : null);
  };
  const newer = writing && !draft?.sending && !sameNote(seen, current);
  const speakers = [...new Set(talk.notes.filter((n) => !n.mine && n.id > seen.id).map((n) => n.author || "Alguém"))];
  const markRead = () => {
    setStarted(current);
    if (draft) change({ seen: current });
    field.current?.focus();
  };
  const leave = () => {
    setWriting(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const note = (n: Talk["notes"][number], more?: ReactNode) => (
    <>
      <p className="mr-by"><b>{n.mine ? "Você" : n.author || "Alguém"}</b> <time dateTime={n.at || undefined}>{since(n.at, now)}</time></p>
      <Markdown text={n.body} />
      {more}
    </>
  );
  if (!first) return null;
  const canAnswer = open && !last.mine;
  const stranded = !canAnswer && !!draft?.body && !draft.sending;
  const failure = draft?.failed && <p className="card-failed" role="alert">{draft.failed}</p>;
  const respond = canAnswer && (reply ? !writing && <button ref={opener} type="button" onClick={() => { setStarted(draft?.seen ?? current); setWriting(true); requestAnimationFrame(() => field.current?.focus()); }}><ReplyIcon />{draft ? "Editar rascunho" : "Responder"}</button>
    : <button type="button" onClick={() => void openUrl(talk.webUrl)}><ReplyIcon />Responder no {where}<LinkIcon /></button>);
  const answers = (all: Talk["notes"]) => all.map((n) => <div key={n.id} className="mr-answer"><Face name={n.author || "?"} /><div>{note(n)}</div></div>);
  return (
    <article ref={root} className="mr-thread" tabIndex={-1} aria-label={`Conversa de ${first.author || "alguém"}${talk.path ? ` em ${talk.path}` : ""}`}>
      <Face name={first.author || "?"} />
      <div className="mr-notes">
        {note(first)}
        {talk.path && diff && talk.line != null && !to && <p className="mr-gone">Esta linha mudou depois do comentário.</p>}
        <div className="mr-links">
          {place && (to ? <button type="button" className="mono" title={talk.path!} onClick={() => onLine(to)}><CodeIcon />{place}<OpenCenterIcon /><span className="sr-only">. Ver a linha em Alterações</span></button>
            : <><span className="mono" title={talk.path!}><CodeIcon />{place}</span><button type="button" onClick={() => void openUrl(talk.webUrl)}>Ver no {where}<LinkIcon /></button></>)}
          {earlier.length > 0 && <button type="button" aria-expanded={replies} onClick={() => setReplies(!replies)}><ChatIcon />{earlier.length} {earlier.length === 1 ? "resposta" : "respostas"}{recent.length > 0 && (earlier.length === 1 ? " anterior" : " anteriores")}</button>}
          {!recent.length && respond}
        </div>
        {replies && answers(earlier)}
        {answers(recent)}
        {recent.length > 0 && respond && <div className="mr-links">{respond}</div>}
        {stranded && (
          <div className="mr-reply" role="status">
            {failure}
            <p className="muted">{open ? "A última fala desta conversa agora é sua" : "Esta conversa foi resolvida"}. O seu rascunho continua aqui:</p>
            <textarea rows={3} readOnly value={draft!.body} aria-label="Rascunho guardado" />
            <div><span className="spacer" /><button type="button" className="btn btn-small btn-quiet" onClick={() => { setWriting(false); reply!.onChange(null); root.current?.focus({ preventScroll: true }); }}>Descartar rascunho</button></div>
          </div>
        )}
        {open && last.mine && <p className="muted">Você respondeu por último. Falta quem comentou fechar a conversa.</p>}
        {open && !last.mine && reply && writing && (
          <form className="mr-reply" onSubmit={(e) => { e.preventDefault(); if (!newer) reply.onSend(); }} onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            if (!draft?.sending) leave();
          }}>
            <textarea ref={field} rows={3} value={draft?.body ?? ""} disabled={draft?.sending} aria-label={`Resposta para ${last.author || "a conversa"}`} placeholder={`Quem comentou recebe o aviso do ${where}`} onChange={(e) => change({ body: e.target.value })} />
            {newer && <p className="mr-newer" role="status">{!current.id || !current.version
              ? "Não consegui conferir a última fala. Atualize a página antes de enviar."
              : <>{speakers.length ? `${listed(speakers)} ${speakers.length > 1 ? "escreveram" : "escreveu"}` : "A conversa mudou"} depois que você começou. Leia antes de enviar. <button type="button" className="link-btn" onClick={markRead}>Já li</button></>}</p>}
            {failure}
            <div>
              <label className="check"><input type="checkbox" checked={!!draft?.resolve} disabled={draft?.sending} onChange={(e) => change({ resolve: e.target.checked })} />Resolver conversa</label>
              <span className="spacer" />
              <button type="button" className="btn btn-small btn-quiet" disabled={draft?.sending} onClick={leave}>Fechar</button>
              <button type="submit" className="btn btn-small btn-primary" disabled={!draft?.body.trim() || draft.sending || newer}>{draft?.sending ? "Enviando…" : "Enviar resposta"}</button>
            </div>
          </form>
        )}
      </div>
    </article>
  );
}

export type MrTalksProps = Omit<TalkProps, "talk" | "reply"> & {
  row: string;
  talks: Talk[];
  replies: Replies;
  /** Dá para responder daqui. */
  canReply: boolean;
  onReply: (talk: Talk, next: Reply | null) => void;
  onSend: (talk: Talk) => void;
};

/** As conversas do MR: as abertas à mostra, as resolvidas recolhidas. */
export function MrTalks({ row, talks, replies, canReply, onReply, onSend, ...shared }: MrTalksProps) {
  // Resolvida com um rascunho no meio, ela continua à mostra para o texto não sumir.
  const isLive = (t: Talk) => !t.resolvable || !t.resolved || (canReply && !!replies[replyKey(row, t.id)]?.body);
  const live = talks.filter(isLive);
  const closed = talks.filter((t) => !isLive(t));
  const card = (t: Talk) => <TalkCard key={t.id} {...shared} talk={t} reply={canReply ? { draft: replies[replyKey(row, t.id)], onChange: (next) => onReply(t, next), onSend: () => onSend(t) } : undefined} />;
  return (
    <div className="mr-talks">
      {!live.length && <p className="muted">Nenhuma conversa aberta.</p>}
      {live.map(card)}
      {closed.length > 0 && <details><summary>{closed.length} {closed.length === 1 ? "conversa resolvida" : "conversas resolvidas"}</summary>{closed.map(card)}</details>}
    </div>
  );
}
