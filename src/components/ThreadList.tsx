import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReviewThread } from "../lib/board";
import { CiteIcon, CodeIcon } from "./Icons";

// Caminhos do MR são externos. O editor também valida a raiz no Rust.
function localLine({ path, line }: ReviewThread) {
  if (!path || !line || !Number.isSafeInteger(line) || line < 1 || /[\\:\x00-\x1f]/.test(path)) return false;
  return path.split("/").every(part => part && !/[. ]$/.test(part) && part.toLowerCase() !== ".git");
}

/**
 * Fios abertos do MR esperando quem o abriu: quem comentou, onde e o começo
 * do comentário. Cada linha abre o fio no GitLab.
 */
export function ThreadList({ threads, max, onCode, onCite, summary }: {
  threads: ReviewThread[];
  max: number;
  onCode?: (path: string, line: number) => void;
  /** Leva o comentário ao rascunho do Chat, sem enviar. */
  onCite?: (thread: ReviewThread) => void;
  summary?: boolean;
}) {
  return (
    <ul className="board-threads" aria-label="Comentários a resolver">
      {threads.slice(0, max).map((t) => {
        const canOpen = onCode && localLine(t);
        const location = t.path && <span className="mono" title={t.path}>
          {t.path.split("/").pop()}{t.line ? `:${t.line}` : ""}
        </span>;
        const replies = t.replies > 0 && <span className="board-thread-replies">
          {t.replies} {t.replies === 1 ? "resposta" : "respostas"}
        </span>;
        const code = canOpen && (
          <button type="button" className="thread-code" onClick={() => onCode(t.path!, t.line!)}
            aria-label={`Ver no código local · ${t.path}:${t.line}`} data-tip="Abrir a linha na cópia local. O arquivo pode ter mudado desde o comentário.">
            {summary ? <><CodeIcon />{location}</> : "Ver no código"}
          </button>
        );
        return <li key={t.id} data-cite={!!onCite || undefined}>
          {summary && <span className="thread-initials" aria-hidden="true">{t.author.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase()}</span>}
          <button type="button" onClick={() => openUrl(t.webUrl)} data-tip="Abre o fio no GitLab" data-tip-side="left">
            <span className="board-thread-who">
              <b>{t.author}</b>
              {!summary && <>{location}{replies}</>}
            </span>
            <span className="board-thread-body">{t.body}</span>
          </button>
          {onCite && <button type="button" className="cite-btn" aria-label={`Citar comentário de ${t.author}`} data-tip="Citar no rascunho do Chat"
            onClick={() => onCite(t)}><CiteIcon />Citar</button>}
          {summary ? (location || replies) && <div className="thread-location">{code || location}{replies}</div> : code}
        </li>;
      })}
      {threads.length > max && <li className="board-thread-more small">e mais {threads.length - max}</li>}
    </ul>
  );
}
