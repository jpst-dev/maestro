import { useLayoutEffect, useRef, useState } from "react";
import { InboxActions } from "./InboxActions";
import { describeTool, toolDetail } from "../lib/chat";
import {
  allowDecision,
  allowSessionDecision,
  answerDecision,
  answersFor,
  approvalTitle,
  denyDecision,
  requestLabel,
  isArmed,
  isRecommended,
  ruleText,
  questionsOf,
  type Decision,
  type OpenRequest,
  type Question,
  type QuestionPick,
} from "../lib/permissions";
import { AttentionIcon, BranchIcon, DiffIcon, DropdownIcon, GrantIcon, InboxIcon, TerminalIcon } from "./Icons";

type Props = {
  req: OpenRequest;
  /** Quantos outros pedidos esperam depois deste. */
  more: number;
  root: string;
  /** O Chat foi revelado. A fila controla a própria ativação. */
  active: boolean;
  /** Em Precisa de você: os botões respondem pelo número (`data-act`) e o cartão não disputa o foco. */
  inbox?: boolean;
  branch?: string | null;
  task?: { branch?: string | null; onChanges: () => void };
  onAnswer: (d: Decision) => void;
  onShowTerminal: () => void;
};

/**
 * Cartão de um pedido segurado do Claude Code, no lugar do campo de mensagem.
 * O terminal mostra o mesmo pedido: quem responder primeiro vale.
 */
export function PermissionCard(props: Props) {
  const questions = questionsOf(props.req);
  return questions ? <QuestionCard key={props.req.id} {...props} questions={questions} /> : <ApprovalCard key={props.req.id} {...props} />;
}

/** O prazo começa de novo quando o mesmo pedido volta à tela. */
function useCardArmed(active: boolean) {
  const shownAt = useRef(Date.now());
  useLayoutEffect(() => { shownAt.current = Date.now(); }, [active]);
  return () => isArmed(shownAt.current, Date.now());
}

// Enter repetido em um botão também gera clique nativo. Interceptar antes dos filhos.
function blockRepeatedDecision(e: React.KeyboardEvent) {
  if (!e.repeat || (e.key !== "Enter" && e.key !== "Escape" && !(onCard(e) && /^[1-9]$/.test(e.key)))) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Atalho do cartão: só vale com o foco no próprio cartão, não num botão ou no campo de texto. */
const onCard = (e: React.KeyboardEvent) => e.target === e.currentTarget;

function CardHead({ title, more, icon }: { title: string; more: number; icon?: "permission" | "question" | false }) {
  return (
    <div className="chat-card-title">
      {icon ? <span className="inbox-tile"><InboxIcon kind={icon} /></span> : <AttentionIcon />} <span className="chat-perm-title">{title}</span>
      {more > 0 && <span className="chat-perm-more">+{more} aguardando</span>}
    </div>
  );
}

function CardFoot({ inbox, onShowTerminal, children }: { inbox?: boolean; onShowTerminal: () => void; children: React.ReactNode }) {
  return (
    <InboxActions><div className="chat-card-actions">
      {children}
      <span className="spacer" />
      <button type="button" className="chat-link" onClick={onShowTerminal}>
        {inbox ? "Ver no terminal" : "Responder no terminal"}
      </button>
    </div></InboxActions>
  );
}

/** Campo de bilhete: Enter manda, Shift+Enter quebra linha, Esc limpa. */
export function NoteField({ value, onChange, onSubmit, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; onSubmit: () => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <textarea
      className="chat-perm-note"
      rows={1}
      autoFocus={autoFocus}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (value.trim()) onSubmit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }
      }}
    />
  );
}

const SHOWN_LINES = 3;

// O pedido continua o mesmo ao ir ao código. A nota expira junto com ele.
const refusalDrafts = new WeakMap<OpenRequest, string>();

// Só descreve a forma literal conhecida. Nunca avalia nem altera o comando.
const simpleCommit = /^git commit -(?:am|a -m) "[\p{L}\p{N} .,():_/#-]+"$/u;

function ApprovalCard({ req, more, root, active, inbox, branch, task, onAnswer: answerNow, onShowTerminal }: Props) {
  const armed = useCardArmed(active);
  const onAnswer = (d: Decision) => armed() && answerNow(d);
  const [note, setNote] = useState(() => task ? refusalDrafts.get(req) ?? "" : "");
  const editNote = (value: string) => {
    if (task) {
      if (value) refusalDrafts.set(req, value);
      else refusalDrafts.delete(req);
    }
    setNote(value);
  };
  const [full, setFull] = useState(false);
  const [refusing, setRefusing] = useState<boolean | "restored">(note ? "restored" : false);
  const tool = { id: "", name: req.toolName, input: req.toolInput };
  const v = describeTool(tool, root);
  const [options, setOptions] = useState(false);
  const refuseButton = useRef<HTMLButtonElement>(null);
  const commit = (task || inbox) && req.toolName === "Bash" && typeof req.toolInput.command === "string" && simpleCommit.test(req.toolInput.command);
  const what = requestLabel(req);
  const title = task && commit ? "Permitir este commit?" : task && req.toolName === "Bash" ? "Permitir este comando?" : inbox && req.toolName === "Bash" ? "Permitir que o Claude rode este comando?" : inbox && what.startsWith("Quer") ? `Claude ${what.charAt(0).toLowerCase()}${what.slice(1)}` : approvalTitle(req, root);
  const why = (task || inbox) && typeof req.toolInput.description === "string" ? req.toolInput.description : null;
  const detail = toolDetail(tool);
  const lines = detail.split("\n");
  const long = lines.length > SHOWN_LINES && !inbox && !(task && req.toolName === "Bash");
  const rules = req.suggestions?.length ? req.suggestions : null;
  const fileTarget = v.icon !== "run" && v.mono && v.target;

  const allow = () => onAnswer(allowDecision());
  const deny = () => onAnswer(denyDecision(note));
  const always = rules && (
    <button type="button" className="btn btn-small btn-primary" data-act onClick={() => onAnswer(allowSessionDecision(rules))} data-tip={`Não perguntar de novo nesta sessão: ${ruleText(rules)}`}>
      Permitir sempre nesta tarefa
    </button>
  );

  return (
    <div
      onKeyDownCapture={blockRepeatedDecision}
      className="chat-card chat-perm"
      data-task-approval={!!task || undefined}
      role="group"
      aria-label={title}
      tabIndex={inbox ? -1 : 0}
      onKeyDown={(e) => {
        if (task && refusing && e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          setRefusing(false);
          requestAnimationFrame(() => refuseButton.current?.focus());
          return;
        }
        if (inbox || !onCard(e) || (task && refusing)) return;
        if (e.key === "Enter") {
          e.preventDefault();
          allow();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onAnswer(denyDecision(""));
        }
      }}
    >
      {task ? (
        <div className="chat-card-title">
          <GrantIcon /><span className="chat-perm-title">{title}</span>
          {more > 0 && <span className="chat-perm-more">+{more} aguardando</span>}
          {task.branch && <span className="task-branch mono" title={task.branch}><BranchIcon /><span>{task.branch}</span></span>}
        </div>
      ) : <CardHead title={title} more={more} icon={inbox && "permission"} />}
      {inbox && (why || branch) && <p className="chat-perm-why">{why}{why && branch && " · "}{branch && <code>{branch}</code>}</p>}
      {fileTarget && <div className="chat-card-target mono">{v.target}</div>}
      {detail && (
        <div className="chat-perm-detail">
          <pre className="chat-pre">{full || !long ? detail : lines.slice(0, SHOWN_LINES).join("\n")}</pre>
          {long && (
            <button type="button" className="chat-link" onClick={() => setFull((f) => !f)}>
              {full ? "Mostrar menos" : `Ver tudo (${lines.length} linhas)`}
            </button>
          )}
        </div>
      )}
      {!inbox && why && <p className="chat-perm-why">{why}</p>}
      {commit && <p className="task-command-hint">Inclui alterações já preparadas e de arquivos rastreados. Sem push explícito.</p>}
      {inbox && rules && <p className="task-command-hint">Nesta sessão: {ruleText(rules)}</p>}
      {task || inbox ? refusing && <NoteField autoFocus={refusing === true} value={note} onChange={editNote} onSubmit={deny} placeholder="Diga o que fazer em vez disso (opcional)" />
        : <NoteField value={note} onChange={setNote} onSubmit={deny} placeholder="Ao recusar, diga ao Claude o que fazer (opcional)" />}
      {task ? <>
        <div className="chat-card-actions">
          {refusing ? <>
            <button type="button" className="btn btn-small btn-accent" onClick={deny}>{note.trim() ? "Recusar e enviar" : "Confirmar recusa"}</button>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => {
              setRefusing(false);
              requestAnimationFrame(() => refuseButton.current?.focus());
            }}>Voltar</button>
          </> : <>
            <button type="button" className="btn btn-small btn-accent" onClick={allow} data-tip="Enter com foco no pedido">Permitir uma vez</button>
            <button ref={refuseButton} type="button" className="btn btn-small btn-primary" onClick={() => { setOptions(false); setRefusing(true); }} data-tip="Esc com foco no pedido recusa sem mensagem">Recusar…</button>
            {rules && <button type="button" className="btn btn-small btn-ghost" aria-expanded={options} onClick={() => setOptions(!options)}>Mais opções <DropdownIcon /></button>}
          </>}
          <span className="spacer" />
          <button type="button" className="btn btn-small btn-ghost" onClick={onShowTerminal}><TerminalIcon /> Terminal</button>
          <button type="button" className="btn btn-small btn-ghost" onClick={task.onChanges}><DiffIcon /> Ver alterações</button>
        </div>
        {rules && options && <div className="chat-card-actions">
          {always}
          {rules && <span className="task-command-hint">{ruleText(rules)}</span>}
        </div>}
      </> : <CardFoot inbox={inbox} onShowTerminal={onShowTerminal}>
        {inbox ? refusing ? (
          <>
            <button type="button" className="btn btn-small btn-accent" onClick={deny}>{note.trim() ? "Recusar e enviar" : "Recusar"}</button>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => { setRefusing(false); setNote(""); }}>Voltar</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" data-act onClick={allow}>Permitir uma vez</button>
            {always}
            <button type="button" className="btn btn-small btn-primary" data-act onClick={() => setRefusing(true)}>Recusar…</button>
          </>
        ) : note.trim() ? (
          <button type="button" className="btn btn-small btn-accent" onClick={deny}>
            Recusar e enviar <kbd>Enter</kbd>
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" onClick={allow}>
              Permitir <kbd>Enter</kbd>
            </button>
            {always}
            <button type="button" className="btn btn-small btn-primary" onClick={() => onAnswer(denyDecision(""))} data-tip="O Claude para e espera você">
              Recusar <kbd>Esc</kbd>
            </button>
          </>
        )}
      </CardFoot>}
    </div>
  );
}

function QuestionCard({ req, more, active, inbox, onAnswer: answerNow, onShowTerminal, questions }: Props & { questions: Question[] }) {
  const armed = useCardArmed(active);
  const onAnswer = (d: Decision) => armed() && answerNow(d);
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState<QuestionPick[]>(() => questions.map(() => ({ labels: [], other: "" })));
  const q = questions[index];
  const pick = picks[index];
  const last = index === questions.length - 1;
  const answered = pick.labels.length > 0 || pick.other.trim() !== "";

  const simple = inbox && questions.length === 1 && !q.multiSelect;

  const update = (p: QuestionPick) => setPicks((all) => all.map((x, i) => (i === index ? p : x)));
  const choose = (label: string) => {
    update(
      q.multiSelect
        ? { ...pick, labels: pick.labels.includes(label) ? pick.labels.filter((l) => l !== label) : [...pick.labels, label] }
        : { labels: [label], other: "" },
    );
  };
  const next = () => {
    if (!answered || !armed()) return;
    if (last) onAnswer(answerDecision(req.toolInput, answersFor(questions, picks)));
    else setIndex(index + 1);
  };
  const cancel = () => onAnswer(denyDecision(""));

  return (
    <div
      onKeyDownCapture={blockRepeatedDecision}
      className="chat-card chat-perm"
      role="group"
      aria-label={q.question}
      tabIndex={inbox ? -1 : 0}
      onKeyDown={(e) => {
        if (inbox || !onCard(e)) return;
        const n = Number(e.key);
        if (n >= 1 && n <= Math.min(9, q.options.length)) {
          e.preventDefault();
          choose(q.options[n - 1].label);
        } else if (e.key === "Enter") {
          e.preventDefault();
          next();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <CardHead title="O Claude tem uma pergunta" more={more} icon={inbox && "question"} />
      <div className="chat-perm-qhead">
        {q.header && <span className="tag">{q.header}</span>}
        {questions.length > 1 && (
          <span className="muted small">
            {index + 1} de {questions.length}
          </span>
        )}
      </div>
      <div className="chat-card-question">{q.question}</div>
      <div className="chat-perm-options" role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question}>
        {q.options.map((o, i) => {
          const on = pick.labels.includes(o.label);
          return (
            <button
              key={o.label}
              type="button"
              className="chat-perm-option"
              data-act={inbox || undefined}
              role={q.multiSelect ? "checkbox" : "radio"}
              aria-checked={on}
              onKeyDown={inbox && !q.multiSelect ? e => {
                if (e.key === "Enter" && on && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  next();
                }
              } : undefined}
              onClick={() => choose(o.label)}
            >
              <span className="chat-perm-num">{q.multiSelect ? (on ? "✓" : i + 1) : i + 1}</span>
              <span className="chat-perm-text">
                <span className="chat-perm-label">
                  {o.label}
                  {isRecommended(o.label) && <span className="tag chat-perm-rec">Recomendada</span>}
                </span>
                {o.description && <span className="chat-perm-desc">{o.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <input
        className="chat-perm-note"
        value={pick.other}
        placeholder="Outra: escreva sua resposta…"
        aria-label="Outra resposta"
        onChange={(e) => update(q.multiSelect ? { ...pick, other: e.target.value } : { labels: [], other: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            next();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            update({ ...pick, other: "" });
          }
        }}
      />
      <CardFoot inbox={inbox} key={inbox ? index : undefined} onShowTerminal={onShowTerminal}>
        <button type="button" className="btn btn-small btn-accent" data-enter={inbox || undefined} onClick={next} disabled={!answered}>
          {simple ? "Responder" : last ? "Enviar" : "Próxima"} <kbd>Enter</kbd>
        </button>
        {index > 0 && (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setIndex(index - 1)}>
            Voltar
          </button>
        )}
        <button type="button" className="btn btn-small btn-primary" onClick={cancel} data-tip="O Claude para e espera você">
          Cancelar {!inbox && <kbd>Esc</kbd>}
        </button>
      </CardFoot>
    </div>
  );
}
