 Compatibilidade com o Claude Code| Compatibilidade com o Claude Code

## Plano

Manter a integração por hooks como caminho principal e o terminal acessível quando a interface não puder interpretar a solicitação. Separar o contrato documentado das heurísticas de leitura de tela e histórico.

- [x] Reproduzir aprovação, interrupção e retomada com exemplos sintéticos sem nomes de usuários, repositórios, credenciais ou conversas reais.
- [x] Validar pedidos estruturados e perguntas completas antes de oferecer ações no chat e em Tarefas. Um pedido desconhecido deve voltar ao CLI sem decisão.
- [x] Restringir a leitura da tela a menus reconhecíveis e conferir novamente a tela antes de escrever no PTY. Bloquear o envio do chat durante uma pergunta não reconhecida.
- [x] Tratar interrupção sem concluir a tarefa nem liberar feedback automático. Verificar retomada, troca de conversa e blocos de histórico incompatíveis.
- [x] Exercitar as duas edições e documentar versões, evidências e limites da validação local.

## Referências

A [documentação de hooks do Claude Code](https://code.claude.com/docs/en/hooks#interrupt) indica que o evento Interrupt existe desde a versão 2.1.335. Ver também os contratos de [PermissionRequest](https://code.claude.com/docs/en/hooks#permissionrequest) e [SessionStart](https://code.claude.com/docs/en/hooks#sessionstart). O menu visual e o histórico local são testados por amostras do projeto.

## Resultado de 17/12/2026

O teste local usa [amostras sintéticas](../dev/fixtures/claude-code.json) compartilhadas pelo Rust e pelo TypeScript. O executável instalado informou Claude Code 2.1.351 em `claude --version`. O ensaio usou o Chromium e a vitrine ME.Maestro com eventos simulados. Não iniciou uma conversa autenticada, não acessou o ME.PRO nem executou o comando mostrado no cartão.

| Cenário | Comportamento verificado |
|---|---|
| Aprovação de Bash | O comando aparece no chat e em Tarefas. Um clique gera uma decisão. |
| Pergunta parcial, ferramenta ou regra desconhecida | O hook é liberado sem decisão. A página Tarefas não oferece aprovação e o chat permite abrir o terminal. |
| Menu numérico ou de confiança | Só formatos reconhecidos geram botões. Se a tela mudar antes do clique, o terminal abre sem receber teclas. |
| Pedido entre o texto e o Enter | Durante a espera de 150 ms, um novo pedido bloqueia o Enter. O texto já digitado pode continuar no terminal. |
| Interrupção | O hook deixa a sessão ociosa, sem sinalizar conclusão, e invalida pedidos daquela sessão. O marcador de histórico continua disponível para versões antigas. |
| Retomada | O aplicativo conserva o ID e evita reenviar o primeiro pedido. Interrupções e resultados anteriores nos lotes de histórico não encerram o cartão atual. |
| Histórico incompatível | Blocos inválidos e listas de tarefas malformadas são ignorados. Os trechos válidos permanecem disponíveis. |

O modo de plano continua usando o menu do terminal quando reconhecido. O teste cobre os formatos das amostras. A troca de tela depois da última leitura e antes da escrita no PTY ainda é possível. Para uma nova versão do CLI, repetir os cenários com uma conversa de teste e acrescentar exemplos fictícios de qualquer formato novo.

## Verificação

| Comando ou ensaio | Resultado |
|---|---|
| `npm test` e `npm test -- --mode me` | 470 testes aprovados em cada edição |
| `npm run build` e `npm run build:me` | TypeScript e Vite aprovados. Aviso de pacotes acima de 500 kB após minificação |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 117 aprovados. O teste manual `mcp::tests::servidor_manual` permanece ignorado |
| `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings` | Aprovado |
| `git diff --check` | Aprovado |
| Vitrine local do ME.Maestro | 10 verificações aprovadas. Nenhuma tecla enviada no clique desatualizado |

O [conjunto de regressão](../src/lib/claudeCompatibility.test.ts) é executado pelo Vitest. Para repetir os testes direcionados na raiz do projeto, use PowerShell.

```powershell
npm test -- src/lib/claudeCompatibility.test.ts src/lib/chat.test.ts src/lib/permissions.test.ts src/lib/glance.test.ts
cargo test --manifest-path src-tauri/Cargo.toml compatibility
cargo test --manifest-path src-tauri/Cargo.toml eventos_que_soltam
```

As quatro capturas, o roteiro local `smoke.cjs` e o registro `smoke.log` ficam em `docs/evidence/claude-compatibility-2026-12-17.local/`, fora do Git. O roteiro usa a vitrine em `localhost:1420` e uma instalação local já disponível de Playwright. A tarefa 6 continua pendente no Windows corporativo.

## Codex CLI (edição pessoal), 21/12/2026

Conferido com `codex-cli 0.179.0` num Linux, sem login (provedor de modelo falso apontando para uma porta fechada), então só até o modelo responder. Não houve conversa real nem teste no Windows.

| Cenário | Comportamento verificado |
|---|---|
| Hooks por `-c hooks.<Evento>=[...]` | Sem `--dangerously-bypass-hook-trust` o Codex não roda os hooks (precisam de confiança no `/hooks`). Com ele, `SessionStart` e `UserPromptSubmit` chegam ao `/hook/<aba>?agent=codex` do app pelo `curl`. |
| Formato dos eventos | Mesmos nomes e campos do Claude: `session_id`, `transcript_path`, `hook_event_name`, `model`, `permission_mode`; `source` no `SessionStart`, `prompt` no `UserPromptSubmit`, `last_assistant_message` no `Stop`. Coberto por `eventos_do_codex` (activity.rs). |
| MCP do app | `-c mcp_servers.claude-workspace={url, bearer_token_env_var, http_headers}` conecta: `initialize`, `notifications/initialized` e `tools/list` chegam com o token da variável `MAESTRO_MCP_TOKEN` e o cabeçalho da aba. |
| Linha de comando completa | A gerada por `codex_argv` (teste `codex::manual`, ignorado) roda no `codex exec` e manda os hooks e o MCP como acima. |

Falta conferir com uma conversa real: `Stop`, `PermissionRequest` e `Interrupt` no terminal, `codex resume <id>`, o `command_windows` (`curl.exe`) no Windows e a colagem do `send_to_session` no campo do Codex.

## Caixa de digitação, 23/12/2026

Conferido no Claude Code 2.1.357 em um terminal Linux de 100 × 30, com chave fictícia e sem conversa real. A caixa é a linha `❯` entre duas réguas `─`. Texto digitado aparece sem cinza, inclusive em várias linhas. Ctrl+C esvazia a caixa. `composerDraft` lê esse formato. Diante de outro formato, vale o que foi digitado desde o último Enter. Falta conferir no Windows.
