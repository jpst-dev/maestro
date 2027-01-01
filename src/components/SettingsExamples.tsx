import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { commitPrefix } from "../lib/worktime";
import { FolderTree } from "lucide-react";
import "../styles/settings-examples.css";

/** Prévia do modelo global. Uma receita de projeto pode escolher outra pasta. */
export function WorktreeExample({ template, mepro }: { template: string; mepro: boolean }) {
  const path = (template.trim() || DEFAULT_WORKTREE_TEMPLATE)
    .replace(/\{tarefa\}/g, mepro ? "PI-6034" : "LOJA-142")
    .replace(/\{repo\}/g, mepro ? "meweb" : "loja-web");
  return (
    <div className="worktree-example">
      <FolderTree size={16} aria-hidden="true" />
      <span>Exemplo</span>
      <code>{path}</code>
    </div>
  );
}

export function CommitExample({ tag }: { tag: string }) {
  return <code className="commit-example">{commitPrefix(tag, "PI-6034", 120)}Ajustar FRS por nível</code>;
}
