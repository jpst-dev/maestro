# Chat maestro (fase 1): plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Colar um card do ME.PRO em Nova tarefa e o Maestro identificar o tipo. Se for PDD, abre uma aba maestro por PDD. Se for Bug, cria a tarefa e já abre a sessão. A barra lateral passa a agrupar por trabalho (PDDs, Bugs, Avulsas).

**Architecture:** O app faz o que é previsível. Ele classifica o card pela REST do ME.PRO, agrupa as sessões, cria a tarefa do Bug, reaproveita branch e worktree e prepara a pasta do PDD. A aba maestro é uma sessão comum do Claude Code (PTY e chat), com `kind: "maestro"`, aberta numa pasta própria do PDD e com um primeiro pedido que conduz a divisão. Toda lógica nova fica em funções puras testáveis (`src/lib/work.ts`, `src/lib/maestro.ts`, `src/lib/source.ts`), e os componentes só as chamam.

**Tech Stack:** Tauri 2 (Rust, reqwest blocking, tiny_http nos testes), React 19 + TypeScript, Vite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-chat-maestro-design.md`. Leia o spec junto com este plano.

## Global Constraints

- Toda a interface e as mensagens em português. A UI segue `docs/UI.md`: só tokens, sigla colorida do projeto em toda linha de sessão, e "Precisa de você" e "Erro" são os únicos estados com cor.
- Nenhuma dependência nova (npm ou cargo).
- Limites da API do ME.PRO: 60 leituras e 20 escritas por minuto, 100 itens por página. Toda escrita leva `idempotency_key` em UUID v4 (`uuid_v4()` em `mepro.rs`).
- Token nunca no chat nem em arquivo: só pelo cofre (`stored()` em `mepro.rs`).
- Sem o ME.PRO conectado, a Nova tarefa funciona exatamente como hoje.
- CP fica fora: um card do CP é tratado como card comum.
- A aba maestro nunca move status de card (`meproKey` devolve `null` para ela) e não aparece no quadro.
- Testes: `npx vitest run`, `npx tsc --noEmit -p .` e `cd src-tauri && cargo test`. PATH com `$USERPROFILE/.cargo/bin`.
- Branch `feat/chat-maestro`. Cada commit termina com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR só quando o usuário pedir.

## Review Focus

1. ME.PRO desconectado, card inexistente ou erro de rede na Nova tarefa: a classificação cai em `plain` e o diálogo segue o fluxo de hoje (teste na Task 2).
2. Colar o mesmo PDD duas vezes: foca o maestro que já existe e não abre outro (teste de `findMaestro`, Task 5).
3. Branch da tarefa que existe só no remoto (`origin/feature/PI-1`): abre nela, sem criar uma local separada da remota (teste de `reuseTarget`, Task 4).
4. Busca ou filtro "Precisa de você" com grupos: grupos sem sessão visível somem, histórias "a abrir" somem, e a sessão achada aparece mesmo dentro de um PDD recolhido (teste de `groupByWork`, Task 8).
5. Sessões antigas sem `work`, com o ME.PRO fora do ar: ficam em Avulsas, sem erro. A aba mãe antiga entra no grupo do PDD como aba comum (testes de `groupByWork`, Task 8, e de `workOf`, Task 7).

---

### Task 1: API do ME.PRO: hierarquia, árvore, docs e tarefa do Bug

**Files:**
- Modify: `src-tauri/src/mepro.rs`
- Modify: `src-tauri/src/lib.rs` (registrar os comandos)
- Test: `src-tauri/src/mepro.rs` (`mod tests`, ampliar o `fake()`)

**Interfaces:**
- Produces (Rust, `Card` serializa em camelCase):
  - `Card` ganha `macro_: Option<String>` (serde `rename = "macro"`), `profundidade: Option<String>`, `raiz_key: Option<String>` e `descricao: Option<String>` (`#[serde(default)]`). `FIELDS` passa a incluir `macro`, `profundidade` e `raiz_key`, mas não `descricao`.
  - `pub fn issue(base, token, key: &str) -> Result<Card, String>`: `GET /issues/{key}`, com chave validada como em `cards`.
  - `pub fn children(base, token, key: &str) -> Result<Vec<Card>, String>`: `POST /search` com `filtro: "parent = KEY"`.
  - `pub fn tree(base, token, key: &str) -> Result<Vec<Card>, String>`: filhos mais netos, numa lista plana (cada card tem `pai_key`), em duas buscas no máximo (`parent = KEY`, depois `parent in (filhos)`).
  - `pub fn docs(base, token, key: &str) -> Result<String, String>`: `GET /issues/{key}/docs`. Junta o campo `texto` de cada doc com `\n\n---\n\n`.
  - `pub fn bug_task(base, token, bug: &str, project: &str, title: &str) -> Result<Card, String>`: reaproveita ou cria a tarefa do Bug.
  - `fn fold(s: &str) -> String`: minúsculas e sem acento (á à â ã ä é ê è í ó ô õ ö ú ü ç), para comparar títulos.
  - Comandos Tauri: `mepro_issue(key)`, `mepro_children(key)`, `mepro_tree(key)`, `mepro_docs(key)`, `mepro_bug_task(bug, project, title)`.
- Produces (TS, `src/lib/mepro.ts`): `MeproCard` ganha `macro: string | null`, `profundidade: string | null`, `raizKey: string | null` e `descricao?: string | null`.

- [ ] **Step 1: Escrever os testes que falham**

Amplie o `fake()` para responder:
- `GET /issues/PI-5877` com `macro: "PI"`, `tipo: "Iniciativa"`, `profundidade: "iniciativa"`, `raiz_key: "PI-5302"`, `descricao: "d"`;
- `POST /search`, conforme o corpo: `parent = PF-1` devolve `[{key: "PF-2", titulo: "[Meweb] Correção"}]`; `parent = PF-9` devolve `[]`;
- `POST /issues` com `{"key": "PF-10", "name": "..."}`;
- `GET /issues/PI-5877/docs` com `{"docs": [{"texto": "a"}, {"texto": "b"}]}`.

```rust
#[test]
fn hierarquia_arvore_docs_e_tarefa_do_bug() {
    let (base, seen) = fake();
    let c = issue(&base, "tok", "PI-5877").unwrap();
    assert_eq!((c.macro_.as_deref(), c.profundidade.as_deref(), c.raiz_key.as_deref()), (Some("PI"), Some("iniciativa"), Some("PI-5302")));
    assert!(issue(&base, "tok", "x; drop").is_err());
    assert_eq!(docs(&base, "tok", "PI-5877").unwrap(), "a\n\n---\n\nb");

    // Reusa a tarefa que já existe: o projeto bate sem ligar para maiúsculas e acentos.
    let t = bug_task(&base, "tok", "PF-1", "méweb", "Correção").unwrap();
    assert_eq!(t.key, "PF-2");
    assert!(!seen.lock().unwrap().iter().any(|l| l.starts_with("POST /issues ")));

    // Sem tarefa do projeto: cria uma, filha do Bug, tipo Tarefa, subtipo Desenvolvimento.
    let t = bug_task(&base, "tok", "PF-9", "meweb", "Correção").unwrap();
    assert_eq!(t.key, "PF-10");
    let post = seen.lock().unwrap().iter().find(|l| l.starts_with("POST /issues ")).unwrap().clone();
    for part in [r#""projeto":"PF""#, r#""card_type":"pf""#, r#""parent_key":"PF-9""#, r#""name":"[meweb] Correção""#, r#""tipo":"Tarefa""#, r#""subtipo":"pf_desenvolvimento""#] {
        assert!(post.contains(part), "{part} em {post}");
    }
}

#[test]
fn fold_ignora_caixa_e_acento() {
    assert_eq!(fold("[Méweb-Ação]"), "[meweb-acao]");
}
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `cd src-tauri && cargo test mepro`
Expected: FAIL de compilação (`issue`, `docs`, `bug_task` e `fold` não existem).

- [ ] **Step 3: Implementar em `mepro.rs`**

- `bug_task` chama `children(bug)`. Procura um card cujo `fold(titulo)` comece com `fold(&format!("[{project}]"))` e, se achar, devolve ele.
- Se não achar, faz `POST /issues` com o corpo `{projeto: "PF", card_type: "pf", name: "[{project}] {title}", parent_key: bug, idempotency_key: uuid_v4(), dados: {tipo: "Tarefa", subtipo: "pf_desenvolvimento"}}` e devolve `Card { key, titulo: Some(name), .. }`.
- Não envia o responsável: o ME.PRO usa quem cria. Se o card nascer sem responsável, isso fica registrado como limitação conhecida.
- Registre os cinco comandos em `lib.rs`, ao lado de `mepro::mepro_transition`.
- Acrescente os campos novos em `MeproCard` (`src/lib/mepro.ts`).

- [ ] **Step 4: Rodar e ver passar**

Run: `cd src-tauri && cargo test mepro && cd .. && npx tsc --noEmit -p .`
Expected: PASS, incluindo o teste antigo `le_e_move_cards_no_mepro_simulado`.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/mepro.rs src-tauri/src/lib.rs src/lib/mepro.ts
git commit -m "ME.PRO: hierarquia, árvore, docs e tarefa do Bug pela REST"
```

---

### Task 2: Classificar o card (`src/lib/work.ts`)

**Files:**
- Create: `src/lib/work.ts`
- Test: `src/lib/work.test.ts`

**Interfaces:**
- Consumes: `MeproCard` (Task 1).
- Produces:

```ts
export type WorkKind = "pdd" | "bug";
export type Work = { key: string; kind: WorkKind };
export type Classified =
  | { kind: "pdd"; work: Work; focus: string | null; card: MeproCard }      // PDD ou história: abre o maestro
  | { kind: "repo-task"; work: Work; parent: string; card: MeproCard }      // subtarefa de PDD
  | { kind: "bug"; work: Work; card: MeproCard }
  | { kind: "bug-task"; work: Work; parent: string; card: MeproCard }
  | { kind: "standalone"; card: MeproCard }                                 // TASK-n
  | { kind: "no-planning"; card: MeproCard }                                // Ideia sem Iniciativa
  | { kind: "pick-initiative"; options: MeproCard[]; card: MeproCard }      // Ideia com várias
  | { kind: "plain"; card: MeproCard | null };                              // CP, outros, erro
export type MeproApi = { issue: (key: string) => Promise<MeproCard>; children: (key: string) => Promise<MeproCard[]> };
export async function classifyCard(key: string, api: MeproApi): Promise<Classified>;
export function classifiedLabel(c: Classified): string;
/** Status em que o dev da tarefa já terminou. */
export const DEV_DONE: readonly string[];
export function devDone(c: Pick<MeproCard, "status" | "statusCategoria">): boolean;
```

- [ ] **Step 1: Escrever os testes que falham**

Monte um `api` falso a partir de um mapa de cards com o formato real. Use as chaves e os pais vistos no ME.PRO:
- PI-5302 é Ideia, com profundidade e raiz nulas;
- PI-5877 é Iniciativa, com pai PI-5302;
- PI-6023 é Tarefa no nível tarefa, com pai PI-5877;
- PI-6034 é Tarefa no nível subtarefa, com pai PI-6023;
- PI-2388 é Ideia, e o único filho é PI-5621, Iniciativa;
- PI-1 é Ideia sem filhos;
- PI-2 é Ideia com duas Iniciativas;
- PD-104382 é Ideia no nível subprojeto;
- PD-89038 é Tarefa no nível tarefa, com pai PD-104382;
- PD-89824 é Subtarefa no nível subtarefa, com pai PD-89038;
- PF-94400 é Incidente sem pai;
- PF-94532 é Tarefa com pai PF-94400;
- TASK-104070 é Tarefa;
- CP-40018 é Projeto, com macro CP.

```ts
it.each([
  ["PI-5877", { kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: null }],
  ["PI-2388", { kind: "pdd", work: { key: "PI-5621", kind: "pdd" }, focus: null }],
  ["PI-6023", { kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: "PI-6023" }],
  ["PI-6034", { kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023" }],
  ["PD-104382", { kind: "pdd", work: { key: "PD-104382", kind: "pdd" }, focus: null }],
  ["PD-89038", { kind: "pdd", work: { key: "PD-104382", kind: "pdd" }, focus: "PD-89038" }],
  ["PD-89824", { kind: "repo-task", work: { key: "PD-104382", kind: "pdd" }, parent: "PD-89038" }],
  ["PF-94400", { kind: "bug", work: { key: "PF-94400", kind: "bug" } }],
  ["PF-94532", { kind: "bug-task", work: { key: "PF-94400", kind: "bug" }, parent: "PF-94400" }],
  ["TASK-104070", { kind: "standalone" }],
  ["CP-40018", { kind: "plain" }],
  ["PI-1", { kind: "no-planning" }],
])("classifica %s", async (key, expected) => {
  expect(await classifyCard(key, api)).toMatchObject(expected);
});

it("Ideia com várias Iniciativas pede para escolher", async () => {
  const c = await classifyCard("PI-2", api);
  expect(c.kind).toBe("pick-initiative");
  expect(c.kind === "pick-initiative" && c.options.map((o) => o.key)).toHaveLength(2);
});

it("erro do ME.PRO vira card comum, sem lançar", async () => {
  const broken: MeproApi = { issue: () => Promise.reject("rede"), children: () => Promise.reject("rede") };
  expect(await classifyCard("PI-5877", broken)).toEqual({ kind: "plain", card: null });
});

it("dev concluído", () => {
  expect(devDone({ status: "Waiting for Build", statusCategoria: "in_progress" })).toBe(true);
  expect(devDone({ status: "Concluído", statusCategoria: "done" })).toBe(true);
  expect(devDone({ status: "Revisão de Código", statusCategoria: "in_progress" })).toBe(false);
});

it("rótulo do diálogo", () => {
  expect(classifiedLabel({ kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card: c6034 })).toBe("Tarefa de PI-6023 · PDD PI-5877");
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: FAIL (o módulo não existe).

- [ ] **Step 3: Implementar `classifyCard`, `classifiedLabel` e `devDone`**

Regras do spec, seção 1:
- Decida pela `profundidade`. Quando ela faltar, use `macro` + `tipo` (a Ideia do PI vem sem profundidade).
- A raiz de uma história do PD é o primeiro ancestral com profundidade `subprojeto`, ou o `raizKey`, se não houver nenhum. Esse recurso ao `raizKey` vale só no PD.
- TASK-n é reconhecido pelo prefixo da chave.
- PF: Bug, Incidente e Bug Improcedente sem pai são `bug`. Tarefa ou Subtarefa sobem até o Bug ou Incidente.
- Qualquer exceção vira `{ kind: "plain", card: null }`.
- `DEV_DONE` tem a lista exata do spec, seção 5: Waiting for Build, Preparação para QA, Ready For Testing QA, Tests QA, Ready for Testing, QA, EM TESTES, Testes Integrados/Hml (STG), Preparação para STG, LIBERADO EM STG, Deployment e Preparation For Production.
- Rótulos de `classifiedLabel`:
  - `pdd` sem foco: "PDD KEY · título";
  - `pdd` com foco: "História FOCO · PDD KEY";
  - `repo-task`: "Tarefa de PAI · PDD KEY";
  - `bug`: "Bug KEY · título";
  - `bug-task`: "Tarefa do Bug KEY";
  - `standalone`: "Tarefa avulsa";
  - `no-planning`: "Ideia sem Iniciativa: a planning ainda não criou o PDD";
  - `pick-initiative`: "Ideia com várias Iniciativas: escolha o PDD";
  - `plain`: "".

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/work.ts src/lib/work.test.ts
git commit -m "Maestro: classificação do card do ME.PRO (PDD, Bug, avulsa)"
```

---

### Task 3: Dados da sessão e MCP (`work`, `kind`, `base`, recusas)

**Files:**
- Modify: `src/types.ts` (Session, TaskTarget)
- Modify: `src/lib/source.ts` (TaskPlan)
- Modify: `src/lib/mcpTools.ts` (`create_task`, `list_sessions`, `read_session`)
- Modify: `src-tauri/src/mcp.rs` (schema do `create_task`: `base`)
- Modify: `src/lib/mepro.ts` (`meproKey`)
- Modify: `src/App.tsx` (`createSession` grava `work`)
- Test: `src/lib/mcpTools.test.ts`, `src/lib/mepro.test.ts`

**Interfaces:**
- Consumes: `Work` (Task 2).
- Produces:
  - `Session.kind?: "maestro"`, `Session.work?: Work | null`;
  - `TaskTarget` new-worktree ganha `base?: string`;
  - `TaskPlan.work?: Work | null` e `TaskPlan.bug?: { key: string; title: string } | null`;
  - `meproKey(s: Pick<Session, "card" | "branch" | "kind">)` devolve `null` quando `kind === "maestro"`;
  - o `create_task` do MCP aceita `base` (string), herda `work` de quem chama e recusa chave duplicada e pasta principal ocupada.

- [ ] **Step 1: Escrever os testes que falham**

```ts
// mcpTools.test.ts, no estilo dos testes de create_task que já existem
it("create_task herda o work de quem chama e repassa a base", async () => {
  // caller com work { key: "PI-5877", kind: "pdd" }; args { project: "meweb", from: "PI-6034", parent: "PI-6023", base: "feature/PI-6038" }
  // espera createTask chamado com plan.work = { key: "PI-5877", kind: "pdd" }, plan.parent = "PI-6023" e target.base = "feature/PI-6038"
});
it("create_task recusa um card que já tem aba", async () => {
  // sessions já tem uma aba com card PI-6034 (id "s9", título "PI-6034 · backend")
  // espera ok false e um texto que contém "s9" e "PI-6034 · backend"; createTask não é chamado
});
it("create_task recusa a pasta principal ocupada", async () => {
  // sessions tem uma aba do projeto meweb sem worktreePath (título "ajuste local"); args where: "main"
  // espera ok false e um texto com "ajuste local"
});
it("list_sessions mostra work e kind", async () => { /* campos work e kind presentes */ });

// mepro.test.ts
it("aba maestro não tem chave para mover status", () => {
  expect(meproKey({ card: { key: "PI-5877", url: "" }, branch: null, kind: "maestro" })).toBeNull();
});
```

Escreva os corpos completos no padrão dos testes vizinhos de `create_task`, com `ctx` falso e `createTask` espionado.

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/mcpTools.test.ts src/lib/mepro.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- `create_task`: `plan.work = caller?.work ?? null`.
  - Com `where === "worktree"`, a target recebe `base: str(args.base) || undefined`.
  - Antes de `createTask`, recuse se `plan.card` já tem aba. Texto: `Já existe uma aba para ${key}: "${title}" (id ${id}). Use send_to_session.`
  - Com `where === "main"`, recuse se outra aba do mesmo projeto não tiver `worktreePath` e não for maestro. Texto: `A pasta principal de ${project} já está em uso pela aba "${title}". Use where: "worktree".`
- `list_sessions` e `read_session` devolvem também `work` e `kind`.
- `mcp.rs`, no schema do `create_task`, ganha a propriedade `base` com a descrição: "Opcional. Branch de onde a branch nova nasce (ex.: a de uma tarefa irmã ainda não mergeada). Padrão: a branch padrão do remoto."
- `App.tsx` `createSession`: tira `work` do plano e grava na `Session`.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run && npx tsc --noEmit -p . && cd src-tauri && cargo test mcp`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/lib/source.ts src/lib/mcpTools.ts src/lib/mcpTools.test.ts src/lib/mepro.ts src/lib/mepro.test.ts src-tauri/src/mcp.rs src/App.tsx
git commit -m "Sessão com work e kind; create_task com base e sem duplicar aba"
```

---

### Task 4: Worktree: reusar branch e worktree, base da branch nova

**Files:**
- Modify: `src-tauri/src/git.rs` (`worktree_create` com `base`)
- Modify: `src/lib/source.ts` (`reuseTarget`)
- Modify: `src/App.tsx` (`createSession` aplica `reuseTarget` e passa `base`)
- Test: `src-tauri/src/git.rs` (`mod tests`), `src/lib/source.test.ts`

**Interfaces:**
- Consumes: `TaskTarget.base` (Task 3).
- Produces:
  - `worktree_create(repo, name, branch, existing, path_template, task, base: Option<String>)`;
  - `export function reuseTarget(target: TaskTarget, branches: string[], worktrees: Worktree[]): TaskTarget` em `source.ts`.

- [ ] **Step 1: Escrever os testes que falham**

```ts
// source.test.ts
const nova = { kind: "new-worktree", dirName: "PI-1", branch: "feature/PI-1", existing: false } as const;
it("usa a worktree que já está na branch", () => {
  expect(reuseTarget(nova, [], [{ path: "C:/wt/PI-1", branch: "feature/PI-1", main: false }])).toEqual({ kind: "existing", path: "C:/wt/PI-1", branch: "feature/PI-1" });
});
it("abre a branch local ou só remota sem criar outra", () => {
  expect(reuseTarget(nova, ["feature/PI-1"], [])).toMatchObject({ kind: "new-worktree", existing: true });
  expect(reuseTarget(nova, ["origin/feature/PI-1"], [])).toMatchObject({ kind: "new-worktree", existing: true, branch: "feature/PI-1" });
});
it("branch nova continua nova", () => {
  expect(reuseTarget(nova, ["main"], [])).toEqual(nova);
});
```

```rust
// git.rs
#[test]
fn branch_nova_nasce_da_branch_padrao_do_remoto() {
    let origin = temp_repo("origem");
    let base = origin.parent().unwrap().join("clone");
    git(origin.parent().unwrap(), &["clone", "-q", &origin.to_string_lossy(), &base.to_string_lossy()]).unwrap();
    // O clone muda para uma feature com um commit a mais.
    git(&base, &["switch", "-q", "-c", "feature/outra"]).unwrap();
    git(&base, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "f"]).unwrap();
    let wt = worktree_create(base.to_string_lossy().into(), "PI-9".into(), Some("feature/PI-9".into()), None, None, None, None).unwrap();
    let head = git(Path::new(&wt.path), &["rev-parse", "HEAD"]).unwrap();
    assert_eq!(head, git(&base, &["rev-parse", "origin/HEAD"]).unwrap());
    let _ = std::fs::remove_dir_all(origin.parent().unwrap());
}
```

Os testes antigos de `worktree_create` ganham o último argumento `None`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/source.test.ts && cd src-tauri && cargo test worktree`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- `worktree_create`: só no caminho de branch nova (sem `existing`), rode `git fetch -q origin` ignorando o erro.
  - A base é o `base` informado. Sem ele, é `origin/HEAD`, se `rev-parse --verify --quiet origin/HEAD` passar. Senão, nenhuma, como hoje.
  - Com base, use `worktree add -b <branch> <pasta> <base>`.
- `reuseTarget`:
  - só age sobre `new-worktree`;
  - primeiro procura uma worktree não principal na mesma branch;
  - depois procura `branch` ou `origin/${branch}` em `branches`, o que vira `existing: true`;
  - senão, devolve a target como veio.
- `createSession`: com target new-worktree e `plan.card`, chame `reuseTarget` com `git_branches` e `worktree_list` do projeto antes de `worktree_create`. Passe `base: target.base ?? null`.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run && cd src-tauri && cargo test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/git.rs src/lib/source.ts src/lib/source.test.ts src/App.tsx
git commit -m "Worktree: reusa branch e worktree do card e nasce da branch padrão do remoto"
```

---

### Task 5: A aba maestro

**Files:**
- Create: `src-tauri/src/pdd.rs` (pasta do PDD)
- Modify: `src-tauri/src/lib.rs` (módulo e comando)
- Create: `src/lib/maestro.ts`
- Test: `src/lib/maestro.test.ts`, `src-tauri/src/pdd.rs` (`mod tests`)
- Modify: `src/App.tsx` (`openMaestro`, projeto interno nas buscas e no `restoreSessions`)

**Interfaces:**
- Consumes: `MeproCard` (Task 1), `Work` (Task 2), `Session.kind` e `Session.work` (Task 3).
- Produces:
  - Rust `pub fn prepare_in(base: &Path, key: &str, content: &str) -> Result<PathBuf, String>`: valida a chave (`^[A-Z][A-Z0-9]*-\d+$`), cria `base/pdd/KEY/`, grava `PDD.md` e devolve a pasta.
  - Comando `pdd_prepare(app: AppHandle, key: String, content: String) -> Result<String, String>`, com `base = app.path().app_local_data_dir()`.
  - TS:

```ts
export const MAESTRO_PROJECT_ID = "maestro";
export const MAESTRO_PROJECT: Project; // { id: "maestro", name: "Maestro", path: "", mono: "MA", color: <primeira cor de PROJECT_COLORS> }
export function pddMarkdown(pdd: MeproCard, docs: string, tree: MeproCard[], sessions: Session[]): string;
export function maestroPrompt(key: string, focus: string | null): string;
export function findMaestro(sessions: Session[], key: string): Session | null;
```

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("PDD.md traz descrição, docs, árvore e abas abertas", () => {
  const md = pddMarkdown(pi5877, "doc do PDD", [h6023, t6034, h6024], [aba6034]);
  expect(md).toContain("# PI-5877 · Obrigatoriedade");
  expect(md).toContain("doc do PDD");
  expect(md).toMatch(/PI-6023.*\n.*PI-6034 .*Waiting for Build.*aba aberta/);
  expect(md).toContain("PI-6024");
});
it("primeiro pedido conduz a divisão com uma aprovação só", () => {
  const p = maestroPrompt("PI-5877", null);
  for (const s of ["PDD.md", "contrato.md", "getIssueChildren", "createIssues", "create_task", "base", "where", "não edite código", "uma única aprovação"]) expect(p).toContain(s);
  expect(maestroPrompt("PI-5877", "PI-6024")).toContain("Comece pela história PI-6024");
});
it("acha o maestro do PDD", () => {
  expect(findMaestro([abaComum, maestro5877], "PI-5877")?.id).toBe(maestro5877.id);
  expect(findMaestro([abaComum], "PI-5877")).toBeNull();
});
```

```rust
#[test]
fn prepara_a_pasta_do_pdd() {
    let base = std::env::temp_dir().join(format!("cw-pdd-{}", std::process::id()));
    let dir = prepare_in(&base, "PI-5877", "# x").unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("PDD.md")).unwrap(), "# x");
    assert!(prepare_in(&base, "../x", "").is_err());
    let _ = std::fs::remove_dir_all(base);
}
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/maestro.test.ts && cd src-tauri && cargo test pdd`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- `maestroPrompt` segue o spec, seção 3, passos 1 a 5, mais as listas "Pergunta sempre" e "Não pergunta" e a regra "não edite código". Ele também precisa trazer:
  - a tabela do plano com as colunas história, tarefa (`[repo] [camada] descrição`), repositório, onde (worktree ou main), base e "abrir agora";
  - reler `getIssueChildren` logo antes de `createIssues`;
  - escrever `contrato.md` na própria pasta e passar o caminho dele nas `instructions` de cada `create_task`.
- `pddMarkdown` monta: título, status e datas, a descrição, os docs, a árvore indentada (história → tarefas, com status) e, em cada tarefa, "aba aberta" quando existe sessão com aquele `card.key`.
- `App.tsx` `openMaestro(key: string, focus: string | null)`:
  1. lê `mepro_issue`, `mepro_docs` e `mepro_tree`;
  2. chama `pdd_prepare` com o `pddMarkdown`, mesmo se o maestro já existir, para reescrever o `PDD.md`;
  3. se `findMaestro` achar uma aba, só seleciona ela;
  4. senão, cria a `Session` com `projectId: MAESTRO_PROJECT_ID`, `title: "${key} · Maestro"`, `branch: null`, `cwd` igual à pasta, `card: { key, url: cardUrl(key) }`, `kind: "maestro"`, `work: { key, kind: "pdd" }` e `prompt: maestroPrompt(key, focus)`. Não chama `moveCard`.
- Nas buscas por projeto (`projects.find` por `projectId`) e no contexto do MCP, use `[...projects, MAESTRO_PROJECT]`. O `loadSessions` recebe `[...p.map((x) => x.id), MAESTRO_PROJECT_ID]`. O `MAESTRO_PROJECT` não entra em `saveProjects`, na lista de projetos da Nova tarefa nem na seção Projetos.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run && npx tsc --noEmit -p . && cd src-tauri && cargo test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/pdd.rs src-tauri/src/lib.rs src/lib/maestro.ts src/lib/maestro.test.ts src/App.tsx
git commit -m "Aba maestro: pasta do PDD, PDD.md e primeiro pedido"
```

---

### Task 6: Nova tarefa segue um caminho para cada tipo

**Files:**
- Modify: `src/components/NewTaskDialog.tsx`
- Modify: `src/App.tsx` (props novas, fluxo do Bug)
- Test: `src/lib/work.test.ts` (`dialogAction`)

**Interfaces:**
- Consumes: `classifyCard`, `classifiedLabel` e `Classified` (Task 2); `openMaestro` (Task 5); o comando `mepro_bug_task` (Task 1); `TaskPlan.work` e `TaskPlan.bug` (Task 3).
- Produces:
  - `export function dialogAction(c: Classified | null): "maestro" | "bug" | "task"` em `work.ts`: `pdd` vira `"maestro"`, `bug` vira `"bug"` e todo o resto vira `"task"`;
  - prop nova do `NewTaskDialog`: `onOpenMaestro: (key: string, focus: string | null) => Promise<void>`.

- [ ] **Step 1: Escrever o teste que falha**

```ts
it("ação do diálogo por tipo", () => {
  expect(dialogAction(null)).toBe("task");
  expect(dialogAction({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: null, card })).toBe("maestro");
  expect(dialogAction({ kind: "bug", work: { key: "PF-1", kind: "bug" }, card })).toBe("bug");
  expect(dialogAction({ kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card })).toBe("task");
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- No diálogo, com `source.kind === "card"` e `meproConnected`, chame `classifyCard` depois do mesmo atraso de 350 ms usado na leitura do Jira, com `api = { issue: (k) => invoke("mepro_issue", { key: k }), children: (k) => invoke("mepro_children", { key: k }) }`. Mostre `classifiedLabel` na `source-hint`.
- `"maestro"`:
  - esconda "Projeto" e "Onde trabalhar";
  - o botão principal vira "Abrir maestro" e chama `onOpenMaestro(work.key, focus)`;
  - em `pick-initiative`, mostre um `<select>` com as Iniciativas, e a escolhida vira o `work.key`.
- `"bug"`:
  - mostre a linha "Vou criar a tarefa `[<projeto>] <título>` sob <BUG> e abrir em <projeto>", ou "usar a tarefa que já existir" quando o Bug já tiver uma;
  - o botão vira "Criar tarefa e abrir";
  - o plano vai com `bug: { key, title: card.titulo ?? key }`.
- `"task"` com `repo-task` ou `bug-task`: o plano vai com `parent` e `work` vindos da classificação.
- `no-planning`: mostre o aviso e siga como card comum.
- `App.tsx` `onCreate`, com `plan.bug`:
  1. chame `mepro_bug_task(bug, project.name, title)`;
  2. refaça o plano com `planTask(title, { kind: "card", key: tarefa.key }, meproUrl)`, mais `parent: bug` e `work: { key: bug, kind: "bug" }`;
  3. se a target for new-worktree, refaça também `dirName` e `branch` com a chave nova.

  Se falhar, a promessa rejeita, e o diálogo já mostra o erro sem abrir nada.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run && npx tsc --noEmit -p .`
Expected: PASS.

- [ ] **Step 5: Conferir na prévia**

Rode a prévia ("ui-me", porta 1420, `http://localhost:1420/dev/preview.html?retomar`). Acrescente em `dev/mock.ts` respostas para `mepro_issue`, `mepro_children` e `mepro_bug_task` com os cards da Task 2. Confira:
- PI-5877 mostra "PDD PI-5877 · …" e o botão "Abrir maestro";
- PF-94400 mostra a linha do Bug;
- uma chave desconhecida segue o fluxo de hoje.

- [ ] **Step 6: Commit**

```bash
git add src/components/NewTaskDialog.tsx src/App.tsx src/lib/work.ts src/lib/work.test.ts dev/mock.ts
git commit -m "Nova tarefa: abre o maestro para PDD e cria a tarefa do Bug"
```

---

### Task 7: Sessões antigas ganham `work`

**Files:**
- Modify: `src/lib/work.ts` (`workOf`)
- Modify: `src/App.tsx` (efeito de migração)
- Test: `src/lib/work.test.ts`

**Interfaces:**
- Consumes: `classifyCard` (Task 2).
- Produces: `export function workOf(c: Classified): Work | null`: devolve o `work` de `pdd`, `repo-task`, `bug` e `bug-task`, e `null` nos demais.

- [ ] **Step 1: Escrever o teste que falha**

```ts
it("work vindo da classificação", () => {
  expect(workOf({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: "PI-6023", card })).toEqual({ key: "PI-5877", kind: "pdd" });
  expect(workOf({ kind: "standalone", card })).toBeNull();
  expect(workOf({ kind: "plain", card: null })).toBeNull();
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- Efeito no `App.tsx`, com o ME.PRO conectado e as sessões carregadas: para cada chave distinta `s.parent ?? meproKey(s)` de sessões sem `work` e não maestro, chame `classifyCard` uma vez, em sequência.
- Guarde as chaves já tentadas num `useRef(new Set())`.
- Aplique `workOf` com `setSessions`.
- A aba mãe antiga (o card é o PDD ou a história, sem `parent`) ganha o `work` do PDD e fica sem `kind`.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run && npx tsc --noEmit -p .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/work.ts src/lib/work.test.ts src/App.tsx
git commit -m "Sessões antigas ganham o work pelo ME.PRO"
```

---

### Task 8: Barra lateral por trabalho

**Files:**
- Modify: `src/lib/work.ts` (`groupByWork`)
- Modify: `src/components/Sidebar.tsx`
- Modify: `src/App.tsx` (estado `trees`, `meproKeys` com as chaves de `work`, props)
- Modify: `src/styles.css` (só com tokens)
- Test: `src/lib/work.test.ts`

**Interfaces:**
- Consumes: `Work`, `devDone` e `MeproCard`; `Session.work` e `Session.kind`; o comando `mepro_tree`.
- Produces:

```ts
export type StoryGroup = { key: string; title: string | null; sessions: Session[] };
export type WorkGroup = { work: Work; title: string | null; maestro: Session | null; direct: Session[]; stories: StoryGroup[]; done: number; total: number };
export type WorkGroups = { pdds: WorkGroup[]; bugs: WorkGroup[]; loose: Session[] };
export function groupByWork(sessions: Session[], cards: Record<string, MeproCard>, trees: Record<string, MeproCard[]>, narrowed: boolean): WorkGroups;
```

- Props novas do `Sidebar`: `cards: Record<string, MeproCard>`, `trees: Record<string, MeproCard[]>`, `onOpenMaestro: (key: string) => void`.

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("PDD com duas histórias num grupo só, com maestro e progresso", () => {
  const g = groupByWork([maestro5877, aba6034, aba6037, abaMae5877, abaBug, abaSolta], cards, { "PI-5877": [h6023, t6034, t6037, h6024] }, false);
  expect(g.pdds).toHaveLength(1);
  const pdd = g.pdds[0];
  expect(pdd.maestro?.id).toBe(maestro5877.id);
  expect(pdd.direct.map((s) => s.id)).toEqual([abaMae5877.id]);                 // aba mãe antiga
  expect(pdd.stories.map((s) => [s.key, s.sessions.length])).toEqual([["PI-6023", 2], ["PI-6024", 0]]); // 6024 "a abrir"
  expect([pdd.done, pdd.total]).toEqual([1, 2]);                                 // t6034 Waiting for Build
  expect(g.bugs.map((b) => b.work.key)).toEqual(["PF-94400"]);
  expect(g.loose.map((s) => s.id)).toEqual([abaSolta.id]);
});
it("com filtro ou busca, some o que não tem sessão visível", () => {
  const g = groupByWork([aba6037], cards, { "PI-5877": [h6023, t6037, h6024] }, true);
  expect(g.pdds[0].stories.map((s) => s.key)).toEqual(["PI-6023"]);
  expect(g.bugs).toEqual([]);
});
it("sem work, a sessão fica em Avulsas", () => {
  expect(groupByWork([{ ...aba6034, work: undefined }], {}, {}, false).loose).toHaveLength(1);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `groupByWork`**

- Sessão com `work` vai para o grupo daquela chave. Se for `kind === "maestro"`, vai para `maestro`. Se o `parent` for diferente da chave, vai para a história do `parent`. Senão, vai para `direct`.
- Num PDD, as histórias vêm da árvore (cards com `paiKey === work.key`), mais as histórias de sessões que não estão na árvore, todas em ordem de chave.
- `total` são as tarefas da árvore cujo `paiKey` é uma história, e `done` são as que passam em `devDone`.
- `title` vem de `cards[work.key]?.titulo ?? null`.
- Com `narrowed`, saem as histórias sem sessão e os grupos sem nenhuma sessão.
- Os grupos ficam em ordem de chave.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: PASS.

- [ ] **Step 5: Ligar a barra lateral**

- `Sidebar.tsx`: troque o laço `p.projects.map` das sessões pelas seções **PDDs**, **Bugs** e **Avulsas**, cada uma só quando tiver itens.
  - A linha do PDD tem chave, título e `done/total`.
  - Logo abaixo vem a linha do maestro, ou um botão "Abrir maestro" que chama `onOpenMaestro(key)`.
  - Depois vêm as histórias como subgrupos. Uma história sem sessão aparece recolhida, com "a abrir". As sessões vêm dentro das histórias.
  - Toda linha de sessão mostra a sigla do projeto (`Monogram`, com `MAESTRO_PROJECT` para o maestro). Reaproveite `row()`.
  - Recolher PDD, Bug e história usa o mesmo `collapsed` com as chaves `w:KEY` e `h:KEY`. Grupo recolhido mostra o `aggregateLook` das sessões dele, como o projeto recolhido faz hoje.
- **Projetos**: seção no fim, recolhível (chave `projects`), com uma linha por projeto (sigla e nome) e as ações de hoje: o "+" de Nova tarefa em <projeto>, o `ProjectMenu` e o botão "Adicionar projeto" no cabeçalho e na lista vazia.
- `SidebarRail`: agrupa na mesma ordem (PDDs, Bugs, Avulsas), um `rail-group` por grupo.
- `groupSubtasks` deixa de ser usado na barra lateral. Remova a função se ela não tiver mais nenhum uso.
- `App.tsx`:
  - o estado `trees` se atualiza a cada 2 minutos com `mepro_tree` para cada chave distinta de `work` do tipo pdd;
  - `meproKeys` inclui `s.work?.key`;
  - passe `cards`, `trees` e `onOpenMaestro: (key) => openMaestro(key, null)`.

- [ ] **Step 6: Conferir na prévia**

Na prévia, com sessões de mock cobrindo um PDD com maestro, duas histórias, um Bug com duas abas e uma avulsa, confira:
- as três seções e a seção Projetos;
- o filtro "Precisa de você" e a busca;
- recolher e expandir, e se o estado volta depois de recarregar;
- a barra recolhida.

Tire uma captura de tela para mostrar ao usuário.

- [ ] **Step 7: Commit**

```bash
git add src/lib/work.ts src/lib/work.test.ts src/components/Sidebar.tsx src/App.tsx src/styles.css src/lib/board.ts
git commit -m "Barra lateral por trabalho: PDDs, Bugs e Avulsas"
```

---

### Task 9: Quadro com filtro por trabalho

**Files:**
- Modify: `src/components/Board.tsx`
- Modify: `src/App.tsx` (o quadro recebe as sessões sem as abas maestro, mais `trees`)
- Modify: `src/lib/work.ts` (`workChips`)
- Test: `src/lib/work.test.ts`

**Interfaces:**
- Consumes: `groupByWork` (Task 8).
- Produces: `export function workChips(sessions: Session[], trees: Record<string, MeproCard[]>): { key: string; label: string; count: number }[]`, com `label` no formato `"PI-5877 · 1/2"` para PDD e só a chave para Bug.

- [ ] **Step 1: Escrever o teste que falha**

```ts
it("filtros do quadro por trabalho, com progresso", () => {
  expect(workChips([aba6034, aba6037, abaBug], { "PI-5877": [h6023, t6034, t6037] })).toEqual([
    { key: "PF-94400", label: "PF-94400", count: 1 },
    { key: "PI-5877", label: "PI-5877 · 1/2", count: 2 },
  ]);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/work.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

- `workChips` usa `groupByWork(sessions, {}, trees, false)` e conta só as sessões que não são maestro.
- No `Board.tsx`, os botões de `pis`/`ofPi` viram `workChips`, e o filtro `w:KEY` mostra as sessões com `work?.key === KEY`.
- No `App.tsx`, passe `sessions.filter((s) => s.kind !== "maestro")` e `trees` ao `<Board>`. Confira que o `refreshMrs` ignora sessões sem branch, porque o maestro não tem branch.

- [ ] **Step 4: Rodar tudo**

Run: `npx vitest run && npx tsc --noEmit -p . && cd src-tauri && cargo test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/Board.tsx src/App.tsx src/lib/work.ts src/lib/work.test.ts
git commit -m "Quadro: filtro por PDD e Bug com progresso, sem as abas maestro"
```

---

## Fora deste plano (fase 2)

O painel do PDD no topo da aba maestro e os avisos automáticos das abas filhas ao maestro (spec, seção 8).
