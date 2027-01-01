import { useState, type ReactNode } from "react";
import { Bell, CalendarDays, ChartColumn, ChevronDown, ChevronRight, GitBranch, GitMerge, GitPullRequest, MessageSquare, Package, Activity, ShieldCheck, Sparkles, CornerDownRight, PanelsTopLeft, Clock3 } from "lucide-react";
import type { Automation } from "../lib/automations";
import { actions, replacesGlobal, whereText, type Rule, type Trigger } from "../lib/rulePolicy";
import { localZone, type Scheduled } from "../lib/routineSchedule";
import type { Project } from "../types";
import { ModeIcon, MODES } from "./AutomationRow";
import { Monogram } from "./Monogram";

export const TRIGGER: Record<Automation["id"], Trigger> = { comments: "comment", ci: "ci", conflict: "conflict", qa: "qa", status: "taskFlow" };
const subjects = {
  comments: ["Comentários", "Pedir ajustes ao Claude", MessageSquare],
  ci: ["Falha de CI", "Investigar e corrigir a falha", Activity],
  conflict: ["Conflito de merge", "Resolver o conflito", GitMerge],
  qa: ["Retorno do QA", "Propor um plano de correção", Package],
  status: ["Movimentação de cards", "Mudar a etapa no ME.PRO", PanelsTopLeft],
} as const;
const headings = [
  ["fix", "Correções com Claude", Sparkles],
  ["projects", "Projetos e revisões", GitBranch],
  ["agenda", "Agenda", CalendarDays],
] as const;
export type Bucket = (typeof headings)[number][0];
type Mode = Rule["mode"] | "scheduled" | "suspended";
export type Entry = {
  key: string; bucket: Bucket; name: string; action: string; scope: string; icon: typeof Bell;
  mode: Mode; at?: number; project?: Project; condition?: string;
} & ({ kind: "general"; value: Automation; exceptions: Rule[] }
  | { kind: "own"; value: Rule; exception: boolean }
  | { kind: "report"; value: Scheduled });

export function ruleEntries(rules: Automation[], own: Rule[], jobs: Scheduled[], projects: Project[], last: Record<string,number>, request: string) {
  const entries: Entry[] = [];
  const addRule = (r: Rule, bucket: Bucket) => {
    const exception = replacesGlobal(r.trigger);
    const reminder = r.trigger === "weekday";
    const names = r.projectIds.map(id => projects.find(p => p.id === id));
    const action = reminder ? "Lembrar em dias úteis às " + r.localTime
      : r.trigger === "base" && r.action === "notify" ? "Avisar quando a branch ficar para trás" : actions[r.action];
    entries.push({
      key: "own-" + r.id, bucket, name: r.name, kind: "own", value: r, exception, action,
      icon: exception ? CornerDownRight : reminder ? Clock3 : r.action === "privateReview" ? ShieldCheck
        : r.trigger === "base" ? GitBranch : r.trigger === "merged" ? GitMerge : GitPullRequest,
      mode: reminder && r.mode !== "off" ? r.zone === localZone() ? "scheduled" : "suspended" : r.mode,
      scope: names.map(p => p?.name ?? "Projeto indisponível").join(", "),
      project: names.length === 1 ? names[0] : undefined, condition: whereText(r.where), at: reminder ? last[r.id] : undefined,
    });
  };
  const addGeneral = (r: Automation) => {
    const [name, action, icon] = subjects[r.id];
    const bucket = r.id === "status" ? "projects" : "fix";
    const exceptions = own.filter(x => x.trigger === TRIGGER[r.id]);
    entries.push({ key: r.id, bucket, kind: "general", value: r, exceptions, mode: r.mode, icon, action,
      name: r.id === "comments" ? name + " no " + request : name, scope: r.scope, at: last[r.id] });
    exceptions.forEach(x => addRule(x, bucket));
  };
  rules.filter(r => r.id !== "status").forEach(addGeneral);
  const other = own.filter(x => !rules.some(r => TRIGGER[r.id] === x.trigger));
  other.filter(r => r.trigger === "base" || r.trigger === "merged").forEach(r => addRule(r, "projects"));
  rules.filter(r => r.id === "status").forEach(addGeneral);
  other.filter(r => !["base","merged","weekday"].includes(r.trigger)).forEach(r => addRule(r, "projects"));
  other.filter(r => r.trigger === "weekday").forEach(r => addRule(r, "agenda"));
  for (const job of jobs) {
    const { plan } = job;
    entries.push({ key: "report-" + job.id, kind: "report", value: job, bucket: "agenda", icon: ChartColumn,
      name: "Meus cards", scope: "ME.PRO", at: job.state === "ask" ? undefined : job.at,
      mode: job.suspended || plan.zone !== localZone() ? "suspended" : "scheduled",
      action: plan.trigger === "time" ? "Gerar relatório às " + plan.time : plan.trigger === "review" ? "Gerar ao receber uma revisão" : "Gerar ao mudar o status" });
  }
  return entries;
}

export function Meaning({ mode }: { mode: Mode }) {
  return <span className="auto-meaning" data-mode={mode}>{mode === "scheduled" || mode === "suspended"
    ? <><Clock3 />{mode === "scheduled" ? "Agendada" : "Suspensa"}</>
    : <><ModeIcon mode={mode} />{MODES[mode]}</>}</span>;
}

const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
export function Recent({ at }: { at: number }) {
  const date = new Date(at);
  return <time title={date.toLocaleString("pt-BR")}>{date.toDateString() === new Date().toDateString() ? clock.format(date) : date.toLocaleDateString("pt-BR")}</time>;
}

export function AutomationList({ entries, current, select, footer, agenda, blocked }: {
  entries: Entry[]; current?: Entry; select: (entry: Entry) => void; footer: ReactNode; agenda: ReactNode; blocked: number;
}) {
  const [folded, fold] = useState<Partial<Record<Bucket,boolean>>>({});
  return <div className="auto-list" data-compact={!!current || undefined}>
    {!current && <div className="auto-line auto-columns"><span>Automação</span><span>Modo</span><span className="auto-purpose">Ação</span>
      <span className="auto-place">Onde vale</span><span className="auto-recent">Última vez</span><span /></div>}
    {headings.map(([id, name, Icon]) => {
      const rows = entries.filter(r => r.bucket === id);
      const active = rows.filter(x => x.kind === "own" && x.exception && x.mode !== "off").length;
      const count = rows.length + (id === "agenda" ? blocked : 0);
      if (!count && id !== "agenda") return null;
      const closed = folded[id];
      return <section aria-label={name} key={id}>
        <h2 tabIndex={-1} id={"group-" + id}>
          <button type="button" className="auto-band" aria-expanded={!closed} onClick={() => fold({ ...folded, [id]: !closed })}>
            <Icon /><b>{name}</b><span>{count}</span>
            {closed && active > 0 && <small>{active} {active === 1 ? "exceção ativa" : "exceções ativas"}</small>}
            {closed ? <ChevronRight /> : <ChevronDown />}
          </button>
        </h2>
        {!closed && rows.map(entry => {
          const { name, action, scope, icon: Sign, mode, at, project, condition } = entry;
          const own = entry.kind === "own" && entry.exception;
          const active = entry.kind === "general" && entry.exceptions.some(r => r.mode !== "off");
          const context = [scope, condition].filter(Boolean).join(" · ");
          return <button type="button" key={entry.key} id={"entry-" + entry.key} className="auto-line" data-exception={own || undefined}
            data-kind={entry.kind} title={[name, action, context].join(" · ")} aria-current={current === entry ? "true" : undefined}
            onClick={() => select(entry)}>
            <span className="auto-lead"><Sign /><span><b>{name}</b>
              {active && <small className={mode === "off" ? "auto-exception-active" : "sr-only"}>Com exceção ativa</small>}
              {!current && <small className="auto-under"><span>{action}</span>{own && <span>{context}</span>}</small>}
            </span></span>
            <Meaning mode={mode} />
            {!current && <>
              <span className="auto-purpose">{action}</span>
              <span className="auto-place">{project && <Monogram project={project} size={16} />}{scope}{condition && <small>{condition}</small>}</span>
              <span className="auto-recent">{at ? <Recent at={at} /> : "—"}</span><ChevronRight />
            </>}
          </button>;
        })}
        {!closed && id === "agenda" && agenda}
      </section>;
    })}
    {footer}
  </div>;
}
