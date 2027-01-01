import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { invoke } from "../lib/diagnostics";
import { TEMPLATE_ORIGINS } from "../lib/source";
import {
  ABSENT,
  afterReset,
  afterSave,
  editDirty,
  finishResetDraft,
  insertVar,
  openTemplate,
  promptDefault,
  promptIssues,
  promptVars,
  refreshTemplate,
  reloadTemplate,
  saveProblem,
  TEMPLATE_LABELS,
  templatePreview,
  visibleKinds,
  type PromptKind,
  type TemplateEdit,
  type TemplateOutcome,
  type TemplateState,
  type TemplateStates,
} from "../lib/promptTemplates";
import { PromptText } from "./PromptText";
import { InboxIcon } from "./Icons";
import "../styles/settings-prompt.css";

/** Quem quer sair da tela pergunta antes: devolve false se há alterações e a pessoa precisa decidir. */
export type LeaveGuard = (proceed: () => void) => boolean;

type Props = {
  /** As Configurações chamam antes de trocar de seção ou voltar. */
  guard: MutableRefObject<LeaveGuard | null>;
  /** ME.PRO em uso: mostra também os modelos de card e do maestro de PDD. */
  mepro: boolean;
  /** Estado inicial (testes); sem ele, a tela lê os arquivos. */
  request?: { origin: PromptKind };
  initial?: { states: TemplateStates; edit: TemplateEdit };
};

const absent: TemplateState = { text: null, version: ABSENT, error: null };
/** Dica de mouse das variáveis que não se explicam pelo nome. */
const VAR_TIPS: Record<string, string | undefined> = {
  pdd: "Vira a chave do PDD.",
  foco: "Vira a frase sobre a história colada na Nova tarefa ou escolhida em Tarefas. Some quando não há história.",
};
/** A pergunta aparece no fim da seção: traz para a tela quando surge. */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/** Delimita apenas as variáveis conhecidas antes de aplicar a expansão normal. */
function PreviewText({ origin, draft }: { origin: PromptKind; draft: string }) {
  if (!draft.trim()) return <>Sem texto.</>;
  const vars = promptVars(origin);
  // Um separador já presente no arquivo precisa continuar sendo texto literal.
  if (draft.includes("\0")) return <>{templatePreview(origin, draft)}</>;
  const tagged = draft.replace(/\{(\w+)\}/g, (token, name) => vars.includes(name) ? `\0${token}\0` : token);
  return <>{templatePreview(origin, tagged).split("\0").map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</>;
}

/**
 * Configurações › Prompts: o padrão do primeiro pedido de cada origem e do
 * coordenador de PDD, para as próximas aberturas. Salvar é explícito; o arquivo
 * fica em `<dados do app>/modelos/<origem>.md` e também pode ser editado por fora.
 */
export function PromptTemplates({ guard, mepro, initial, request }: Props) {
  const kinds = visibleKinds(mepro);
  const [states, setStates] = useState<TemplateStates | null>(initial?.states ?? null);
  const [edit, setEdit] = useState<TemplateEdit | null>(initial?.edit ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  // Saída pendente (outra origem, outra seção, Voltar) com alterações não salvas.
  const [leaving, setLeaving] = useState<{ proceed: () => void } | null>(null);
  const [savedExit, setSavedExit] = useState<typeof leaving>(null);
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef(edit);
  editRef.current = edit;
  const statesRef = useRef(states);
  statesRef.current = states;
  const reads = useRef(0);
  const requested = useRef<typeof request>(undefined);
  const restoring = useRef<PromptKind | null>(null);
  const discarded = useRef<{ origin: PromptKind; button: HTMLButtonElement } | null>(null);
  const discardKey = useRef<string | null>(null);

  // Apenas o descarte local remove o botão e mantém a mesma edição aberta.
  useLayoutEffect(() => {
    const pending = discarded.current;
    discarded.current = null;
    if (!pending || edit?.origin !== pending.origin) return;
    if (document.activeElement === pending.button || document.activeElement === document.body) textRef.current?.focus();
  }, [edit]);

  // Só prosseguir depois de aplicar o salvamento à edição. Continuar editando,
  // outro destino ou um novo rascunho invalidam a decisão anterior.
  useEffect(() => {
    if (!savedExit) return;
    setSavedExit(null);
    if (savedExit !== leaving || !edit || editDirty(edit)) return;
    setLeaving(null);
    savedExit.proceed();
  }, [savedExit, leaving, edit]);

  // Lê os arquivos ao abrir e quando a janela volta a ter foco (edição no editor externo).
  useEffect(() => {
    let alive = true;
    const load = () => {
      const read = ++reads.current;
      void invoke<TemplateStates>("templates_state").then(
        (fresh) => {
          if (!alive || read !== reads.current) return;
          setStates(fresh);
          setEdit((cur) => (cur ? refreshTemplate(cur, fresh[cur.origin] ?? absent) : openTemplate(kinds[0], fresh[kinds[0]] ?? absent)));
        },
        (e) => alive && setError(String(e)),
      );
    };
    if (!initial) load();
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sair com alterações: a pessoa escolhe salvar, descartar ou continuar editando.
  const askLeave: LeaveGuard = (proceed) => {
    const cur = editRef.current;
    if (!cur || !editDirty(cur)) {
      proceed();
      return true;
    }
    setConfirmRestore(false);
    setLeaving({ proceed });
    return false;
  };
  useEffect(() => {
    guard.current = askLeave;
    return () => {
      guard.current = null;
    };
  });

  useEffect(() => {
    if (!request || !edit || !states || requested.current === request || !kinds.includes(request.origin)) return;
    requested.current = request;
    const focus = () => requestAnimationFrame(() => textRef.current?.focus());
    if (edit.origin === request.origin) focus();
    else askLeave(() => {
      clear();
      setEdit(openTemplate(request.origin, statesRef.current?.[request.origin] ?? absent));
      focus();
    });
  }, [request, edit, states]);

  const returnToEditor = () => requestAnimationFrame(() => textRef.current?.focus());
  const resume = () => {
    setConfirmRestore(false);
    setLeaving(null);
    returnToEditor();
  };
  if (!states || !edit) return <div className="dialog-section">{error ? <p className="error">{error}</p> : <p className="muted small">Lendo os modelos…</p>}</div>;

  const { origin, draft, base, conflict } = edit;
  const label = TEMPLATE_LABELS[origin];
  const dirty = editDirty(edit);
  const problem = saveProblem(draft);
  const issues = promptIssues(origin, draft);
  const clear = () => {
    setNotice(null);
    setError(null);
    setConfirmRestore(false);
  };
  // O arquivo desta origem mudou; o rascunho segue o que estiver na tela agora
  // (a pessoa pode ter digitado enquanto a gravação terminava).
  const apply = (state: TemplateState, next: (cur: TemplateEdit) => TemplateEdit) => {
    setStates((s) => ({ ...s, [origin]: state }));
    setEdit((cur) => (cur && cur.origin === origin ? next(cur) : cur));
  };

  /** Grava o rascunho; `expected` é a versão do arquivo que a pessoa viu. */
  const save = async (expected = base.version): Promise<boolean> => {
    if (problem || busy) return false;
    clear();
    setBusy(true);
    try {
      const out = await invoke<TemplateOutcome>("template_save", { origin, text: draft, expected });
      const r = afterSave(edit, draft, out);
      apply(r.state, (cur) => afterSave(cur, draft, out).edit);
      if (r.ok) setNotice(`Modelo de ${label} salvo. Vale para as próximas aberturas.`);
      return r.ok;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (busy) return;
    const read = reads.current;
    restoring.current = origin;
    clear();
    setBusy(true);
    try {
      const out = await invoke<TemplateOutcome>("template_reset", { origin, expected: (conflict ?? base).version });
      // Uma releitura durante o reset pode já ter visto um arquivo criado depois dele.
      let fresh: TemplateState | undefined;
      if (out.status === "done" && reads.current !== read) {
        const check = ++reads.current;
        try {
          const snapshot = await invoke<TemplateStates>("templates_state");
          fresh = (reads.current === check ? snapshot : statesRef.current)?.[origin] ?? absent;
        } catch {
          fresh = statesRef.current?.[origin];
          if (editRef.current?.origin === origin) setError("Não foi possível conferir o arquivo após restaurar. Confira a versão antes de salvar.");
        }
      }
      const current = editRef.current;
      const r = afterReset(current?.origin === origin ? current : edit, out, fresh);
      apply(r.state, (cur) => afterReset(cur, out, fresh).edit);
      if (current?.origin !== origin) return;
      if (current.resetDraft === "pending") {
        if (!editDirty(r.edit)) setLeaving(null);
        return;
      }
      if (fresh && (fresh.version !== ABSENT || fresh.error)) return;
      if (r.ok) setNotice(`${label} voltou ao padrão do app.`);
      else if (!r.edit.conflict) setNotice("O arquivo mudou fora do Maestro e nada foi restaurado. A tela mostra a versão atual; restaure de novo se ainda quiser.");
    } catch (e) {
      const current = editRef.current;
      if (current?.origin !== origin) return;
      if (current.resetDraft === "pending") {
        const next = finishResetDraft(current);
        setEdit(next);
        if (!editDirty(next)) setLeaving(null);
      }
      setError(String(e));
    } finally {
      restoring.current = null;
      setBusy(false);
    }
  };

  const select = (o: PromptKind) => {
    if (o === origin) return;
    askLeave(() => {
      clear();
      // O destino pode ter sido restaurado enquanto a saída aguardava confirmação.
      setEdit(openTemplate(o, statesRef.current?.[o] ?? absent));
    });
  };

  const changeDraft = (text: string) => {
    setNotice(null);
    setEdit({ ...edit, draft: text, resetDraft: restoring.current === origin ? "pending" : edit.resetDraft });
  };

  const insert = (name: string) => {
    const el = textRef.current;
    const next = insertVar(draft, el?.selectionStart ?? draft.length, el?.selectionEnd ?? draft.length, name);
    changeDraft(next.text);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  const openExternal = () => {
    clear();
    invoke("template_edit", { origin, default: promptDefault(origin) }).catch((e) => setError(String(e)));
  };

  const option = (kind: PromptKind) => {
    const state = states[kind];
    const status = state?.error ? "Erro de leitura" : state?.text != null ? "Personalizado" : null;
    const text = [TEMPLATE_LABELS[kind], status, kind === origin && dirty && "Não salvo"].filter(Boolean).join(" · ");
    return <option value={kind} key={kind}>{text}</option>;
  };
  const common = TEMPLATE_ORIGINS.filter(kind => kinds.includes(kind)).map(option);

  return (
    <div className="dialog-section prompt-templates">
      <div className="template-heading">
        <h3 className="set-group-title">Prompt inicial</h3>
        <select aria-label="Origem do modelo" value={origin} onChange={e => select(e.target.value as PromptKind)}>
          {kinds.includes("maestro") ? <>
            <optgroup label="Tarefas comuns">{common}</optgroup>
            <optgroup label="Coordenador de PDD">{option("maestro")}</optgroup>
          </> : common}
        </select>
      </div>
      <div className="profile-fields">
        {base.error && !conflict && (
          <p className="error" role="alert">
            {base.error} Salvar aqui substitui o arquivo.
          </p>
        )}
        <div className="template-pair">
          <div className="template-write"
            onKeyDownCapture={e => {
              if (e.target === textRef.current && e.repeat && e.key === discardKey.current) e.preventDefault();
              else discardKey.current = null;
            }}
            onKeyUpCapture={() => { discardKey.current = null; }}
            onBlurCapture={() => { discardKey.current = null; }}>
            <PromptText
              id="template-text"
              label="Texto do pedido"
              value={draft}
              onChange={changeDraft}
              textRef={textRef}
              tools={<>
                {dirty && <span className="warning-text">Não salvo</span>}
                {promptVars(origin).map((v) => (
                  <button key={v} type="button" className="template-var" aria-label={`Inserir {${v}}`} data-tip={VAR_TIPS[v] ?? "Inserir no cursor"} data-tip-side="below-start" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(v)}>
                    {`{${v}}`}
                  </button>
                ))}
              </>}
            />
          </div>
          <div className="template-read">
            <div className="template-caption">
              <InboxIcon kind="review" /> Prévia
              <small>Dados fictícios</small>
            </div>
            <div className="template-sample" tabIndex={0} role="region" aria-label="Prévia com dados fictícios">
              <PreviewText origin={origin} draft={draft} />
            </div>
          </div>
        </div>
        {issues.map((issue) => (
          <p key={issue} className="small hint warning-text">
            {issue}
          </p>
        ))}
        {problem && (
          <p className="small hint warning-text" role="status">
            {problem}
          </p>
        )}

        {origin === "maestro" && (
          <p className="muted small hint">
            O maestro abre na pasta do PDD, onde o app grava o <span className="mono">PDD.md</span>.
          </p>
        )}
        {(origin === "jira" || origin === "issue") && (
          <p className="muted small hint">
            Sem a leitura da issue antes de abrir ({origin === "jira" ? "Jira desconectado ou issue não encontrada" : "issue não encontrada"}), o padrão do app usa outra redação, que pede ao Claude para buscar a issue. Um modelo salvo aqui vale nos dois casos.
          </p>
        )}
        {/* O aviso de segurança continua à vista, em uma frase. */}
        {origin === "maestro" && <p className="muted small hint">Mudar este texto não altera concessões, ferramentas, modo de permissão nem automações.</p>}

        {conflict && (
          <div className="prompt-choice" role="alert" data-blocking>
            <p>
              {conflict.error
                ? `O arquivo deste modelo mudou fora do Maestro e não pôde ser lido. O seu rascunho foi mantido. Detalhe: ${conflict.error}`
                : conflict.text == null
                  ? "O arquivo deste modelo foi apagado ou esvaziado fora do Maestro. O seu rascunho foi mantido e nada foi gravado."
                  : "O arquivo deste modelo foi alterado fora do Maestro. O seu rascunho foi mantido e nada foi gravado."}
            </p>
            <div className="prompt-choice-actions">
              <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => (clear(), setEdit(reloadTemplate(edit)), returnToEditor())}>
                Recarregar arquivo
              </button>
              <button type="button" className="btn btn-ghost btn-small" disabled={busy || !!problem} onClick={() => void save(conflict.version)}>
                Salvar o meu por cima
              </button>
            </div>
          </div>
        )}

        <div className="profiles-list template-actions">
          <button type="button" className="link-btn" disabled={busy || (base.text == null && !base.error && !conflict)} onClick={() => (clear(), setConfirmRestore(true))}>
            Restaurar padrão
          </button>
          <button type="button" className="link-btn" disabled={dirty || busy} title={dirty ? "Salve ou descarte as alterações antes" : undefined} onClick={openExternal}>
            Abrir no editor externo
          </button>
          <div className="template-save">
            {dirty ? (
              <button type="button" className="btn btn-ghost" disabled={busy}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    if (e.repeat) e.preventDefault();
                    else discardKey.current = e.key;
                  }
                }}
                onClick={e => {
                  if (document.activeElement === e.currentTarget || document.activeElement === document.body) {
                    discarded.current = { origin, button: e.currentTarget };
                  }
                  clear();
                  setEdit(openTemplate(origin, conflict ?? base));
                }}>
                Descartar alterações
              </button>
            ) : <span className="muted small">Vale ao salvar para as próximas tarefas</span>}
            <button type="button" className="btn btn-accent" disabled={!dirty || !!problem || busy || !!conflict} onClick={() => void save()}>
              Salvar
            </button>
          </div>
        </div>
        {notice && (
          <p className="small hint" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>

      {confirmRestore && (
        <div className="note" role="alertdialog" aria-label="Restaurar padrão" ref={reveal}>
          Restaurar o padrão do app para {label}? O arquivo personalizado é apagado{dirty ? " e as alterações não salvas são descartadas" : ""}. As outras origens não mudam.
          <div className="profiles-list">
            <button type="button" className="btn btn-ghost" autoFocus data-resume onClick={resume}>
              Cancelar
            </button>
            <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void restore()}>
              Restaurar
            </button>
          </div>
        </div>
      )}

      {leaving && (
        <div className="note" role="alertdialog" aria-label="Alterações não salvas" ref={reveal}>
          O modelo de {label} tem alterações não salvas.
          <div className="profiles-list">
            <button
              type="button"
              className="btn btn-accent"
              disabled={!!problem || busy || !!conflict}
              onClick={async () => {
                if (await save()) setSavedExit(leaving);
              }}
            >
              Salvar e sair
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                const { proceed } = leaving;
                setLeaving(null);
                setEdit(openTemplate(origin, conflict ?? base));
                proceed();
              }}
            >
              Descartar
            </button>
            <button type="button" className="btn btn-ghost" autoFocus data-resume onClick={resume}>
              Continuar editando
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
