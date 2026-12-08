import { useEffect, useRef, useState } from "react";
import { describeTool, toolDetail } from "../lib/chat";
import {
  allowDecision,
  allowSessionDecision,
  answerDecision,
  answersFor,
  approvalTitle,
  denyDecision,
  isArmed,
  isRecommended,
  mayTakeFocus,
  ruleText,
  type Decision,
  type OpenRequest,
  type Question,
  type QuestionPick,
} from "../lib/permissions";
import { AttentionIcon } from "./Icons";

type Props = {
  req: OpenRequest;
  /** Quantos outros pedidos esperam depois deste. */
  more: number;
  root: string;
  /** A aba está na tela, no modo chat: o cartão pega o foco. */
  active: boolean;
  /** Última tecla no campo de mensagem (ms): digitando há pouco, o cartão não rouba o foco. */
  lastKeyAt: number;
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

/** Perguntas de um `AskUserQuestion` (null se a entrada não tem o formato esperado: vira aprovação comum). */
export function questionsOf(req: OpenRequest): Question[] | null {
  if (req.toolName !== "AskUserQuestion" || !Array.isArray(req.toolInput.questions)) return null;
  const qs = (req.toolInput.questions as Question[]).filter((q) => q && typeof q.question === "string" && Array.isArray(q.options));
  return qs.length ? qs : null;
}

/**
 * Foco no cartão quando ele aparece (ou a aba volta para a tela), a não ser
 * que a pessoa esteja digitando: um Enter destinado a outra coisa aprovaria o
 * pedido. Devolve também `armed`, falso no primeiro instante do cartão.
 */
function useCardFocus(active: boolean, lastKeyAt: number) {
  const ref = useRef<HTMLDivElement>(null);
  const mountedAt = useRef(Date.now());
  useEffect(() => {
    const el = document.activeElement as HTMLElement | null;
    const editableElsewhere = !!el && !ref.current?.contains(el) && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (mayTakeFocus({ active, lastKeyAt, now: Date.now(), editableElsewhere })) ref.current?.focus();
    // lastKeyAt só importa no momento em que o cartão aparece.
  }, [active]);
  const armed = () => isArmed(mountedAt.current, Date.now());
  return { ref, armed };
}

/** Atalho do cartão: só vale com o foco no próprio cartão, não num botão ou no campo de texto. */
const onCard = (e: React.KeyboardEvent) => e.target === e.currentTarget;

function CardHead({ title, more }: { title: string; more: number }) {
  return (
    <div className="chat-card-title">
      <AttentionIcon /> <span className="chat-perm-title">{title}</span>
      {more > 0 && <span className="chat-perm-more">+{more} aguardando</span>}
    </div>
  );
}

function CardFoot({ onShowTerminal, children }: { onShowTerminal: () => void; children: React.ReactNode }) {
  return (
    <div className="chat-card-actions">
      {children}
      <span className="spacer" />
      <button type="button" className="chat-link" onClick={onShowTerminal}>
        Responder no terminal
      </button>
    </div>
  );
}

/** Campo de bilhete: Enter manda, Shift+Enter quebra linha, Esc limpa. */
export function NoteField({ value, onChange, onSubmit, placeholder }: { value: string; onChange: (v: string) => void; onSubmit: () => void; placeholder: string }) {
  return (
    <textarea
      className="chat-perm-note"
      rows={1}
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

function ApprovalCard({ req, more, root, active, lastKeyAt, onAnswer: answerNow, onShowTerminal }: Props) {
  const { ref, armed } = useCardFocus(active, lastKeyAt);
  const onAnswer = (d: Decision) => armed() && answerNow(d);
  const [note, setNote] = useState("");
  const [full, setFull] = useState(false);
  const tool = { id: "", name: req.toolName, input: req.toolInput };
  const v = describeTool(tool, root);
  const title = approvalTitle(req, root);
  const detail = toolDetail(tool);
  const lines = detail.split("\n");
  const long = lines.length > SHOWN_LINES;
  const rules = req.suggestions?.length ? req.suggestions : null;
  const fileTarget = v.icon !== "run" && v.mono && v.target;

  const allow = () => onAnswer(allowDecision());
  const deny = () => onAnswer(denyDecision(note));

  return (
    <div
      ref={ref}
      className="chat-card chat-perm"
      role="group"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (!onCard(e)) return;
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
      <CardHead title={title} more={more} />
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
      <NoteField value={note} onChange={setNote} onSubmit={deny} placeholder="Ou diga ao Claude o que fazer em vez disso…" />
      <CardFoot onShowTerminal={onShowTerminal}>
        {note.trim() ? (
          <button type="button" className="btn btn-small btn-accent" onClick={deny}>
            Recusar e enviar <kbd>Enter</kbd>
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" onClick={allow}>
              Permitir <kbd>Enter</kbd>
            </button>
            {rules && (
              <button type="button" className="btn btn-small btn-primary" onClick={() => onAnswer(allowSessionDecision(rules))} data-tip={`Não perguntar de novo nesta sessão: ${ruleText(rules)}`}>
                Permitir nesta sessão
              </button>
            )}
            <button type="button" className="btn btn-small btn-primary" onClick={() => onAnswer(denyDecision(""))} data-tip="O Claude para e espera você">
              Recusar <kbd>Esc</kbd>
            </button>
          </>
        )}
      </CardFoot>
    </div>
  );
}

function QuestionCard({ req, more, active, lastKeyAt, onAnswer: answerNow, onShowTerminal, questions }: Props & { questions: Question[] }) {
  const { ref, armed } = useCardFocus(active, lastKeyAt);
  const onAnswer = (d: Decision) => armed() && answerNow(d);
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState<QuestionPick[]>(() => questions.map(() => ({ labels: [], other: "" })));
  const q = questions[index];
  const pick = picks[index];
  const last = index === questions.length - 1;
  const answered = pick.labels.length > 0 || pick.other.trim() !== "";

  const update = (p: QuestionPick) => setPicks((all) => all.map((x, i) => (i === index ? p : x)));
  const choose = (label: string) =>
    update(
      q.multiSelect
        ? { ...pick, labels: pick.labels.includes(label) ? pick.labels.filter((l) => l !== label) : [...pick.labels, label] }
        : { labels: [label], other: "" },
    );
  const next = () => {
    if (!answered || !armed()) return;
    if (last) onAnswer(answerDecision(req.toolInput, answersFor(questions, picks)));
    else setIndex(index + 1);
  };
  const cancel = () => onAnswer(denyDecision(""));

  return (
    <div
      ref={ref}
      className="chat-card chat-perm"
      role="group"
      aria-label={q.question}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (!onCard(e)) return;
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
      <CardHead title="O Claude tem uma pergunta" more={more} />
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
              role={q.multiSelect ? "checkbox" : "radio"}
              aria-checked={on}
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
      <CardFoot onShowTerminal={onShowTerminal}>
        <button type="button" className="btn btn-small btn-accent" onClick={next} disabled={!answered}>
          {last ? "Enviar" : "Próxima"} <kbd>Enter</kbd>
        </button>
        {index > 0 && (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setIndex(index - 1)}>
            Voltar
          </button>
        )}
        <button type="button" className="btn btn-small btn-primary" onClick={cancel} data-tip="O Claude para e espera você">
          Cancelar <kbd>Esc</kbd>
        </button>
      </CardFoot>
    </div>
  );
}
