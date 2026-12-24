import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ago } from "../lib/glance";
import { taskKey, type MeproCard } from "../lib/mepro";
import { MR_GROUPS, type MrGroup, type MrRow as Row } from "../lib/mrList";
import type { NextAction } from "../lib/nextAction";
import { taskTitle } from "../lib/projects";
import { needsReview } from "../lib/reviewInbox";
import { matchesSearch } from "../lib/search";
import type { BoardReviews } from "../lib/useIncomingReviews";
import { useNow } from "../lib/useNow";
import type { Project, Session } from "../types";
import { Brand } from "./Brand";
import { LinkIcon, RefreshIcon, SearchIcon } from "./Icons";
import { IncomingReviews } from "./IncomingReviews";
import { MrRow } from "./MrRow";
import { PageHeader } from "./PageHeader";

export type MergeRequestsProps = {
  /** Coberta pela revisão de um MR ou por outra página. */
  hidden: boolean;
  /** MRs das tarefas abertas, já separados e em ordem (`changeRows`). */
  rows: Row[];
  /** Pedidos de colegas; ausente sem o GitLab conectado. */
  incoming?: BoardReviews;
  projects: Project[];
  cards: Record<string, MeproCard>;
  request: "MR" | "PR";
  title: string;
  /** Algum serviço de código conectado (GitHub ou GitLab). */
  connected: boolean;
  /** Tarefas cujo MR o app ainda não conseguiu ler. */
  loading: number;
  failed: number;
  checkedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  onConnect: () => void;
  railOnly: boolean;
  readNotice?: ReactNode;
  onOpen: (sessionId: string) => void;
  /** Endereço do card do ME.PRO, para a tarefa aberta pela branch. */
  cardUrl: (key: string) => string;
  onAction: (session: Session, action: NextAction) => void;
};

const clock = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/**
 * MRs no GitLab (PRs no GitHub): quem precisa agir em cada um. Junta os MRs das
 * tarefas abertas com os pedidos de colegas; não consulta nada além do que o
 * app já lê. O merge é feito no GitLab.
 */
export function MergeRequests(p: MergeRequestsProps) {
  const now = useNow();
  const [tab, setTab] = useState<MrGroup | "all">("all");
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const titleOf = ({ session: s }: Row) => taskTitle(s, p.cards, p.projects.find((x) => x.id === s.projectId)?.name);
  const found = (r: Row) => matchesSearch({ ...r.session, title: [r.session.title, titleOf(r), r.ref, r.cr.title].join(" ") }, p.projects.find((x) => x.id === r.session.projectId), query);
  const toReview = p.incoming?.items.filter(needsReview).length ?? 0;
  const counts: Record<MrGroup, number> = { you: 0, others: 0, merged: 0, review: toReview };
  for (const r of p.rows) counts[r.group]++;
  const total = p.rows.length + toReview;
  // O grupo de revisão fica sempre à mão: é nele que se consultam os pedidos.
  const tabs = MR_GROUPS.filter(([id]) => (id === "review" ? p.incoming : counts[id]));
  const cur = tab !== "all" && tabs.some(([id]) => id === tab) ? tab : "all";
  const shown = p.rows.filter((r) => (cur === "all" || r.group === cur) && found(r));

  // Um botão cheio só, no primeiro da fila: o resto da página fica no contorno.
  const lead = shown.find((r) => r.action)?.id;

  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open]")) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p.hidden]);
  /** Setas andam entre as linhas; Enter abre. */
  const onArrows = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const from = (e.target as HTMLElement).closest(".mr-row")?.querySelector(".mr-open");
    if (!step || !from) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>(".mr-open")];
    const to = all[all.indexOf(from as HTMLElement) + step];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  const group = (id: Exclude<MrGroup, "review">, name: string) => {
    const rows = shown.filter((r) => r.group === id);
    if (!rows.length) return null;
    return (
      <section key={id} aria-label={name}>
        <header className="mr-group"><h2>{name} <span>{rows.length}</span></h2></header>
        {rows.map((r) => {
          const { session: s, cr } = r;
          const project = p.projects.find((x) => x.id === s.projectId);
          // Chave só no nome da branch vale quando o ME.PRO a conhece.
          const key = taskKey(s);
          const host = cr.provider === "gitlab" ? "GitLab" : "GitHub";
          return (
            <MrRow key={r.id} refText={r.ref} title={titleOf(r)} project={project} projectName={project?.name ?? ""} said={r.said} build={r.build} review={r.review}
              card={key && (s.card || p.cards[key]) && <button type="button" className="mr-key" aria-label={`Abrir o card ${key}`} data-tip={s.card?.tracker === "jira" ? "Abrir no Jira" : "Abrir no ME.PRO"} onClick={() => void openUrl(s.card?.url ?? p.cardUrl(key))}>{key}</button>}
              when={r.since != null ? ago(r.since, now) : undefined} onOpen={() => p.onOpen(s.id)}>
              {r.action && <button type="button" className={`btn btn-small ${r.id === lead ? "btn-accent" : "btn-primary"}`} onClick={() => p.onAction(s, r.action!)}>{r.action.label}</button>}
              <button type="button" className="icon-btn" aria-label={`Abrir ${r.ref} no ${host}`} data-tip={`Abrir no ${host}`} onClick={() => void openUrl(cr.webUrl)}><LinkIcon /></button>
            </MrRow>
          );
        })}
      </section>
    );
  };
  const reviews = p.incoming && (cur === "all" || cur === "review") && <IncomingReviews key="review" inbox={p.incoming} projects={p.projects} query={query} />;

  return (
    <div className="list-page" style={p.hidden ? { display: "none" } : undefined}>
      <PageHeader mark={<Brand of={p.request === "MR" ? "gitlab" : "github"} size={20} />} title={p.title} railOnly={p.railOnly} />
      {p.readNotice}
      <div className="list-tools">
        <div role="group" aria-label={`Filtrar os ${p.request}s`}>
          {([["all", "Todos"], ...tabs] as [MrGroup | "all", string][]).map(([id, name]) => (
            <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={cur === id} onClick={() => setTab(id)}>{name} <span>{id === "all" ? total : counts[id]}</span></button>
          ))}
        </div>
        <span className="spacer" />
        {p.connected && (
          <button type="button" className="icon-btn" aria-label={p.refreshing ? "Atualizando" : "Atualizar"} disabled={p.refreshing} data-spin={p.refreshing || undefined} onClick={p.onRefresh}
            data-tip={p.refreshing ? "Atualizando…" : p.checkedAt ? `Atualizar. Última consulta às ${clock(p.checkedAt)}` : "Atualizar"}><RefreshIcon /></button>
        )}
        <label className="board-search" data-filled={!!query || undefined}>
          <SearchIcon />
          <input ref={search} type="search" value={query} placeholder="Filtrar" aria-label={`Filtrar ${p.request}s por título, número, card, branch ou projeto`}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              if (query) setQuery("");
              else e.currentTarget.blur();
            }} />
          <kbd aria-hidden="true">/</kbd>
        </label>
      </div>
      {p.failed > 0 && (
        <p className="list-note" role="status">
          Não consegui ler o {p.request} de {p.failed} {p.failed === 1 ? "tarefa" : "tarefas"}. <button type="button" className="link-btn" disabled={p.refreshing} onClick={p.onRefresh}>Tentar de novo</button>
        </p>
      )}
      <div className="list-scroll" onKeyDown={onArrows}>
        {(shown.length > 0 || reviews) && (
          <div className="mr-row mr-head" aria-hidden="true"><span>{p.request}</span><span>Tarefa</span><span className="mr-build">Build</span><span className="mr-review">Revisão</span><span className="mr-card">Card</span><span className="mr-when">Há</span><span /></div>
        )}
        {MR_GROUPS.map(([id, name]) => (id === "review" ? reviews : group(id, name)))}
        {!shown.length && !(reviews && (toReview || cur === "review")) && (
          <div className="empty">
            {!p.connected ? <><h1>Conecte o GitLab ou o GitHub</h1><p className="muted">Com a conexão, os {p.request}s das suas tarefas aparecem aqui, com build e revisão.</p><button type="button" className="btn btn-primary" onClick={p.onConnect}>Abrir Conexões</button></>
              : query ? <><h1>Nenhum {p.request} com “{query}”</h1><button type="button" className="btn btn-ghost btn-small" onClick={() => setQuery("")}>Limpar o filtro</button></>
              : p.loading ? <h1 role="status">Buscando os {p.request}s…</h1>
              : <><h1>Nenhum {p.request} nas tarefas abertas</h1><p className="muted">Quando uma tarefa abrir o {p.request}, ele aparece aqui.</p></>}
          </div>
        )}
      </div>
    </div>
  );
}
