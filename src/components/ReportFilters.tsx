import { useEffect, useMemo, useRef, useState } from "react";
import { reportOptions, ReportError, type OptionGroup } from "../lib/reportApi";
import { codes, codeValid, commonSprints, freshTeam, optionNames, projectOptions, selectProjects, suggestedProjects, split, type ReportScope } from "../lib/reportFilters";
import { DropdownIcon, RefreshIcon, ReportIcon } from "./Icons";
import { Popover } from "./Popover";

type PickerProps = {
  value: string;
  choose: (team: string) => void;
  denied: () => void;
};

function TeamPicker({ value, choose, denied }: PickerProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [lists, setLists] = useState<Partial<Record<"teams" | "myTeams", string[]>>>({});
  const teams = all ? lists.teams : lists.myTeams;
  const [term, setTerm] = useState<string | null>(null);
  const [failure, setFailure] = useState("");
  const [index, setIndex] = useState(0);
  const loading = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const open = term !== null && !failure;
  const matches = (teams ?? []).filter(name => name.toLowerCase().includes(term?.trim().toLowerCase() ?? ""));
  const highlighted = matches[index];
  useEffect(() => {
    if (open) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, open]);
  const search = async (text: string, everyone = all, retry = false) => {
    setTerm(text);
    setIndex(0);
    if (loading.current || (failure && everyone === all && !retry)) return;
    setAll(everyone);
    setFailure("");
    const kind = everyone ? "teams" : "myTeams";
    if (lists[kind]) return;
    loading.current = true;
    try {
      const found = await reportOptions({ kind });
      if (!alive.current) return;
      const names = found.flatMap(g => g.value ? [g.value] : []).sort((a,b) => a.localeCompare(b, "pt-BR"));
      setLists(old => ({ ...old, [kind]:names }));
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ReportError && e.code === "denied") { setTerm(null); denied(); }
      else if (e instanceof ReportError && e.code === "timeout") setFailure("O ME.PRO demorou demais para listar os times. Aguarde um pouco.");
      else setFailure(e instanceof ReportError && e.code === "limited" ? e.message :
        "Não foi possível listar os times. Você pode digitar manualmente.");
    } finally { loading.current = false; }
  };
  const pick = (team: string) => {
    setTerm(null);
    choose(team);
  };
  return <div className="report-team" ref={anchor} onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setTerm(null);
  }}>
    <div className="report-team-label">
      <label htmlFor="report-team">Time</label>
      <button className="report-link" type="button" disabled={loading.current}
        onMouseDown={e => e.preventDefault()} onClick={() => {
          input.current?.focus();
          void search(term ?? "", !all);
        }}>{all ? "Ver meus times" : "Ver todos os times"}</button>
    </div>
    <div className="combo">
      <input id="report-team" ref={input} role="combobox" autoComplete="off" placeholder="Buscar time no ME.PRO"
        aria-expanded={open} aria-controls="report-team-list" aria-autocomplete="list"
        aria-activedescendant={open && highlighted ? "team-" + index : undefined}
        value={term ?? value} onClick={() => { if (!open) void search(""); }}
        onChange={e => void search(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape" && term !== null) { e.stopPropagation(); e.preventDefault(); setTerm(null); }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) void search("");
            else if (matches.length) setIndex(i => (i + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }
          if (e.key === "Enter" && term !== null) { e.preventDefault(); if (highlighted) pick(highlighted); }
        }} />
      <button type="button" className="combo-toggle" tabIndex={-1} aria-label={open ? "Fechar sugestões" : "Buscar times"}
        onMouseDown={e => e.preventDefault()} onClick={() => {
          input.current?.focus();
          if (open) setTerm(null); else void search("");
        }}><DropdownIcon /></button>
      {open && <Popover anchor={anchor} side="below-start" className="menu combo-list" role="listbox" id="report-team-list"
        aria-label={all ? "Todos os times com cards abertos" : "Times dos meus cards abertos"} style={{ width: anchor.current?.offsetWidth }} onClose={() => setTerm(null)}>
        <div className="combo-more muted small">{all ? "Times com cards abertos" : "Times dos meus cards abertos"}</div>
        <div ref={list} className="combo-scroll">
          {matches.map((team,i) => <button key={team} type="button" tabIndex={-1} role="option" id={"team-" + i}
            aria-selected={index === i} onMouseDown={e => e.preventDefault()} onClick={() => pick(team)}>{team}</button>)}
          {!matches.length && <p className="combo-more muted small">{loading.current ? "Buscando times…" : (all ? "Nenhum time encontrado. Você pode digitar manualmente." : "Nenhum time encontrado. Experimente ver todos os times.")}</p>}
        </div>
      </Popover>}
    </div>
    {failure && <p className="report-hint" role="status">{failure}{" "}
      <button type="button" className="report-link" onClick={() => {
        input.current?.focus();
        void search(term ?? "", all, true);
      }}>Tentar novamente</button>
    </p>}
  </div>;
}

type Props = {
  scope: ReportScope;
  change: (next: ReportScope) => void;
  personal: boolean;
  attention: boolean;
  busy: boolean;
  retry: boolean;
  ready: boolean;
  submit: () => void;
  denied: () => void;
};

export function ReportFilters({ scope, change, personal, attention, busy, retry, ready, submit, denied }: Props) {
  const [manual, setManual] = useState(false);
  const [byProject, setByProject] = useState(false);
  const [projects, setProjects] = useState(() => codes(scope));
  const [groups, setGroups] = useState<OptionGroup[]>([]);
  const sprints = useMemo(() => projectOptions(groups), [groups]);
  const [typeGroups, setTypeGroups] = useState<OptionGroup[]>([]);
  const [loading, setLoading] = useState("");
  const [note, setNote] = useState("");
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, []);
  const selected = codes(scope);
  const withSprint = !personal && !(attention && scope.all);
  const patch = (fields: Partial<ReportScope>) => change({ ...scope, ...fields });
  const stop = () => { sequence.current++; setLoading(""); setNote(""); };
  const failed = (e: unknown) => {
    if (e instanceof ReportError && e.code === "denied") denied();
    else setNote((e instanceof ReportError ? e.message : "Opções indisponíveis.") + " Você também pode digitar manualmente.");
  };
  const discover = async (team: string, fresh = false) => {
    const id = ++sequence.current;
    const base = fresh ? freshTeam(scope, team) : scope;
    if (fresh) { change(base); setProjects([]); setGroups([]); setByProject(false); }
    setTypeGroups([]); setNote("");
    setLoading(personal ? "Buscando projetos…" : "Buscando projetos e sprints…");
    try {
      const rows = await reportOptions(personal ? { kind:"myProjects" } : { kind:"sprints", team });
      if (id !== sequence.current) return;
      const lists = projectOptions(rows);
      const found = Object.keys(lists);
      const prior = codes(base);
      const chosen = suggestedProjects(prior, found);
      const missing = prior.filter(p => !found.includes(p));
      // Atualizar listas preserva a seleção, inclusive se a sprint já não tiver cards abertos.
      setProjects([...new Set([...found,...prior])]);
      setGroups(rows);
      if (!found.length) { setNote("Nenhum projeto com cards abertos. Confira os filtros ou digite os códigos manualmente."); return; }
      if (missing.length) setNote("Confira os projetos que não apareceram na lista atual (" + missing.join(", ") + ").");
      const next = selectProjects(base, chosen);
      change(next);
      setByProject(new Set(chosen.map(p => next.sprints[p]).filter(Boolean)).size > 1);
    } catch (e) { if (id === sequence.current) failed(e); }
    finally { if (id === sequence.current) setLoading(""); }
  };

  const toggle = (project: string) => {
    const add = !selected.includes(project);
    change(selectProjects(scope, projects.filter(p => p === project ? add : selected.includes(p))));
  };
  const types = optionNames(typeGroups, selected);
  const loadTypes = async () => {
    const id = ++sequence.current;
    setNote(""); setLoading("Buscando tipos…");
    try {
      const rows = await reportOptions(personal ? { kind:"myTypes" } : { kind:"types", team:scope.team });
      if (id !== sequence.current) return;
      setTypeGroups(rows);
      if (!optionNames(rows,selected).length) setNote("O ME.PRO não informou os tipos. Preencha o campo manualmente.");
    } catch (e) { if (id === sequence.current) failed(e); }
    finally { if (id === sequence.current) setLoading(""); }
  };

  const shared = commonSprints(selected, sprints, groups);
  const values = selected.map(p => scope.sprints[p] ?? "");
  const current = new Set(values).size === 1 ? values[0] : "";
  const different = selected.length > 1 && (byProject || new Set(values.filter(Boolean)).size > 1 || (!shared.length && !current));
  const stale = selected.filter(p => sprints[p] && scope.sprints[p] && !sprints[p].includes(scope.sprints[p]));
  const hasSelection = selected.length > 0 && selected.length <= 20 && selected.every(codeValid);
  const typeValues = split(scope.types);
  const sprintField = (project?: string) => {
    const options = project ? sprints[project] ?? [] : shared;
    const value = project ? scope.sprints[project] ?? "" : current;
    const update = (name: string) => patch({ sprints: project ? { ...scope.sprints, [project]: name } :
      Object.fromEntries(selected.map(code => [code, name])) });
    return <label key={project ?? "common"}>{project ? "Sprint · " + project : "Sprint"}
      {manual ? <input value={value} placeholder="Nome exato" onChange={e => update(e.target.value)} /> :
        <select value={value} onChange={e => update(e.target.value)}>
          <option value="" disabled>{options.length ? "Escolher sprint" : groups.length ? "Sem sprint visível" : "Atualize a lista ou digite"}</option>
          {value && !options.includes(value) && <option value={value}>{value}</option>}
          {options.map(name => <option key={name} value={name}>{name}</option>)}
        </select>}
    </label>;
  };
  return <form className="report-form" onSubmit={e => {
    e.preventDefault();
    if (ready && !loading && !busy) submit();
  }}>
    <fieldset disabled={busy}>
      <div className="report-pick-row">
        {!manual && !personal && <TeamPicker value={scope.team} choose={team => void discover(team, team !== scope.team)} denied={denied} />}
        {!manual && (personal || scope.team) && <button type="button" className="btn btn-primary btn-small"
          onClick={() => void discover(scope.team)} disabled={!!loading}>
          <RefreshIcon />{personal && !projects.length ? "Buscar projetos" : "Atualizar listas"}
        </button>}
        <button type="button" className="report-link" onClick={() => {
          stop();
          setManual(!manual);
          if (manual) { setProjects(codes(scope)); setGroups([]); setTypeGroups([]); }
        }}>{manual ? "Usar listas do ME.PRO" : "Digitar manualmente"}</button>
      </div>
      <fieldset disabled={!!loading}>
        {manual ? <div className="report-fields">
          {!personal && <label>Time<input value={scope.team} placeholder="Nome exato no ME.PRO"
            onChange={e => patch({ team:e.target.value })} /></label>}
          <label>Projetos do ME.PRO<input value={scope.projects} placeholder="Códigos separados por vírgula"
            onChange={e => patch({ projects:e.target.value })} /></label>
        </div> : projects.length > 0 && <div className="report-locations">
          <div className="report-field-heading">Onde estão os cards?</div>
          <p>{personal ? "Escolha os projetos do ME.PRO para conferir seus cards." :
            "Cada código identifica um projeto do ME.PRO. Marque onde buscar os cards do time."}</p>
          <div className="report-pills" role="group" aria-label="Projetos do ME.PRO">
            {projects.map(code => <label key={code}>
              <input type="checkbox" checked={selected.includes(code)} disabled={!selected.includes(code) && selected.length >= 20}
                onChange={() => toggle(code)} />{code}
            </label>)}
            {projects.length > 1 && projects.length <= 20 &&
              <button type="button" className="report-link" onClick={() =>
                change(selectProjects(scope, selected.length === projects.length ? [] : projects))}>
                {selected.length === projects.length ? "Desmarcar todos" : "Marcar todos"}
              </button>}
          </div>
        </div>}
        {attention && <label className="report-check"><input type="checkbox" checked={scope.all}
          onChange={e => patch({all:e.target.checked})} />Incluir todas as sprints dos projetos</label>}
        {withSprint && hasSelection && <>
          <div className="report-fields report-sprints">
            {manual || different ? selected.map(sprintField) : sprintField()}
            {!manual && selected.length > 1 && (!different || shared.length > 0) &&
              <button type="button" className="report-link" onClick={() => {
                setByProject(!different);
                if (different && !current) patch({ sprints: {} });
              }}>{different ? "Usar a mesma sprint" : "Escolher por projeto"}</button>}
          </div>
          {!manual && !!groups.length && !stale.length && <p className="report-hint">
            O ME.PRO não indica a sprint ativa. As opções com mais cards abertos aparecem primeiro.
          </p>}
          {!manual && stale.length > 0 && <p className="report-hint" role="status">
            A sprint salva não apareceu em {stale.join(", ")}. Confira a seleção antes de gerar.
          </p>}
        </>}
        <details className="report-advanced">
          <summary>Filtros avançados</summary>
          <div className="report-fields">
            <label className="report-short">Tipos de card<select value={scope.mode} onChange={e => patch({ mode: e.target.value as ReportScope["mode"] })}>
              <option value="exclude">Excluir</option><option value="include">Incluir apenas</option>
            </select></label>
            <label>Tipos separados por vírgula<input value={scope.types} onChange={e => patch({ types:e.target.value })} /></label>
            {!personal && <label className="report-days">Dias sem atualização<input type="number" min="1" max="365"
              value={scope.days || ""} onChange={e => patch({ days:Number(e.target.value) })} /></label>}
          </div>
          {!manual && hasSelection && <button className="report-link" type="button" onClick={loadTypes}>Buscar tipos no ME.PRO</button>}
          {!manual && types.length > 0 && <div className="report-pills">
            {types.map(type => <label key={type}><input type="checkbox" checked={typeValues.includes(type)}
              onChange={e => patch({ types:(e.target.checked ? [...typeValues,type] : typeValues.filter(t => t !== type)).join(", ") })} />{type}</label>)}
          </div>}
        </details>
      </fieldset>
    </fieldset>
    {note && <p role="status" className="report-hint">{note}</p>}
    {!busy && <div className="report-submit">
      {loading ? <><span role="status">{loading}</span><button className="btn btn-ghost btn-small" type="button" onClick={stop}>Cancelar</button></> :
        <><span>{ready ? "Confira a seleção antes de gerar." : !personal && !scope.team ? "Escolha o time para buscar seus projetos." :
          !hasSelection ? "Selecione pelo menos um projeto." : "Confira a sprint e os filtros avançados."}</span>
        <button className="btn btn-accent" type="submit" disabled={!ready}><ReportIcon />{retry ? "Tentar novamente" : "Gerar relatório"}</button></>}
    </div>}
  </form>;
}
