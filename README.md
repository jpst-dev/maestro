# Maestro

Interface desktop para trabalhar com várias sessões do [Claude Code](https://docs.anthropic.com/en/docs/claude-code) ao mesmo tempo, em vários repositórios.

- Cada projeto tem uma **cor e uma sigla** que aparecem na barra lateral, nas abas e no cabeçalho, para você saber de cara qual sessão é de qual projeto.
- Cada sessão é um **terminal de verdade** (PowerShell no Windows, o seu shell no macOS/Linux) que já abre rodando o Claude Code. Login, comandos, MCPs e `CLAUDE.md` funcionam como sempre, e ao sair do Claude (Ctrl+C, `/exit`) você continua no terminal, na pasta da tarefa.
- O status de cada sessão vem dos *hooks* do Claude Code e tem ícone com forma própria, não só cor: **Trabalhando** (arco girando), **Precisa de você** (?), **Terminou** (✓, fica marcado até você abrir a sessão), **Erro** (! em triângulo, ex.: limite de uso), **Pronta** (círculo vazado), **Pausada** (aba reaberta esperando você abrir) e **Claude encerrado** (quadrado).
- **Retomar ao reabrir o app**: as abas voltam como estavam (projeto, título, branch, worktree, card) e o Claude continua cada conversa com `claude --resume <id>`, no mesmo modelo, esforço e modo de permissão (plano, aceitar edições, auto; "pular permissões" só volta se estiver nos argumentos extras). O id da conversa vem dos hooks e acompanha o `/clear`. Por padrão a aba fica **Pausada** (ícone de pausa) e só retoma quando você abre, para o app abrir leve com muitas abas; quem estava trabalhando quando o app fechou fica marcado. O primeiro pedido e o texto da issue nunca são repetidos. Se a conversa não existe mais (nunca recebeu pedido), abre uma nova; se a worktree foi apagada, a aba mostra o erro. Em Configurações › Geral dá para retomar todas na hora ou começar sem abas.
- Cada projeto na barra lateral mostra o estado mais urgente das suas sessões. O filtro "Precisa de você" e o botão **Próxima** (⌘/Ctrl+Shift+U) levam à sessão que espera há mais tempo.
- Na barra lateral, cada sessão mostra há quanto tempo está no estado atual (quanto espera por você, quanto trabalha) e, quando há algo a dizer, uma segunda linha com o que faz: a ferramenta em uso, o progresso da lista de tarefas do Claude ("1/3"), o que pede ou o erro. A chave do card fica na dica, para o título caber. No trilho recolhido, cada sigla ganha o número do card ou as iniciais do título. Cada aba mostra o resumo de uma linha do último pedido. O cabeçalho da sessão mostra modelo, esforço, contexto usado, subagentes e a ferramenta em uso; a barra do topo mostra os limites de 5 horas e 7 dias do plano.

- Cada tarefa pode rodar numa **worktree própria**: o app cria a branch e a pasta (`<repo>.worktrees/<tarefa>`, ao lado do repositório) e, ao fechar a sessão, pergunta se deve remover a pasta. A branch e os commits sempre ficam. Também dá para abrir uma sessão numa worktree que já existe.
- **Criar a partir de [Opcional]**: na nova tarefa, cole a chave ou o link de um card do ME.PRO (`PF-123`, `MW-91140`…), o nome de uma branch existente (local ou remota), `#123` de uma issue ou qualquer link. Com um card, a branch segue o padrão `feature/<CHAVE>-<nome>` e o Claude já abre lendo o card pelo MCP do ME.PRO, trazendo um resumo e um plano e esperando sua confirmação antes de mexer no código ou no status do card. A chave aparece no cabeçalho da sessão e abre o card. O endereço do ME.PRO fica nas Configurações.
- **O que o Claude deve fazer [Opcional]**: na nova tarefa, escreva o pedido (vale `@arquivo`, como no terminal) e ele já vai como a primeira mensagem do Claude. Com um card ou issue, o pedido vai depois da leitura da origem. Na mesma tela dá para escolher o modo (Pedir aprovação, Planejar, Aceitar edições, Aprovar por mim), o modelo e o esforço só desta tarefa; "Padrão" usa o das Configurações. Ctrl+Enter abre a sessão.
- **Remoção segura de worktree**: antes de remover, o app confere e mostra o que se perderia: alterações sem commit (com a lista de arquivos), commits fora de qualquer branch (HEAD destacado) e arquivos ignorados que só existem naquela worktree (ex.: `.env`; build, pacotes e cache não contam, e o que é igual ao checkout principal também não). Também avisa quando há commits que ainda não foram para o servidor (eles continuam na branch local). Se houver perda, o botão vira "Remover mesmo assim".
- **Compatível com o `orca.yaml` do Orca**: se o repositório já tem `orca.yaml` e `.worktreeinclude`, o app usa os dois junto com a receita: `.worktreeinclude` copia arquivos ignorados (ex.: `.env`), `worktree.sharedDirectories` liga pastas ignoradas por junction, `scripts.setup` roda depois do preparo e `scripts.archive` antes de remover (se falhar, a remoção para e oferece seguir sem ele). `setupAgentStartupPolicy: wait-for-setup` faz o Claude abrir só depois do setup. Os scripts rodam como no Orca: no Windows, cada linha num `.cmd` parando no primeiro erro (ou no Git Bash, se começar com `#!/bin/bash`), com `ORCA_ROOT_PATH`, `ORCA_WORKTREE_PATH` e `ORCA_WORKSPACE_NAME`. Comandos que vêm do repositório (`orca.yaml` ou `.claude-workspace.json`) pedem aprovação na primeira vez e de novo sempre que o texto mudar.
- **Preparo de worktree por projeto**: as worktrees novas vão para `C:\wt\<tarefa>\<repo>` (modelo nas Configurações; `<tarefa>` é a chave do card). No lápis do projeto dá para definir uma receita: outra pasta, o que copiar do checkout principal (ex.: código gerado fora do git; só entra o que falta na worktree, sem bin/obj/packages, e os arquivos do git ficam como estão na branch), o que ligar por junction (ex.: pacotes NuGet), variáveis da sessão (ex.: `ME_HOME={raiz}`) e comandos. A receita roda em segundo plano e o cabeçalho mostra o andamento e os avisos. Ao remover a worktree, as junctions são desfeitas antes, para nada do checkout principal ser apagado. Há um rascunho pronto para o meweb, conferido no checkout real: código gerado e proxies de WSDL, pacotes NuGet por junction, MEBuild por tarefa em `C:\wt\<CHAVE>\MEBuild` e `ME_HOME` na pasta da tarefa. Para rodar o site (IIS, COM+, registro), só uma worktree por vez. A receita pode ficar versionada no repositório, em `.claude-workspace.json` (opção no lápis do projeto): assim o time compartilha pelo git, o Claude da sessão pode ler e editar o arquivo, e ele vale mais que a receita salva só no app.
- **MCP do app**: cada sessão recebe automaticamente o servidor MCP `claude-workspace` (local, só em `127.0.0.1`, com token por execução). Com ele, o Claude da sessão pode listar projetos e sessões, abrir uma tarefa nova (worktree, card do ME.PRO, branch) numa aba própria, ler e salvar a receita de preparo e renomear a própria aba. Exemplo: "abre uma worktree pro PF-123 no meweb".
- **MCPs de serviço nas sessões**: em Configurações › Integrações, cada serviço tem "Dar ao Claude das sessões o MCP…", desligado por padrão: serve para quem ainda não configurou esses MCPs no próprio Claude Code (as sessões já usam a configuração da pessoa). Se já existir um MCP com o mesmo nome ou endereço (~/.claude.json ou .mcp.json), o do app não entra. GitHub: servidor remoto oficial (`api.githubcopilot.com/mcp`) com o token do cofre, entregue por `headersHelper` que pede o cabeçalho ao app na hora (o token não vai para arquivo); só em repositórios do github.com. GitLab (`<gitlab>/api/v4/mcp`) e Jira Cloud (Atlassian, `mcp.atlassian.com/v2/mcp`): login OAuth do próprio Claude Code, feito uma vez com `/mcp` na sessão. GitHub/GitLab entram só quando o remoto do repositório é deles. O ME.PRO continua vindo do conector da conta claude.ai.
- **Retorno do PR para o Claude** (estilo agent-orchestrator): quando o PR/MR de uma sessão tem CI falhando, mudanças pedidas ou conflito, o app escreve no terminal da sessão um pedido de correção com o número do PR e, como no orchestrator, já entrega o conteúdo num arquivo: os checks/jobs que falharam com o fim do log, ou os comentários de review com autor e arquivo (no GitHub, o log precisa do token com leitura de Actions). Enquanto o Claude corrige, o cartão fica em Trabalhando ("Corrigindo CI", "Ajustando review", "Resolvendo conflito"); se ele terminar sem resolver, volta para Precisa de você. No modo padrão vai sozinho quando o Claude termina uma rodada; cada falha é avisada uma vez (um push novo conta como nova). Nas Configurações › Geral dá para deixar só o botão "Mandar ao Claude" no cartão do quadro, ou desligar.
- **Jira e issues como origem**: em "Criar a partir de" também vale um link de issue do Jira (`…/browse/APP-7`), um link de issue do GitHub/GitLab ou `#12`. Com o Jira conectado (Configurações › Integrações: e-mail + API token no Jira Cloud, token pessoal no Server/Data Center) e/ou o GitHub/GitLab conectado, o app lê título, tipo, status e descrição: o título vira o nome da tarefa, a branch fica `feature/APP-7-titulo` (ou `issue-12-titulo`) e o Claude abre com o texto da issue num arquivo e o pedido de trazer um plano antes de mexer no código. Chaves soltas (`ABC-123`) são do ME.PRO por padrão; dá para trocar para Jira nas Configurações.
- **Quadro com GitHub e GitLab** (botão "Quadro" no topo, ⌘/Ctrl+Shift+B), no estilo do agent-orchestrator: as sessões andam por raias juntando o estado do Claude com o do PR/MR da branch: **Parada** (sem PR e com o Claude parado, pausado ou encerrado; é a primeira raia, mais estreita, e recolhe num trilho com o total), **Trabalhando** (só com o Claude mexendo), **Precisa de você** (o Claude pediu algo, CI falhou, mudanças pedidas, conflito, discussões abertas ou precisa de rebase; da mais antiga para a mais nova), **Em revisão** (esperando review, CI rodando ou rascunho), **Pronto para merge** (aprovado) e **Mergeado**. Cada cartão mostra o estado, o projeto, o título, o que o Claude está fazendo, a branch e, no rodapé, "PR #52 · aberto" (abre no navegador), o CI, as aprovações e os comentários. Quando o Claude pede para rodar um comando ou editar um arquivo, o cartão mostra o pedido com os mesmos botões do cartão do chat (Permitir, Recusar, Permitir nesta sessão e o campo "Ou diga ao Claude o que fazer em vez disso"), sem abrir a sessão; pergunta com opções e plano abrem a sessão. Dá para filtrar por projeto. O provedor de cada projeto sai do remoto `origin`: o host do GitHub configurado (github.com ou Enterprise) vai para o GitHub, o do GitLab para o GitLab. Atualiza a cada minuto. Para conectar, crie nas Configurações › Integrações um token só de leitura (GitLab: `read_api`; GitHub: fine-grained com leitura de Pull requests, Checks e Commit statuses) ou, no GitHub, clique em "Usar o login do gh". O token é conferido e guardado no cofre do sistema (Gerenciador de Credenciais do Windows, Keychain do macOS), nunca em arquivo, e o app avisa 14 dias antes de vencer.

- **Código da sessão**: na borda direita de cada sessão fica sempre a coluna de arquivos (worktree ou pasta principal), recolhida num trilho de ícones (Arquivos, Alterações, Buscar). O ícone `</>` no cabeçalho (⌘/Ctrl+Shift+O) abre ou recolhe a coluna. O editor só aparece ao lado do terminal quando você abre um arquivo, e some ao fechar o último arquivo ou no ×. O editor tem realce de sintaxe (CodeMirror, baixado só quando o painel abre). A árvore carrega pasta a pasta, esconde o que o `.gitignore` ignora (dá para mostrar) e marca o que mudou desde o último commit. **Alterações** lista os arquivos mexidos e abre cada um com as diferenças. ⌘/Ctrl+Shift+P (ou Ctrl+P dentro do painel) busca arquivo pelo nome. Ctrl+S salva mantendo a codificação (UTF-8, UTF-8 com BOM ou ANSI) e a quebra de linha (CRLF/LF). Quando o Claude muda o arquivo aberto, o editor recarrega sozinho; se você tem alteração não salva, ele avisa em vez de sobrescrever.
- **Modelo e esforço por aba**: o cabeçalho da sessão mostra o modelo e o esforço (ex.: "Opus 5.5 · médio"); clique para trocar. O app manda `/model` ou `/effort` ao Claude daquela sessão, como se você digitasse, então só troca com o Claude parado. O padrão das sessões novas fica em Configurações › Geral (vira `--model`/`--effort`; se os argumentos extras já escolherem, eles valem).
- **Terminal ou chat em cada aba** (botões no cabeçalho, ⌘/Ctrl+Shift+M): a mesma conversa em formato de chat, por cima do terminal, com o mesmo Claude rodando por baixo, então nada se perde ao trocar. O chat lê o histórico que o Claude Code grava e digita suas mensagens no terminal. Mostra as mensagens com markdown, as ferramentas resumidas (abrir para ver comando, diff e resultado; "ver diferença" abre no editor do app), a lista de tarefas do Claude e um cartão quando ele pede aprovação ou faz uma pergunta, com as opções lidas da própria tela do terminal. A caixa de mensagem tem "/" com os comandos do Claude Code e as skills e comandos do projeto, "@" para citar arquivos, Shift+Tab para trocar o modo e Esc para parar. Comandos com tela própria (como `/mcp`) abrem o terminal. Em Configurações dá para escolher se as sessões novas abrem no terminal ou no chat.
- **Personalizável**: edite nome, sigla e cor de cada projeto (menu "…" do projeto, que aparece ao passar o mouse junto com o "+" que abre a nova tarefa já naquele projeto; clicar no nome recolhe as sessões dele), escolha o modelo e o esforço das sessões novas e defina argumentos extras para o `claude` e use atalhos de teclado: ⌘/Ctrl+Shift + T (nova tarefa), W (fechar), 1…9 (abas), U (próxima que precisa de você), E (só o que precisa de você), B (quadro), O (código), M (terminal/chat), P (buscar arquivo). No macOS os atalhos usam ⌘; no Windows/Linux, Ctrl+Shift, para não brigar com o terminal.

Feito com [Tauri 2](https://tauri.app) (Rust + React/TypeScript), bem mais leve que apps em Electron.

## Requisitos

- Claude Code instalado e logado (`claude` no PATH do seu shell de login)
- Node.js 20+ e Rust (stable)
- Dependências do Tauri para o seu sistema: https://tauri.app/start/prerequisites/

## Rodando

```bash
npm install
npm run tauri dev      # desenvolvimento
npm run tauri build    # gera o instalador
```

Para mexer só na interface, `npm run dev` e abra `http://localhost:1420/dev/preview.html`: o app roda no navegador com dados de exemplo, sem o Tauri. As regras visuais estão em [docs/UI.md](docs/UI.md).

## Edições: Maestro e ME.Maestro

O mesmo código gera duas edições, escolhidas na hora do build:

| | Maestro | ME.Maestro |
| --- | --- | --- |
| Para quem | qualquer pessoa | time da ME |
| ME.PRO | escondido (aparece se houver endereço salvo) | `https://me.pro.mercadoe.rocks`; chave solta (PF-123) abre o card |
| GitLab | `https://gitlab.com` | `https://gitlab.miisy.me` (token `read_api` no cofre do sistema) |
| Rascunho de receita do meweb | não | sim, no lápis do projeto |
| Ícone | M com ponto laranja | M com etiqueta laranja "ME" |
| Identificador | `com.claudeworkspace.app` | `com.maestro.me` (instala ao lado do Maestro, dados separados; até a v0.1.0 era `com.claudeworkspace.me`) |

Em ambas, branch de card/issue é `feature/<CHAVE>-<descrição>` e as worktrees vão para `C:\wt\<tarefa>\<repo>` no Windows. Os endereços são só o valor inicial: o que a pessoa salva nas Configurações vale mais.

```bash
npm run tauri:dev:me      # ME.Maestro em desenvolvimento
npm run tauri:build:me    # instalador do ME.Maestro
npm run dev:me            # só a interface, no navegador
```

O que muda por edição fica em `src/lib/edition.ts` (valores do app) e `src-tauri/tauri.me.conf.json` (nome, identificador e ícones em `src-tauri/icons-me`, gerados de `src-tauri/icons/source/maestro-me.svg` com `npx tauri icon ... -o src-tauri/icons-me`).

## Instaladores para o time

O workflow [Release](.github/workflows/release.yml) gera instaladores do Maestro para macOS (Apple Silicon e Intel), Windows e Linux, e do ME.Maestro para Windows e macOS (Apple Silicon), todos no mesmo rascunho de Release:

1. Atualize `version` em `src-tauri/tauri.conf.json` e `package.json`.
2. Crie e envie uma tag: `git tag v0.2.0 && git push origin v0.2.0` (ou rode o workflow manualmente na aba Actions).
3. Os arquivos aparecem num **rascunho de Release** no GitHub. Revise e publique.

> Os instaladores ainda não são assinados. No macOS, a primeira abertura pede clique direito › Abrir (ou liberar em Ajustes › Privacidade e Segurança); no Windows, o SmartScreen pede "Mais informações › Executar assim mesmo". Para distribuir na empresa sem esses avisos, é preciso configurar certificados de assinatura (Apple Developer ID / certificado de code signing do Windows).

### Atualização automática

O app procura versão nova ao abrir e a cada 6 horas, no `latest.json` (Maestro) ou `latest-me.json` (ME.Maestro) da última release publicada deste repositório. Quando acha, a faixa de status mostra "Atualizar para X"; o app só baixa depois que você confirma, confere a assinatura, instala e reinicia (as abas voltam e o Claude continua cada conversa). Em Configurações › Geral dá para ver a versão e procurar na hora.

Para ligar, uma vez só:

1. Gere a chave: `npm run tauri signer generate -- -w ~/.tauri/maestro.key` (guarde o arquivo e a senha: sem eles, quem já instalou não recebe mais atualizações).
2. No GitHub, em Settings › Secrets and variables › Actions, crie `TAURI_SIGNING_PRIVATE_KEY` (conteúdo de `maestro.key`) e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Cole o conteúdo de `maestro.key.pub` em `plugins.updater.pubkey` do `src-tauri/tauri.conf.json`.
4. O repositório precisa ser público, porque o app baixa sem login.

Daí em diante, cada release assina os pacotes e envia os dois `latest*.json`. No Linux, só o AppImage se atualiza sozinho.

### Log e suporte

O app grava um log em `maestro.log`, na pasta de log do sistema (`%LOCALAPPDATA%\<identificador>\logs` no Windows, `~/Library/Logs/<identificador>` no macOS): a abertura do app, os comandos que falharam (só o nome do comando e o erro, sem os argumentos), erros da interface e `panic` do backend. O mesmo erro só entra de novo depois de 10 minutos, o arquivo vira `maestro.1.log` ao passar de 2 MB, e tokens do GitLab, GitHub e ME.PRO e cabeçalhos de autorização são mascarados antes de gravar.

Em Configurações › Geral › Suporte, **Copiar diagnóstico** copia a versão do app, o sistema, o Claude Code (versão e caminho), Git, Git Bash, `core.longpaths`, `gh`, `glab` e as 200 últimas linhas do log, pronto para colar numa mensagem. **Abrir pasta de logs** mostra o arquivo no Explorer/Finder.

No código, importe `invoke` de `src/lib/diagnostics.ts` (não de `@tauri-apps/api/core`): é o que registra as falhas no log.

## Testes

```bash
npm test                         # frontend (Vitest)
cd src-tauri && cargo test       # backend (Rust)
```

## Como o status funciona

Ao abrir uma sessão, o app inicia `claude --settings <arquivo>` com:

- **Hooks** que só anexam o evento recebido (JSON) a um arquivo temporário da sessão. O app interpreta: `UserPromptSubmit` (trabalhando + resumo do pedido), `PreToolUse`/`PostToolUse` (ferramenta em uso), `PermissionRequest` e `Notification` de permissão/pergunta (precisa de você), `Stop` (terminou), `StopFailure` (erro da API, como limite de uso), `SubagentStart`/`SubagentStop` (subagentes) e `SessionEnd` (Claude encerrado; o terminal continua aberto).
- Uma **statusLine** que guarda o JSON que o Claude Code envia (modelo, esforço, % de contexto, limites de 5h e 7d). Se você já usa uma statusLine (no `~/.claude/settings.json` ou no projeto), ela continua aparecendo no terminal: o app repassa o mesmo JSON para ela. Os limites só aparecem para assinantes Pro/Max e depois da primeira resposta.

Se você rodar `claude` de novo no terminal da sessão, essa nova execução não atualiza o status. Interromper com Esc não dispara hook; o app percebe pela conversa (o "[Request interrupted by user]" que o Claude Code grava) e tira a sessão de "Trabalhando".
As configurações do seu projeto e do usuário continuam valendo; os hooks são somados a elas.

> Os hooks mandam cada evento por HTTP ao servidor local do app (127.0.0.1, com token), sem passar por shell. Assim o estado funciona igual no Windows, com ou sem Git Bash. Só o `SessionStart`, que não aceita HTTP, ainda roda como comando (Git Bash no Windows); se ele falhar, a sessão só perde o reinício do resumo no `/clear`.
>
> Quando uma sessão que não está na tela termina, erra ou pede aprovação, o app mostra uma notificação do sistema; clicar nela traz a janela e abre a sessão. Dá para desligar em Configurações › Geral.

## Próximos passos

- Mostrar limites de uso do plano, modelo e esforço de cada sessão
- Assinatura dos instaladores (certificado de code signing)
