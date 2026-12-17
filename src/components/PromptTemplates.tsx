import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { invoke } from "../lib/diagnostics";
import { TEMPLATE_ORIGINS } from "../lib/source";
import {
  ABSENT,
  editDirty,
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
  type PromptKind,
  type TemplateEdit,
  type TemplateOutcome,
  type TemplateState,
  type TemplateStates,
} from "../lib/promptTemplates";
import { PromptText } from "./PromptText";

/** Quem quer sair da tela pergunta antes: devolve false se há alterações e a pessoa precisa decidir. */
export type LeaveGuard = (proceed: () => void) => boolean;

type Props = {
  /** As Configurações chamam antes de trocar de seção ou voltar. */
  guard: MutableRefObject<LeaveGuard | null>;
  /** Estado inicial (testes); sem ele, a tela lê os arquivos. */
  initial?: { states: TemplateStates; edit: TemplateEdit };
};

const absent: TemplateState = { text: null, version: ABSENT, error: null };
/** A pergunta aparece no fim da seção: traz para a tela quando surge. */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/**
 * Configurações › Prompts: o padrão do primeiro pedido de cada origem e do
 * coordenador de PDD, para as próximas aberturas. Salvar é explícito; o arquivo
 * fica em `<dados do app>/modelos/<origem>.md` e também pode ser editado por fora.
 */
export function PromptTemplates({ guard, initial }: Props) {
  const [states, setStates] = useState<TemplateStates | null>(initial?.states ?? null);
  const [edit, setEdit] = useState<TemplateEdit | null>(initial?.edit ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  // Saída pendente (outra origem, outra seção, Voltar) com alterações não salvas.
  const [leaving, setLeaving] = useState<{ proceed: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef(edit);
  editRef.current = edit;

  // Lê os arquivos ao abrir e quando a janela volta a ter foco (edição no editor externo).
  useEffect(() => {
    let alive = true;
    const load = () =>
      void invoke<TemplateStates>("templates_state").then(
        (fresh) => {
          if (!alive) return;
          setStates(fresh);
          setEdit((cur) => (cur ? refreshTemplate(cur, fresh[cur.origin] ?? absent) : openTemplate(TEMPLATE_ORIGINS[0], fresh[TEMPLATE_ORIGINS[0]] ?? absent)));
        },
        (e) => alive && setError(String(e)),
      );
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
    setLeaving({ proceed });
    return false;
  };
  useEffect(() => {
    guard.current = askLeave;
    return () => {
      guard.current = null;
    };
  });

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
  // O arquivo desta origem passou a ser `fresh`; o rascunho segue o que estiver na tela agora
  // (a pessoa pode ter digitado enquanto a gravação terminava).
  const adopt = (fresh: TemplateState, next: (cur: TemplateEdit) => TemplateEdit) => {
    setStates((s) => ({ ...s, [origin]: fresh }));
    setEdit((cur) => (cur && cur.origin === origin ? next(cur) : cur));
  };

  /** Grava o rascunho; `expected` é a versão do arquivo que a pessoa viu. */
  const save = async (expected = base.version): Promise<boolean> => {
    if (problem || busy) return false;
    clear();
    setBusy(true);
    try {
      const out = await invoke<TemplateOutcome>("template_save", { origin, text: draft, expected });
      if (out.status === "done") {
        const fresh = { text: draft, version: out.version, error: null };
        adopt(fresh, (cur) => ({ ...cur, base: fresh, conflict: null }));
        setNotice(`Modelo de ${label} salvo. Vale para as próximas tarefas.`);
        return true;
      }
      // O arquivo mudou desde a leitura: nada foi gravado e o rascunho continua na tela.
      const fresh = { text: out.text, version: out.version, error: null };
      adopt(fresh, (cur) => refreshTemplate(cur, fresh));
      return false;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    clear();
    setBusy(true);
    try {
      const out = await invoke<TemplateOutcome>("template_reset", { origin, expected: (conflict ?? base).version });
      if (out.status === "done") {
        adopt(absent, () => openTemplate(origin, absent));
        setNotice(`${label} voltou ao padrão do app.`);
      } else {
        const fresh = { text: out.text, version: out.version, error: null };
        adopt(fresh, (cur) => refreshTemplate(cur, fresh));
        if (!refreshTemplate(edit, fresh).conflict) setNotice("O arquivo mudou fora do Maestro e nada foi restaurado. A tela mostra a versão atual; restaure de novo se ainda quiser.");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const select = (o: PromptKind) => {
    if (o === origin) return;
    askLeave(() => {
      clear();
      setEdit(openTemplate(o, states[o] ?? absent));
    });
  };

  const insert = (name: string) => {
    const el = textRef.current;
    const next = insertVar(draft, el?.selectionStart ?? draft.length, el?.selectionEnd ?? draft.length, name);
    setEdit({ ...edit, draft: next.text });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  const openExternal = () => {
    clear();
    invoke("template_edit", { origin, default: promptDefault(origin) }).catch((e) => setError(String(e)));
  };

  const pick = (o: PromptKind) => (
    <button type="button" className="btn btn-ghost" aria-pressed={o === origin} key={o} onClick={() => select(o)}>
      {TEMPLATE_LABELS[o]}
      <span className="tag">{states[o]?.error ? "Erro de leitura" : states[o]?.text != null ? "Personalizado" : "Padrão"}</span>
    </button>
  );

  return (
    <div className="dialog-section profiles-editor prompt-templates">
      <p className="muted small">
        O texto que abre as próximas tarefas de cada origem e o maestro de cada PDD. Na Nova tarefa você ainda ajusta o pedido só daquela abertura. Instruções, modelo e esforço por atividade continuam em Perfis de agentes.
      </p>
      <p className="muted small prompt-group-label">Tarefas comuns</p>
      <div className="profiles-list" role="group" aria-label="Origem do modelo">
        {TEMPLATE_ORIGINS.map(pick)}
      </div>
      <p className="muted small prompt-group-label">Coordenador de PDD</p>
      <div className="profiles-list" role="group" aria-label="Modelo do coordenador de PDD">
        {pick("maestro")}
      </div>

      <div className="profile-fields">
        {base.error && !conflict && (
          <p className="error" role="alert">
            {base.error} Salvar aqui substitui o arquivo.
          </p>
        )}
        <PromptText
          id="template-text"
          label={`Modelo de ${label}`}
          value={draft}
          onChange={(text) => {
            setNotice(null);
            setEdit({ ...edit, draft: text });
          }}
          textRef={textRef}
          tools={dirty && <span className="warning-text">Não salvo</span>}
        />
        <div className="profiles-list prompt-vars">
          <span className="muted small">Inserir no cursor:</span>
          {promptVars(origin).map((v) => (
            <button key={v} type="button" className="btn btn-ghost btn-small mono" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(v)}>
              {`{${v}}`}
            </button>
          ))}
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

        <p className="muted small prompt-preview-label">Prévia com dados fictícios</p>
        <div className="profile-prompt" tabIndex={0} role="region" aria-label="Prévia com dados fictícios">
          {templatePreview(origin, draft) || "Sem texto."}
        </div>
        {origin === "maestro" && (
          <>
            <p className="muted small hint">
              <span className="mono">{"{pdd}"}</span> vira a chave do PDD e <span className="mono">{"{foco}"}</span> a frase sobre a história colada na Nova tarefa ou escolhida no Quadro (some quando não há história). O maestro abre na pasta do PDD, onde o app grava o <span className="mono">PDD.md</span>.
            </p>
            <p className="muted small hint">
              Este texto orienta como o maestro coordena e quando ele pede a sua aprovação. Mudá-lo não altera concessões, ferramentas, modo de permissão nem automações: isso continua nas configurações do app. Vale para os próximos maestros abertos; os que já estão abertos não mudam.
            </p>
          </>
        )}
        {(origin === "jira" || origin === "issue") && (
          <p className="muted small hint">
            Sem a leitura da issue antes de abrir ({origin === "jira" ? "Jira desconectado ou issue não encontrada" : "issue não encontrada"}), o padrão do app usa outra redação, que pede ao Claude para buscar a issue. Um modelo salvo aqui vale nos dois casos.
          </p>
        )}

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
              <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => (clear(), setEdit(reloadTemplate(edit)))}>
                Recarregar arquivo
              </button>
              <button type="button" className="btn btn-ghost btn-small" disabled={busy || !!problem} onClick={() => void save(conflict.version)}>
                Salvar o meu por cima
              </button>
            </div>
          </div>
        )}

        <div className="profiles-list">
          <button type="button" className="btn btn-accent" disabled={!dirty || !!problem || busy || !!conflict} onClick={() => void save()}>
            Salvar
          </button>
          {dirty && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => (clear(), setEdit(openTemplate(origin, conflict ?? base)))}>
              Descartar alterações
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy || (base.text == null && !base.error && !conflict)} onClick={() => (clear(), setConfirmRestore(true))}>
            Restaurar padrão
          </button>
          <button type="button" className="link-btn" disabled={dirty || busy} title={dirty ? "Salve ou descarte as alterações antes" : undefined} onClick={openExternal}>
            Abrir no editor externo
          </button>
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
            <button type="button" className="btn btn-ghost" autoFocus onClick={() => setConfirmRestore(false)}>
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
                const { proceed } = leaving;
                if (await save()) {
                  setLeaving(null);
                  proceed();
                }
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
            <button type="button" className="btn btn-ghost" autoFocus onClick={() => setLeaving(null)}>
              Continuar editando
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
