import { useLayoutEffect, useRef, useState } from "react";
import { composeReport } from "../lib/reportApi";
import type { ReportResult } from "../lib/teamReport";
import { exampleDrafts, previewRoutine, sourceKeys, type Brief, type Facts } from "../lib/routines";
import { AutomationIcon, EditIcon, CloseIcon, PrivateIcon, ReportIcon } from "./Icons";

type Props = {
  readCount?: number; initial?: boolean; opened?: () => void; result?: ReportResult;
  title: string; scope: string; facts: Facts; revision: string;
  model: string; effort: string; denied: () => void;
};
type Mode = "edit" | "sample" | "confirm" | "running" | "result";

function failure(code: unknown) {
  switch (code) {
    case "format": return "O formato da resposta não passou na verificação. Peça sugestões curtas, sem quantidades ou links.";
    case "changed": return "A leitura ou as configurações mudaram. Atualize o relatório.";
    case "busy": return "O Claude já está em uso. Aguarde a conclusão.";
    case "unsafe": return "Não foi possível confirmar o isolamento do Claude Code.";
    case "limited": return "O limite de leituras do ME.PRO foi atingido. Tente mais tarde.";
    case "timeout": case "incomplete": return "Não foi possível conferir novamente o relatório.";
    default: return "O Claude ficou indisponível ou a resposta não pôde ser conferida.";
  }
}

export function RoutineEditor({ readCount, initial, opened, result, title, scope, revision, facts, model, effort, denied }: Props) {
  const [open, setOpen] = useState(!!initial);
  const [mode, setMode] = useState<Mode>("edit");
  const [draft, setDraft] = useState(exampleDrafts[0].text);
  const [error, setError] = useState("");
  const [brief, setBrief] = useState<Brief | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<ReturnType<typeof composeReport> | null>(null);
  const instructions = useRef<HTMLTextAreaElement>(null);
  const busy = mode === "running";
  const locked = mode === "confirm" || busy || mode === "result";
  const sample = mode === "sample";
  const valid = !!draft.trim() && !draft.includes("\0");
  const cancel = () => {
    active.current?.cancel();
    active.current = null;
  };
  useLayoutEffect(() => {
    if (!open) return;
    const node = dialog.current!;
    node.showModal();
    opened?.();
    if (!brief) instructions.current?.focus();
    return () => { cancel(); node.close(); trigger.current?.focus(); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const panel = dialog.current?.querySelector("aside");
    if (panel) panel.scrollTop = 0;
    if (mode === "confirm" || mode === "result") panel?.focus();
    else if (busy) dialog.current?.querySelector<HTMLButtonElement>(".routine-stop")?.focus();
  }, [mode, open]);
  const edit = (value: string) => {
    setError("");
    setMode("edit");
    setDraft(value);
  };
  const back = () => {
    cancel();
    if (busy) setError("Texto não gerado. A geração foi cancelada.");
    setMode("edit");
    instructions.current?.focus();
  };
  const submit = async () => {
    if (active.current || mode !== "confirm" || !valid) return;
    setMode("running");
    const call = composeReport({ revision, model, effort, instructions:draft.trim() });
    active.current = call;
    try {
      const result = await call.promise;
      if (active.current !== call) return;
      setBrief(result);
      setMode("result");
    } catch (reason) {
      if (active.current !== call) return;
      if (reason === "denied") { denied(); return; }
      setError("Texto não gerado. " + failure(reason));
      setMode("edit");
    } finally {
      if (active.current === call) active.current = null;
    }
  };
  const output = sample ? previewRoutine(draft) : (brief?.lines ?? []).map(line => ({ ...line, count:facts[line.source] }));
  return <>
    <button ref={trigger} type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
      <EditIcon />{brief ? "Ver texto privado" : "Redigir com o Claude"}
    </button>
    {open && <dialog className="dialog routine-editor" ref={dialog} aria-labelledby="routine-title"
      onKeyDown={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); if (busy || mode === "confirm") back(); else setOpen(false); }}>
      <header>
        <AutomationIcon /><h2 id="routine-title">Redigir com o Claude</h2>
        <span className="spacer" /><span className="report-private"><PrivateIcon />Privado</span>
        <button className="icon-btn" aria-label="Fechar redação" disabled={busy}
          onClick={() => { if (mode === "confirm") back(); setOpen(false); }}><CloseIcon /></button>
      </header>
      <div className="routine-columns">
        <div className="routine-form">
          <div className="routine-origin"><ReportIcon /><strong>{title}</strong></div>
          <p>{scope}</p>
          <label htmlFor="routine-draft">Como o Claude deve escrever?</label>
          <div className="routine-examples">
            {exampleDrafts.map(d => <button type="button" key={d.name} disabled={locked}
              aria-pressed={draft === d.text} onClick={() => edit(d.text)}>{d.name}</button>)}
          </div>
          <textarea ref={instructions} id="routine-draft" rows={5} maxLength={1200} readOnly={locked}
            value={draft} onChange={e => edit(e.target.value)} />
          <p>O texto orienta o tom e o foco. Para mudar a seleção, volte aos filtros do relatório.</p>
          {!locked && <button type="button" className="btn btn-ghost btn-small" disabled={!valid}
            onClick={() => { setError(""); setMode("sample"); }}>Testar com exemplo</button>}
          {!locked && <span className="routine-note">Amostra local · Sem custo</span>}
        </div>
        <aside aria-live="polite" tabIndex={-1} aria-label="Redação privada">
          {error && <p role="alert">{error}</p>}
          {sample || mode === "result" ? <>
            <h3>{sample ? "Exemplo com dados fictícios" : "Texto privado"}</h3>
            <p>{sample ? "Prévia de formato. O texto livre só será interpretado pelo Claude ao gerar." :
              "Sugestões do Claude com contagens do Maestro. O texto fica só nesta leitura e é descartado ao sair ou atualizar."}</p>
            {brief && brief.omitted > 0 && <p className="report-hint" role="status">
              {brief.omitted === 1 ? "1 sugestão omitida" : brief.omitted + " sugestões omitidas"} por formato ou quantidade não verificada.
            </p>}
            {output.map(line => <div className="routine-line" key={line.source}>
              {sample || !result ? <strong>{line.source} · {line.count}</strong> :
                <details><summary>{line.source} · {line.count}</summary>
                  <p>{sourceKeys(result, line.source).join(", ")}</p></details>}
              {line.text}
            </div>)}
          </> : <>
            <h3>{busy ? "Gerando texto privado…" : mode === "confirm" ? "Autorizar o envio ao Claude?" : "Dados para a redação"}</h3>
            <p>{busy ? "Aguarde a verificação do relatório e a resposta do Claude." :
              mode === "confirm" ? "O Claude receberá suas instruções e estas contagens. Pode haver custo em tokens." :
              "Somente as contagens abaixo e suas instruções poderão ser enviadas ao Claude."}</p>
            {mode === "confirm" && <p>O Maestro confere o ME.PRO antes e depois da geração.
              {!!readCount && <> Estimativa de <strong>{2 * readCount} leituras</strong> no total, com base na última consulta.</>}
            </p>}
            <dl>{Object.entries(facts).map(([source, count]) =>
              <div key={source}><dt>{source}</dt><dd>{count}</dd></div>)}</dl>
            <p>Nomes, títulos, comentários e datas ficam de fora. Evite informações sensíveis nas instruções.</p>
            <p>O resultado fica neste relatório. Nada é publicado.</p>
          </>}
        </aside>
      </div>
      <div className="routine-bottom">
        <span>Manual · Claude {model || "padrão"} · Esforço {effort || "padrão"}</span>
        <span className="spacer" />
        {mode === "result" ? <>
          <button className="btn btn-ghost" onClick={() => { setBrief(null); back(); }}>Remover texto</button>
          <button className="btn btn-accent" onClick={() => setOpen(false)}>Voltar ao relatório</button>
        </> : busy ? <button className="btn btn-ghost routine-stop" onClick={back}>Cancelar geração</button> :
          mode === "confirm" ? <>
            <button className="btn btn-ghost" onClick={back}>Voltar</button>
            <button className="btn btn-accent" onClick={() => void submit()}>Autorizar e gerar</button>
          </> : <button className="btn btn-accent" disabled={!valid}
            onClick={() => { setError(""); setMode("confirm"); }}>Gerar texto</button>}
      </div>
    </dialog>}
  </>;
}
