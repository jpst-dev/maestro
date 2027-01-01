import { useEffect, useRef, useState, type ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  diagnosticsText, hasSensitiveData, invoke, supportText,
  type EnvReport, type IntegrationStatus, type SupportKind,
} from "../lib/diagnostics";
import { SettingsSheet } from "./SettingsSheet";
import { Row } from "./SettingRow";

type Props = {
  version: string;
  onPending?: (pending: boolean) => void;
  integrations: IntegrationStatus;
  /** Linhas depois dos registros (configuração inicial). */
  children?: ReactNode;
};

const KINDS: { kind: SupportKind; label: string; hint: string; action: string }[] = [
  { kind: "problem", label: "Relatar um problema", hint: "Pode levar um diagnóstico sem nomes, código ou tokens.", action: "Relatar…" },
  { kind: "suggestion", label: "Sugerir uma melhoria", hint: "Conte o que facilitaria o seu dia.", action: "Sugerir…" },
  { kind: "diagnostic", label: "Gerar um diagnóstico", hint: "Versões, login e conexões configuradas neste computador.", action: "Gerar…" },
];

/** Configurações › Suporte: cada pedido conserva a sua própria edição. O app monta o texto; quem envia é a pessoa. */
export function SupportCenter({ version, integrations, children, onPending }: Props) {
  const [kind, setKind] = useState<SupportKind | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<SupportKind, boolean>>>({});
  const pending = Object.values(drafts).some(Boolean);
  useEffect(() => onPending?.(pending), [pending, onPending]);
  const [logError, setLogError] = useState(false);

  async function openLogs() {
    setLogError(false);
    try {
      await revealItemInDir(await invoke<string>("log_path"));
    } catch {
      setLogError(true);
    }
  }

  return (
    <section className="set-group">
      <h3 className="set-group-title">Ajuda e diagnóstico <small>Você decide o que compartilhar</small></h3>
      <div className="set-rows">
        {KINDS.map((k) => (
          <Row key={k.kind} label={k.label} hint={k.hint} body={(kind === k.kind || drafts[k.kind]) && (
            <SettingsSheet title={k.label} open={kind === k.kind} onClose={() => setKind(null)}>
              <SupportForm kind={k.kind} active={kind === k.kind} version={version} integrations={integrations}
                onPending={value => setDrafts(current => current[k.kind] === value ? current : { ...current, [k.kind]: value })} />
            </SettingsSheet>
          )}>
            <button type="button" id={({ problem: "bug", suggestion: "suggestion", diagnostic: "diagnostics" })[k.kind]} className="btn btn-small btn-ghost" aria-haspopup="dialog"
              onClick={() => setKind(kind === k.kind ? null : k.kind)}>
              {k.action}
            </button>
          </Row>
        ))}
        <Row label="Registros do app" hint={logError
          ? <span role="alert" className="error">Não foi possível abrir a pasta dos registros.</span>
          : "Podem ter informações privadas. Revise o arquivo antes de compartilhar."}>
          <button type="button" className="btn btn-small btn-ghost" id="logs" onClick={openLogs}>Abrir a pasta</button>
        </Row>
        {children}
      </div>
    </section>
  );
}

function SupportForm({ kind, version, integrations, active, onPending }: { active: boolean; onPending: (pending: boolean) => void; kind: SupportKind; version: string; integrations: IntegrationStatus }) {
  const [description, setDescription] = useState("");
  const [include, setInclude] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = busy || (copyState !== "copied" && !!(description || preview));
  useEffect(() => { onPending(pending); }, [pending]);
  useEffect(() => { if (active) field.current?.focus(); }, [active]);
  const diagnostic = kind === "diagnostic";
  const sensitive = hasSensitiveData(preview ?? (diagnostic ? "" : description));

  async function prepare() {
    setBusy(true);
    let report = "";
    if (diagnostic || include) {
      const env = await invoke<EnvReport>("env_check").catch(() => null);
      report = diagnosticsText({ version, env, integrations, now: new Date() });
    }
    setPreview(supportText(kind, description, report));
    setCopyState("idle");
    setBusy(false);
  }

  async function copy() {
    if (!preview?.trim() || sensitive) return;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(preview);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {preview === null ? (
        <>
          {!diagnostic && (
            <>
              <label htmlFor="support-description">{kind === "problem" ? "O que aconteceu?" : "O que você gostaria de melhorar?"}</label>
              <textarea
                ref={field} id={active ? "support-description" : undefined} className="task-request" rows={5} value={description}
                disabled={busy} spellCheck={false} autoComplete="off"
                placeholder={kind === "problem" ? "Conte os passos, o resultado esperado e o que aconteceu." : "Descreva a ideia e como ela ajudaria no seu trabalho."}
                onChange={(e) => { setDescription(e.target.value); setCopyState("idle"); }}
              />
              <label className="check">
                <input type="checkbox" checked={include} disabled={busy} onChange={(e) => setInclude(e.target.checked)} />
                Incluir diagnóstico local
              </label>
            </>
          )}
          {(diagnostic || include) && (
            <p className="set-hint">Inclui versão do app, sistema, ferramentas, estado do login e conexões configuradas. Os registros, caminhos e dados da conta ficam de fora.</p>
          )}
        </>
      ) : (
        <>
          <label htmlFor="support-preview">Prévia editável</label>
          <textarea
            id={active ? "support-preview" : undefined} rows={Math.min(20, Math.max(6, preview.split("\n").length))}
            value={preview} readOnly={busy} spellCheck={false} autoComplete="off"
            onChange={(e) => { setPreview(e.target.value); setCopyState("idle"); }}
          />
        </>
      )}
      <p className="set-hint">Revise e remova dados pessoais e confidenciais. Nada é enviado automaticamente. Seu rascunho fica nesta página até você sair ou copiar.</p>
      {sensitive && <p role="alert" className="error small">Remova possíveis e-mails, links, caminhos ou credenciais para continuar.</p>}
      <div className="set-buttons">
        {preview === null ? (
          <button type="button" className="btn btn-small btn-accent" disabled={busy || sensitive || (!diagnostic && !description.trim())} onClick={prepare}>
            {busy ? "Conferindo…" : "Preparar prévia"}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" disabled={busy || sensitive || !preview.trim()} onClick={copy}>
              Copiar relatório
            </button>
            <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => { setPreview(null); setCopyState("idle"); }}>
              Descartar prévia
            </button>
          </>
        )}
      </div>
      {preview !== null && copyState !== "idle" && (
        <p className="set-hint" role="status">
          {copyState === "copied" ? "Relatório copiado. Cole onde quiser compartilhar." : "Não foi possível copiar. Selecione o texto da prévia e copie manualmente."}
        </p>
      )}
    </>
  );
}

/** Versão do Claude Code neste computador, lida quando a seção aparece. */
export function ClaudeVersion({ active }: { active: boolean }) {
  const [state, setState] = useState<"reading" | "error" | EnvReport>("reading");
  useEffect(() => {
    if (!active) return;
    let alive = true;
    invoke<EnvReport>("env_check").then((env) => alive && setState(env), () => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [active]);
  const claude = typeof state === "string" ? null : state.claude;
  const text = state === "reading" ? "Conferindo…"
    : state === "error" ? "Não deu para conferir"
      : !claude ? "Não encontrado"
        : claude.needsRestart ? "Reabra o app para usar" : (claude.version ?? "").replace(/\s*\(.*\)$/, "") || "Instalado";
  return (
    <Row label="Claude Code" hint="A versão que o app encontrou neste computador.">
      <span id="cli" tabIndex={-1} className="set-value">
        {typeof state !== "string" && <span className={`set-dot${claude && !claude.needsRestart ? " ok" : ""}`} aria-hidden="true" />}
        {text}
      </span>
    </Row>
  );
}
