# Campo de mensagem do chat (parte 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Campo de mensagem do modo chat no estilo do Orca: menu de modo, menu de modelo/esforço dentro da caixa, anexos (+ e colar imagem), ↑/↓ e Ctrl+F.

**Architecture:** Tudo continua sobre o terminal (PTY). Modo troca por Shift+Tab, confirmado pelo rodapé do terminal (`terminalScreen` já existe em ChatView). Modelo e esforço continuam por `/model` e `/effort`. Anexos viram `@caminho` no fim da mensagem; imagens coladas são gravadas por um comando Rust numa pasta temporária. Lógica pura em `src/lib/` com testes; componentes conferidos na prévia.

**Tech Stack:** React 19 + TS, Vitest (ambiente node, sem DOM), Tauri 2 + Rust, lucide-react (ícones), `@tauri-apps/plugin-dialog` (já instalado).

**Spec:** docs/superpowers/specs/2026-12-08-campo-de-mensagem-design.md

## Global Constraints

- Textos em português. Texto de ajuda parado: `Responda ao Claude…  ( / comandos · @ arquivos )`.
- Nomes dos modos: default "Pedir aprovação", acceptEdits "Aceitar edições", plan "Planejar", auto "Aprovar por mim", bypassPermissions "Acesso total".
- Rodapé do terminal (Claude Code 2.1.339): `manual mode on`, `accept edits on`, `plan mode on`, `auto mode on`, `bypass permissions on`.
- O chip mostra o modo lido no terminal, nunca o esperado.
- Sem fila no app, sem pasta/branch embaixo, sem microfone, sem dependência nova.
- Cartões de permissão (parte 1) intocados.
- A cada tarefa: `npx vitest run --reporter=json --outputFile=.vitest/out.json` (depois `rm -rf .vitest`), `npx tsc --noEmit`, `cd src-tauri && cargo test` (PATH com `$USERPROFILE/.cargo/bin`). Visual conferido em `http://localhost:1420/dev/preview.html?retomar` (`window.preview.chat('r6', true)` e botão "Chat").
- Commits terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem push.

## Review Focus

1. Trocar para um modo indisponível (Acesso total sem a flag): dá uma volta só, termina no modo de partida e avisa; nunca fica apertando Shift+Tab sem parar.
2. Rodapé ilegível (terminal sem a linha do modo, caixa de permissão na tela): a troca desiste e avisa; o chip não muda.
3. Colar texto comum continua colando texto; colar imagem não insere o caminho cru no texto.
4. ↑ num texto de várias linhas com o cursor no meio move o cursor normalmente; só pega o histórico com campo vazio ou cursor no começo, e sem menu de / ou @ aberto.
5. Ctrl+F só age com a visão chat da aba na tela; Esc fecha a busca sem parar o Claude.

---

### Task 1: Lógica do modo (rodapé e ciclo)

**Files:**
- Modify: `src/lib/chat.ts` (perto de `MODE_LABEL`, linha ~531)
- Test: `src/lib/chat.test.ts`

**Interfaces:**
- Produces:
  - `MODES: readonly ["default","acceptEdits","plan","auto","bypassPermissions"]`
  - `MODE_LABEL` com os nomes das Global Constraints (mantém `dontAsk: "Sem perguntar"`).
  - `footerMode(lines: string[]): string | null` — procura de baixo para cima a primeira linha com um dos textos do rodapé.
  - `cycleTo(target: string, io: { press: () => void; read: () => string | null; wait: (ms: number) => Promise<void> }): Promise<{ mode: string | null; reached: boolean }>`
- Remove: `nextMode` (deixa de ser usado; o chip passa a vir do rodapé) e o teste "ciclo do Shift+Tab".

- [ ] **Step 1: Testes que falham**

```ts
describe("modo pelo rodapé", () => {
  it("lê o modo da linha do rodapé", () => {
    expect(footerMode(["❯ ", " ⏸ manual mode on · ← for agents"])).toBe("default");
    expect(footerMode(["⏵⏵ accept edits on (shift+tab to cycle)"])).toBe("acceptEdits");
    expect(footerMode(["⏸ plan mode on (shift+tab o cycle)"])).toBe("plan");
    expect(footerMode(["⏵⏵ auto mode on (shift+tab to cycle)"])).toBe("auto");
    expect(footerMode(["⏵⏵ bypass permissions on"])).toBe("bypassPermissions");
    expect(footerMode(["nada aqui", ""])).toBe(null);
  });

  // Terminal falso: cada press avança no ciclo; read devolve o modo atual.
  const fake = (cycle: (string | null)[], start = 0) => {
    let i = start, presses = 0;
    return { io: { press: () => { presses++; i = (i + 1) % cycle.length; }, read: () => cycle[i], wait: async () => {} }, presses: () => presses };
  };

  it("anda até o modo escolhido", async () => {
    const t = fake(["default", "acceptEdits", "plan", "auto"]);
    expect(await cycleTo("plan", t.io)).toEqual({ mode: "plan", reached: true });
    expect(t.presses()).toBe(2);
  });

  it("já está no modo: não aperta nada", async () => {
    const t = fake(["default", "acceptEdits"]);
    expect(await cycleTo("default", t.io)).toEqual({ mode: "default", reached: true });
    expect(t.presses()).toBe(0);
  });

  it("modo indisponível: uma volta e para no de partida", async () => {
    const t = fake(["default", "acceptEdits", "plan", "auto"]);
    expect(await cycleTo("bypassPermissions", t.io)).toEqual({ mode: "default", reached: false });
    expect(t.presses()).toBe(4);
  });

  it("rodapé ilegível: desiste sem apertar", async () => {
    const t = fake([null, "default"]);
    expect(await cycleTo("plan", t.io)).toEqual({ mode: null, reached: false });
    expect(t.presses()).toBe(0);
  });
});
```

- [ ] **Step 2:** Rodar `npx vitest run src/lib/chat.test.ts` — Expected: FAIL (`footerMode`/`cycleTo` não existem).
- [ ] **Step 3: Implementar.** `cycleTo`: lê o modo inicial (null → `{mode:null, reached:false}`); até 6 vezes: `press()`, depois `wait(50)` em laço até `read()` mudar ou passar ~800 ms; se o lido for o alvo → reached; se voltou ao inicial → para com reached false; se ficou null → para com `{mode:null}`.
- [ ] **Step 4:** Rodar os testes. Expected: PASS. Rodar `tsc` (o `nextMode` removido não pode ter outro uso).
- [ ] **Step 5: Commit** `feat(chat): modo lido no rodapé do terminal e troca direta por Shift+Tab`

### Task 2: Caixa nova e menu de modo

**Files:**
- Create: `src/components/ModeMenu.tsx`
- Modify: `src/components/ChatView.tsx` (Composer, laço do rodapé, prop `onMode`), `src/components/Icons.tsx`, `src/App.tsx` (passa `onMode`), `src/styles.css`, `dev/mock.ts` (rodapé falso)

**Interfaces:**
- Consumes: `MODES`, `MODE_LABEL`, `footerMode`, `cycleTo` (Task 1).
- Produces:
  - `ChatView` prop `onMode: (mode: string) => void`. App grava em `session.permissionMode` da sessão (o `restore.ts` já usa esse campo).
  - `ModeMenu({ mode, disabled, onPick }: { mode: string | null; disabled: string | null; onPick: (m: string) => void })`, que abre para cima.
  - Ícones (lucide): `ModeIcon({ mode })`, com default → `Hand`, acceptEdits → `FilePenLine`, plan → `ListChecks`, auto → `ShieldCheck`, bypassPermissions → `ShieldAlert`. `AttachIcon` → `Plus`.

- [ ] **Step 1:** Em `ChatView`, enquanto `active`, ler `footerMode(terminalScreen(session.id))` a cada 400 ms. Quando vier diferente de null e de `session.permissionMode`, chamar `onMode`. Em `App`, `onMode` faz `setSessions` dessa sessão com `permissionMode`.
- [ ] **Step 2:** Composer. Sai o estado local `mode`: o chip usa `session.permissionMode`. Shift+Tab só manda `\x1b[Z`, e o laço do Step 1 atualiza o chip.
  - `onPick(m)` roda `cycleTo(m, { press: () => onKeys("\x1b[Z"), read: () => footerMode(terminalScreen(session.id)), wait })`.
  - `reached: false` com `mode` diferente de null: aviso em linha acima da caixa, "Este modo não está liberado nesta sessão", que some em 4 s.
  - `mode: null`: aviso "Não consegui ler o modo no terminal".
  - O menu fica desabilitado com o status `input` ("Responda o pedido do Claude primeiro"), com `exited` e enquanto uma troca está andando.
- [ ] **Step 3:** Layout da caixa:
  - textarea com pelo menos 3 linhas (~72px), crescendo até 240px;
  - linha de baixo: `[+]` (desabilitado até a Task 4), `[ModeMenu]`, espaço, anel de contexto, chip de modelo (a Task 3 troca pelo menu), botão enviar/parar redondo de 36px (na cor de destaque quando habilitado);
  - placeholder parado conforme as Global Constraints.
  - "Acesso total" com a cor de aviso (`var(--warn)` ou a variável de aviso que o CSS já usa).
- [ ] **Step 4:** `dev/mock.ts`: o terminal da prévia passa a ter uma linha de rodapé com o modo. `window.preview.output` já escreve no terminal; um Shift+Tab (`pty_write` com `\x1b[Z`) no mock avança a linha num ciclo fixo (default, acceptEdits, plan, auto). Assim a troca funciona de ponta a ponta na prévia.
- [ ] **Step 5:** vitest, tsc e cargo test verdes. Na prévia:
  - o chip mostra o modo;
  - escolher "Planejar" leva a "Planejar";
  - escolher "Acesso total" mostra o aviso e volta ao modo de partida.
- [ ] **Step 6: Commit** `feat(chat): caixa de mensagem nova com menu de modo`

### Task 3: Menu de modelo e esforço no estilo do Orca

**Files:**
- Modify: `src/lib/model.ts` (descrições), `src/components/ModelMenu.tsx`, `src/components/UsageInfo.tsx` (`SessionMeta`), `src/components/ChatView.tsx` (Composer usa o menu), `src/App.tsx` (passa `chat`), `src/styles.css`
- Test: `src/lib/model.test.ts`

**Interfaces:**
- Produces:
  - `MODELS` com o campo `description`:
    - fable: "Para os desafios mais difíceis"
    - opus: "Para trabalho complexo e do dia a dia"
    - sonnet: "Mais eficiente para tarefas simples"
    - haiku: "O mais rápido para respostas curtas"
  - `ModelMenu` prop `up?: boolean`, para abrir para cima.
  - `SessionMeta` prop `chat?: boolean`. Com ela, esconde o `ModelMenu` e a barra de contexto.

- [ ] **Step 1:** Teste:

```ts
it("todo modelo tem descrição", () => {
  expect(MODELS.every((m) => m.description.length > 0)).toBe(true);
});
```

  Rodar: FAIL.
- [ ] **Step 2:** Implementar o menu:
  - uma linha por modelo, com o nome em negrito, a descrição apagada embaixo e um ✓ no atual;
  - "Esforço": título e uma fileira de botões (`role="radio"`) com os `EFFORTS`, o atual destacado;
  - saem "Padrão da conta" e "Padrão do modelo";
  - continua o aviso de `switchBlocked`, e os itens ficam desabilitados com ele;
  - botão: `Opus 5.5 Alto ▾`, com o nome do modelo normal e o esforço mais apagado.
- [ ] **Step 3:** No Composer, trocar o chip estático por `<ModelMenu up session={session} onCommand={...} />`.
  - O comando vai como o App manda os de hoje (`sendLine`). Passar `onCommand` do App ao ChatView, que hoje recebe `onSend`; reaproveitar `onSend` só se ele já manda `/model ...` sem enfeitar.
  - No App, `<SessionMeta chat={current.view === "chat"} …/>`.
- [ ] **Step 4:** Testes verdes. Na prévia, o menu abre para cima dentro do chat e o topo da aba não repete modelo nem contexto na visão chat (na visão terminal, continua igual).
- [ ] **Step 5: Commit** `feat(chat): menu de modelo e esforço dentro do campo, no estilo do Orca`

### Task 4: Anexos (+ e colar imagem)

**Files:**
- Modify: `src-tauri/src/files.rs` (comando + teste), `src-tauri/src/lib.rs` (registro), `src/lib/chat.ts`, `src/lib/chat.test.ts`, `src/components/ChatView.tsx`, `src/styles.css`, `dev/mock.ts`

**Interfaces:**
- Produces:
  - Rust: `#[tauri::command] pub fn chat_save_image(session: String, ext: String, data: Vec<u8>) -> Result<String, String>`.
    - Grava em `activity::session_dir()/images/<session>/<millis>.<ext>` e devolve o caminho absoluto.
    - `ext` só pode ser png, jpg, jpeg, gif ou webp; qualquer outra dá erro.
    - Em `session`, só `[A-Za-z0-9_-]`; qualquer outro caractere dá erro.
    - Acima de 20 MB dá erro.
  - TS:
    - `attachmentRef(path: string, cwd: string): string`: relativo com `/` quando está dentro de `cwd` (comparação sem diferenciar maiúsculas e com `\` igual a `/`); absoluto fora; entre aspas se tiver espaço.
    - `withAttachments(text: string, refs: string[]): string`: `text` e, havendo refs, `"\n\n" + refs.join(" ")`.
  - `type Attachment = { path: string; image: boolean; preview?: string }`. O rascunho da aba guarda `{ text, files }`.

- [ ] **Step 1: Testes que falham** (TS):

```ts
it("referência do anexo", () => {
  expect(attachmentRef("C:\\r\\src\\a.ts", "C:/r")).toBe("@src/a.ts");
  expect(attachmentRef("c:/R/pasta com espaco/b.png", "C:\\r")).toBe('@"pasta com espaco/b.png"');
  expect(attachmentRef("C:/tmp/x.png", "C:/r")).toBe("@C:/tmp/x.png");
  expect(attachmentRef("C:/rx/y.ts", "C:/r")).toBe("@C:/rx/y.ts"); // prefixo sem barra não é "dentro"
  expect(withAttachments("veja", ["@a.png", "@b.ts"])).toBe("veja\n\n@a.png @b.ts");
  expect(withAttachments("veja", [])).toBe("veja");
  expect(withAttachments("", ["@a.png"])).toBe("@a.png");
});
```

  Rust (`files.rs`): `salva_imagem_colada`, que grava e lê de volta os bytes e confere a pasta `images/<sessão>`, e `recusa_extensao_e_sessao_estranhas` (`ext = "exe"` e `session = "../x"` dão `Err`).
- [ ] **Step 2:** Rodar vitest e cargo test: FAIL.
- [ ] **Step 3:** Implementar o comando, os helpers e o Composer:
  - `+` chama `open({ multiple: true, defaultPath: session.cwd })` de `@tauri-apps/plugin-dialog` e junta os caminhos aos anexos. Uma imagem é marcada pela extensão.
  - `onPaste`: se `clipboardData.files` tem imagem, chama `preventDefault`, lê os bytes, chama `chat_save_image` e adiciona o anexo com a miniatura (`URL.createObjectURL`, revogada ao tirar o anexo). Texto comum segue o fluxo normal.
  - Os chips ficam acima do textarea, com miniatura ou ícone, o nome do arquivo e ✕.
  - Enviar com só anexos também vale. `send` usa `withAttachments(text, files.map(f => attachmentRef(f.path, session.cwd)))` e limpa os dois.
- [ ] **Step 4:** `dev/mock.ts`:
  - `chat_save_image` devolve `C:/tmp/claude-workspace/images/<s>/1.png`;
  - `plugin:dialog|open` com `multiple` devolve `["C:/www/loja-web/src/a.ts"]` (manter a resposta antiga para os outros usos).
- [ ] **Step 5:** Testes verdes. Na prévia: `+` cria o chip, ✕ tira, e enviar manda o texto com `@…` (conferir no console do mock).
- [ ] **Step 6: Commit** `feat(chat): anexar arquivos e colar imagem no campo de mensagem`

### Task 5: ↑/↓ traz mensagens anteriores

**Files:**
- Modify: `src/lib/chat.ts`, `src/lib/chat.test.ts`, `src/components/ChatView.tsx`

**Interfaces:**
- Produces:
  - `sentMessages(items: ChatItem[]): string[]`: os `text` não vazios dos itens `kind: "user"`, do mais antigo ao mais novo, sem repetir dois iguais seguidos.
  - `historyStep(list: string[], index: number | null, dir: -1 | 1): number | null`:
    - `index` null quer dizer o rascunho;
    - ↑ (-1) a partir do rascunho vai para o último e para no primeiro;
    - ↓ (+1) depois do último volta a null.

- [ ] **Step 1: Testes que falham:**

```ts
it("histórico de mensagens enviadas", () => {
  const u = (text: string, key = text) => ({ kind: "user" as const, key, text, images: 0 });
  expect(sentMessages([u("a"), u("", "x"), u("b"), u("b", "b2")])).toEqual(["a", "b"]);
  const l = ["a", "b", "c"];
  expect(historyStep(l, null, -1)).toBe(2);
  expect(historyStep(l, 0, -1)).toBe(0);
  expect(historyStep(l, 2, 1)).toBe(null);
  expect(historyStep(l, null, 1)).toBe(null);
  expect(historyStep([], null, -1)).toBe(null);
});
```

- [ ] **Step 2:** Rodar: FAIL. **Step 3:** Implementar.
  - O Composer recebe `history: string[]` do ChatView (`useMemo(() => sentMessages(items))`).
  - ↑ só age sem menu aberto, sem Shift/Ctrl/Alt e com o campo vazio ou o cursor na posição 0. ↓ só age com o histórico já ativo e o cursor no fim.
  - O rascunho original é guardado ao entrar no histórico e volta ao sair. Digitar sai do modo histórico.
- [ ] **Step 4:** Testes verdes. Prévia: com a conversa `r6`, ↑ traz a última pergunta.
- [ ] **Step 5: Commit** `feat(chat): ↑/↓ no campo traz as mensagens já enviadas`

### Task 6: Ctrl+F busca na conversa

**Files:**
- Create: `src/components/ChatFind.tsx`
- Modify: `src/lib/chat.ts`, `src/lib/chat.test.ts`, `src/components/ChatView.tsx`, `src/styles.css`

**Interfaces:**
- Produces:
  - `matchOffsets(text: string, query: string): [number, number][]`: sem diferenciar maiúsculas e acentos, com os índices no texto original. A dobra é feita caractere a caractere (`normalize("NFD")`, sem marcas, minúsculo, primeiro caractere). Consulta só com espaços não dá resultado.
  - `ChatFind({ root, onClose }: { root: HTMLElement | null; onClose: () => void })`.

- [ ] **Step 1: Testes que falham:**

```ts
it("acha sem acento e sem caixa", () => {
  expect(matchOffsets("Ação e acao e AÇÃO", "acao")).toEqual([[0, 4], [7, 11], [14, 18]]);
  expect(matchOffsets("aaa", "aa")).toEqual([[0, 2]]); // sem sobreposição
  expect(matchOffsets("abc", "  ")).toEqual([]);
});
```

- [ ] **Step 2:** Rodar: FAIL. **Step 3:** Implementar.
  - `ChatFind` percorre os nós de texto de `root` (`.chat-col`) com `TreeWalker` e monta `Range`s pelos offsets.
  - Destaque com `CSS.highlights.set("chat-find", new Highlight(...ranges))`; o atual vai em `"chat-find-current"`. Os dois são limpos ao fechar ou desmontar.
  - CSS: `::highlight(chat-find)` e `::highlight(chat-find-current)`.
  - A barra mostra "3 de 12" (ou "Nada encontrado"), as setas, Enter e Shift+Enter, e Esc fecha (com `stopPropagation`, para não parar o Claude). O atual rola para o centro.
  - A busca refaz quando `items` muda.
  - No `ChatView`: `keydown` na `window` só com `active`; Ctrl+F (ou Cmd+F) abre a barra e foca o campo.
- [ ] **Step 4:** Testes verdes. Prévia: Ctrl+F, digitar uma palavra da conversa `r6`, ver o destaque e o contador, Enter avança, Esc fecha.
- [ ] **Step 5: Commit** `feat(chat): Ctrl+F busca na conversa`

### Task 7: Conferência final

- [ ] Suíte inteira verde (vitest, tsc, cargo test).
- [ ] Revisão do branch inteiro por um revisor novo (opus), com a Review Focus acima.
- [ ] Uma rodada de correções com teste RED→GREEN para o que for Importante ou Crítico.
- [ ] Prévia: screenshot do campo parado, trabalhando, com menu de modo aberto, menu de modelo aberto, anexos e busca.
