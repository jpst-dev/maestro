import { useEffect, useRef, useState } from "react";
import { readProfiles, type AgentProfile } from "../lib/agentProfiles";
import { EFFORTS, MODELS } from "../lib/model";
import { PlusIcon } from "./Icons";
import { SettingsSheet } from "./SettingsSheet";
import { Bot, ChevronRight } from "lucide-react";

type Props = { profiles: AgentProfile[]; onChange: (profiles: AgentProfile[]) => void };

/** O que o perfil muda, em uma linha: modelo, esforço e o começo das instruções. */
export function profileSummary(p: AgentProfile): string {
  const model = MODELS.find((m) => m.alias === p.model)?.label;
  const effort = EFFORTS.find((e) => e.level === p.effort)?.label;
  const text = p.instructions.trim().split("\n")[0];
  return [model, effort && `Esforço ${effort.toLowerCase()}`, text].filter(Boolean).join(" · ") || "Sem instruções";
}

/** Configurações › Agentes e perfis: uma linha por perfil; o formulário usa o mesmo salvamento automático. */
export function AgentProfiles({ profiles, onChange }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"delete" | "restore" | null>(null);
  const list = useRef<HTMLElement>(null);
  // Perfil novo ou duplicado: abre com o nome pronto para trocar.
  const [created, setCreated] = useState<string | null>(null);
  useEffect(() => {
    if (created) list.current?.querySelector<HTMLInputElement>("#profile-name")?.select();
  }, [created]);
  const toggle = (id: string | null) => {
    setOpen(id);
    setConfirm(null);
  };
  const update = (id: string, patch: Partial<AgentProfile>) => onChange(profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const create = (copy?: AgentProfile) => {
    const id = crypto.randomUUID();
    onChange([...profiles, { model: "", effort: "", instructions: "", ...copy, id, name: copy ? copy.name.slice(0, 52) + " (cópia)" : "Novo perfil" }]);
    toggle(id);
    setCreated(id);
  };
  /** O botão que tinha o foco saiu da tela: o foco vai para o título do grupo. */
  const focusTitle = () => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>("h3")?.focus());
  const remove = (id: string) => {
    onChange(profiles.filter((p) => p.id !== id));
    toggle(null);
    focusTitle();
  };
  const restore = () => {
    const defaults = readProfiles(undefined);
    onChange([...defaults, ...profiles.filter((p) => !defaults.some((d) => d.id === p.id))]);
    toggle(null);
    focusTitle();
  };

  return (
    <section className="set-group" ref={list}>
      <div className="pref-heading"><h3 className="set-group-title" tabIndex={-1}>Perfis</h3>
        <button type="button" id="new-profile" className="link-btn" onClick={() => create()}><PlusIcon /> Novo perfil</button>
      </div>
      <div className="set-rows">
        {profiles.map((p) => {
          const name = p.name.trim() || "Sem nome";
          return (
            <div key={p.id}>
              <button type="button" className="pref-line" id={"profile-" + p.id} aria-label={"Editar o perfil " + name}
                aria-haspopup="dialog" onClick={() => toggle(p.id)}>
                <Bot size={18} /><span><b>{name}</b><small className="set-clip">{profileSummary(p)}</small></span><ChevronRight size={16} />
              </button>
              {open === p.id && (
                <SettingsSheet title={name} icon={<Bot size={18} />} open onClose={() => confirm ? setConfirm(null) : toggle(null)}>
                  <p className="set-hint">Salvamento automático para novas tarefas. As sessões abertas continuam como estão.</p>
                  <label htmlFor="profile-name">Nome do perfil</label>
                  <input id="profile-name" value={p.name} maxLength={60} onChange={(e) => update(p.id, { name: e.target.value })} />
                  {!p.name.trim() && <p className="warning-text small hint">Informe um nome para salvar o perfil.</p>}
                  <div className="task-launch task-launch-2">
                    <label>
                      Modelo
                      <select aria-label="Modelo do perfil" value={p.model} onChange={(e) => update(p.id, { model: e.target.value })}>
                        <option value="">Padrão da sessão</option>
                        {MODELS.map((m) => <option key={m.alias} value={m.alias}>{m.label}</option>)}
                      </select>
                    </label>
                    <label>
                      Esforço
                      <select aria-label="Esforço do perfil" value={p.effort} onChange={(e) => update(p.id, { effort: e.target.value })}>
                        <option value="">Padrão da sessão</option>
                        {EFFORTS.map((e) => <option key={e.level} value={e.level}>{e.label}</option>)}
                      </select>
                    </label>
                  </div>
                  <label htmlFor="profile-instructions">Instruções</label>
                  <textarea id="profile-instructions" className="task-request" rows={5} value={p.instructions} onChange={(e) => update(p.id, { instructions: e.target.value })} />
                  <p className="small muted hint">Vão com o primeiro pedido. Não coloque senhas nem tokens aqui.</p>
                  {confirm === "delete" ? (
                    <Confirm text={`Excluir o perfil “${name}”?`} action="Excluir" onConfirm={() => remove(p.id)} onCancel={() => setConfirm(null)} />
                  ) : (
                    <div className="set-buttons">
                      <button type="button" className="btn btn-small btn-ghost" onClick={() => create(p)}>Duplicar</button>
                      <button type="button" className="btn btn-small btn-ghost" onClick={() => setConfirm("delete")}>Excluir</button>
                    </div>
                  )}
                <button type="button" className="btn btn-accent" onClick={() => toggle(null)} disabled={!!confirm}>Fechar</button>
                </SettingsSheet>
              )}
            </div>
          );
        })}
      </div>
      {confirm === "restore" ? (
        <Confirm text="Restaurar os quatro perfis iniciais? As edições deles são substituídas. Os perfis que você criou continuam." action="Restaurar" onConfirm={restore} onCancel={() => setConfirm(null)} />
      ) : (
        <div className="set-buttons">
          {!profiles.length && <span className="muted small">Nenhum perfil.</span>}
          <button type="button" className="btn btn-small btn-ghost" onClick={() => { setOpen(null); setConfirm("restore"); }}>Restaurar sugestões</button>
        </div>
      )}
    </section>
  );
}

function Confirm(p: { text: string; action: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="set-confirm" role="alertdialog" aria-label={p.action} onKeyDown={(e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      p.onCancel();
    }}>
      <p>{p.text}</p>
      <div className="set-buttons">
        <button type="button" className="btn btn-small btn-ghost" autoFocus onClick={p.onCancel}>Cancelar</button>
        <button type="button" className="btn btn-small btn-accent" onClick={p.onConfirm}>{p.action}</button>
      </div>
    </div>
  );
}
