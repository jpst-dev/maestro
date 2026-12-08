# Ajuste fino de design Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tirar as repetições da faixa, do painel, da barra lateral e do quadro, mostrar no Resumo o status do card e a história/PDD, deixar um botão só para o painel e achar a causa do painel que abre devagar.

**Architecture:** Duas funções puras novas (`displayTitle` em `src/lib/projects.ts`, `whereOf` em `src/lib/work.ts`), usadas pelos componentes. O resto é remoção de JSX. O título salvo da sessão não muda; é só exibição.

**Tech Stack:** React 19 + TS, Vitest, Tauri 2 (WebView2 no Windows).

**Spec:** `docs/superpowers/specs/2026-12-07-ajuste-fino-design.md`

## Global Constraints

- Regra: "a faixa diz onde você está; o painel guarda os detalhes". Nada aparece duas vezes na mesma tela.
- Textos em português; nome único "painel da sessão".
- Tooltips, `aria-label` e o que vai para o Claude continuam com o título completo (`session.title`).
- Vitest com `--reporter=json --outputFile=.vitest/out.json` (Node 20), `npx tsc --noEmit` e `cargo test` a cada tarefa. Não rodar prettier em arquivos inteiros.
- Mesma branch `feat/chat-maestro` (PR #39). Sem push sem o usuário pedir.

## Review Focus

- Título que é só a chave (`PI-6034`, aba aberta pela chave sem título): `displayTitle` não pode devolver vazio; devolve o título original.
- Etiqueta de outro projeto (`[service-sheet-api]` numa sessão do meweb) não sai: só a do projeto da própria sessão (comparação sem caixa).
- Aba sem card, sem ME.PRO ou com a árvore ainda não carregada: o Resumo não quebra e não mostra a linha de história.
- Aba maestro: Resumo continua mostrando "Pasta do PDD (PDD.md e contrato.md)" e sem a linha de história.
- Painel recolhido: o trilho continua abrindo Resumo/Navegador/Arquivos; o botão da faixa (Ctrl+Shift+O) recolhe e mostra.

---

### Task 1: `displayTitle` e uso na barra lateral, abas e quadro

**Files:**
- Modify: `src/lib/projects.ts` (nova função exportada)
- Test: `src/lib/projects.test.ts`
- Modify: `src/components/Sidebar.tsx:154`, `src/components/SessionTabs.tsx:69`, `src/components/Board.tsx:179`

**Interfaces:**
- Produces: `displayTitle(title: string, key: string | null | undefined, projectName: string | undefined): string`

- [ ] **Step 1: testes que falham** em `projects.test.ts`, `describe("displayTitle")`:
  - `displayTitle("PI-6034 · [meweb] [Backend] FRS por nível", "PI-6034", "meweb")` → `"[Backend] FRS por nível"`
  - `displayTitle("PI-6034 · [MEWEB] FRS", "PI-6034", "meweb")` → `"FRS"` (sem caixa)
  - `displayTitle("PF-1 · [service-sheet-api] X", "PF-1", "meweb")` → `"[service-sheet-api] X"`
  - `displayTitle("PI-6034", "PI-6034", "meweb")` → `"PI-6034"` (nunca vazio)
  - `displayTitle("Paginação da API", null, "meweb")` → `"Paginação da API"`
  - `displayTitle("PI-9 · Outro", "PI-6034", "meweb")` → `"PI-9 · Outro"` (prefixo de outra chave fica)
- [ ] **Step 2:** rodar o vitest; esperado: FAIL, `displayTitle` não existe.
- [ ] **Step 3:** implementar. Tira `^${key} · ` e depois `^\[${projectName}\]\s*` (regex com o nome escapado, flag `i`); se o resultado ficar vazio, devolve `title`.
- [ ] **Step 4:** usar na exibição: Sidebar linha (`session-title`, chave = `meproKey(s)`), SessionTabs (`tab-title`, chave = `meproKey(session)`), Board (`title` da linha 179, chave = `card?.key`). `title=`/`data-tip`/`aria-label` continuam com `session.title`.
- [ ] **Step 5:** vitest, tsc e cargo verdes; commit `Título sem a chave e sem o projeto repetidos na barra, abas e quadro`.

### Task 2: `whereOf`: em que história e PDD/Bug a aba está

**Files:**
- Modify: `src/lib/work.ts` (extrair `storyKey` de dentro de `groupByWork` para `storyKeyIn`, e nova `whereOf`)
- Test: `src/lib/work.test.ts`

**Interfaces:**
- Produces:
  - `storyKeyIn(tree: MeproCard[], workKey: string, key: string | null): string | null` (mesma lógica de hoje: sobe até 5 níveis até o filho direto do PDD). `groupByWork` passa a usá-la, sem mudar comportamento.
  - `whereOf(s: Session, cards: Record<string, MeproCard>, trees: Record<string, MeproCard[]>): { work: Work; workTitle: string | null; story: { key: string; title: string | null } | null } | null`
    - `null` quando `s.work` não existe ou `s.kind === "maestro"`.
    - `story`: `storyKeyIn(trees[work.key] ?? [], work.key, meproKey(s))`; se a árvore não acha, cai em `s.parent` quando `s.parent !== work.key`; título do card na árvore ou em `cards`.

- [ ] **Step 1: testes que falham** (reusar os mocks de árvore de `work.test.ts`):
  - tarefa PI-6034 sob a história PI-6030 do PDD PI-5877 → `{ work: {key:"PI-5877",kind:"pdd"}, story: { key: "PI-6030", title: <título da história> } }`
  - a aba da própria história → `story.key` é ela mesma
  - sessão sem `work` → `null`; aba maestro → `null`
  - árvore vazia e `parent: "PI-6030"` → `story.key === "PI-6030"`, `title: null` se não estiver em `cards`
  - Bug sem história: `{ work: {kind:"bug"}, story: null }`
- [ ] **Step 2:** vitest; esperado: FAIL, `whereOf` não existe.
- [ ] **Step 3:** implementar `storyKeyIn` e `whereOf`; trocar a closure de `groupByWork` por `storyKeyIn`.
- [ ] **Step 4:** vitest (os testes de `groupByWork` continuam verdes), tsc, cargo; commit `whereOf: história e PDD da aba`.

### Task 3: Resumo enxuto

**Files:**
- Modify: `src/components/SessionSummary.tsx`, `src/App.tsx` (onde monta `<SessionSummary>`, ~linha 1250), `src/styles.css` (remover `.summary-folder`, `.summary-meter`, `.summary-bar` se ficarem sem uso)

**Interfaces:**
- Consumes: `displayTitle` (Task 1), `whereOf` (Task 2)
- Produces: props novas `card?: MeproCard` e `where: ReturnType<typeof whereOf>`. O App passa `card={meproCards[meproKey(current) ?? ""]}` e `where={whereOf(current, meproCards, trees)}`.

- [ ] **Step 1:** cartão Tarefa:
  - linha 1: `displayTitle(session.title, session.card?.key, project.name)` (com `title={session.title}`);
  - linha 2: `↗ {key} · {card?.status ?? (jira ? "Jira" : "ME.PRO")}`;
  - linha 3: maestro → "Pasta do PDD (PDD.md e contrato.md)"; senão, com `where` → `História: {story.title ?? story.key} · {PDD|Bug} {work.key}` (sem história: `{PDD|Bug} {work.key} · {workTitle}`); sem `where`, a linha sai. A linha `branch · worktree` sai.
- [ ] **Step 2:** remover a seção "Uso" e o botão "Abrir a pasta no Explorer" (o menu "…" da faixa já tem). Limpar imports e CSS órfãos.
- [ ] **Step 3:** tsc limpo, vitest e cargo verdes.
- [ ] **Step 4:** conferir na prévia `ui-me` (`?retomar`): r6/PI-6034 mostra a história; b1 (Bug) mostra `Bug …`; m1 (maestro) mostra a pasta; uma aba sem card fica com 2 linhas. Captura.
- [ ] **Step 5:** commit `Resumo: status do card e história no lugar do que a faixa já mostra`.

### Task 4: Um botão só para o painel da sessão

**Files:**
- Modify: `src/components/code/CodePanel.tsx:701-741`

- [ ] **Step 1:** remover o botão "Recolher o painel" do `insp-tabs` (linhas 737-740, com o `spacer` se ficar sobrando) e o primeiro botão do trilho "Mostrar a coluna de arquivos" (703-705). O trilho fica: Resumo, Navegador, Arquivos, Alterações, Buscar.
- [ ] **Step 2:** tsc, vitest, cargo verdes.
- [ ] **Step 3:** prévia: o botão da faixa e Ctrl+Shift+O recolhem e mostram; com o painel recolhido, os ícones do trilho abrem a aba certa. Captura.
- [ ] **Step 4:** commit `Painel da sessão: um botão só para recolher`.

### Task 5: Painel que abre devagar no app instalado

Investigação com superpowers:systematic-debugging. Sintoma (usuário, app instalado, Terminal e Chat): ao abrir o painel, o conteúdo aparece aos poucos, recortado à esquerda, e se completa da direita para a esquerda. Na prévia (Chrome) o painel tem a largura final no primeiro quadro (35 ms) e não há transição de CSS no painel.

- [ ] **Step 1:** reproduzir no WebView2 (`npm run tauri:dev:me`, ou o app instalado com o usuário olhando) e registrar a largura de `.code-side`, `.workspace-code` e `.terminals` por quadro depois do clique (mesmo script de `requestAnimationFrame` usado na prévia), mais as `longtask`.
- [ ] **Step 2:** levantar a causa com evidência (hipóteses a checar: largura salva `codeSideWidth` vs `sideMax()`, refit do xterm/WebGL, repintura do WebView2). Sem evidência, não corrigir: registrar e reportar.
- [ ] **Step 3:** com a causa, teste que falha quando a lógica for pura (ex.: largura inicial); senão, conferência no app real. Corrigir e commit `Painel da sessão abre de uma vez`.

### Task 6: docs/UI.md

**Files:**
- Modify: `docs/UI.md` (seções "Componentes > Barra lateral" ~155, "Painel da direita" ~171, "Faixa da sessão" ~178)

- [ ] **Step 1:** Barra lateral: PDDs, Bugs, Projetos com abas aninhadas; título sem chave e sem projeto repetidos. Painel: um botão de recolher (o da faixa), trilho de ícones; Resumo = tarefa (status e história), PR/MR, atividade. Faixa: "onde você está"; o painel não repete o que ela mostra.
- [ ] **Step 2:** commit `UI.md: barra lateral, faixa e painel atualizados`.
