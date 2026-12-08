# Barrinhas de histórico no chat — plano

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Coluna de tracinhos no chat, um por pergunta, com prévia e clique para rolar.

**Architecture:** Função pura `historyMarks` em `src/lib/chat.ts`; componente `ChatHistory` em `src/components/ChatView.tsx`, desenhado com CSS.

**Tech Stack:** React 19 + TS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-historico-chat-design.md`

## Global Constraints

- Textos em português. Vitest (JSON), `npx tsc --noEmit` e `cargo test` a cada tarefa. Sem push.

## Review Focus

- Mensagem só com imagem: o cartão mostra "1 imagem", não fica vazio.
- Pergunta sem resposta ainda (Claude trabalhando): cartão só com a pergunta.
- Uma pergunta só: a coluna não aparece.
- Muitas perguntas (100+): os tracinhos cabem na coluna, sem barra de rolagem nela.
- O tracinho atual acompanha a rolagem e a chegada de itens novos.

---

### Task 1: `historyMarks`

**Files:** Modify `src/lib/chat.ts`; Test `src/lib/chat.test.ts`

**Interfaces — Produces:** `export type HistoryMark = { key: string; question: string; answer: string | null }` e `historyMarks(items: ChatItem[]): HistoryMark[]`.

- [ ] Testes que falham (`describe("historyMarks")`):
  - user "A", assistant "**Achei** a `causa`", tools, user "B" → `[{key:u1, question:"A", answer:"Achei a causa"}, {key:u2, question:"B", answer:null}]`
  - user só com 2 imagens → `question: "2 imagens"`; 1 imagem → `"1 imagem"`
  - command, output e notice não geram marca; a resposta é o primeiro `assistant` depois da pergunta, antes da próxima pergunta
  - resposta com 400 caracteres → 300 caracteres; espaços e quebras viram um espaço
- [ ] Rodar; esperado FAIL (não existe). Implementar. Rodar; esperado PASS. Commit `historyMarks: perguntas e começo das respostas`.

### Task 2: `ChatHistory` no chat

**Files:** Modify `src/components/ChatView.tsx`, `src/styles.css`

**Interfaces — Consumes:** `historyMarks` (Task 1).

- [ ] `Item` de `kind: "user"` ganha `data-q={item.key}` no `.chat-user`.
- [ ] `ChatView`: `marks = useMemo(() => historyMarks(items))`; estado `currentQ` atualizado no `onScroll` e depois de `items` mudar (última marca cujo `[data-q]` tem topo ≤ topo do scroll + 1/3 da altura visível; antes da primeira, a primeira).
- [ ] `ChatHistory({ marks, current, onGo })`: `<nav className="chat-history" aria-label="Histórico da conversa">` com um `<button>` por marca (`aria-label="Ir para: {question}"`, `aria-current` na atual) contendo o tracinho e o cartão (`.chat-history-card`: pergunta e, se houver, resposta, 2 linhas cada). Só com `marks.length >= 2`.
- [ ] `onGo(key)`: rola o `.chat-scroll` até o topo do `[data-q=key]` menos 16 px.
- [ ] CSS: coluna absoluta à direita (14 px da borda), centrada, `max-height: 60%`; botões que encolhem até 3 px; tracinho 12×2 px `--border-strong`, atual 18 px `--text-secondary`; cartão à esquerda, `max-width: 320px`, visível em `:hover`/`:focus-visible`.
- [ ] tsc, vitest, cargo verdes. Prévia `ui-me` com conversa de exemplo de várias perguntas: hover, clique e tracinho atual. Captura. Commit `Chat: barrinhas de histórico com prévia e clique`.
