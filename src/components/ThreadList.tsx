import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReviewThread } from "../lib/board";

/**
 * Fios abertos do MR esperando quem o abriu: quem comentou, onde e o começo
 * do comentário. Cada linha abre o fio no GitLab.
 */
export function ThreadList({ threads, max }: { threads: ReviewThread[]; max: number }) {
  return (
    <ul className="board-threads" aria-label="Comentários a resolver">
      {threads.slice(0, max).map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => openUrl(t.webUrl)} data-tip="Abre o fio no GitLab" data-tip-side="left">
            <span className="board-thread-who">
              <b>{t.author}</b>
              {t.path && (
                <span className="mono" title={t.path}>
                  {t.path.split("/").pop()}
                  {t.line ? `:${t.line}` : ""}
                </span>
              )}
              {t.replies > 0 && (
                <span className="board-thread-replies">
                  {t.replies} {t.replies === 1 ? "resposta" : "respostas"}
                </span>
              )}
            </span>
            <span className="board-thread-body">{t.body}</span>
          </button>
        </li>
      ))}
      {threads.length > max && <li className="board-thread-more small">e mais {threads.length - max}</li>}
    </ul>
  );
}
