import { localZone, nextLabel, weekdays } from "../lib/routineSchedule";
import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import type { AgentProfile } from "../lib/agentProfiles";
import {
  actions, activationIssue, blankRule, fields, fieldsFor, groups, invalidDraft, isCard, previewRule, templateRule, templates, triggers,
  type Action, type Field, type Rule, type RuleCaps, type RuleEvent, type Template, type Trigger,
} from "../lib/rulePolicy";
import { CheckIcon, CloseIcon, PlusIcon } from "./Icons";
import { Monogram } from "./Monogram";

type Props = {
  initial:Rule; projects:Project[]; profiles:AgentProfile[]; caps:RuleCaps; onClose:()=>void; onSave:(draft:Rule)=>Promise<void>;
};

function examples(rule:Rule, projects:Project[]): RuleEvent[] {
  const projectId = rule.projectIds[0] ?? projects[0]?.id ?? "";
  const trigger = rule.trigger;
  const data = { projectId, trigger, target:"develop" };
  return [
    { ...data, key:"!4821", branch:"fix/login", label:["api"], author:"ana", status:"Return QA", pdd:"PI-81" },
    { ...data, key:"!4822", branch:"feat/export", label:["web"], author:"leo", status:"In Review", pdd:"PI-90" },
    { ...data, key:"!4823", branch:"fix/tax", label:["api"], author:"ana", status:"In Development" },
  ];
}

export function RuleEditor({initial,projects,profiles,caps,onClose,onSave}:Props) {
  const ref=useRef<HTMLDialogElement>(null);
  const [rule,setRule]=useState(initial);
  const [tested,test]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failure,fail]=useState("");
  const [confirm,setConfirm]=useState<{ text:string; proceed:()=>void }>();
  const [template,choose]=useState<Template | "">("");
  const dirty=JSON.stringify(rule)!==JSON.stringify(initial);
  const update=(patch:Partial<Rule>)=>{ setRule({...rule,...patch}); test(false); fail(""); };
  const leave=()=>{
    if (busy) return;
    if (confirm) { setConfirm(undefined); return; }
    if (dirty) setConfirm({text:"Descartar as mudanças desta regra?",proceed:onClose});
    else onClose();
  };
  useEffect(()=>{ref.current?.showModal();},[]);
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
    if (invalid || busy || !caps.gitlab) return;
    setBusy(true);
    try {
      await onSave({...rule, zone:rule.trigger==="weekday"?localZone():undefined, name:rule.name.trim(), mode:"off", remoteIds:[]});
      onClose();
    } catch (err) {
      fail(typeof err==="string" ? err : "Não foi possível salvar. Confira a conexão.");
      setBusy(false);
    }
  };
  const replace=(next:Rule, model:Template | "")=>{
    const proceed=()=>{
      choose(model);
      update({...next,id:rule.id,version:rule.version,projectIds:selection});
    };
    if (filters.length || rule.instructions || rule.comparePrevious || rule.localTime || (model && rule.name)) {
      setConfirm({text:"Substituir o conteúdo da regra? Remover condições pode incluir mais itens. Os projetos serão mantidos.",proceed});
    } else proceed();
  };
  return <dialog className="dialog rule-editor" ref={ref} aria-labelledby="rule-title"
    onCancel={e=>{ e.preventDefault(); leave(); }}>
    <header>
      <h2 id="rule-title">{initial.id ? "Editar regra" : rule.trigger==="weekday" ? "Criar um lembrete" : "Montar uma regra"}</h2>
      <span className="spacer" />
      <button type="button" className="icon-btn" aria-label="Fechar" disabled={busy} onClick={leave}><CloseIcon /></button>
    </header>
    {confirm && <div className="rule-confirm" role="alert">
      <span>{confirm.text}</span>
      <button className="btn btn-small" autoFocus onClick={()=>setConfirm(undefined)}>Voltar</button>
      <button className="btn btn-small btn-primary" onClick={()=>{setConfirm(undefined);confirm.proceed();}}>Continuar</button>
    </div>}
    <div className="rule-columns" inert={!!confirm || busy}>
      <div className="rule-form">
        {!initial.id && rule.trigger!=="weekday" && <div className="rule-start" role="group" aria-label="Começar de">
          <span>Começar de</span>
          {(Object.keys(templates) as Template[]).filter(k=>caps.me || !isCard(k)).map(k=>
            <button key={k} type="button" className="btn btn-quiet btn-small" aria-pressed={template===k}
              onClick={()=>template===k ? replace(blankRule(),"") : replace(templateRule(k),k)}>{templates[k]}</button>)}
        </div>}
        <div className="rule-name">
          <input autoFocus aria-label="Nome da regra" placeholder="Nome da regra" maxLength={80} value={rule.name} onChange={e=>update({name:e.target.value})}/>
        </div>
        <section>
          <h3>Quando</h3>
          <select aria-label="Gatilho" value={rule.trigger} onChange={e=>replace({...blankRule(e.target.value as Trigger),name:rule.name},"")}>
            {groups.map(([id,name,list])=>{
              const shown=list.filter(k=>caps.me || !isCard(k));
              return !!shown.length && <optgroup key={id} label={name}>{shown.map(k=><option key={k} value={k}>{triggers[k][0]}</option>)}</optgroup>;
            })}
          </select>
          {rule.trigger==="weekday" && <><input type="time" aria-label="Hora local" value={rule.localTime} onChange={e=>update({localTime:e.target.value,zone:localZone()})}/>
          <p>{nextLabel(weekdays,rule.localTime,localZone())} · {localZone()} · Lembrete no Precisa de você com o app aberto.</p></>}
        </section>
        <section>
          <h3>Onde</h3>
          <div className="rule-projects" role="group" aria-label="Projetos">
            {projects.map(p=><button key={p.id} type="button" aria-pressed={selection.includes(p.id)} onClick={()=>
              update({projectIds:selection.includes(p.id) ? selection.filter(id=>id!==p.id) : [...selection,p.id]})}>
              <Monogram project={p} size={18}/>{p.name}{selection.includes(p.id) && <CheckIcon />}</button>)}
            {missing.map(id=><button key={id} onClick={()=>update({projectIds:selection.filter(v=>v!==id)})}>Remover projeto indisponível</button>)}
            {!projects.length && <small>Adicione um projeto na lateral.</small>}
          </div>
        </section>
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
        <section>
          <h3>Então</h3>
          <div className="rule-action">
            <select aria-label="Ação" value={rule.action} onChange={e=>{
              const action=e.target.value as Action;
              update({action, instructions:"", profileId:action==="privateReview" ? "review" : "", comparePrevious:false});
            }}>{possible.map(k=><option key={k} value={k}>{actions[k]}</option>)}</select>
            {rule.action==="privateReview" && <select aria-label="Perfil" value={rule.profileId} onChange={e=>update({profileId:e.target.value})}>
              {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
          </div>
          {rule.action==="sessionRequest" && <textarea rows={2} aria-label="Pedido à sessão" value={rule.instructions} maxLength={1000}
            placeholder="Pedido editável antes de enviar" onChange={e=>update({instructions:e.target.value.replace(/[\r\n]+/g," ")})}/>}
          {rule.action==="privateReview" && <>
            <textarea aria-label="Instruções da revisão" placeholder="Instruções da revisão" rows={3} maxLength={4000} value={rule.instructions} onChange={e=>update({instructions:e.target.value})}/>
            <label className="check"><input type="checkbox" checked={rule.comparePrevious} onChange={e=>update({comparePrevious:e.target.checked})}/>Comparar com a versão anterior, se houver</label>
          </>}
        </section>
      </div>
      <aside>
        <h3>Prévia da regra</h3>
        <p>{selection.length ? selection.length===1 ? "1 projeto" : selection.length+" projetos" : "Nenhum projeto selecionado"} · {filters.length} {filters.length===1?"condição":"condições"}</p>
        <button className="btn btn-primary" type="button" disabled={!selection.length || !!missing.length || filters.some(k=>!rule.where[k]?.trim())} onClick={()=>test(true)}>Testar com exemplos</button>
        <small>Amostra fictícia · Sem consultas nem tokens</small>
        {tested && <div className="rule-sample" role="status">
          <strong>{results.filter(x=>x.match==="yes").length} de {results.length} correspondem</strong>
          <p>{projects.find(p=>p.id===selection[0])?.name} · {actions[rule.action]}</p>
          {results.map((r,i)=><div key={r.key} data-match={r.match}>
            <b>{r.key} · {r.match==="yes" ? "Corresponde" : r.match==="unknown" ? "Conferir" : "Fora da regra"}</b>
            <small>{filters.length ? filters.map(k=>fields[k]+" "+(sample[i][k==="prefix"?"branch":k] ?? "desconhecido")).join(" · ") : sample[i].branch}</small>
          </div>)}
        </div>}
        <p aria-live="polite">{failure || invalid || issue || (rule.action==="privateReview" ? "Automático após ativação. Até 3 análises privadas por dia, somadas todas as regras. Nenhuma publicação."
          : rule.trigger==="reviewRequested" ? "Em Perguntar, consulta a cada 5 min. A análise depende do seu clique."
          : rule.trigger==="base" ? "Escolha o modo ao ativar. Perguntar sugere a atualização nos Detalhes. Automático também avisa em Tarefas e em Precisa de você."
          : rule.trigger==="merged" ? "Mostra o aviso no cartão. A limpeza exige seu clique e confirmação."
          : "Em Perguntar, a regra substitui a preferência global para estes itens. Nenhum envio automático.")}</p>
        {!caps.gitlab && <p>Conecte o GitLab para salvar na sua conta.</p>}
      </aside>
    </div>
    <footer>
      <p>A regra fica desligada. Ao ligar, você confere o alcance e o efeito.</p>
      <button type="button" className="btn btn-quiet" disabled={busy} onClick={leave}>Cancelar</button>
      <button type="button" className="btn btn-accent" disabled={!!invalid || busy || !caps.gitlab || !!confirm}
        onClick={()=>void save()}>{busy ? "Salvando…" : initial.id ? "Salvar" : "Criar desligada"}</button>
    </footer>
  </dialog>;
}
