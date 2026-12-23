import type { ReactNode } from "react";
import { isMac } from "../lib/shortcuts";
import { WindowControls } from "./WindowControls";

/**
 * Cabeçalho das páginas que ocupam o painel inteiro. Faz o papel da barra da
 * janela: arrasta e guarda os botões dela. Busca e ações vão na linha de baixo.
 */
export function PageHeader({ mark, title, railOnly }: { mark?: ReactNode; title: string; /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */ railOnly: boolean }) {
  return (
    <header className="page-header" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      {mark}
      <h1 data-tauri-drag-region>{title}</h1>
      {!isMac && <WindowControls />}
    </header>
  );
}
