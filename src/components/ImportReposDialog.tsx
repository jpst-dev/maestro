import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Project } from "../types";
import { folderName, samePath } from "../lib/projects";

export type FoundRepo = { path: string; name: string; relative: string };
type RepoScan = { isRepo: boolean; repos: FoundRepo[]; truncated: boolean };

type Props = {
  /** Pasta escolhida, ex.: C:\www. */
  root: string;
  projects: Project[];
  /** Adiciona as pastas escolhidas como projetos. */
  onAdd: (paths: string[]) => void;
  onCancel: () => void;
};

/**
 * Adicionar uma pasta com vários projetos dentro (a "www"): procura os
 * repositórios git e cria um projeto para cada um escolhido. Se a própria
 * pasta já é um repositório, vira um projeto só, sem perguntar.
 */
export function ImportReposDialog({ root, projects, onAdd, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [scan, setScan] = useState<RepoScan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    // Pasta grande: mostra "Procurando…" se demorar; repositório único nem pisca.
    const slow = setTimeout(() => alive && !ref.current?.open && ref.current?.showModal(), 300);
    invoke<RepoScan>("repos_scan", { path: root })
      .then((r) => {
        if (!alive) return;
        clearTimeout(slow);
        if (r.isRepo) return onAdd([root]);
        setScan(r);
        // Todos os novos já vêm marcados: o comum é querer a pasta inteira.
        setPicked(new Set(r.repos.filter((x) => !projects.some((p) => samePath(p.path, x.path))).map((x) => x.path)));
        if (!ref.current?.open) ref.current?.showModal();
      })
      .catch((e) => {
        if (!alive) return;
        clearTimeout(slow);
        setError(String(e));
        if (!ref.current?.open) ref.current?.showModal();
      });
    return () => {
      alive = false;
      clearTimeout(slow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  const added = (path: string) => projects.some((p) => samePath(p.path, path));
  const fresh = useMemo(() => scan?.repos.filter((r) => !added(r.path)) ?? [], [scan, projects]);
  const allPicked = fresh.length > 0 && fresh.every((r) => picked.has(r.path));
  const toggle = (path: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const name = folderName(root);

  return (
    <dialog ref={ref} className="dialog import-dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          // Mantém a ordem da lista.
          onAdd(scan?.repos.filter((r) => picked.has(r.path)).map((r) => r.path) ?? []);
        }}
      >
        <h2>Adicionar projetos de {name}</h2>
        {!scan && !error && <p className="muted">Procurando repositórios em {root}…</p>}
        {error && <p className="error">{error}</p>}
        {scan && scan.repos.length === 0 && (
          <p className="muted">
            Nenhum repositório git em <span className="mono">{root}</span> nem nas subpastas (até 3 níveis). Dá para adicionar a pasta
            como um projeto só.
          </p>
        )}
        {scan && scan.repos.length > 0 && (
          <>
            <p className="muted">
              {scan.repos.length === 1 ? "Achamos 1 repositório" : `Achamos ${scan.repos.length} repositórios`} em{" "}
              <span className="mono">{root}</span>. Cada um vira um projeto, com cor e sigla próprias.
            </p>
            {fresh.length > 1 && (
              <label className="check import-all">
                <input
                  type="checkbox"
                  checked={allPicked}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(fresh.map((r) => r.path)))}
                />
                Marcar todos
              </label>
            )}
            <ul className="import-list" aria-label="Repositórios encontrados">
              {scan.repos.map((r) => {
                const done = added(r.path);
                return (
                  <li key={r.path}>
                    <label className="check" title={r.path}>
                      <input type="checkbox" checked={done || picked.has(r.path)} disabled={done} onChange={() => toggle(r.path)} />
                      <span className="import-name">{r.name}</span>
                      {r.relative !== r.name && <span className="import-rel mono">{r.relative}</span>}
                      {done && <span className="import-tag">já adicionado</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
            {scan.truncated && (
              <p className="hint">A busca parou antes do fim (muitos repositórios ou pasta grande). Escolha uma pasta mais específica para ver o resto.</p>
            )}
          </>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          {scan && scan.repos.length === 0 ? (
            <button type="button" className="btn btn-accent" onClick={() => onAdd([root])}>
              Adicionar a pasta
            </button>
          ) : (
            scan && (
              <button type="submit" className="btn btn-accent" disabled={picked.size === 0}>
                {picked.size === 1 ? "Adicionar 1 projeto" : `Adicionar ${picked.size} projetos`}
              </button>
            )
          )}
        </div>
      </form>
    </dialog>
  );
}
