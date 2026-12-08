import { useEffect, useRef, useState } from "react";
import { describeTool, toolDetail } from "../lib/chat";
import { allowDecision, allowSessionDecision, approvalTitle, denyDecision, ruleText, type Decision, type OpenRequest } from "../lib/permissions";
import { AttentionIcon } from "./Icons";

type Props = {
  req: OpenRequest;
  /** Quantos outros pedidos esperam depois deste. */
  more: number;
  root: string;
  /** A aba está na tela, no modo chat: o cartão pega o foco. */
  active: boolean;
  onAnswer: (d: Decision) => void;
  onShowTerminal: () => void;
};

/**
 * Cartão de um pedido segurado do Claude Code, no lugar do campo de mensagem.
 * O terminal mostra o mesmo pedido: quem responder primeiro vale.
 */
export function PermissionCard(props: Props) {
  return <ApprovalCard key={props.req.id} {...props} />;
}

/** Foco no cartão quando ele aparece (ou a aba volta para a tela). */
function useCardFocus(active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.focus();
  }, [active]);
  return ref;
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
function NoteField({ value, onChange, onSubmit, placeholder }: { value: string; onChange: (v: string) => void; onSubmit: () => void; placeholder: string }) {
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

function ApprovalCard({ req, more, root, active, onAnswer, onShowTerminal }: Props) {
  const ref = useCardFocus(active);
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
