// O MR aberto na página de MRs, com dados fictícios: `my_mr_page` e `my_loose_mrs` da prévia.
import type { ChangeRequest } from "../src/lib/board";
import type { MrPage } from "../src/lib/mrPage";

const HOUR = 3_600_000;
export const agoIso = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const line = (old: number | null, now: number | null, text: string) => ({ old, new: now, text });

const nivel: MrPage["diff"] = {
  omitted: [],
  files: [
    { oldPath: "src/Frs/FrsService.cs", newPath: "src/Frs/FrsService.cs", reason: null, lines: [
      line(139, 139, "    var filial = await _filiais.Obter(id);"), line(140, 140, "    if (filial.HerdaConfiguracao)"), line(141, null, "        nivel = matriz.Nivel;"), line(null, 141, "    {"),
      line(null, 142, "        nivel = matriz.Niveis.FirstOrDefault();"), line(null, 143, "    }"), line(142, 144, "    return nivel;"),
    ] },
    { oldPath: "src/Frs/NivelRepository.cs", newPath: "src/Frs/NivelRepository.cs", reason: null, lines: [
      line(28, 28, "    public class NivelRepository"), line(null, 29, ""), line(null, 30, "        public Task<Nivel> DaFilial(int id)"), line(null, 31, "            => Niveis.SingleAsync(n => n.FilialId == id);"),
    ] },
  ],
};

/** `mr` é o que a lista já leu: a página não pode contradizer. */
export function mrPage(mr: ChangeRequest, branch: string, me: string): MrPage {
  const full = mr.number === 418;
  const talks: MrPage["talks"] = (mr.threads ?? []).map((t, i) => ({
    id: t.id, path: t.path, line: t.line, side: "new" as const, resolvable: true, resolved: false, webUrl: t.webUrl,
    lastNoteVersion: t.lastNoteVersion ?? null, notes: [{ id: t.lastNote, author: t.author, mine: false, body: t.body, at: agoIso(2 + i) }],
  }));
  if (full) talks.push(
    { id: "mine", path: "src/Frs/NivelRepository.cs", line: 31, side: "new", resolvable: true, resolved: false, webUrl: mr.webUrl, lastNoteVersion: "preview-32", notes: [
      { id: 31, author: "Marina Lopes", mine: false, body: "`SingleAsync` lança exceção quando a filial não tem nível próprio.", at: agoIso(5) },
      { id: 32, author: me, mine: true, body: "Troquei por `FirstOrDefaultAsync` no último commit.", at: agoIso(1) },
    ] },
    { id: "done", path: null, line: null, side: "old", resolvable: true, resolved: true, webUrl: mr.webUrl, lastNoteVersion: "preview-33", notes: [{ id: 33, author: "Paula Reis", mine: false, body: "Descrição ficou clara, obrigada.", at: agoIso(20) }] },
  );
  return {
    headSha: mr.headSha, title: mr.title, author: me, sourceBranch: branch, targetBranch: mr.targetBranch, createdAt: agoIso(26), updatedAt: mr.updatedAt ?? "",
    description: full ? "Aplica a configuração de FRS por nível, com a filial herdando da matriz quando não tiver a própria.\n\n- Novo repositório de níveis\n- Tela de aprovação lê o nível da filial" : "",
    reviewers: (mr.reviewers ?? []).map((name) => ({ name, state: mr.approvedBy.includes(name) ? "approved" : mr.threads?.some((t) => t.author === name) ? "reviewed" : "unreviewed" })),
    commits: full ? 5 : 2, talks, diff: full ? nivel : { omitted: [], files: [nivel!.files[1]] },
    pipelines: mr.ci === "none" ? [] : [{ id: 8800 + (mr.number % 100), ci: mr.ci, sha: mr.headSha, at: agoIso(2), webUrl: `${mr.webUrl}/pipelines` }],
  };
}

/** Um MR aberto fora do Maestro, num repositório que não é projeto daqui. */
export function looseMr(headSha: string): { localProjectId: null; change: ChangeRequest } {
  const webUrl = "https://gitlab.com/g/integracoes/-/merge_requests/409";
  return { localProjectId: null, change: {
    provider: "gitlab", number: 409, title: "Ajuste no log de integração", state: "open", draft: false, webUrl, targetBranch: "develop", headSha, conflict: false, conflictChecked: true, blocker: null,
    review: "pending", approvedBy: [], reviewers: ["Paula Reis"], updatedAt: agoIso(50), comments: 0, threads: [], ci: "passed",
    gitlab: { role: "self", accountId: 7, instance: "https://gitlab.com", project: "g/integracoes", projectId: 40, iid: 409, branch: "ajuste-log", targetBranch: "develop", headSha, mergeCommitSha: null },
  } };
}
