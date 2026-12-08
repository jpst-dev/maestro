# Cartões interativos no chat — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** aprovações, perguntas e planos do Claude respondidos por cartões com botões no chat, segurando o hook `PermissionRequest` em vez de simular teclas.

**Architecture:** o servidor local (`mcp.rs`) passa a segurar a resposta HTTP do hook `PermissionRequest` numa lista de pedidos abertos (`permission.rs`), avisa a tela (`chat://permission`) e devolve a decisão que vier pelo comando `permission_respond`. Fim de rodada/sessão, `permission_release` ou o tempo máximo soltam o pedido sem decidir. A tela guarda os pedidos e as marcas num store fora do React (`src/lib/permissions.ts`, no molde de `chatStore.ts`) e mostra o cartão (`PermissionCard.tsx`) no lugar do campo de mensagem.

**Tech Stack:** Tauri 2 (Rust, tiny_http), React 19 + TS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-cartoes-interativos-design.md`

## Global Constraints

- Regra: **quem responder primeiro vale** (chat ou terminal); nada trava o terminal.
- Hook `PermissionRequest` com `timeout: 3600` (só ele); os outros hooks ficam com `timeout: 5`. O app solta sozinho em 3590 s.
- "Permitir nesta sessão" e `setMode` sempre com `destination: "session"`; nada gravado nas configurações.
- Textos da tela em português; rótulos das opções das perguntas aparecem como o Claude escreveu.
- Sem servidor local (hooks por comando), nada é segurado: vale o cartão antigo.
- A cada tarefa: `npx vitest run`, `npx tsc --noEmit`, `cargo test` (em `src-tauri`, PATH com `$USERPROFILE/.cargo/bin`).
- Sem push, sem PR, sem reinstalar o app sem perguntar. Commits terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Mesmo comando duas vezes** (ex.: `dotnet test` de novo): o cartão novo não pode fechar sozinho por causa do resultado da vez anterior, e a marca vai para a linha certa. → testes `settle ignora resultado de chamada anterior igual` e `receiptMap marca a chamada certa` (Tarefa 4).
2. **Dois pedidos ao mesmo tempo** (subagentes): um cartão, "+1 aguardando"; responder o primeiro mostra o segundo. → teste `pedidos na ordem de chegada` (Tarefa 4) e conferência na prévia (Tarefa 5).
3. **Terminal respondeu antes do clique** (corrida): `permission_respond` devolve `false`, o cartão some sem marca e sem erro. → teste Rust `responder_depois_de_solto_devolve_false` (Tarefa 2) e o ramo `false` em `answer` (Tarefa 5).
4. **Aba fechada ou Claude saiu com cartão aberto:** o cartão some. → teste `solta_por_sessao` (Tarefa 2) e `release_session` no fim da sessão (Tarefa 3).
5. **Entrada do hook com campos a mais** que a do histórico: o casamento ainda funciona. → teste `sameCall aceita campos a mais no hook` (Tarefa 4).

---

### Task 1: Conferir no Claude Code real o que ainda não foi testado

O desenho manda conferir antes: aprovar plano com `setMode`, regra `addRules` com destino `session` e `deny` com `interrupt`. Reaproveita o teste descartável de antes.

**Files:**
- Modify (descartável, fora do repo): `C:\Users\joaot\AppData\Local\Temp\claude\s\218389112704\scratchpad\spike\src\main.rs`
- Modify: `docs/superpowers/specs/2026-12-08-cartoes-interativos-design.md` (seção "O que o teste mostrou" e "Status: aprovado")

**Interfaces:**
- Produces: `PLAN_BY_HOOK` (true/false) e, se algo falhar, Rulings no ledger que as Tarefas 4–6 leem.

- [ ] **Step 1: Deixar o modo de permissão configurável no teste**

Em `main.rs`, trocar o `"default"` fixo de `--permission-mode` por `std::env::var("SPIKE_MODE").unwrap_or("default".into())`. Rodar `cargo build` na pasta do spike. Expected: compila.

- [ ] **Step 2: Plano aprovado com `setMode acceptEdits`**

Resposta (arquivo de resposta do spike):
`{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedPermissions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}]}}}`
Rodar com `SPIKE_MODE=plan`, prompt "Planeje criar o arquivo a.txt com o texto oi e chame ExitPlanMode; depois de aprovado, crie o arquivo.", espera 2 s, total 120 s. Ler a tela com `screen.py`.
Expected: o plano sai aprovado pelo hook, o `Write` roda **sem** um segundo hook-in no log, e `a.txt` existe na pasta de trabalho.

- [ ] **Step 3: "Permitir nesta sessão" com `addRules`**

Resposta: `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedPermissions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo:*"}],"behavior":"allow","destination":"session"}]}}}`
Prompt: "Rode no Bash `echo um` e depois, em outra chamada, `echo dois`." (modo default).
Expected: um único `hook-in` no log e os dois comandos rodaram.

- [ ] **Step 4: Recusar com `interrupt`**

Resposta: `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","interrupt":true}}}`
Prompt: "Rode no Bash `echo um`."
Expected: a tela mostra a interrupção e o Claude fica esperando (nenhuma ferramenta nem texto novo depois).

- [ ] **Step 5: Registrar e limpar**

Escrever os três resultados na seção "O que o teste mostrou" do desenho (tirar a frase "Não testado, só documentado") e trocar o status para "aprovado". Para cada falha, uma linha `Task 1: Ruling:` no ledger:
- plano falhou → `PLAN_BY_HOOK = false` (Tarefa 4), o plano fica no cartão antigo;
- `addRules` falhou → o botão "Permitir nesta sessão" não aparece (Tarefa 5);
- `interrupt` falhou → "Recusar" sem texto manda `deny` com `message: "O usuário recusou."` sem `interrupt` (Tarefa 4).
Apagar as conversas do spike em `~/.claude/projects` (pasta com o nome da pasta de trabalho do spike).

```bash
git add docs/superpowers/specs/2026-12-08-cartoes-interativos-design.md
git commit -m "Cartões: confere plano, regra de sessão e interrupção no Claude Code real"
```

---

### Task 2: Lista de pedidos segurados (Rust)

**Files:**
- Create: `src-tauri/src/permission.rs` (com `#[cfg(test)] mod tests`)
- Modify: `src-tauri/src/lib.rs` (só `mod permission;`)

**Interfaces:**
- Produces:
  ```rust
  pub const HOOK_TIMEOUT_SECS: u64 = 3600;
  pub const HOLD: Duration = Duration::from_secs(3590);
  #[derive(Clone, Serialize)] #[serde(rename_all = "camelCase")]
  pub struct PermissionEvent { pub id: u64, pub session: String, pub tool_name: String, pub tool_input: Value, pub suggestions: Value }
  pub enum Notice { Open(PermissionEvent), Closed { id: u64, session: String } }
  #[derive(Default)] pub struct Permissions { /* next id (começa em 1) + mapa id -> (sessão, Sender<Option<Value>>) */ }
  impl Permissions {
      /// PermissionRequest: segura até decidir/soltar/estourar `hold` e devolve o corpo da resposta (Some) ou nada (None).
      /// Stop, StopFailure, UserPromptSubmit, SessionEnd: soltam todos da sessão e devolvem None. Outros: None.
      pub fn on_hook(&self, session: &str, ev: &Value, hold: Duration, notify: &dyn Fn(Notice)) -> Option<String>;
      pub fn respond(&self, id: u64, decision: Value) -> bool; // false se o pedido já não está aberto
      pub fn release(&self, id: u64);
      pub fn release_session(&self, session: &str);
  }
  pub fn hook_reply(decision: &Value) -> String; // {"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":<decision>}}
  ```
- `on_hook` sempre manda `Notice::Closed` ao terminar um pedido segurado (decidido, solto ou estourado). `suggestions` = `ev["permission_suggestions"]` (ou `null`). A sessão é a do URL (o id da aba), não o `session_id` do corpo.

- [ ] **Step 1: Testes que falham**

Num helper de teste, `hold_in_thread(p: Arc<Permissions>, session, tool, hold) -> (JoinHandle<Option<String>>, u64 /*id do Open*/ , Receiver<Notice>)` que roda `on_hook` com `{"hook_event_name":"PermissionRequest","tool_name":tool,"tool_input":{"command":"ls"},"permission_suggestions":[]}` e espera o `Open`.

```rust
#[test] fn segura_ate_a_tela_responder() {
    // Open traz session "s1", tool_name "Bash", tool_input {"command":"ls"}
    // respond(id, json!({"behavior":"allow"})) == true
    // join == Some(hook_reply(&json!({"behavior":"allow"})))
    // próximo aviso é Closed { id, session: "s1" }
}
#[test] fn responder_depois_de_solto_devolve_false() { /* release(id); join == None; respond(id, ..) == false */ }
#[test] fn solta_por_sessao() { /* dois em "s1", um em "s2"; release_session("s1"): os dois de s1 -> None; respond no de s2 == true */ }
#[test] fn eventos_que_soltam() {
    // para cada "Stop","StopFailure","UserPromptSubmit","SessionEnd": on_hook(s1, {"hook_event_name":e}) == None e o pedido aberto de s1 volta None
    // para "PreToolUse","PostToolUse","SubagentStop","Notification": o pedido continua aberto (respond depois == true)
    // um segundo PermissionRequest na mesma sessão não solta o primeiro
}
#[test] fn tempo_maximo() { /* hold = 50 ms: join == None e chega Closed */ }
#[test] fn resposta_do_hook() {
    assert_eq!(serde_json::from_str::<Value>(&hook_reply(&json!({"behavior":"deny","message":"x"}))).unwrap(),
        json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"x"}}}));
}
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `cd src-tauri && cargo test permission::` → Expected: não compila (itens não existem).

- [ ] **Step 3: Implementar `permission.rs`**

Canal `std::sync::mpsc` por pedido: `Some(decision)` = resposta, `None` = soltar; `recv_timeout(hold)`. O pedido sai do mapa antes de responder (assim `respond` repetido devolve false).

- [ ] **Step 4: Rodar e ver passar**

Run: `cd src-tauri && cargo test permission::` → Expected: 6 passed.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/permission.rs src-tauri/src/lib.rs
git commit -m "Cartões: lista de pedidos de permissão segurados"
```

---

### Task 3: Ligar a lista ao servidor, aos hooks e ao fim da sessão (Rust)

**Files:**
- Modify: `src-tauri/src/mcp.rs` (`McpState`, `serve`, `start`, teste `servidor_http_de_verdade`)
- Modify: `src-tauri/src/activity.rs` (`hooks_settings`, teste `hooks_por_http_sem_shell`)
- Modify: `src-tauri/src/pty.rs` (thread que observa os eventos, depois do `loop`)
- Modify: `src-tauri/src/permission.rs` (comandos)
- Modify: `src-tauri/src/lib.rs` (`generate_handler!`)

**Interfaces:**
- Consumes: `Permissions`, `Notice`, `HOLD`, `HOOK_TIMEOUT_SECS` (Tarefa 2).
- Produces:
  - `McpState { pub permissions: Arc<Permissions>, .. }`
  - `pub type HookCall = Arc<dyn Fn(&str, &Value) -> Option<String> + Send + Sync>;` e `pub fn serve(server, token, call: ToolCall, hook: HookCall)`
  - Eventos: `chat://permission` (payload `PermissionEvent`, camelCase: `id`, `session`, `toolName`, `toolInput`, `suggestions`) e `chat://permission-closed` (`{ id, session }`).
  - Comandos: `permission_respond(id: u64, decision: Value) -> bool` e `permission_release(id: u64)`.

- [ ] **Step 1: Testes que falham**

Em `servidor_http_de_verdade`, o `serve` recebe um `HookCall` de teste que devolve `Some(r#"{"ok":1}"#.into())` quando `ev["hook_event_name"] == "PermissionRequest"`, senão `None`:
```rust
assert_eq!(post_to(port, &format!("/hook/{id}"), "segredo", r#"{"hook_event_name":"PermissionRequest"}"#), (200, r#"{"ok":1}"#.into()));
// o evento também foi gravado no arquivo (append_event continua antes)
// o caso Stop existente continua (200, "")
```
Em `hooks_por_http_sem_shell`:
```rust
assert_eq!(v["hooks"]["PermissionRequest"][0]["hooks"][0]["timeout"], 3600);
assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["timeout"], 5);
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `cd src-tauri && cargo test servidor_http_de_verdade hooks_por_http_sem_shell` → Expected: não compila (`serve` com 4 argumentos) / timeout 5 ≠ 3600.

- [ ] **Step 3: Implementar**

- `serve`: na rota `/hook/<id>`, depois do `append_event` dar certo, parsear o corpo e chamar `hook(&id, &ev)`; `Some(body)` → resposta 200 com o corpo JSON; `None` → `respond_empty(req, 200)` como hoje.
- `start`: `HookCall` que chama `permissions.on_hook(session, ev, HOLD, &notify)`, com `notify` emitindo `chat://permission` / `chat://permission-closed`.
- `hooks_settings`: no ramo HTTP, só `PermissionRequest` ganha `"timeout": HOOK_TIMEOUT_SECS`.
- `pty.rs`: na thread dos eventos, depois do `loop` (vale para saída do processo e para a aba removida), `permissions.release_session(&id)`; o `Arc` vem de `mcp.permissions.clone()` em `pty_spawn`.
- Comandos `permission_respond` / `permission_release` em `permission.rs`, recebendo `State<'_, crate::mcp::McpState>`; registrar em `lib.rs`.

- [ ] **Step 4: Rodar e ver passar**

Run: `cd src-tauri && cargo test` → Expected: tudo passa.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src
git commit -m "Cartões: servidor segura o PermissionRequest e avisa a tela"
```

---

### Task 4: Pedidos, decisões e marcas na tela (lógica, TS)

**Files:**
- Create: `src/lib/permissions.ts`
- Create: `src/lib/permissions.test.ts`

**Interfaces:**
- Consumes: `ToolCall`, `ChatItem`, `describeTool`, `ToolView` (`src/lib/chat.ts`); `transcriptItems` (`src/lib/chatStore.ts`); eventos da Tarefa 3.
- Produces:
  ```ts
  export const PLAN_BY_HOOK: boolean; // resultado da Tarefa 1
  export type PermissionSuggestion = { type: string; rules?: { toolName: string; ruleContent?: string }[]; behavior?: string; destination?: string; mode?: string };
  export type PermissionRequest = { id: number; session: string; toolName: string; toolInput: Record<string, unknown>; suggestions: PermissionSuggestion[] | null };
  export type Decision = { behavior: "allow" | "deny"; message?: string; interrupt?: boolean; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] };
  export type Question = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };
  export type QuestionPick = { labels: string[]; other: string };

  export function handledByCard(req: PermissionRequest): boolean;              // false só para ExitPlanMode quando !PLAN_BY_HOOK
  export function allowDecision(): Decision;                                   // { behavior: "allow" }
  export function allowSessionDecision(s: PermissionSuggestion[]): Decision;   // allow + updatedPermissions = s com destination "session"
  export function denyDecision(note: string): Decision;                       // vazio → { deny, interrupt: true }; com texto → { deny, message: texto.trim() }
  export function answerDecision(input: Record<string, unknown>, answers: Record<string, string>): Decision; // allow + updatedInput { ...input, answers }
  export function planApproveDecision(mode: "acceptEdits" | "default"): Decision; // allow + [{ type: "setMode", mode, destination: "session" }]
  export function planReviseDecision(note: string): Decision;                 // deny + message (texto, ou "Ainda não aprovado: continue planejando.")
  export function receiptText(d: Decision): string;                           // "permitido por você" | "permitido nesta sessão" | "recusado: <message>" | "recusado"
  export function approvalTitle(req: PermissionRequest, root: string): string;
  export function ruleText(s: PermissionSuggestion[]): string;                // "Bash(git commit:*)", várias separadas por ", "
  export function isRecommended(label: string): boolean;                      // termina em "(Recommended)" / "(Recomendado)" / "(Recomendada)", sem diferenciar maiúsculas
  export function answersFor(questions: Question[], picks: QuestionPick[]): Record<string, string>;
  export function sameCall(req: Pick<PermissionRequest, "toolName" | "toolInput">, tool: ToolCall): boolean;

  // store (fora do React, como chatStore.ts)
  export type OpenRequest = PermissionRequest & { baseline: number };
  export type Receipt = { toolName: string; toolInput: Record<string, unknown>; nth: number; text: string };
  export function addRequest(req: PermissionRequest): void;   // baseline = chamadas iguais já com resultado em transcriptItems(req.session)
  export function closeRequest(id: number): void;
  export function useRequests(session: string): OpenRequest[];  // ordem de chegada
  export function addReceipt(req: OpenRequest, text: string): void; // nth = req.baseline
  export function useReceipts(session: string): Receipt[];
  export function receiptMap(receipts: Receipt[], items: ChatItem[]): Map<string, string>; // id da ToolCall -> texto
  export function settle(session: string): number[];  // ids cujos resultados já apareceram (12a); fecha esses pedidos e os devolve
  ```
- Regras de casamento: `sameCall` = mesmo nome e cada chave definida de `tool.input` igual (JSON com chaves ordenadas) à de `req.toolInput`; chaves a mais no hook não atrapalham. A marca vai para a chamada de número `nth` (0, 1, 2…) entre as chamadas iguais, em ordem; `settle` fecha um pedido quando as chamadas iguais com resultado passam de `baseline`.
- Títulos (`approvalTitle`): Bash → "Rodar este comando?"; Edit/MultiEdit/NotebookEdit → "Editar este arquivo?"; Write → "Criar este arquivo?"; MCP (`describeTool(...).icon === "mcp"`) → `Usar ${verb}: ${target}?`; outros → `Usar ${toolName}?`.
- `answersFor`: rótulos escolhidos juntos por ", "; o texto de "Outra", se houver, entra no fim.

- [ ] **Step 1: Testes que falham** (`permissions.test.ts`)

```ts
test("decisões", () => {
  expect(denyDecision("  ")).toEqual({ behavior: "deny", interrupt: true });
  expect(denyDecision(" use o pnpm ")).toEqual({ behavior: "deny", message: "use o pnpm" });
  expect(allowSessionDecision([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }], behavior: "allow", destination: "localSettings" }]))
    .toEqual({ behavior: "allow", updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }], behavior: "allow", destination: "session" }] });
  expect(planApproveDecision("acceptEdits")).toEqual({ behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
  expect(planReviseDecision("")).toEqual({ behavior: "deny", message: "Ainda não aprovado: continue planejando." });
  expect(answerDecision({ questions: [] }, { "Cor?": "Azul" })).toEqual({ behavior: "allow", updatedInput: { questions: [], answers: { "Cor?": "Azul" } } });
});
test("marca de cada decisão", () => {
  expect(receiptText(allowDecision())).toBe("permitido por você");
  expect(receiptText(allowSessionDecision([]))).toBe("permitido nesta sessão");
  expect(receiptText(denyDecision("use o pnpm"))).toBe("recusado: use o pnpm");
  expect(receiptText(denyDecision(""))).toBe("recusado");
});
test("títulos e regras", () => {
  // Bash → "Rodar este comando?", Write → "Criar este arquivo?", Edit → "Editar este arquivo?", "Foo" → "Usar Foo?"
  expect(ruleText([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }, { toolName: "Read" }] }])).toBe("Bash(git commit:*), Read");
  expect(isRecommended("Azul (Recommended)")).toBe(true);
  expect(isRecommended("Azul (recomendado)")).toBe(true);
  expect(isRecommended("Recommended: azul")).toBe(false);
});
test("respostas das perguntas", () => {
  const qs = [{ question: "Cor?", options: [{ label: "Azul" }, { label: "Verde" }] }, { question: "Onde?", multiSelect: true, options: [{ label: "A" }, { label: "B" }] }];
  expect(answersFor(qs, [{ labels: [], other: "Roxo" }, { labels: ["A", "B"], other: "C" }])).toEqual({ "Cor?": "Roxo", "Onde?": "A, B, C" });
});
test("sameCall aceita campos a mais no hook", () => {
  expect(sameCall({ toolName: "Edit", toolInput: { file_path: "a", old_string: "x", new_string: "y", replace_all: false } }, { id: "t", name: "Edit", input: { file_path: "a", old_string: "x", new_string: "y" } })).toBe(true);
  expect(sameCall({ toolName: "Bash", toolInput: { command: "ls" } }, { id: "t", name: "Bash", input: { command: "pwd" } })).toBe(false);
});
test("pedidos na ordem de chegada", () => { /* addRequest(1, s1), addRequest(2, s1), addRequest(3, s2): ids de s1 = [1, 2]; closeRequest(1) → [2] */ });
test("settle ignora resultado de chamada anterior igual", () => {
  // appendTranscript(s, [tool_use t1 Bash "dotnet test" + tool_result t1]) ; addRequest(Bash "dotnet test") → baseline 1
  // settle(s) == [] ; appendTranscript(tool_use t2 igual + tool_result t2) ; settle(s) == [id] e o pedido saiu da lista
});
test("receiptMap marca a chamada certa", () => {
  // duas chamadas iguais t1 e t2 no histórico; Receipt com nth 1 → Map { "t2" => texto }, t1 sem marca
});
```
(Os testes de store usam ids de sessão únicos por teste, para não vazar estado entre eles.)

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run src/lib/permissions.test.ts` → Expected: falha (módulo não existe).

- [ ] **Step 3: Implementar `src/lib/permissions.ts`**

`PLAN_BY_HOOK` com o valor que a Tarefa 1 registrou. Se a Tarefa 1 ditou outro `denyDecision`, ajustar o teste e a função juntos e deixar o Ruling citado no commit.

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run src/lib/permissions.test.ts` → Expected: todos passam. Depois `npx tsc --noEmit` → sem erros.

- [ ] **Step 5: Commit**

```bash
git add src/lib/permissions.ts src/lib/permissions.test.ts
git commit -m "Cartões: pedidos, decisões e marcas na tela"
```

---

### Task 5: Cartão de aprovação no lugar do campo de mensagem

**Files:**
- Create: `src/components/PermissionCard.tsx`
- Modify: `src/components/ChatView.tsx` (dock, `PromptCard` só sem pedido, marcas nas linhas, exportar `Markdown`)
- Modify: `src/App.tsx` (ouvintes `chat://permission`, `chat://permission-closed`; `settle` no ouvinte de `pty://transcript`)
- Modify: `src/styles.css` (classes `.chat-perm*`)
- Modify: `dev/mock.ts` (`window.preview.permission`, respostas a `permission_respond` / `permission_release`)

**Interfaces:**
- Consumes: tudo da Tarefa 4; comandos e eventos da Tarefa 3.
- Produces:
  ```ts
  export function PermissionCard(props: { req: OpenRequest; more: number; root: string; active: boolean;
    onAnswer: (d: Decision) => void; onShowTerminal: () => void }): JSX.Element;
  ```
  Nesta tarefa ele trata qualquer `toolName` com o cartão de aprovação; a Tarefa 6 acrescenta pergunta e plano.
- `window.preview.permission(id: string, kind: "bash" | "ask" | "plan")`: emite `chat://permission` com um pedido de exemplo (o "bash" usa o mesmo comando do `a9` da conversa de exemplo: `git commit -am "PF-123 aplica desconto do cliente no total"`, com uma sugestão `addRules` `Bash(git commit:*)`).

- [ ] **Step 1: Ligar os eventos (App.tsx)**

`chat://permission` → `handledByCard(req) ? addRequest(req) : invoke("permission_release", { id: req.id })`. `chat://permission-closed` → `closeRequest(id)`. No ouvinte de `pty://transcript`, depois de `appendTranscript`: para cada id de `settle(payload.id)`, `invoke("permission_release", { id })`.

- [ ] **Step 2: Cartão de aprovação (`PermissionCard.tsx`)**

Conforme o desenho, item 7:
- título `approvalTitle`; para ferramentas de arquivo, o caminho (`describeTool(...).target`) em mono; o corpo `toolDetail` em `<pre>` mono com 3 linhas e "Ver tudo"/"Mostrar menos";
- botões **Permitir** (principal, Enter) · **Permitir nesta sessão** (só com `suggestions` não vazias e se a Tarefa 1 não tirou; `data-tip` = `ruleText`) · **Recusar** (Esc);
- campo "Ou diga ao Claude o que fazer em vez disso…": com texto, os três botões viram **Recusar e enviar** (Enter manda; Shift+Enter quebra linha); Esc no campo limpa o texto e não recusa;
- "+N aguardando" quando `more > 0`; link **Responder no terminal** → `onShowTerminal`;
- o cartão recebe o foco quando aparece e `active` (raiz com `tabIndex={-1}`); atalhos só valem fora do campo de texto.

- [ ] **Step 3: Encaixar no ChatView**

`const requests = useRequests(session.id); const req = requests[0];`. No dock: `req ? <PermissionCard … more={requests.length - 1} /> : <Composer … />` (o rascunho continua em `drafts`). O `PromptCard` antigo só aparece com `waiting && !req`. `answer(d)`: `invoke<boolean>("permission_respond", { id: req.id, decision: d })`; se `true`, `addReceipt(req, receiptText(d))`; em qualquer caso `closeRequest(req.id)`; erro do invoke só fecha. Marcas: `const receipts = useReceipts(session.id); const receiptsById = useMemo(() => receiptMap(receipts, items), [receipts, items]);`, passado por `Item` → `ExploreRow`/`ToolRow` (`receipt?: string`), mostrado em `.chat-tool-end` como texto pequeno ("permitido por você"; recusado em cor de erro).

- [ ] **Step 4: Prévia**

`dev/mock.ts`: `permission_respond` → `true`; `permission_release` → `null`; `window.preview.permission`. Abrir http://localhost:1420/dev/preview.html?retomar (preview_start com url; o vite já roda na 1420), criar a conversa com `window.preview.chat('r6', true)`, abrir o Chat, rodar `window.preview.permission('r6','bash')` duas vezes.
Expected: o cartão aparece no lugar do campo de mensagem com "+1 aguardando"; Enter permite e mostra o segundo; com texto no campo só "Recusar e enviar"; Esc no campo limpa; a linha `git commit` na conversa mostra "permitido por você"; console sem erros. Screenshot.

- [ ] **Step 5: Verificar tudo e commitar**

Run: `npx vitest run`, `npx tsc --noEmit`, `cd src-tauri && cargo test` → Expected: tudo passa.
```bash
git add src dev
git commit -m "Cartões: aprovação no chat no lugar do campo de mensagem"
```

---

### Task 6: Cartões de pergunta e de plano

**Files:**
- Modify: `src/components/PermissionCard.tsx`
- Modify: `src/styles.css`
- Modify: `dev/mock.ts` (exemplos "ask" com 2 perguntas, a segunda `multiSelect`, uma opção "(Recommended)"; "plan" com um plano de ~20 linhas)

**Interfaces:**
- Consumes: `Question`, `QuestionPick`, `answersFor`, `answerDecision`, `isRecommended`, `planApproveDecision`, `planReviseDecision`, `denyDecision`, `PLAN_BY_HOOK` (Tarefa 4); `Markdown` exportado do ChatView (Tarefa 5).

- [ ] **Step 1: Pergunta (`AskUserQuestion`)** — desenho, item 8

Uma pergunta por vez com "1 de N"; `header` como etiqueta; opções em blocos numerados (1–9 escolhem; clique escolhe) com a descrição embaixo e a etiqueta **Recomendada** quando `isRecommended`; `multiSelect` com marcação; campo **Outra** (na escolha única, escrever em Outra desmarca o bloco); rodapé **Voltar** · **Próxima**/**Enviar** (Enter, só com algo escolhido) · **Cancelar** (Esc → `denyDecision("")`). Enviar: `answerDecision(req.toolInput, answersFor(questions, picks))`.

- [ ] **Step 2: Plano (`ExitPlanMode`)** — desenho, item 9 (só se `PLAN_BY_HOOK`)

Título "Plano para aprovar"; plano em `Markdown` até 14 linhas com "Ver tudo"; botões **Aprovar e aceitar edições** (`planApproveDecision("acceptEdits")`, Enter) · **Aprovar** (`planApproveDecision("default")`) · **Continuar planejando** (`planReviseDecision("")`); campo "Ou diga o que mudar no plano…": com texto, vira **Enviar e continuar planejando** (`planReviseDecision(texto)`).

- [ ] **Step 3: Prévia**

`window.preview.permission('r6','ask')` e `('r6','plan')`.
Expected: pergunta 1 de 2 com "Recomendada"; tecla 2 escolhe a segunda opção; Enter avança; a segunda aceita várias; Voltar mantém o que foi escolhido; Enviar fecha o cartão. O plano mostra 14 linhas e "Ver tudo"; texto no campo troca os botões. Console sem erros. Screenshots.

- [ ] **Step 4: Verificar tudo e commitar**

Run: `npx vitest run`, `npx tsc --noEmit`, `cd src-tauri && cargo test` → Expected: tudo passa.
```bash
git add src dev
git commit -m "Cartões: pergunta e plano no chat"
```

---

### Task 7: Conferência com o Claude Code real (app de dev)

Sem reinstalar: pede ao usuário antes de gerar e instalar a versão nova. Esta tarefa só termina com a conferência marcada no ledger como feita ou como pendente de reinstalação aprovada.

- [ ] **Step 1: Perguntar se pode reinstalar** para conferir no app de verdade (aprovação de um `Bash`, uma pergunta, responder pelo terminal com o cartão aberto e ver o cartão sumir, "Permitir nesta sessão" valer para o segundo comando igual).
- [ ] **Step 2: Com o OK**, `npm run tauri:build:me`, reinstalar como de costume e conferir os quatro casos. Sem OK: registrar no ledger `Task 7: Ruling: conferência real adiada — usuário não aprovou reinstalar agora — risco: diferença entre prévia e Claude Code real só aparece depois`.
