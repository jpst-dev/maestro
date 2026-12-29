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

## Aprovação manual em 26/12/2026

Ao escolher **Pedir aprovação**, o Maestro envia `--permission-mode default` na abertura. Sem essa opção, o Claude poderia usar um [modo inicial](https://code.claude.com/docs/en/permission-modes) mais permissivo. Ao reabrir uma aba em modo manual ou com acesso total, o Maestro pede aprovação manual mesmo se a conversa anterior estiver ausente. Argumentos extras que definem o modo têm prioridade nesses casos.

No Windows, o Claude Code 2.1.358 aceitou `--permission-mode default --help` e rejeitou um modo inválido. A prévia das duas edições e os testes com argumentos e preferências fictícias verificam o que o Maestro envia. A confirmação do modo efetivo em uma sessão real continua pendente.

## Sessões e pausa em 25/12/2026

Versões observadas no Windows com `claude --version` e `codex --version` — Claude Code 2.1.358 e Codex CLI 0.180.0. Os testes usaram eventos fictícios, processos auxiliares locais e prévias do Maestro e do ME.Maestro. Não houve conversa autenticada. O Codex continua restrito à edição pessoal.

- A colagem automática exige uma caixa reconhecida e vazia, com o cursor dentro. Antes do Enter, é preciso reconhecer o texto na caixa e conferir novamente a sessão, a autorização e a pausa. Se a tela mudar, confira o terminal manualmente. Um envio incerto não deve ser repetido pelo app.
- O Rust exige sinais do Claude em execução. No Windows, verifica o executável do Claude no grupo de processos do terminal. No Linux, verifica o filho direto do shell. Outros formatos, inclusive um processo Node sem identificação suficiente ou a tela do Codex, ficam sem envio automático. O teclado manual continua disponível.
- Ao começar outro turno, o app descarta a resposta anterior. A conferência usa [`prompt_id` no Claude](https://code.claude.com/docs/en/hooks#common-input-fields) e `turn_id` no Codex. Ao retomar a mesma conversa do Codex, o estado ocioso inicial preserva a resposta salva.
- No Windows, o agente só inicia após o vínculo ao Job do terminal. Os perfis do PowerShell são carregados no mesmo escopo, em uma execução separada por arquivo. Erros comuns permitem continuar o perfil. O aviso inclui o arquivo e o primeiro erro do perfil. Um erro que interrompe o arquivo ainda permite iniciar o CLI.
- No Windows, o fechamento da aba de agente considera a árvore de processos vinculados ao terminal. A partir do processo que iniciou a sessão, o Maestro verifica a origem e o horário de criação de cada processo. Uma janela de aplicativo protege também os seus descendentes, como um terminal dentro do editor. Uma origem incerta não autoriza encerrar o processo. Essa parada seletiva não se aplica ao terminal manual, ao preparo ou ao arquivamento. Se faltar acesso aos detalhes de um processo, o fechamento que mantém a pasta pode prosseguir após dez segundos, desde que não haja agente identificado ou parada pendente. O Job permanece sob observação e impede remover a pasta enquanto houver processos. A troca de concessão continua exigindo confirmação da saída. A revisão privada mantém seu executor isolado.
- Antes de remover a worktree, o Maestro aguarda até dez segundos pela saída dos processos restantes e então confere os riscos no Git de novo. Se algum programa continuar ativo, a pasta fica e o aviso inclui nomes e PIDs quando disponíveis. O Job não acompanha programas externos lançados fora dele.
- As duas edições compartilham uma marca por caminho em `%LOCALAPPDATA%\Maestro\worktree-usage`. A marca cobre o uso dentro dos submódulos da worktree. A atualização no Windows pede o encerramento dos terminais antes de chamar o instalador. Se o instalador não abrir após o encerramento, o Maestro reinicia na versão atual. Uma aba pausada pode usar a prova de saída já gravada.
- Se o app fechar inesperadamente ou um editor continuar aberto, uma marca pendente protege a pasta. Sem prova de saída, escolha **Arquivar e manter a worktree**. Para uma marca válida, use **Reiniciar** no Windows. **Desligar** com Inicialização Rápida pode preservar a inicialização anterior. O Maestro compara o [contador BootId do Windows](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/oem-hvci-enablement) e a identidade física da pasta em marcas do mesmo formato. Para a mesma pasta, o contador precisa avançar. Se a leitura falhar ou a marca estiver danificada, a pasta continua protegida.
- Uma marca pendente válida de uma versão anterior precisa de uma primeira reabertura da sessão para registrar a referência atual. A conversão mantém a remoção bloqueada. Para recuperar a mesma pasta, reinicie o Windows depois dessa reabertura. Não apague a marca.
- A espera por `scripts.archive` termina em dois minutos. O script pode continuar e manter a pasta em uso. Em caso de falha, **Rodar de novo** repete o script por decisão da pessoa. **Remover sem o script** pode descartar arquivos que ele deveria copiar. Confira o resultado antes de escolher essa opção. Após o limite de espera, não há botão para repetir o script. Se o script deixar arquivos novos, confira a lista atualizada antes de confirmar a remoção. A remoção sempre exige prova da saída dos processos.
- Para repetir a prévia de fechamento, rode `node scripts/session-close-preview.mjs` com a vitrine local e Playwright disponíveis. Use `--personal` na pessoal. O teste simula o MCP, o terminal e o Git. Verifique separadamente no app instalado a abertura do PowerShell, a identificação do CLI, os pedidos de permissão, a saída para o shell e a preservação da pasta quando faltar prova de término.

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

## Identidade das abas, 25/12/2026

Cada abertura de terminal recebe uma instância no Rust. A retomada em outro PTY ganha credenciais novas. Reiniciar o CLI dentro do mesmo shell pode reutilizar as credenciais daquele PTY. Uma chave válida identifica a abertura e a finalidade, sem provar qual processo está rodando ou se o usuário aprovou uma ação. A aba interativa não é um ambiente de execução isolado.

- Claude nas duas edições. O MCP local e os hooks HTTP usam credenciais diferentes em arquivos temporários da instância. O evento `SessionStart` e a linha de status continuam pelo arquivo privado da abertura. Pedidos sem decisão permanecem no terminal.
- Codex na edição pessoal. O MCP usa `MAESTRO_MCP_TOKEN`. O comando do hook usa um arquivo de cabeçalho com `curl -H @arquivo`. Sem esse arquivo, a configuração do Maestro omite os hooks e a opção de confiança correspondente.
- O auxiliar do GitHub exige a integração habilitada, o mesmo remoto e a mesma conta verificada. Após trocar a conta, reabra a aba. Uma troca externa do valor no cofre só pode ser detectada ao ler o valor. O auxiliar descarta o resultado se a credencial divergir da verificada.

No Windows, `claude --version` informou 2.1.358 e `codex --version`, 0.180.0. Com dados fictícios, `windows_hook_files_route_two_codex_instances` executou os comandos gerados no Windows PowerShell com `curl.exe` e servidor de loopback. A abertura revogada deixou de registrar eventos. O teste HTTP também cobriu as decisões do Claude e a ausência de decisão automática para o Codex. As prévias das duas edições em 900 × 600 usaram oito aberturas simuladas cada, uma resposta MCP e uma permissão acessível pelo teclado.

O teste `windows_github_helper_works_in_cmd_and_git_bash` executou o `headersHelper` com um arquivo de nome acentuado e com espaço, uma chave temporária fictícia e um servidor local. Com aspas simples, o curl retornava código 3 no `cmd.exe`. Com aspas duplas, a resposta chegou nos dois shells. O teste inclui o Git Bash quando está instalado em `Program Files/Git/bin`. O shell escolhido internamente pelo Claude Code no Windows continua sem confirmação. As sondagens `GET` e `DELETE` em `/mcp` recebem 405 com uma chave válida de ferramentas e 401 se a autenticação falhar.

Quando uma chamada expira ou perde a origem depois de um clone ou da criação de uma worktree, o Maestro informa o caminho já criado. A pessoa pode adicionar a pasta ou escolher a worktree existente. O Maestro não repete a operação nem inicia o preparo a partir de uma confirmação vencida.

O caminho citado na primeira mensagem continua legível após encerrar o terminal. A descrição fica em um arquivo temporário exclusivo da conversa, fora da pasta de credenciais, até a limpeza do diretório temporário pelo sistema. A falha de abertura descarta esse arquivo. Ao iniciar, o Maestro só limpa os arquivos conhecidos nas pastas de instância com marca própria de pelo menos 24 horas e sem trava ativa. Uma pasta sem marca é preservada.

Ao fechar uma aba, o Maestro revoga a abertura e encerra o processo fora da thread da janela. Na recarga, os terminais antigos encerram em paralelo. Se o Rust confirmar que o anterior ainda está saindo e que a nova abertura não começou, a interface aguarda em intervalos de 200 ms por até 30 segundos. Uma aba fechada ou substituída interrompe a espera. Erros e operações já iniciadas não são repetidos. Os prazos do MCP permanecem independentes dessa espera.

Se a pasta temporária não aceitar trava de arquivo, a aba pode abrir sem marcador de recuperação. A limpeza normal continua no encerramento. Depois de uma queda, uma pasta sem marcador fica fora da limpeza automática. Uma trava em disputa impede a abertura. O teste local simulou a falta de suporte a travas e a saída lenta de um terminal. As prévias das duas edições simularam oito reaberturas cada. O teste no Windows 26H2 não mede a resposta da janela em versões anteriores à 24H2.

Quando uma chamada é encerrada durante a criação ou reutilização da tarefa de um Bug, o aviso informa a chave devolvida pelo ME.PRO. A prévia usou um card fictício e verificou que não houve abertura de aba nem preparo da worktree.

O pré-teste de configuração com `codex mcp get` usou um diretório temporário e dois exemplos, no executável nativo e no pacote npm via Node. Não houve conversa com modelo nem consulta a credenciais reais.

## Codex instalado pelo npm no Windows · 26/12/2026

Na abertura pelo `codex.cmd`, o [modo legado do PowerShell para arquivos de lote](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_parsing?view=powershell-7.6#passing-arguments-that-contain-quote-characters) removeu as aspas internas da configuração TOML. O Codex CLI 0.180.0 recusou o servidor MCP com erro de tipo em `RawMcpServerConfig` antes da primeira pergunta.

Quando o primeiro aplicativo é o `codex.cmd` padrão conferido no teste, o Maestro verifica o SHA-256 do arquivo inteiro e a presença do `codex.js` da mesma instalação. Se ambos conferirem, usa o Node, com preferência pelo `node.exe` ao lado do lançador. No PowerShell 7.3 ou posterior, usa o modo `Standard` apenas durante essa chamada. A abertura e o comando `codex` digitado na mesma aba usam a mesma instalação. O perfil do PowerShell e a confiança dos hooks ficam intactos.

Executáveis nativos, lançadores personalizados e outras versões do arquivo do npm seguem pelo caminho original. Se o npm mudar o arquivo, valide a nova versão com o CLI fictício antes de reconhecê-la. Um lançador personalizado pode definir a conta ou o perfil mesmo quando chama o mesmo `codex.js`.

Para repetir no Windows com Node instalado, rode `cargo test --manifest-path src-tauri/Cargo.toml windows_codex`. O teste usa um CLI fictício e confere o que chegou ao processo na abertura e em `codex resume`, inclusive os dez hooks, a configuração MCP com e sem a consulta entre agentes e o pedido com aspas e acentos. Cobre também o modo `Legacy` do PowerShell 7 e um lançador com perfil próprio. Conferido no PowerShell 7.6.9 e no Windows PowerShell 5.1. A retomada autenticada, os eventos de uma tarefa real, a reutilização pelo daemon e a espera de cinco minutos no CLI continuam pendentes.

## Fila de mensagens

Conferido no Claude Code 2.1.358 em um terminal Linux, com chave fictícia, um servidor local no lugar do modelo e sem conversa real. Uma mensagem mandada com o Claude trabalhando grava `queue-operation` com `enqueue` e o texto. Ela sai da fila de três formas:

- Lida no meio da rodada: `remove` com o texto e, depois, um `attachment` do tipo `queued_command`. Não há linha `user`, então a Conversa mostra esse anexo como a mensagem da pessoa.
- Lida no fim da rodada ou depois de Esc: `dequeue` sem texto, um por mensagem e na ordem de entrada, seguido da linha `user`.
- Puxada de volta com a seta para cima: `popAll` com o texto, um por mensagem.

Avisos de tarefas em segundo plano usam a mesma fila e não aparecem como mensagem da pessoa. Uma colagem longa vem entre marcas `pasted_content`, que a Conversa retira. O teste usa as amostras `queued` do [arquivo compartilhado](../dev/fixtures/claude-code.json) no Rust e no TypeScript. O formato não foi conferido no Windows.

## Troca de modelo

Conferido no Claude Code 2.1.358 em um terminal Linux, no mesmo ensaio da fila. Com a conversa em cache, `/model sonnet` abre o menu "Switch model?" com "Yes, switch to…" e "No, go back". As teclas 1 e 2 respondem na hora e Esc mantém o modelo. Nenhum hook avisa e a sessão continua parada, então a Conversa lê esse menu da tela do terminal. Uma mensagem digitada por cima do menu confirmaria a troca com o Enter, e por isso o envio fica bloqueado até a resposta. `/effort` não pediu confirmação em nenhum nível. O menu não foi conferido no Windows.

## Consulta a uma aba aberta · 27/12/2026

Recurso da edição pessoal no Windows, desligado na compilação padrão. Para oferecer uma aba como destino, o Maestro depende dos eventos autenticados do CLI. `UserPromptSubmit` prova a conversa pelo `session_id` e abre o turno, com `prompt_id` no Claude e `turn_id` no Codex. `Stop`, `StopFailure` e `Interrupt` encerram o turno, também quando chegam sem `session_id`, salvo se nomearem outro turno. Um turno encerrado nunca reabre: outro `UserPromptSubmit` com o mesmo nome é ignorado. `SessionEnd`, um `SessionStart` que não seja compactação e uma ferramenta de outra conversa revogam a prova. Eventos com `agent_id` são ignorados. Se `agent_id` vier vazio, só com espaços ou não for texto, o evento ainda encerra o que um evento correto encerraria, inclusive a abertura anterior em uma retomada, mas não abre nada nem prova uma chamada. Nomes de turno e de chamada só com espaços contam como ausentes. No Claude, a aba só aparece depois da primeira mensagem, porque o `SessionStart` dele não passa pelo servidor local.

Nenhuma chamada herda a conversa ou o turno guardados para a aba. `get_agent_request` e `reply_agent` provam conversa e turno. `ask_agent` prova a conversa, inclusive quando o destino é o agente isolado. O turno da origem precisa permanecer aberto até a primeira reserva, inclusive em “Tentar de novo”. Outra mensagem no mesmo turno mantém o pedido. Depois da reserva, uma consulta de uma rodada pode terminar mesmo se o turno acabar. A Dupla exige o turno original para continuar. Para reler um parecer guardado, o hook pode indicar outro turno ou um turno já encerrado, desde que anunciado nesta mesma abertura da conversa. Assim, um hook antigo não vale depois de retomar o mesmo `session_id`. Toda chamada precisa do próprio `PreToolUse`, com `tool_use_id`, que também registra se a pessoa já tinha pedido o atendimento. O primeiro aviso de cada `tool_use_id` decide o que a chamada pode fazer. Repetido, ele não dá nada novo. `reply_agent` só vale se o hook dela chegou depois da leitura da pergunta. Se o evento trouxer `server_name` ou `server` vazio, malformado ou de outro servidor, ele não prova nada. A chamada também não pode ser anunciada de novo, e o ticket que ela tinha ou trouxe deixa de valer. O conteúdo fica fora do registro de eventos e da conversa exibida sempre que o nome da ferramenta pode ser o nosso, mesmo com espaços no começo, no meio ou no fim, ou com outra grafia. Isso só esconde: a autorização continua exigindo o nome exato. Continuam visíveis um nome simples com outro servidor bem identificado e o nome válido de outra ferramenta, mesmo com as mesmas letras, como `mcp__claude__workspace_ask_agent`. Depois de reservar a pergunta, o Maestro confere de novo o acesso ao projeto, e só então a devolve e mostra que ela foi lida. O CLI pode cancelar a leitura e também `ask_agent` com `notifications/cancelled` desde o começo da chamada, antes mesmo da prova da conversa. A leitura termina mesmo que a conferência do acesso não responda. Em `ask_agent`, o cancelamento vale até a última conferência, também para um parecer já guardado, e só para aquela chamada. Os avisos à tela saem por uma fila própria, e nenhuma resposta aos CLIs espera por eles. Antes da reserva, a pergunta continua esperando. Depois da reserva e antes dessa última conferência, a consulta termina sem entregar nada. Depois dela, a pergunta sai sem esperar pela tela, e nada mais a recolhe. O que cada CLI usa como prova:

- **Codex.** `_meta` da chamada MCP traz `threadId`, `sessionId` e `x-codex-turn-metadata` com `session_id`, `thread_id` e `turn_id`. Todos precisam bater com os hooks, e o `turn_id` com o do hook daquela chamada, também em `ask_agent`. `callId` precisa ser o `tool_use_id` do `PreToolUse`, e conta uma vez. `parent_thread_id` ou `subagent_kind` recusa. Lido no código da versão 0.180.0.
- **Claude.** A chamada não traz o turno. O `PreToolUse` traz `session_id`, `prompt_id` e `agent_id`, e a resposta do hook coloca em `updatedInput` o campo `ticket`, aleatório e de uso único. No modo automático, só uma chamada ainda não anunciada, do mesmo turno e da mesma ferramenta, pode trazer o bilhete da tentativa anterior, com a autoridade dela. Um aviso contraditório sobre qualquer uma das tentativas encerra o bilhete. Um bilhete usado ou encerrado não é trocado por outro: a chamada é recusada e o aviso pede para repetir sem o campo `ticket`. Lido na documentação de hooks em 27/12/2026.

A leitura também exige que a pessoa tenha enviado `Atenda a consulta do Maestro.` na aba de destino depois do clique e antes de o agente chamar a ferramenta. A frase conta uma vez em cada turno, porque a mesma mensagem repetida não se diferencia de outra igual. `UserPromptSubmit` sozinho não basta, porque também dispara em tarefa agendada, retorno de subagente e mensagem de outra sessão. Uma tarefa agendada com essa mesma frase não pode ser diferenciada.

Quando o destino é uma aba do Claude aberta na mesma janela, o clique em **Autorizar e chamar a aba** faz esse pedido pela pessoa. O Maestro escreve no terminal dela `Atenda a consulta do Maestro. Código` seguido de um código de uso único de catorze caracteres, oito aleatórios e seis de conferência, confere o texto na caixa e envia o Enter. É a única escrita da consulta em um terminal, e nada além dessa mensagem vai para lá. O `UserPromptSubmit` com esse texto idêntico, naquela abertura da conversa, vale uma vez e só para aquela consulta. A caixa precisa estar comprovadamente vazia, e a aba, sem turno, diálogo ou pedido de permissão. Essas condições, a pausa, o prazo, o cancelamento e o acesso das duas abas ao projeto são conferidos antes do texto e de novo antes do Enter. Se o acesso se perder ou mudar, a consulta termina, mesmo que ele volte. Uma perda informada enquanto a outra parte do estado do app não pode ser lida também conta. Não conseguir ler, sozinho, não é perda, nem quando um campo do projeto ou da aba falta, está vazio ou só tem espaços. Nessa dúvida nada é escrito. A última conferência acontece depois de todas as esperas, imediatamente antes da escrita: uma mudança no acesso, na tela do terminal ou nos pedidos de permissão durante qualquer uma delas impede o texto e o Enter. O Enter só sai se a caixa mostrar exatamente a mensagem, sem nada antes ou depois, inclusive nas primeiras colunas de uma linha quebrada e no texto em cinza, e se ninguém tiver escrito no terminal desde então. Se o terminal mostrar qualquer outra coisa depois dessa leitura, o Rust recusa o Enter e a tela lê a caixa de novo, sem repetir a mensagem. A tela pode levar até quatro segundos para mostrá-la. **Parar consulta** vale no mesmo instante, antes da resposta do Rust, e continua no painel e na caixa de entrada desde a autorização até o Enter ou o encerramento, mesmo se a leitura da consulta falhar. Depois de um cancelamento confirmado, a ação sai da tela, também se as leituras seguintes falharem. Se algo não puder ser confirmado, o Maestro não escreve. Se já tiver escrito, não envia, não apaga e não tenta outra vez. Uma autorização desse tipo só aceita o turno iniciado por essa mensagem, e a chamada precisa sair depois dela. A frase digitada não vale no lugar. Se o Maestro não escreveu nada, um segundo clique, em **Pedir na aba**, troca a autorização para a frase, e só conta a que for enviada depois dele. Depois de escrever, não há troca: a pessoa pode completar com o Enter ou parar e pedir outra. A frase é o único caminho quando o destino é o Codex, cuja caixa o Maestro ainda não sabe ler.

O código não entra em `events.jsonl`, no resumo da aba nem na conversa exibida. O Maestro o retira da mensagem e troca por `[código]` onde o agente o repetir, também em nomes de campos JSON, em mensagens divididas em blocos e com espaços, quebras de linha ou marcas no meio do código. Um código também é reconhecido sozinho depois de reabrir o Maestro, em maiúsculas ou minúsculas, dividido ou com letras e números colados antes ou depois. Só não é reconhecido se vier incompleto. Os seis caracteres de conferência distinguem o código do Maestro de outros identificadores, como o número de um pedido, que ficam como estão. Ele continua no terminal e no arquivo da conversa, que pertence ao CLI. Um pedido de permissão que o cite aparece inteiro na tela, porque a pessoa precisa ver o que vai aprovar.

Os nomes `ask_agent`, `get_agent_request` e `reply_agent` ficam em `events.jsonl`, porque o estado da aba e as permissões dependem deles. Pergunta, objetivo, caminhos, referência, resposta e bilhete não ficam. O arquivo da conversa pertence ao CLI, e o Maestro não o altera.

Se um evento ou campo mudar, a aba deixa de aparecer ou a chamada é recusada. Sem os hooks, `ask_agent` também é recusada. Conferido somente com eventos simulados pelo servidor local. Falta conferir com conversas reais:

- a chegada de `Stop` e `Interrupt` do Codex, `/clear` e a retomada nos dois CLIs;
- se o Claude aplica `updatedInput` a uma ferramenta MCP por hook HTTP, também no modo automático;
- se a caixa do Claude mostra a mensagem colada como texto e se `UserPromptSubmit` a devolve idêntica em `prompt`;
- se o Codex envia `_meta` completo a um servidor MCP HTTP, com o `callId` igual ao `tool_use_id` do hook.
