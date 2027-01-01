import type { KeyboardEvent } from "react";
import type { SummaryPart } from "../lib/summaryStage";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BUILD_NAME, buildHint, crKind, crRef, type Build, type ChangeRequest, type Ci, type ReviewThread } from "../lib/board";
import { Brand } from "./Brand";
import { StageReadyIcon, DropdownIcon, FailIcon, LinkIcon, PassIcon, RunningIcon } from "./Icons";
import { ThreadList } from "./ThreadList";

const CI_TEXT = { none: "Sem CI", running: "CI rodando", passed: "CI passou", failed: "CI falhou" };
const CI_ICON = { none: RunningIcon, running: RunningIcon, passed: PassIcon, failed: FailIcon };

function CiLine({ ci, text }: { ci: Ci; text: string }) {
  const Icon = CI_ICON[ci];
  return <div className="summary-ci" data-ci={ci}><Icon /><span>{text}</span></div>;
}

function BuildLine({ build: b, cr }: { build: Build; cr: ChangeRequest | null }) {
  const hint = buildHint(b, cr);
  const provider = BUILD_NAME[b.provider] + " #" + b.number;
  const title = hint ? b.name + " · " + hint : b.statusText || b.name;
  const count = !hint && b.ci === "failed" && /^Tests failed: ([1-9]\d*)(?: \([^)]+\))?$/.exec(title)?.[1];
  const text = count ? count === "1" ? "1 teste falhou" : count + " testes falharam" : title;
  const body = <><CiLine ci={hint ? "none" : b.ci} text={text} /><small>{provider}</small></>;
  return b.webUrl?.trim()
    ? <button type="button" className="summary-link summary-build" title={count ? b.name + " · " + title : b.name} onClick={() => openUrl(b.webUrl)}>{body}<LinkIcon /></button>
    : <div className="summary-build" title={count ? b.name + " · " + title : b.name}>{body}</div>;
}

// A shortcut can transfer focus here before Enter is released.
function preventRepeat(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}

type Props = {
  part?: SummaryPart;
  cr: ChangeRequest | null;
  own: boolean;
  builds: Build[];
  error?: string | null;
  loading?: boolean;
  status?: { label: string; tone: string };
  conflictShown?: boolean;
  onCode: (path: string, line: number) => void;
  onCite?: (cr: ChangeRequest, thread: ReviewThread) => void;
  expanded?: boolean;
  onExpand?: () => void;
  commentsOpen: boolean;
  onToggle: () => void;
};

export function SummaryReview({ part, cr, own, builds, error, loading, status, conflictShown, onCode, onCite, expanded = true, onExpand, commentsOpen, onToggle }: Props) {
  const open = cr?.state === "open";
  const threads = open ? cr.threads : null;
  const failed = (b: Build) => b.ci === "failed" && !buildHint(b, cr);
  const sorted = [...builds].sort((a, b) => Number(failed(b)) - Number(failed(a)));
  const ci = open && !cr.ciUnconfirmed ? cr.ci : "none";
  const review = cr?.review === "approved" ? "Aprovado" + (cr.approvedBy.length ? " por " + cr.approvedBy.join(", ") : "")
    : cr?.review === "changes" ? "Mudanças pedidas" : "Aguardando revisão";
  const request = cr && crKind(cr.provider) + " " + crRef(cr);
  const merged = cr?.state === "merged";
  const hasDetails = part === "ci" || part === "comments" || open || !own || status || builds.length > 0 || loading || error;
  const destination = cr && <span data-merged={merged || undefined}>{merged ? <><StageReadyIcon />Integrado em {cr.targetBranch}</>
    : open ? "→ " + cr.targetBranch : "Fechado"}</span>;
  const link = cr && <button type="button" className="summary-link summary-request" onClick={() => openUrl(cr.webUrl)} title={cr.title}
    aria-label={request + " · " + cr.title}>
    <Brand of={cr.provider} />{request}<LinkIcon />
  </button>;
  return <section className="summary-fold stage-review" data-fold="pr" data-open={expanded}>
    {hasDetails ? <>
      {link && <div className="stage-request">{link}</div>}
      <button type="button" className="stage-review-toggle" aria-expanded={expanded} onClick={onExpand}
        onKeyDown={preventRepeat}
        aria-label={cr ? "Revisão e CI · " + request + " · " + cr.targetBranch + (open ? " · " + review : "") : "Builds"}>
        {destination || "Builds"}<DropdownIcon />
      </button>
    </> : <>{link}<div className="stage-destination">{destination}</div></>}
    {hasDetails && expanded && <div className="stage-review-body">
      {cr && <div className="stage-review-meta">
        {open && cr.draft && <span>Rascunho</span>}
        {open && (cr.review === "approved" || cr.review === "changes" || (!cr.draft && !threads?.length)) && <span>{review}</span>}
        {!own && <span>{cr.gitlab?.role === "other" ? "MR de outra pessoa" : "Autoria não confirmada"} · só leitura</span>}
        {open && cr.conflict && !conflictShown && <span className="summary-warn">Conflito com {cr.targetBranch}</span>}
        {status && <span className="summary-status" data-tone={status.tone}>{status.label}</span>}
      </div>}
      <div className="stage-ci" data-part="ci" role="group" aria-label="CI" tabIndex={-1}>
        {ci !== "none" && <CiLine ci={ci} text={CI_TEXT[ci]} />}
        {open && cr.ciUnconfirmed && <div className="summary-warn">Revisão não confirmada</div>}
        {part === "ci" && ci === "none" && !(open && cr.ciUnconfirmed) && !sorted.length && !loading && !error &&
          <span className="summary-sub">Sem resultados de CI nesta revisão</span>}
        {sorted.map(b => <BuildLine key={b.provider + ":" + b.config} build={b} cr={cr} />)}
        {loading && <span role="status">Conferindo builds…</span>}
        {error && <span className="summary-warn">{error}</span>}
      </div>
      {!!threads?.length ? <section className="stage-comments">
        <button type="button" data-part="comments" aria-expanded={commentsOpen} onClick={onToggle} onKeyDown={preventRepeat}>
          Comentários <span>{threads.length} em aberto</span><DropdownIcon />
        </button>
        {commentsOpen && <ThreadList summary threads={threads} max={5} onCode={onCode} onCite={onCite && (thread => onCite(cr!, thread))} />}
      </section> : open && cr.provider === "gitlab" ?
        <p data-part="comments" tabIndex={-1} className="summary-sub">{threads ? "Nenhum comentário em aberto" : "Comentários não disponíveis"}</p>
        : part === "comments" && cr && <p data-part="comments" tabIndex={-1} className="summary-sub">
          Consulte os comentários no {cr.provider === "github" ? "GitHub" : "GitLab"}
        </p>}
    </div>}
  </section>;
}
