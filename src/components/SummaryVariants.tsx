// PROTÓTIPO (só na prévia, ?resumo=a|b|c): três jeitos de enriquecer a aba Resumo.
// Os dados são fixos de exemplo; nada disso vai para o app como está.
import type { CSSProperties, ReactNode } from "react";
import "./summary-variants.css";
import { CheckIcon, LinkIcon, PassIcon, PullRequestIcon, RunningIcon, DropdownIcon } from "./Icons";

const ctxPct = Number(new URLSearchParams(location.search).get("ctx") ?? 43);
const D = {
  task: "PF-1234 Corrigir cálculo de frete",
  card: "PF-1234 · In Development",
  where: "História PI-6024 · Preferências do comprador",
  ctx: { pct: ctxPct, used: Math.round(200 * ctxPct) / 100, size: 200 },
  model: "Opus 5.5",
  effort: "Alto",
  mode: "Aceitar edições",
  worked: "38 min",
  open: "1 h 12 min",
  cost: "US$ 1,84",
  branch: "feature/PF-1234-frete",
  base: "develop",
  ahead: 3,
  behind: 1,
  worktree: "C:/wt/PF-1234/meweb",
  files: [
    { path: "src/Frete/CalculoFrete.cs", add: 61, del: 27, st: "M" },
    { path: "src/Controllers/PedidoController.cs", add: 42, del: 8, st: "M" },
    { path: "tests/Frete/CalculoFreteTests.cs", add: 25, del: 0, st: "A" },
    { path: "src/Frete/Arredondamento.cs", add: 0, del: 2, st: "M" },
  ],
  todos: [
    { t: "Achar onde o frete é arredondado", s: "done" },
    { t: "Arredondar só no total, não por item", s: "done" },
    { t: "Escrevendo o teste do arredondamento", s: "doing" },
    { t: "Commitar com a chave do card", s: "todo" },
  ],
  pr: { title: "PF-1234 Corrige o arredondamento do frete", ref: "#482", comments: 2, ci: "CI passou", review: "Esperando review" },
  activity: [
    { at: "14:32", t: "Editou CalculoFrete.cs" },
    { at: "14:30", t: "Rodou dotnet test · 128 passaram" },
    { at: "14:21", t: "Você aprovou git commit" },
    { at: "14:05", t: "Começou: “Corrige o arredondamento do frete”" },
  ],
};
const added = D.files.reduce((n, f) => n + f.add, 0);
const removed = D.files.reduce((n, f) => n + f.del, 0);
const done = D.todos.filter((t) => t.s === "done").length;
const level = D.ctx.pct >= 85 ? "high" : D.ctx.pct >= 65 ? "warn" : "ok";
const base = (p: string) => p.split("/").pop();
const dir = (p: string) => p.split("/").slice(0, -1).join("/");

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="sv-h">
        <h3 className="summary-h">{title}</h3>
        {right && <span className="sv-h-right">{right}</span>}
      </div>
      {children}
    </section>
  );
}

/** Barra do contexto, com tokens e o aviso perto do limite. */
function ContextBar({ compact }: { compact?: boolean }) {
  return (
    <div className="sv-ctx" data-level={level}>
      <div className="sv-ctx-row">
        <span className="sv-ctx-pct">{Math.round(D.ctx.pct)}%</span>
        <span className="sv-ctx-tokens">
          {D.ctx.used.toLocaleString("pt-BR")} mil de {D.ctx.size} mil tokens
        </span>
      </div>
      <div className="sv-bar" style={{ "--pct": D.ctx.pct } as CSSProperties}>
        <span />
      </div>
      {!compact &&
        (level === "ok" ? (
          <p className="sv-hint">O Claude compacta a conversa sozinho perto de 95%.</p>
        ) : (
          <div className="sv-ctx-warn">
            <span>Perto do limite: compacte antes que ele faça isso no meio de uma tarefa.</span>
            <button type="button" className="btn btn-ghost btn-xs">Compactar</button>
          </div>
        ))}
    </div>
  );
}

function Todos() {
  return (
    <ul className="sv-todos">
      {D.todos.map((t) => (
        <li key={t.t} data-s={t.s}>
          <span className="sv-todo-box">{t.s === "done" ? <CheckIcon /> : t.s === "doing" ? <RunningIcon /> : null}</span>
          <span>{t.t}</span>
        </li>
      ))}
    </ul>
  );
}

function Files() {
  return (
    <ul className="sv-files">
      {D.files.map((f) => (
        <li key={f.path}>
          <button type="button" className="sv-file" data-tip={f.path}>
            <span className="sv-file-name">{base(f.path)}</span>
            <span className="sv-file-dir">{dir(f.path)}</span>
            <span className="sv-diff">
              {f.add > 0 && <span className="sv-add">+{f.add}</span>}
              {f.del > 0 && <span className="sv-del">−{f.del}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Diff() {
  return (
    <span className="sv-diff">
      <span className="sv-add">+{added}</span> <span className="sv-del">−{removed}</span>
    </span>
  );
}

function TaskBox({ children }: { children?: ReactNode }) {
  return (
    <div className="summary-box">
      <div className="summary-title">{D.task}</div>
      <button type="button" className="summary-sub summary-link">
        <LinkIcon /> {D.card}
      </button>
      <div className="summary-sub">{D.where}</div>
      {children}
    </div>
  );
}

function PrBox() {
  return (
    <div className="summary-box">
      <button type="button" className="summary-title summary-link">{D.pr.title}</button>
      <div className="summary-sub mono">
        <PullRequestIcon /> {D.pr.ref} → {D.base} · {D.pr.comments} comentários
      </div>
      <div className="summary-sep" />
      <div className="summary-sub">{D.pr.review}</div>
      <div className="summary-ci" data-ci="passed">
        <PassIcon />
        <span>{D.pr.ci}</span>
      </div>
    </div>
  );
}

function Activity({ limit = 4 }: { limit?: number }) {
  return (
    <>
      <div className="summary-activity" data-status="working">
        <span className="summary-dot" />
        <span>Trabalhando · Edit</span>
      </div>
      <ol className="sv-timeline">
        {D.activity.slice(0, limit).map((a) => (
          <li key={a.at}>
            <span className="sv-time">{a.at}</span>
            <span>{a.t}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="sv-rows">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Branch = () => (
  <span className="mono sv-branch">
    {D.branch}
    <span className="sv-ab" data-tip={`${D.ahead} commits à frente e ${D.behind} atrás de ${D.base}`}>
      ↑{D.ahead} ↓{D.behind}
    </span>
  </span>
);

/** A: seções empilhadas, como o painel do Claude Code na web. */
function VariantA() {
  return (
    <div className="summary sv">
      <Section title="Contexto">
        <ContextBar />
      </Section>
      <Section title="Tarefa" right={`${done} de ${D.todos.length}`}>
        <TaskBox>
          <div className="summary-sep" />
          <Todos />
        </TaskBox>
      </Section>
      <Section title="Sessão">
        <Rows
          rows={[
            ["Modelo", `${D.model} · ${D.effort}`],
            ["Modo", D.mode],
            ["Tempo", `${D.worked} trabalhando · aberta há ${D.open}`],
            ["Custo", `${D.cost} (estimado)`],
          ]}
        />
      </Section>
      <Section title="Alterações" right={<Diff />}>
        <div className="sv-branch-line">
          <Branch />
          <span className="muted small">→ {D.base}</span>
        </div>
        <Files />
      </Section>
      <Section title="Pull request">
        <PrBox />
      </Section>
      <Section title="Atividade">
        <Activity />
      </Section>
    </div>
  );
}

/** B: números no topo (contexto, tarefas, alterações, tempo) e o resto enxuto. */
function VariantB() {
  const ring = (pct: number) => (
    <span className="usage-ring" data-level={level}>
      <span className="usage-ring-dial sv-ring-lg" style={{ "--pct": pct } as CSSProperties} />
    </span>
  );
  return (
    <div className="summary sv">
      <div className="sv-tiles">
        <div className="sv-tile" data-level={level}>
          <span className="sv-tile-k">Contexto</span>
          <span className="sv-tile-v">
            {ring(D.ctx.pct)} {Math.round(D.ctx.pct)}%
          </span>
          <span className="sv-tile-s">
            {D.ctx.used.toLocaleString("pt-BR")} mil / {D.ctx.size} mil
          </span>
        </div>
        <div className="sv-tile">
          <span className="sv-tile-k">Tarefas</span>
          <span className="sv-tile-v">
            {done} de {D.todos.length}
          </span>
          <span className="sv-tile-s">{D.todos.find((t) => t.s === "doing")?.t}</span>
        </div>
        <div className="sv-tile">
          <span className="sv-tile-k">Alterações</span>
          <span className="sv-tile-v">
            <Diff />
          </span>
          <span className="sv-tile-s">{D.files.length} arquivos · ↑{D.ahead} ↓{D.behind}</span>
        </div>
        <div className="sv-tile">
          <span className="sv-tile-k">Tempo</span>
          <span className="sv-tile-v">{D.worked}</span>
          <span className="sv-tile-s">{D.cost} · {D.model} {D.effort}</span>
        </div>
      </div>
      {level !== "ok" && (
        <div className="sv-ctx-warn">
          <span>Contexto perto do limite.</span>
          <button type="button" className="btn btn-ghost btn-xs">Compactar</button>
        </div>
      )}
      <Section title="Tarefa">
        <TaskBox />
      </Section>
      <Section title="Pull request">
        <PrBox />
      </Section>
      <Section title="Atividade">
        <Activity limit={3} />
      </Section>
    </div>
  );
}

function Fold({ title, right, open, children }: { title: string; right?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="sv-fold" open={open}>
      <summary>
        <DropdownIcon />
        <span>{title}</span>
        {right && <span className="sv-h-right">{right}</span>}
      </summary>
      <div className="sv-fold-body">{children}</div>
    </details>
  );
}

/** C: "agora" no topo e o resto em seções que abrem e fecham (o estado fica salvo). */
function VariantC() {
  const steps = [
    { k: "Branch", v: `↑${D.ahead} ↓${D.behind}`, s: "done" },
    { k: "PR", v: D.pr.ref, s: "done" },
    { k: "CI", v: "passou", s: "done" },
    { k: "Review", v: "esperando", s: "doing" },
    { k: "Merge", v: "", s: "todo" },
  ];
  return (
    <div className="summary sv">
      <section className="sv-now">
        <div className="sv-h">
          <h3 className="summary-h">Agora</h3>
          <span className="sv-h-right">{D.worked}</span>
        </div>
        <Activity limit={0} />
        <Todos />
        <div className="sv-sep-space" />
        <div className="sv-h">
          <span className="summary-h">Contexto</span>
        </div>
        <ContextBar />
      </section>
      <Section title="Tarefa">
        <TaskBox />
      </Section>
      <Section title="Entrega">
        <ol className="sv-steps">
          {steps.map((s) => (
            <li key={s.k} data-s={s.s}>
              <span className="sv-step-dot">{s.s === "done" ? <CheckIcon /> : null}</span>
              <span className="sv-step-k">{s.k}</span>
              <span className="sv-step-v">{s.v}</span>
            </li>
          ))}
        </ol>
        <button type="button" className="summary-sub summary-link">
          <PullRequestIcon /> {D.pr.title}
        </button>
      </Section>
      <Fold title="Alterações" right={<Diff />} open>
        <div className="sv-branch-line">
          <Branch />
        </div>
        <Files />
      </Fold>
      <Fold title="Sessão" right={`${D.model} · ${D.cost}`}>
        <Rows
          rows={[
            ["Modelo", `${D.model} · ${D.effort}`],
            ["Modo", D.mode],
            ["Aberta há", D.open],
            ["Pasta", <span className="mono">{D.worktree}</span>],
          ]}
        />
      </Fold>
      <Fold title="Histórico">
        <Activity />
      </Fold>
    </div>
  );
}

export const summaryVariant = import.meta.env.DEV ? new URLSearchParams(location.search).get("resumo") : null;

export function SummaryVariant({ v }: { v: string }) {
  return v === "b" ? <VariantB /> : v === "c" ? <VariantC /> : <VariantA />;
}
