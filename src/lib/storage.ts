import { load } from "@tauri-apps/plugin-store";
import type { Project } from "../types";

const FILE = "workspace.json";

export async function loadProjects(): Promise<Project[]> {
  const store = await load(FILE, { autoSave: true, defaults: {} });
  return (await store.get<Project[]>("projects")) ?? [];
}

export async function saveProjects(projects: Project[]) {
  const store = await load(FILE, { autoSave: true, defaults: {} });
  await store.set("projects", projects);
}
