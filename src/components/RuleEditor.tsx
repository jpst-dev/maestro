import { localZone, nextLabel, weekdays } from "../lib/routineSchedule";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Project } from "../types";
import type { AgentProfile } from "../lib/agentProfiles";
import {
  actions, whereText, activationIssue, blankRule, fields, fieldsFor, groups, invalidDraft, isCard, previewRule, templateRule, templates, triggers,
  type Action, type Field, type Rule, type RuleCaps, type RuleEvent, type Template, type Trigger,
} from "../lib/rulePolicy";
import { BackIcon, CheckIcon, CloseIcon, FolderIcon, ForwardIcon, PlayIcon, PlusIcon } from "./Icons";
import { MODES } from "./AutomationRow";
import { ChevronRight, GitPullRequest, Sparkles } from "lucide-react";
import { Monogram } from "./Monogram";

type Props = {
  initial:Rule; projects:Project[]; profiles:AgentProfile[]; caps:RuleCaps; onClose:(saved?:Rule)=>void; held?:boolean; toolbar?:(leave:(next:()=>void)=>void)=>ReactNode; onSave:(draft:Rule)=>Promise<void>;
};

export function examples(rule:Rule, projects:Project[]): RuleEvent[] {
  const projectId = rule.projectIds[0] ?? projects[0]?.id ?? "";
  const trigger = rule.trigger;
  const data = { projectId, trigger, target:"develop" };
  return [
    { ...data, key:"!418", branch:"fix/login", label:["api"], author:"ana", status:"Return QA", pdd:"PI-5877" },
    { ...data, key:"!4822", branch:"feat/export", label:["web"], author:"leo", status:"In Review", pdd:"PI-6024" },
    { ...data, key:"!4823", branch:"fix/tax", label:["api"], author:"ana", status:"In Development" },
  ];
}

export function RuleEditor({initial,toolbar,held,projects,profiles,caps,onClose,onSave}:Props) {
  const ref=useRef<HTMLDialogElement>(null);
  const [rule,setRule]=useState(initial);
  const [tested,test]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failure,fail]=useState("");
  const [confirm,setConfirm]=useState<{ kind:"discard" | "replace"; text:string; proceed:()=>void }>();
  const [template,choose]=useState<Template | "">("");
  const dirty=JSON.stringify(rule)!==JSON.stringify(initial);
  const update=(patch:Partial<Rule>)=>{ setRule({...rule,...patch}); test(false); fail(""); };
  const [step, setStep] = useState(initial.id ? 2 : 0);
  const [scenario, setScenario] = useState(0);
  const locked = initial.mode !== "off";
  const toggleTest = (next:boolean) => {
    test(next);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(next ? ".rule-sample select" : ".rule-test")?.focus());
  };
  const cancelConfirm = () => {
    setConfirm(undefined);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(".rule-step[data-open] h3, .rule-sample select")?.focus());
  };
  const leave=(next?:()=>void)=>{
    const close = () => { onClose(); next?.(); };
    if (busy) return;
    if (confirm) { cancelConfirm(); return; }
    if (tested && !next) { toggleTest(false); return; }
    if (dirty) setConfirm({kind:"discard",text:"Descartar as mudanças desta regra?",proceed:close});
    else close();
  };
  // Keep the editor inside the existing frame while the native dialog protects the draft.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const frame = dialog.parentElement!;
    const align = () => {
      const { left, top, width, height } = frame.getBoundingClientRect();
      Object.assign(dialog.style, { left:left+"px", top:top+"px", width:width+"px", height:height+"px" });
    };
    const observer = new ResizeObserver(align);
    observer.observe(frame);
    align();
    dialog.showModal();
    dialog.querySelector<HTMLElement>(initial.id ? "h3" : ".rule-name input")?.focus();
    return () => { observer.disconnect(); dialog.close(); };
  }, []);
  const selection=rule.projectIds;
  const missing=selection.filter(id=>!projects.some(p=>p.id===id));
  const invalid=invalidDraft(rule,caps.me) ?? (missing.length ? "Remova os projetos indisponíveis." : undefined);
  const issue=activationIssue(rule,caps);
  const available=fieldsFor(rule.trigger,caps.me);
  const filters=Object.keys(rule.where) as Field[];
  const unused=available.filter(f=>!filters.includes(f));
  const possible:readonly Action[]=rule.trigger==="base" && rule.action==="notify" ? ["notify"] : triggers[rule.trigger][1];
  const sample=examples(rule,projects);
  const results=previewRule(rule,sample,caps);
  const save=async()=>{
    if (locked || invalid || busy || !caps.gitlab) return;
    setBusy(true);
    try {
      await onSave({...rule, zone:rule.trigger==="weekday"?localZone():undefined, name:rule.name.trim(), mode:"off", remoteIds:[]});
      onClose(rule);
    } catch (err) {
      fail(typeof err==="string" ? err : "Não foi possível salvar. Confira a conexão.");
      setBusy(false);
    }
  };
  const focusName = useRef(false);
  useLayoutEffect(() => {
    if (!focusName.current) return;
    focusName.current = false;
    ref.current?.querySelector<HTMLElement>(".rule-name input")?.focus();
  }, [rule]);
  const replace=(next:Rule, model:Template | "")=>{
    const proceed=()=>{
      choose(model);
      focusName.current = true;
      update({...next,id:rule.id,version:rule.version,projectIds:selection});
    };
    if (filters.length || rule.instructions || rule.comparePrevious || rule.localTime || (model && rule.name)) {
      setConfirm({kind:"replace",text:"Substituir o conteúdo da regra? Remover condições pode incluir mais itens. Os projetos serão mantidos.",proceed});
    } else proceed();
  };
  const move = (n:number) => {
    setStep(n);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(".rule-step[data-open] h3")?.focus());
  };
  const stage = (n:number, name:string, summary:string, icon:ReactNode, content:ReactNode) =>
    <section className="rule-step" data-open={step === n || undefined}>
      <span className="auto-tile">{icon}</span>
      {step === n ? <div className="rule-fields">
        <h3 tabIndex={-1}>{name}</h3>
        <fieldset disabled={locked}>{content}</fieldset>
      </div> : <button type="button" onClick={()=>move(n)}>
        <b>{name}</b><span>{summary}</span><ChevronRight size={15} aria-hidden />
      </button>}
    </section>;
  const scope = selection.map(id => projects.find(p => p.id === id)?.name ?? "Projeto indisponível").join(", ");
  const match = results[scenario].match;
  const eligible = match === "yes" && !held && !issue && rule.mode !== "off";
  const outcome = held ? "Pausa geral ativa" : match === "no" ? "Esta regra não se aplica" : match === "unknown" ? "Conferir o alcance"
    : rule.mode === "off" ? "Regra desligada" : issue ? "Confira a configuração" : rule.mode === "ask" ? "Pedir sua aprovação" : "Ação automática";
  const testable = !!selection.length && !missing.length && !filters.some(k=>!rule.where[k]?.trim());
  return <dialog className="rule-editor" ref={ref} aria-labelledby="rule-title"
    onCancel={e=>{ e.preventDefault(); leave(); }} onKeyDown={e=>{ if(e.repeat && e.key==="Enter") e.preventDefault(); }}>
    {toolbar?.(next => leave(next))}
    <div className="auto-scroll">
      <div className="auto-body rule-form">
        <header>
          <button type="button" className="btn btn-ghost btn-small" aria-label="Voltar às regras" disabled={busy} onClick={()=>leave()}><BackIcon /></button>
          <h2 id="rule-title">{initial.id ? initial.name : rule.trigger==="weekday" ? "Criar um lembrete" : "Nova regra"}</h2>
          {!initial.id && <small>Começa desligada</small>}
          <button type="button" className="btn btn-ghost btn-small rule-test" disabled={!testable || busy || !!confirm} onClick={()=>toggleTest(!tested)}>
            <PlayIcon />{tested ? "Editar" : "Simular"}
          </button>
        </header>
        {confirm && <div className="rule-confirm" role="alert">
          <span>{confirm.text}</span>
          <button className="btn btn-small btn-ghost" autoFocus onClick={cancelConfirm}>{confirm.kind==="discard" ? "Continuar editando" : "Voltar"}</button>
          <button className="btn btn-small btn-primary" onClick={()=>{setConfirm(undefined);confirm.proceed();}}>{confirm.kind==="discard" ? "Descartar" : "Continuar"}</button>
        </div>}
        {tested ? <div className="rule-sample" inert={!!confirm}>
          <label>Simular com exemplo
            <select aria-label="Cenário" value={scenario} onChange={e=>setScenario(Number(e.target.value))}>
              {sample.map((x,i)=><option key={x.key} value={i}>{x.key}{caps.me && x.pdd ? " · "+x.pdd : ""}</option>)}
            </select>
          </label>
          <blockquote>{projects.find(p => p.id === selection[0])?.name} · {sample[scenario].branch} · {triggers[rule.trigger][0]}
            {filters.map(k=><p key={k}>{fields[k]} · {sample[scenario][k==="prefix"?"branch":k] ?? "desconhecido"}</p>)}
          </blockquote>
          <div className="rule-outcome" role="status">
            <h3>{outcome}</h3>
            <p>{results.filter(r=>r.match==="yes").length} de {results.length} correspondem às condições.</p>
            <p>{eligible ? actions[rule.action] : held ? "Nada roda automaticamente durante a pausa." : issue ?? "Nenhuma ação por esta regra."}</p>
            {eligible && rule.action==="sessionRequest" && <><p>Confira o pedido e a sessão antes de enviar.</p><blockquote>{rule.instructions}</blockquote></>}
          </div>
          <footer><p>Exemplo fictício. Sem consulta, envio, histórico ou tokens.</p>
            <button className="btn btn-ghost btn-small" onClick={()=>toggleTest(false)}>Voltar à regra</button>
          </footer>
        </div> : <div inert={!!confirm || busy}>
          {stage(0, "Quando", triggers[rule.trigger][0], <GitPullRequest size={17} />, <>
            {!initial.id && rule.trigger!=="weekday" && <div className="rule-start" role="group" aria-label="Começar de">
              <span>Começar de</span>
              {(Object.keys(templates) as Template[]).filter(k=>caps.me || !isCard(k)).map(k=>
                <button key={k} type="button" className="btn btn-quiet btn-small" aria-pressed={template===k}
                  onClick={()=>template===k ? replace(blankRule(),"") : replace(templateRule(k),k)}>{templates[k]}</button>)}
            </div>}
            <label className="rule-field rule-name">Nome da regra
              <input placeholder="Ex. Pedir um plano" maxLength={80} value={rule.name} onChange={e=>update({name:e.target.value})}/>
            </label>
            <label className="rule-field">Evento
              <select value={rule.trigger} onChange={e=>replace({...blankRule(e.target.value as Trigger),name:rule.name},"")}>
                {groups.map(([id,name,list])=>{
                  const shown=list.filter(k=>caps.me || !isCard(k));
                  return !!shown.length && <optgroup key={id} label={name}>{shown.map(k=><option key={k} value={k}>{triggers[k][0]}</option>)}</optgroup>;
                })}
              </select>
            </label>
            {rule.trigger==="weekday" && <><input type="time" aria-label="Hora local" value={rule.localTime} onChange={e=>update({localTime:e.target.value,zone:localZone()})}/>
            <p>{nextLabel(weekdays,rule.localTime,localZone())} · {localZone()} · Lembrete no Precisa de você com o app aberto.</p></>}
          </>)}
          {stage(1, "Onde", [scope || "Selecionar projetos", whereText(rule.where)].filter(Boolean).join(" · "), <FolderIcon />, <>
            <div className="rule-projects" role="group" aria-label="Projetos">
              {projects.map(p=><button key={p.id} type="button" aria-pressed={selection.includes(p.id)} onClick={()=>
                update({projectIds:selection.includes(p.id) ? selection.filter(id=>id!==p.id) : [...selection,p.id]})}>
                <Monogram project={p} size={18}/>{p.name}{selection.includes(p.id) && <CheckIcon />}</button>)}
              {missing.map(id=><button key={id} onClick={()=>update({projectIds:selection.filter(v=>v!==id)})}>Remover projeto indisponível</button>)}
              {!projects.length && <small>Adicione um projeto na lateral.</small>}
            </div>
            {available.length>0 && <section>
              <h3>Só se <small>opcional; todas precisam valer</small></h3>
              {filters.map(key=><div key={key} className="rule-filter">
                <select aria-label={"Condição " + fields[key]} value={key} onChange={e=>{
                  const where={...rule.where}; delete where[key]; update({where:{...where,[e.target.value]:""}});
                }}>{[key,...unused].map(k=><option key={k} value={k}>{fields[k]}</option>)}</select>
                <small>{key==="prefix"?"começa com":"é"}</small>
                <input aria-label={fields[key]} maxLength={120} placeholder={{pdd:"PI-81",prefix:"fix/",label:"api",author:"ana",target:"develop",status:"Return QA"}[key]}
                  value={rule.where[key]} onChange={e=>update({where:{...rule.where,[key]:e.target.value}})}/>
                <button className="icon-btn" aria-label={"Remover " + fields[key]} onClick={()=>{
                  const where={...rule.where}; delete where[key]; update({where});
                }}><CloseIcon /></button>
              </div>)}
              {!!unused.length && <button className="report-link" type="button" onClick={()=>update({where:{...rule.where,[unused[0]]:""}})}><PlusIcon />Adicionar condição</button>}
            </section>}
          </>)}
          {stage(2, "Ação", actions[rule.action], <Sparkles size={17} />, <>
            <div className="rule-action">
              <label className="rule-field">O que fazer
                <select value={rule.action} onChange={e=>{
                  const action=e.target.value as Action;
                  update({action, instructions:"", profileId:action==="privateReview" ? "review" : "", comparePrevious:false});
                }}>{possible.map(k=><option key={k} value={k}>{actions[k]}</option>)}</select>
              </label>
              {rule.action==="privateReview" && <select aria-label="Perfil" value={rule.profileId} onChange={e=>update({profileId:e.target.value})}>
                {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
            </div>
            {rule.action==="sessionRequest" && <label className="rule-field">Pedido ao Claude
              <textarea rows={2} value={rule.instructions} maxLength={1000}
                placeholder="Pedido editável antes de enviar" onChange={e=>update({instructions:e.target.value.replace(/[\r\n]+/g," ")})}/>
            </label>}
            {rule.action==="privateReview" && <>
              <textarea aria-label="Instruções da revisão" placeholder="Instruções da revisão" rows={3} maxLength={4000} value={rule.instructions} onChange={e=>update({instructions:e.target.value})}/>
              <label className="check"><input type="checkbox" checked={rule.comparePrevious} onChange={e=>update({comparePrevious:e.target.checked})}/>Comparar com a versão anterior, se houver</label>
            </>}
          </>)}
          {locked && <p>Desligue a regra antes de editar. Para alterar o modo, volte à seção.</p>}
          <p aria-live="polite">{failure || (step===2 && (
            invalid || issue || (rule.trigger==="weekday" ? "O lembrete chega a Precisa de você com o Maestro aberto. Sem envio à sessão."
            : rule.action==="privateReview" ? "Automático após ativação. Até 3 usos automáticos de modelo por dia, incluindo redações. Nenhuma publicação."
            : (rule.trigger==="reviewRequested" || rule.trigger==="newRevision") ? "Em Perguntar, consulta a cada 5 min. A análise depende do seu clique."
            : rule.trigger==="base" ? "Escolha o modo ao ativar. Perguntar sugere a atualização nos Detalhes. Automático também avisa em Tarefas e em Precisa de você."
            : rule.trigger==="merged" ? "Mostra o aviso no cartão. A limpeza exige seu clique e confirmação."
            : "Em Perguntar, a regra substitui a preferência global para estes itens. Nenhum envio automático.")
          ))}</p>
          {!caps.gitlab && <p>Conecte o GitLab para salvar na sua conta.</p>}
          <footer>
            <p>{locked ? MODES[rule.mode] : dirty ? "Alterações pendentes" : "Ao ligar, você confere o alcance e o efeito."}</p>
            <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={()=>leave()}>{locked ? "Voltar" : "Cancelar"}</button>
            {step < 2 ? <button className="btn btn-accent btn-small" onClick={()=>move(step+1)}>Continuar <ForwardIcon /></button>
              : !locked && <button type="button" className="btn btn-accent btn-small" disabled={!!invalid || busy || !caps.gitlab || !!confirm || (!!initial.id && !dirty)}
                onClick={()=>void save()}>{busy ? "Salvando…" : initial.id ? "Salvar regra" : "Criar desligada"}</button>}
          </footer>
        </div>}
      </div>
    </div>
  </dialog>;
}
