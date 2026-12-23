import { ReviewError, type ReviewRun } from "./reviewSession";

export type InvestigationTarget = { id:string; revision:string; versionId:number; sha:string };
export type Preview = InvestigationTarget & {
  previewId:string; project:string; authorId:number; author:string; path:string; resume:boolean; source:string; recovered:boolean;
};
export type Reader = { investigationId:string; files:string[]; omitted:number };
export type FileContent = { text:string; legacy:boolean };
export type LocalEnvironment = {
  investigationId:string; path:string; created:number|null; sha:string|null; state:"ready"|"removing"|"unverified"|"in_use";
};
export type Cleanup = { token:string; environmentId:string; path:string; interrupted:boolean };

export function samePreview(a:InvestigationTarget,b:InvestigationTarget) {
  return !!a.revision && !!a.sha && a.id===b.id && a.revision===b.revision && a.versionId===b.versionId && a.sha===b.sha;
}

// Keep selected findings in the reader only. Card-derived data requires a separate grant.
export function investigationContext(target:InvestigationTarget,run?:ReviewRun) {
  return run && run.reviewId===target.id && run.revision===target.revision && !run.card && !run.turn &&
    (run.state==="complete" || run.state==="partial") ? run.findings : [];
}

export function investigationError(error:unknown) {
  if (!(error instanceof ReviewError)) return "Não foi possível conferir o ambiente. Volte ao diff.";
  switch (error.code) {
    case "investigation_source": return "A pasta de origem autorizada não está disponível. Confira a origem novamente ou continue pelo diff.";
    case "investigation_in_use": return "Pasta ou arquivo em uso. Feche os programas que usam o ambiente. Para limpar, confira a pasta em Tarefas → Ambientes locais.";
    case "investigation_cleanup_failed": return "Não foi possível concluir a limpeza. Confira as permissões e os itens restantes em Tarefas → Ambientes locais.";
    case "investigation_busy": return "Ambiente em uso. Feche eventuais leitores abertos e tente novamente.";
    case "investigation_temporary": return "GitLab temporariamente indisponível. Tente novamente quando a conexão voltar.";
    case "investigation_git": return "O Git local não aceita --no-lazy-fetch. Atualize para o Git 2.45 ou superior ou continue pelo diff.";
    case "investigation_owner": return "O Git não reconheceu o proprietário da pasta. Confira as permissões ou continue pelo diff.";
    case "investigation_removing": return "Há uma limpeza interrompida. Confira os itens restantes em Tarefas → Ambientes locais.";
    case "investigation_unsafe": return "Não foi possível garantir o isolamento do Git local. Continue pelo diff.";
    case "investigation_missing": return "Commit indisponível nas pastas selecionadas. Atualize manualmente a referência do MR e tente novamente ou continue pelo diff. Nenhum download foi iniciado.";
    case "investigation_extra": return "Há arquivos ou pastas adicionais na worktree. Limpeza bloqueada. Confira o ambiente em Tarefas → Ambientes locais.";
    case "investigation_dirty": return "Metadados alterados ou origem da pasta não confirmada. Limpeza bloqueada. Confira o ambiente em Tarefas → Ambientes locais.";
    case "investigation_file": return "Arquivo indisponível, binário ou maior que 512 KiB. Escolha outro arquivo.";
    case "expired": return "A autorização expirou ou o ambiente mudou desde a prévia. Confira novamente antes de autorizar.";
    default: return error.message;
  }
}
