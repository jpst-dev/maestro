import { useId } from "react";

/**
 * Linhas de pauta ao fundo de um cabeçalho (a "regência" do logo). Só enfeite:
 * o ponto percorre as linhas quando a sessão trabalha (azul) e fica pulsando
 * parado quando espera você (laranja). Parada, sem ponto e sem movimento.
 */
export function StaffLines({ working = false, waiting = false }: { working?: boolean; waiting?: boolean }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg className="staff-lines" viewBox="0 0 900 96" preserveAspectRatio="xMaxYMin slice" aria-hidden="true" focusable="false">
      <path id={`staff-${id}`} d="M260 84 C 420 6, 600 100, 900 18" />
      <path d="M260 91 C 420 13, 600 107, 900 25" />
      <path d="M260 98 C 420 20, 600 114, 900 32" />
      {working && (
        <circle className="staff-dot staff-dot-working" r="4.5">
          <animateMotion dur="7s" repeatCount="indefinite">
            <mpath href={`#staff-${id}`} />
          </animateMotion>
        </circle>
      )}
      {waiting && !working && <circle className="staff-dot staff-dot-waiting" r="4.5" cx="527" cy="52" />}
    </svg>
  );
}
