import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CommentIcon, CloseIcon, ForwardIcon } from "../Icons";
import type { CommentHandlers } from "./comments";
import type { LocalNote } from "../../lib/changes";

type Props = {
  notes: LocalNote[];
  changed: (note: LocalNote) => boolean | undefined;
  agent: string;
  sending: boolean;
  blocked?: string | null;
  onRead: (note: LocalNote) => void;
  onRemove: (id: string) => void;
  /** Os comentários vão ao rascunho do Chat, e não direto ao agente. */
  chat?: boolean;
  onSend: () => void;
  onEmpty: () => void;
};

export function ChangesReview({ notes, changed, agent, sending, blocked, chat, onRead, onRemove, onSend, onEmpty }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [, refresh] = useState(0);
  // A confirmação pode retirar a barra com foco no diálogo ou no botão Revisar.
  const reviewBar = useCallback((bar: HTMLDivElement | null) => {
    if (!bar) return;
    return () => {
      if (!bar.contains(document.activeElement)) return;
      dialog.current?.close();
      onEmpty();
    };
  }, [onEmpty]);
  if (!notes.length) return null;
  const remove = (id: string) => {
    const modal = dialog.current;
    if (modal?.contains(document.activeElement)) {
      if (notes.length === 1) {
        modal.close();
        onEmpty();
      } else modal.querySelector("button")?.focus({preventScroll:true});
    }
    onRemove(id);
  };
  const sorted = [...notes].sort((a,b) => a.path.localeCompare(b.path) || a.line - b.line);
  return <div ref={reviewBar} className="change-notes-bar">
    <button type="button" onClick={() => { refresh(n => n + 1); dialog.current?.showModal(); }}>
      <CommentIcon />{notes.length} {notes.length === 1 ? "comentário local" : "comentários locais"}
      <span className="spacer" />Revisar <ForwardIcon />
    </button>
    <dialog ref={dialog} className="changes-modal" aria-label="Revisar comentários">
      <header><CommentIcon /><h2>Revisar comentários</h2>
        <button type="button" className="icon-btn" aria-label="Fechar" onClick={() => dialog.current?.close()}><CloseIcon /></button>
      </header>
      <div className="changes-review-body">
        <p>{chat ? "Leve os comentários ao rascunho do Chat. Você poderá revisar o texto antes de enviar ao Claude."
          : `O pedido vai direto ao ${agent} desta sessão, com todos os comentários guardados.`}</p>
        {sorted.map(c => <div key={c.id} ref={keepListFocus} className="review-quote">
          <button type="button" onClick={() => { dialog.current?.close(); onRead(c); }}>
            <strong>{c.path} · linha {c.line}</strong>
            <code>{c.snippet || "Linha vazia"}</code>
            {changed(c) && <small>O trecho mudou ou não existe mais.</small>}
            <span>{c.text}</span>
          </button>
          <button type="button" className="icon-btn" aria-label="Remover comentário" onClick={() => remove(c.id)}><CloseIcon /></button>
        </div>)}
        {blocked && <p role="status">{blocked}</p>}
      </div>
      <footer>
        <small>Sem publicação no GitLab</small>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => dialog.current?.close()}>Voltar</button>
        <button type="button" className="btn btn-accent btn-small" disabled={sending || !!blocked}
          onClick={() => {
            dialog.current?.close();
            // O foco vai ao Chat. Preso na barra que some, ele iria para a lista de alterações.
            if (chat) (document.activeElement as HTMLElement | null)?.blur();
            onSend();
          }}>
          {chat ? "Preparar no Chat" : sending ? "Mandando…" : `Pedir os ajustes ao ${agent}`}
        </button>
      </footer>
    </dialog>
  </div>;
}

type RecoveryProps = {
  drafts: LocalNote[];
  editorHost: HTMLElement;
  changed: Props["changed"];
  onEmpty: Props["onEmpty"];
  actions: CommentHandlers;
  sending: boolean;
};

// Se apenas uma nota sair da lista (enviada ou de volta ao código), não transfira o gesto à nota vizinha.
function keepListFocus(section: HTMLElement | null) {
  if (!section) return;
  return () => {
    if (section.contains(document.activeElement)) section.closest("dialog")?.focus({preventScroll:true});
  };
}

/** Sem uma linha correspondente, o rascunho continua editável fora do código. */
export function DraftRecovery({ drafts, changed, actions, sending, editorHost, onEmpty }: RecoveryProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  // O trecho pode voltar durante uma leitura de fundo e desmontar a recuperação.
  useLayoutEffect(() => {
    const modal = dialog.current;
    return () => {
      if (!modal?.open || !modal.contains(document.activeElement)) return;
      modal.close();
      onEmpty();
    };
  }, [onEmpty]);
  const blocked = actions.blocked();
  const finish = (action: () => void, close: boolean) => {
    const modal = dialog.current;
    if (modal?.contains(document.activeElement)) {
      const panel = modal.closest(".code-panel");
      if (close || drafts.length === 1) modal.close();
      else modal.querySelector("button")?.focus({preventScroll:true});
      if (drafts.length === 1) {
        // O diff central fica no portal da própria sessão, fora da lateral.
        const target = [panel, editorHost].flatMap(root =>
          Array.from(root?.querySelectorAll<HTMLElement>(".diff-scroll, .code-editor .cm-scroller, .code-search input") ?? [])
        ).find(el => el.getClientRects().length && !el.closest("[inert]"));
        if (target) target.focus({preventScroll:true});
        else onEmpty();
      }
    }
    action();
  };
  return <div className="change-notes-bar recovery">
    <button type="button" onClick={() => {
      dialog.current?.showModal();
      dialog.current?.querySelector("textarea")?.focus();
    }}>
      <CommentIcon />{drafts.length === 1 ? "Recuperar rascunho" : `Recuperar ${drafts.length} rascunhos`}<ForwardIcon />
    </button>
    <dialog ref={dialog} className="changes-modal" aria-label="Rascunhos locais">
      <header><CommentIcon /><h2>Rascunhos locais</h2>
        <button type="button" className="icon-btn" aria-label="Fechar" onClick={() => dialog.current?.close()}><CloseIcon /></button>
      </header>
      <div className="changes-review-body">
        {drafts.map(c => {
          const send = () => {
            const { send } = actions;
            if (!send || blocked || sending || !actions.read(c.id).trim()) return;
            finish(() => send(c.id, actions.read(c.id)), false);
          };
          const keep = () => {
            const text = actions.read(c.id);
            if (text.trim()) finish(() => actions.keep(c.id, text), false);
          };
          return <section key={c.id} ref={keepListFocus}>
            <strong>{c.path} · linha {c.line}</strong>
            <p>{changed(c) ? "O trecho mudou ou não existe mais." : "O arquivo não está aberto para conferir o trecho."}</p>
            <code>{c.snippet || "Linha vazia"}</code>
            <textarea className="cm-review-input" aria-label={`Rascunho de ${c.path} na linha ${c.line}`}
              defaultValue={c.text} onChange={event => actions.type(c.id, event.target.value)}
              onKeyDown={event => {
                if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat && !event.nativeEvent.isComposing) (actions.send ? send : keep)();
              }} />
            <div className="cm-review-actions">
              <button type="button" className="btn btn-ghost btn-small" onClick={() => finish(() => actions.cancel(c.id), true)}>Cancelar</button>
              <span className="spacer" />
              {actions.send && <button type="button" className="btn btn-ghost btn-small" disabled={!!blocked || sending} onClick={send}>Mandar agora</button>}
              <button type="button" className="btn btn-accent btn-small" onClick={keep}>Guardar comentário</button>
            </div>
          </section>;
        })}
      </div>
      <footer><small>{!actions.send ? "Os comentários guardados podem ir juntos ao rascunho do Chat." : blocked || "Mandar agora envia este texto e os comentários guardados."}</small></footer>
    </dialog>
  </div>;
}
