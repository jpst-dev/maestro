/** O ponto do logo, com olhos: aparece na saudação e quando não há nada a fazer. */
export function Ponto({ calm, size = 40 }: { calm?: boolean; size?: number }) {
  return (
    <svg className="ponto" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="20" fill="var(--attention)" />
      {calm ? (
        <path d="M13 24q4 4 8 0M27 24q4 4 8 0" fill="none" stroke="var(--attention-ink)" strokeWidth="2.4" strokeLinecap="round" />
      ) : (
        <g className="ponto-eyes" fill="var(--attention-ink)">
          <ellipse cx="21" cy="21" rx="3" ry="5" />
          <ellipse cx="33" cy="21" rx="3" ry="5" />
        </g>
      )}
    </svg>
  );
}
