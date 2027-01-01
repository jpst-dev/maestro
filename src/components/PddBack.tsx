import { BackIcon } from "./Icons";

/** Volta ao ponto da página do PDD de onde a pessoa abriu uma tarefa ou a fila. */
export type FromPdd = { pdd: string; onBack: () => void };
export const PddBack = ({ pdd, onBack }: FromPdd) => (
  <button type="button" className="btn btn-quiet btn-small pdd-back" aria-label={`Voltar ao Maestro do ${pdd}`} data-tip="Voltar ao mesmo ponto do PDD" onClick={onBack}><BackIcon /><span>Maestro {pdd}</span></button>
);
