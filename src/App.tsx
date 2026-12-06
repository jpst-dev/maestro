import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "./types";
import { folderName, monogram, nextColor, parseHookStatus } from "./lib/projects";
import { loadProjects, saveProjects } from "./lib/storage";
import { disposeTerminal, writeToTerminal } from "./lib/terminals";
import { Sidebar } from "./components/Sidebar";
import { Tabs } from "./components/Tabs";
import { TerminalView } from "./components/TerminalView";
import { NewTaskDialog } from "./components/NewTaskDialog";
import { Monogram } from "./components/Monogram";
import { StatusBadge } from "./components/StatusBadge";
import { FolderIcon } from "./components/Icons";

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "waiting">("all");
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    loadProjects().then((p) => {
      setProjects(p);
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (loaded) saveProjects(projects);
  }, [projects, loaded]);

  // Saída dos terminais, estado vindo dos hooks e fim dos processos.
  useEffect(() => {
    const setStatus = (id: string, status: Session["status"]) =>
      setSessions((prev) => prev.map((s) => (s.id === id && s.status !== "done" ? { ...s, status } : s)));
    const unlisteners = [
      listen<{ id: string; data: string }>("pty://output", ({ payload }) => {
        writeToTerminal(payload.id, payload.data);
      }),
      listen<{ id: string; status: string }>("pty://status", ({ payload }) => {
        const status = parseHookStatus(payload.status);
        if (status) setStatus(payload.id, status);
      }),
      listen<{ id: string }>("pty://exit", ({ payload }) => setStatus(payload.id, "done")),
    ];
    return () => {
      unlisteners.forEach((p) => p.then((off) => off()));
    };
  }, []);

  const addProject = async () => {
    const path = await open({ directory: true, multiple: false, title: "Escolha a pasta do projeto" });
    if (typeof path !== "string") return;
    if (projects.some((p) => p.path === path)) return;
    const name = folderName(path);
    setProjects((prev) => [...prev, { id: crypto.randomUUID(), name, path, mono: monogram(name), color: nextColor(prev) }]);
  };

  const removeProject = (id: string) => setProjects((prev) => prev.filter((p) => p.id !== id));

  const createSession = async (projectId: string, title: string) => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    const branch = await invoke<string | null>("git_branch", { path: project.path }).catch(() => null);
    const id = crypto.randomUUID();
    setSessions((prev) => [...prev, { id, projectId, title, branch, status: "waiting" }]);
    setSelectedId(id);
    setDialogOpen(false);
  };

  const closeSession = (id: string) => {
    invoke("pty_kill", { id }).catch(() => {});
    disposeTerminal(id);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (selectedId === id) setSelectedId(next[next.length - 1]?.id ?? null);
      return next;
    });
  };

  const onSpawnError = useCallback(() => {}, []);

  const current = sessions.find((s) => s.id === selectedId) ?? null;
  const currentProject = current ? projects.find((p) => p.id === current.projectId) : undefined;
  const working = sessions.filter((s) => s.status === "working").length;
  const waiting = sessions.filter((s) => s.status === "waiting").length;

  return (
    <div className="app">
      <div className="titlebar">
        <span className="titlebar-name">Claude Workspace</span>
        <span className="spacer" />
        <span className="muted small">
          {working} trabalhando · {waiting} esperando você
        </span>
      </div>

      <div className="body">
        <Sidebar
          projects={projects}
          sessions={sessions}
          selectedId={selectedId}
          filter={filter}
          onFilter={setFilter}
          onSelect={setSelectedId}
          onNewTask={() => setDialogOpen(true)}
          onAddProject={addProject}
          onRemoveProject={removeProject}
        />

        <main className="main">
          <Tabs
            sessions={sessions}
            projects={projects}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onClose={closeSession}
          />

          {current && currentProject ? (
            <div className="session-header">
              <Monogram project={currentProject} size={36} />
              <div className="session-header-text">
                <div className="session-header-title">{current.title}</div>
                <div className="muted small">
                  {currentProject.name} · <span className="mono">{current.branch ?? "sem git"}</span>
                </div>
              </div>
              <span className="spacer" />
              <StatusBadge status={current.status} />
              <button type="button" className="btn btn-ghost" onClick={() => revealItemInDir(currentProject.path)}>
                <FolderIcon /> Mostrar pasta
              </button>
            </div>
          ) : (
            <div className="empty">
              {projects.length === 0 ? (
                <>
                  <h1>Comece adicionando um projeto</h1>
                  <p className="muted">Escolha a pasta de um repositório. Cada projeto ganha uma cor e uma sigla.</p>
                  <button type="button" className="btn btn-accent" onClick={addProject}>
                    <FolderIcon /> Adicionar projeto
                  </button>
                </>
              ) : (
                <>
                  <h1>Nenhuma sessão aberta</h1>
                  <p className="muted">Crie uma tarefa para abrir o Claude Code num dos seus projetos.</p>
                  <button type="button" className="btn btn-accent" onClick={() => setDialogOpen(true)}>
                    Nova tarefa
                  </button>
                </>
              )}
            </div>
          )}

          <div className="terminals" style={{ display: current ? "flex" : "none" }}>
            {sessions.map((s) => {
              const proj = projects.find((p) => p.id === s.projectId);
              return proj ? (
                <TerminalView
                  key={s.id}
                  sessionId={s.id}
                  cwd={proj.path}
                  visible={s.id === selectedId}
                  onSpawnError={onSpawnError}
                />
              ) : null;
            })}
          </div>
        </main>
      </div>

      {dialogOpen && (
        <NewTaskDialog
          projects={projects}
          defaultProjectId={currentProject?.id}
          onCreate={createSession}
          onCancel={() => setDialogOpen(false)}
        />
      )}
    </div>
  );
}
