import { LOOK_LABEL, type Look } from "../lib/attention";

/**
 * Ícone de estado com forma própria, para ler sem depender só da cor:
 * arco girando (trabalhando), "?" (precisa de você), "!" em triângulo (erro),
 * ✓ (terminou), círculo vazado (pronta), pausa (aba reaberta, conversa
 * ainda não retomada) e quadrado (Claude encerrado).
 */
export function StatusIcon({ look, size = 14, label = LOOK_LABEL[look] }: { look: Look; size?: number; label?: string }) {
  return (
    <svg
      className={`status-icon status-${look}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {label && <title>{label}</title>}
      {look === "working" && (
        <g className="spin">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
          <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </g>
      )}
      {look === "input" && (
        <>
          <circle cx="8" cy="8" r="7.5" fill="currentColor" />
          <path d="M6 6.2a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.4" fill="none" stroke="var(--attention-ink)" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8" cy="12" r="1" fill="var(--attention-ink)" />
        </>
      )}
      {look === "error" && (
        <>
          <path d="M8 1.2 15.2 14.3H.8z" fill="currentColor" strokeLinejoin="round" />
          <path d="M8 6v4" stroke="var(--danger-ink)" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="8" cy="12.2" r="0.95" fill="var(--danger-ink)" />
        </>
      )}
      {look === "finished" && (
        <>
          <circle cx="8" cy="8" r="7.5" fill="currentColor" />
          <path d="M4.8 8.2 7 10.4l4.3-4.6" fill="none" stroke="var(--success-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {look === "ready" && <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />}
      {look === "paused" && (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M6.4 5.6v4.8M9.6 5.6v4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {look === "exited" && <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" />}
    </svg>
  );
}

/** Ícone + texto, para o cabeçalho e a barra lateral. */
export function StatusBadge({ look }: { look: Look }) {
  return (
    <span className={`badge badge-${look}`}>
      <StatusIcon look={look} size={12} label="" />
      {LOOK_LABEL[look]}
    </span>
  );
}
