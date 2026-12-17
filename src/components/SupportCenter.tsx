import { useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  diagnosticsText, hasSensitiveData, invoke, supportText,
  type EnvReport, type IntegrationStatus, type SupportKind,
} from "../lib/diagnostics";

type Props = {
  version: string;
  integrations: IntegrationStatus;
};

export function SupportCenter({ version, integrations }: Props) {
  const [kind, setKind] = useState<SupportKind>("diagnostic");
  const [description, setDescription] = useState("");
  const [include, setInclude] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [logError, setLogError] = useState(false);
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

  async function openLogs() {
    setLogError(false);
    try {
      await revealItemInDir(await invoke<string>("log_path"));
    } catch {
      setLogError(true);
    }
  }

  return (
    <>
      <div className="set-group">
        <h2 className="set-group-title">Diagnóstico e feedback</h2>
        <div className="set-rows">
          <div className="set-row stack">
            {preview === null ? (
              <>
                <label className="set-label" htmlFor="support-kind">O que você quer fazer?</label>
                <select id="support-kind" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as SupportKind)}>
                  <option value="diagnostic">Gerar diagnóstico</option>
                  <option value="problem">Relatar problema</option>
                  <option value="suggestion">Sugerir melhoria</option>
                </select>
                {!diagnostic && (
                  <>
                    <label className="set-label" htmlFor="support-description">
                      {kind === "problem" ? "O que aconteceu?" : "O que você gostaria de melhorar?"}
                    </label>
                    <textarea
                      id="support-description" className="task-request" rows={5} value={description}
                      disabled={busy} spellCheck={false} autoComplete="off"
                      placeholder={kind === "problem" ? "Conte os passos, o resultado esperado e o que aconteceu." : "Descreva a ideia e como ela ajudaria no seu trabalho."}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                    <label className="check">
                      <input type="checkbox" checked={include} disabled={busy} onChange={(e) => setInclude(e.target.checked)} />
                      Incluir diagnóstico local
                    </label>
                  </>
                )}
                {(diagnostic || include) && (
                  <p className="set-hint">Inclui versão do app, sistema, ferramentas, estado do login e integrações configuradas. Os logs, caminhos e dados da conta ficam de fora.</p>
                )}
              </>
            ) : (
              <>
                <label className="set-label" htmlFor="support-preview">Prévia editável</label>
                <textarea
                  id="support-preview" rows={Math.min(20, Math.max(6, preview.split("\n").length))}
                  value={preview} readOnly={busy} spellCheck={false} autoComplete="off"
                  onChange={(e) => { setPreview(e.target.value); setCopyState("idle"); }}
                />
              </>
            )}
            <p className="set-hint">Revise e remova dados pessoais e confidenciais. Nada é enviado automaticamente. O rascunho é descartado ao fechar as configurações.</p>
            {sensitive && <p role="alert" className="error small">Remova possíveis e-mails, links, caminhos ou credenciais para continuar.</p>}
            <div className="set-buttons">
              {preview === null ? (
                <button type="button" className="btn btn-accent" disabled={busy || sensitive || (!diagnostic && !description.trim())} onClick={prepare}>
                  {busy ? "Conferindo…" : "Preparar prévia"}
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-accent" disabled={busy || sensitive || !preview.trim()} onClick={copy}>
                    Copiar relatório
                  </button>
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setPreview(null)}>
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
          </div>
        </div>
      </div>
      <div className="set-rows">
        <div className="set-row">
          <div className="set-text">
            <span className="set-label">Logs locais</span>
            <p className="set-hint">Podem conter informações privadas. Revise o arquivo antes de compartilhar.</p>
            {logError && <span role="alert" className="error small">Não foi possível abrir a pasta de logs.</span>}
          </div>
          <button type="button" className="btn btn-small btn-ghost" onClick={openLogs}>Abrir logs</button>
        </div>
      </div>
    </>
  );
}
