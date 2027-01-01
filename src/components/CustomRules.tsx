import { useState } from "react";
import type { Project } from "../types";
import type { Settings } from "../lib/storage";
import type { Change, RuleController } from "../lib/automationApi";
import type { MeproFlow } from "../lib/mepro";
import { actions, activationIssue, duplicateRule, overlaps, replacesGlobal, triggers, whereText, type Rule, type RuleCaps } from "../lib/rulePolicy";
import { nextLabel, weekdays } from "../lib/routineSchedule";
import { feedbackLimits } from "../lib/feedback";
import { EFFORTS } from "../lib/model";
import { reviewProfile } from "../lib/reviewSchedule";
import { AutomationRow, InlineConfirm, MODES, useSaving } from "./AutomationRow";
import { CopyIcon, EditIcon, TrashIcon } from "./Icons";

export type CustomProps = {
  /** Situação da análise automática de revisões. */
  schedule?: string;
  projects: Project[];
  settings: Settings;
  controller: RuleController;
  caps: RuleCaps;
};

const isReview = (rule: Rule) => rule.trigger === "reviewRequested" || rule.trigger === "newRevision";
export const modesOf = (rule: Rule): MeproFlow[] =>
  rule.action === "privateReview" ? ["off", "auto"] : rule.trigger === "base" ? ["off", "ask", "auto"] : ["off", "ask"];

function detailOf(rule: Rule, mode = rule.mode) {
  if (rule.trigger === "weekday") return `${rule.localTime ? `Dias úteis às ${rule.localTime}` : "Sem horário"} · Lembra em Precisa de você${rule.mode === "off" ? "" : ` · ${nextLabel(weekdays, rule.localTime, rule.zone ?? "")}`}`;
  const does = rule.trigger === "base" && mode === "ask" ? "Sugerir nos Detalhes" : actions[rule.action];
  return `${triggers[rule.trigger][0]} · ${does}`;
}

/** O que muda ao ligar: alcance, limites e o que continua pedindo confirmação. */
function Consent({ rule, mode, settings, caps }: { rule: Rule; mode: MeproFlow; settings: Settings; caps: RuleCaps }) {
  if (rule.trigger === "base") return <>
    <p>{mode === "auto" ? "Com o app aberto, confere a cada 5 minutos. Avisa em Tarefas e em Precisa de você quando a base mudar ou surgir conflito. Um commit seu não repete o aviso." : "Ao abrir os Detalhes, sugere atualizar a branch se houver atraso ou conflito."}</p>
    <p>O GitLab confirma a conta e as pastas do mesmo projeto remoto. Vale o destino do seu MR aberto ou a base explícita da tarefa sem MR. Sem modelo, comandos ou push por esta regra.</p>
  </>;
  if (rule.trigger === "weekday") return <p>Lembra em Precisa de você em dias úteis às {rule.localTime} · {rule.zone}. O app precisa estar aberto. O GitLab confirma os projetos. Sem modelo ou envio à sessão.</p>;
  if (rule.action === "privateReview") {
    const profile = reviewProfile(settings);
    return <>
      <p><strong>Até 3 usos automáticos de modelo por dia</strong>, somados com redações, projetos e contas nesta edição. Cada início pode consumir tokens. O excedente fica para revisão manual.</p>
      <p>Com o Maestro aberto, o GitLab é consultado a cada 5 minutos. {rule.trigger === "newRevision"
        ? "Só novas versões de MRs já analisados entram na regra. Se o GitLab retirar sua aprovação após um push, confira o MR manualmente."
        : "Só novos pedidos entram na regra."} Pedidos que já existem ao ativar ou reabrir o app ficam de fora.</p>
      <p>O Claude recebe os trechos do diff e as instruções.{caps.me && (rule.trigger === "newRevision"
        ? " A descrição do ME.PRO exige autorização do projeto e vínculo confirmado na revisão desde a abertura do Maestro."
        : " Pedidos novos são analisados sem a descrição do ME.PRO.")} Os resultados ficam na revisão privada. Nada é publicado.</p>
      <details><summary>Perfil Revisar · {profile?.model || "Modelo padrão"} · {EFFORTS.find((e) => e.level === profile?.effort)?.label || "Esforço padrão"}</summary>
        <p>{profile?.instructions || "Sem instruções de perfil."}</p>
        {rule.instructions && <p>{rule.instructions}</p>}
      </details>
    </>;
  }
  return <>
    <p>{isReview(rule) ? "Enquanto o Maestro estiver aberto, consulta os pedidos a cada 5 minutos. Analisar só com seu clique."
      : rule.trigger === "merged" ? "Mostra uma sugestão no cartão do MR mergeado. Arquivar e limpar continua exigindo sua confirmação."
      : "Para ocorrências compatíveis, inclusive pendências atuais, esta regra vale no lugar da regra geral. Nenhuma ação será enviada sem seu clique."}</p>
    <p>O GitLab vai conferir a conta e os repositórios. A regra vale também para pastas do mesmo projeto remoto.{(rule.trigger === "qa" || rule.trigger === "taskFlow") &&
      " Para reconhecer outras pastas antes de carregar o MR, o Maestro compara localmente as origens Git dos projetos cadastrados."}</p>
    {rule.instructions && <blockquote>{rule.instructions}</blockquote>}
  </>;
}

export function fallbackMode(rule: Rule, settings: Settings) {
  switch (rule.trigger) {
    case "taskFlow": return settings.meproFlow;
    case "comment": return settings.feedbackModes.comments;
    case "ci": case "conflict": case "qa": return settings.feedbackModes[rule.trigger];
  }
}

/** O modo geral que volta a valer ao desligar uma regra que estava no lugar dele. */
function Fallback({ rule, settings, caps }: { rule: Rule; settings: Settings; caps: RuleCaps }) {
  const flow = rule.trigger === "taskFlow";
  const mode = fallbackMode(rule, settings);
  return <p>Volta a valer a regra geral, em <strong>{mode === "off" ? "Desligada" : mode === "auto" ? "Automática" : "Perguntar"}</strong>.{mode === "auto" &&
    (flow ? " Cards podem mudar de status sem confirmação." : " Pendências podem ir ao Claude, consumir tokens e gerar push. " + feedbackLimits(caps.me) + " Sessões pausadas ficam de fora.")}{!flow && caps.me &&
    " O coordenador do PDD não recebe de novo os eventos já filtrados por esta regra."}</p>;
}

/** Uma regra da pessoa. Ligar sempre confirma na própria linha; desligar explica qual modo assume. */
export function CustomRuleRow({ rule, onEdit, projects, settings, controller, caps, held, tools, onPrepare }: CustomProps & {
  onPrepare: () => void;
  tools?: React.ReactNode; rule: Rule; onEdit: (rule: Rule) => void; /** Automações pausadas. */ held?: boolean;
}) {
  const [pending, setPending] = useState<MeproFlow>();
  const saving = useSaving();
  const active = rule.mode !== "off";
  const { id } = rule;
  const apply = async (mode: MeproFlow) => {
    const steps: Change[] = active ? [{ op: "pause", id }] : [];
    if (mode !== "off") {
      if (rule.action === "privateReview") {
        const profile = reviewProfile(settings);
        if (!profile) return saving.setError("Confira o perfil Revisar em Configurações.");
        steps.push({ op: "activateAuto", id, profile });
      } else steps.push({ op: mode === "auto" ? "activateBaseAuto" : "activate", id });
    }
    if (await saving.run(() => controller.mutate(...steps), "Não foi possível confirmar. Recarregue as regras.")) setPending(undefined);
  };
  const choose = (mode: MeproFlow) => {
    onPrepare();
    saving.setError("");
    if (mode === "off") return setPending("off");
    if (!active) {
      const conflict = controller.book?.rules.find((other) => other.mode !== "off" && overlaps(rule, other));
      const issue = activationIssue(rule, caps) ?? (conflict && `O alcance se sobrepõe à regra “${conflict.name}”. Altere as condições ou desligue uma delas.`);
      if (issue) { setPending(undefined); return saving.setError(issue); }
    }
    setPending(mode);
  };
  const conditions = whereText(rule.where);
  const exception = replacesGlobal(rule.trigger);
  const locked = active ? "Desligue antes" : undefined;
  return (
    <AutomationRow id={id} exception={exception} title={rule.name} pending={pending} onCancel={() => setPending(undefined)}
      tools={<>{tools}
        {!exception && <button className="link-btn" onClick={() => onEdit(rule)}>Ver definição e simular</button>}
        {exception && <>
          <button className="btn btn-ghost btn-small" onClick={() => onEdit(duplicateRule(rule))}><CopyIcon />Duplicar</button>
          {!active && <button className="btn btn-ghost btn-small" onClick={() => onEdit(rule)}><EditIcon />Editar</button>}
        </>}
      </>}
      detail={exception ? active ? "Desligue a regra para alterar suas condições ou o pedido." : "Esta exceção só pode ser ativada em Perguntar."
        : detailOf(rule)}
      modes={modesOf(rule)} mode={rule.mode} onMode={choose} busy={saving.busy}
      menu={[
        { icon: <EditIcon />, label: "Editar", note: locked, disabled: active, onClick: () => onEdit(rule) },
        { icon: <CopyIcon />, label: "Duplicar desligada", onClick: () => onEdit(duplicateRule(rule)) },
        "separator",
        { icon: <TrashIcon />, label: "Excluir", note: locked, disabled: active, danger: true,
          confirm: { label: "Excluir esta regra?", note: "O histórico das sessões fica" },
          onClick: () => void saving.run(() => controller.mutate({ op: "delete", id }), "Não foi possível excluir. Recarregue as regras.") },
      ]}>
      {pending ? (
        <InlineConfirm label={(pending === "off" ? "Desligar " : "Ligar ") + rule.name} action={pending === "off" ? "Confirmar desligamento" : pending === "auto" ? "Ligar no automático" : exception ? "Ativar regra" : "Ligar"}
          busy={saving.busy} error={saving.error} onYes={() => void apply(pending)} onNo={() => { setPending(undefined); saving.setError(""); }}>
          <p><strong>{rule.name} · {MODES[rule.mode]} → {MODES[pending]}</strong></p>
          <p>{triggers[rule.trigger][0]}{pending !== "off" && " · " + actions[rule.action]}</p>
          <p>{rule.projectIds.map(id => projects.find(p => p.id === id)?.name ?? "Projeto indisponível").join(", ")}{conditions && " · " + conditions}</p>
          {pending === "off" ? (replacesGlobal(rule.trigger) ? <Fallback rule={rule} settings={settings} caps={caps} /> : <p>Novas ocorrências deixam de acionar esta regra.</p>) : <Consent rule={rule} mode={pending} settings={settings} caps={caps} />}
          {pending !== "off" && held && <p>As automações estão pausadas: a regra fica ligada e começa a valer quando você retomar.</p>}
        </InlineConfirm>
      ) : saving.error ? <p role="alert">{saving.error}</p> : null}
    </AutomationRow>
  );
}
