import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import type { ChangeState } from "./board";
import { observedCr } from "./board";
import { invoke } from "./diagnostics";
import { mrKey, type LooseMr } from "./mrList";

type Input = {
  /** A página de MRs está à vista. */
  visible: boolean;
  gitlabUrl: string;
  /** Conta conectada no GitLab; sem ela, nada é lido. */
  account: string | null;
  projects: Project[];
  states: Record<string, ChangeState>;
};
type Loose = { source: string; list: LooseMr[]; note: string | null; at: number };

const FRESH = 60_000;

/**
 * MRs abertos da pessoa que não têm tarefa aqui. Lidos ao abrir a página e no
 * Atualizar, nunca em segundo plano: cada um custa algumas consultas.
 */
export function useLooseMrs({ visible, gitlabUrl, account, projects, states }: Input) {
  const source = account ? JSON.stringify([gitlabUrl, account]) : "";
  const [found, setFound] = useState<Loose | null>(null);
  const [reading, setReading] = useState(false);
  const busy = useRef("");
  const now = useRef({ projects, states, source, at: 0 });
  now.current = { projects, states, source, at: found?.source === source ? found.at : 0 };
  const read = useCallback(async () => {
    const from = now.current;
    if (!from.source || busy.current === from.source) return;
    busy.current = from.source;
    setReading(true);
    const keep = (next: Omit<Loose, "source" | "at">) => { if (now.current.source === from.source) setFound({ ...next, source: from.source, at: Date.now() }); };
    try {
      const skip = Object.values(from.states).flatMap((s) => { const cr = observedCr(s); return (cr && mrKey(cr)) || []; });
      const { list, partial } = await invoke<{ list: LooseMr[]; partial: boolean }>("my_loose_mrs", { gitlabUrl, projects: from.projects.map(({ id, path }) => ({ id, path })), skip });
      keep({ list, note: partial ? "Alguns MRs seus sem tarefa podem faltar nesta lista." : null });
    } catch {
      // Sem confirmar o acesso, o que foi lido antes sai da tela.
      keep({ list: [], note: "Não consegui buscar os seus MRs sem tarefa." });
    } finally {
      if (busy.current === from.source) { busy.current = ""; setReading(false); }
    }
  }, [gitlabUrl]);
  // Com as tarefas ainda carregando, o app não sabe quais MRs já têm uma.
  const settled = !Object.values(states).some((s) => "loading" in s);
  useEffect(() => {
    if (visible && settled && Date.now() - now.current.at > FRESH) void read();
  }, [visible, settled, source, read]);
  const mine = found?.source === source ? found : null;
  return { list: mine?.list ?? [], note: mine?.note ?? null, reading, read };
}
