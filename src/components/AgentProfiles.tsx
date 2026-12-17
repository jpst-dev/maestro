import { useState } from "react";
import { readProfiles, type AgentProfile } from "../lib/agentProfiles";
import { EFFORTS, MODELS } from "../lib/model";
import { PlusIcon } from "./Icons";

type Props = { profiles: AgentProfile[]; onChange: (profiles: AgentProfile[]) => void };

export function AgentProfiles({ profiles, onChange }: Props) {
  const [selected, setSelected] = useState(profiles[0]?.id);
  const [confirm, setConfirm] = useState<"delete" | "restore" | null>(null);
  const current = profiles.find(p => p.id === selected) ?? profiles[0];
  const select = (id: string) => {
    setSelected(id);
    setConfirm(null);
  };
  const update = (patch: Partial<AgentProfile>) =>
    onChange(profiles.map(p => p.id === current.id ? { ...p, ...patch } : p));
  const create = (copy?: AgentProfile) => {
    const id = crypto.randomUUID();
    const name = copy ? copy.name + " (cópia)" : "Novo perfil";
    onChange([...profiles, { model: "", effort: "", instructions: "", ...copy, id, name }]);
    select(id);
  };
  const apply = () => {
    const defaults = readProfiles(undefined);
    const next = confirm === "delete" ? profiles.filter(p => p !== current)
      : [...defaults, ...profiles.filter(p => !defaults.some(d => d.id === p.id))];
    onChange(next);
    select(next[0]?.id ?? "");
  };

  return (
    <div className="dialog-section profiles-editor">
      <p className="muted small">Escolha um perfil em Nova tarefa para orientar o primeiro pedido. As permissões e automações continuam nas configurações da sessão.</p>
      <div className="profiles-list">
        {profiles.map(p => (
          <button type="button" className="btn btn-ghost" aria-pressed={p === current} key={p.id} onClick={() => select(p.id)}>
            {p.name || "Sem nome"}
          </button>
        ))}
        <button type="button" className="btn btn-ghost" onClick={() => create()}><PlusIcon /> Novo perfil</button>
      </div>
      {current && (
        <div className="profile-fields" key={current.id}>
          <label htmlFor="profile-name">Nome do perfil</label>
          <input id="profile-name" value={current.name} maxLength={60} onChange={e => update({ name: e.target.value })} />
          {!current.name.trim() && <p className="warning-text small">Informe um nome para salvar o perfil.</p>}
          <div className="task-launch task-launch-2">
            <label>Modelo
              <select aria-label="Modelo do perfil" value={current.model} onChange={e => update({ model: e.target.value })}>
                <option value="">Padrão da sessão</option>
                {MODELS.map(m => <option key={m.alias} value={m.alias}>{m.label}</option>)}
              </select>
            </label>
            <label>Esforço
              <select aria-label="Esforço do perfil" value={current.effort} onChange={e => update({ effort: e.target.value })}>
                <option value="">Padrão da sessão</option>
                {EFFORTS.map(e => <option key={e.level} value={e.level}>{e.label}</option>)}
              </select>
            </label>
          </div>
          <label htmlFor="profile-instructions">Instruções do primeiro pedido</label>
          <textarea id="profile-instructions" className="task-request" rows={5} value={current.instructions}
            onChange={e => update({ instructions: e.target.value })} />
          <p className="small muted hint">Salvas neste dispositivo e enviadas ao Claude com o pedido. Evite credenciais e dados sensíveis.</p>
          <div className="profiles-list">
            <button type="button" className="btn btn-ghost" onClick={() => create(current)}>Duplicar</button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm("delete")}>Excluir</button>
          </div>
        </div>
      )}
      <div className="profiles-list">
        <button type="button" className="link-btn" onClick={() => setConfirm("restore")}>Restaurar sugestões</button>
      </div>
      {confirm && (
        <div className="note">
          {confirm === "delete" ? `Excluir o perfil “${current.name}”?` : "Restaurar os quatro perfis iniciais? Isso substitui as edições desses perfis e preserva os personalizados."}
          <div className="profiles-list">
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancelar</button>
            <button type="button" className="btn btn-accent" onClick={apply}>Confirmar</button>
          </div>
        </div>
      )}
    </div>
  );
}
