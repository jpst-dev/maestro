# Desenvolvimento, edições e releases

## Por onde começar

Para avaliar o aplicativo, siga o [primeiro teste do ME.Maestro](AVALIACAO.md). Para estudar o código, use a [vitrine com dados fictícios](../README.md#executar-a-vitrine-local) e acompanhe o caminho de uma tarefa.

| Etapa | Interface e regras | Integração nativa |
| --- | --- | --- |
| Abrir uma sessão | [Nova tarefa](../src/components/NewTaskDialog.tsx) e [aplicativo](../src/App.tsx) | [Git e worktrees](../src-tauri/src/git.rs) e [terminal](../src-tauri/src/pty.rs) |
| Interpretar uma solicitação | [Chat](../src/components/ChatView.tsx) e [permissões](../src/lib/permissions.ts) | [Hooks de atividade](../src-tauri/src/activity.rs) e [pedidos de permissão](../src-tauri/src/permission.rs) |
| Acompanhar uma entrega | [Tarefas](../src/components/Tasks.tsx) e [conferência de arquivos](../src/components/code/ShipDialog.tsx) | [Revisão](../src-tauri/src/review.rs) e [commit, push e PR/MR](../src-tauri/src/ship.rs) |

Na vitrine, [dev/mock.ts](../dev/mock.ts) simula as chamadas ao backend. Para verificar o terminal, os hooks e a integração com Git, rode o aplicativo com Tauri em um repositório de teste. O [CI](../.github/workflows/ci.yml) descreve as verificações de frontend e backend.

## Edições: Maestro e ME.Maestro

O mesmo código gera duas edições, escolhidas na hora do build:

| | Maestro | ME.Maestro |
| --- | --- | --- |
| Para quem | qualquer pessoa | time da ME |
| ME.PRO | escondido (aparece se houver endereço salvo) | endereço do ME.PRO da empresa; chave solta (PF-123) abre o card |
| GitLab | `https://gitlab.com` | GitLab da empresa (token `read_api` no cofre do sistema) |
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

A release deste repositório publica só o Maestro. O ME.Maestro é distribuído fora daqui, e as versões antigas dele continuam nas releases em que saíram. Para preparar uma nova versão, siga os passos abaixo.

1. Sincronize a versão em `src-tauri/tauri.conf.json`, `package.json` e `src-tauri/Cargo.toml`, incluindo os arquivos de lock correspondentes.
2. Execute o [workflow Release](../.github/workflows/release.yml) no commit aprovado ou envie a tag correspondente. O workflow usa a versão de `tauri.conf.json` e reúne os instaladores de todos os sistemas em um rascunho.
3. Revise os instaladores, as assinaturas e o `latest.json` antes de publicar. Para validar em ambiente corporativo, use o canal aceito pela TI. Se o sistema bloquear a instalação, registre o aviso e confirme a política aplicável com a TI.

### Branches, beta e correção urgente

- **`develop`** recebe os PRs do dia a dia. É dela que saem as betas.
- **`main`** é o que está em produção. Só recebe o PR `develop → main` de uma versão nova ou uma correção urgente.
- **Beta:** rode o workflow Release na `develop` com **canal = beta**. A versão vira `<versão do tauri.conf.json>-beta.N` sozinha (se essa versão já saiu como estável, sobe o patch), sem PR de versão. Quando os builds terminam, a release é publicada como *pre-release* e a release fixa `canal-beta` passa a apontar para ela. A beta só gera o instalador que o atualizador usa em cada sistema (NSIS no Windows, .app/.dmg no macOS, AppImage no Linux), porque o MSI não aceita versão com `-beta`.
- **Versão estável:** PR `develop → main` com a versão nova nos três arquivos, depois o workflow Release na `main` com canal = estavel, como antes. Ao publicar o rascunho, o job `canal-beta` leva a versão para quem está no Beta também.
- **Correção urgente:** branch a partir da `main`, PR para a `main`, versão de patch e release estável. Depois, um PR `main → develop` para a correção não se perder.

Para testar, a pessoa escolhe **Configurações › Suporte › Canal de atualização › Beta**. O app passa a ler `latest-beta.json` da release `canal-beta`, que aponta sempre para a versão mais nova, beta ou estável. Quem instala uma beta direto pelo instalador já fica no Beta. Voltar para o Estável não volta a versão: o app só atualiza de novo quando sair uma estável mais nova que a beta instalada.

### Atualização automática

O app procura versão nova ao abrir e a cada 6 horas, no `latest.json` da última release publicada deste repositório. Quando acha, o pé da lateral mostra "Atualizar para X". O app só baixa depois que você confirma, confere a assinatura, instala e reinicia. Por padrão, as abas voltam pausadas e a sessão é retomada ao abrir a aba. Em **Configurações › Suporte**, confira a versão e clique em **Procurar atualização**.

Para ligar, uma vez só:

1. Gere a chave: `npm run tauri signer generate -- -w ~/.tauri/maestro.key` (guarde o arquivo e a senha: sem eles, quem já instalou não recebe mais atualizações).
2. No GitHub, em Settings › Secrets and variables › Actions, crie `TAURI_SIGNING_PRIVATE_KEY` (conteúdo de `maestro.key`) e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Cole o conteúdo de `maestro.key.pub` em `plugins.updater.pubkey` do `src-tauri/tauri.conf.json`.
4. O repositório precisa ser público, porque o app baixa sem login.

Daí em diante, cada release assina os pacotes e envia o `latest.json`. Um ME.Maestro instalado a partir das releases antigas não recebe mais versões por aqui. Depois da próxima estável, a procura automática dele falha sem aviso, e a manual mostra o erro. No Linux, só o AppImage se atualiza sozinho.

### Log e suporte

O app grava um log em `maestro.log`, na pasta de log do sistema (`%LOCALAPPDATA%\<identificador>\logs` no Windows, `~/Library/Logs/<identificador>` no macOS): a abertura do app, os comandos que falharam (só o nome do comando e o erro, sem os argumentos), erros da interface e `panic` do backend. O mesmo erro só entra de novo depois de 10 minutos, o arquivo vira `maestro.1.log` ao passar de 2 MB, e tokens do GitLab, GitHub e ME.PRO e cabeçalhos de autorização são mascarados antes de gravar.

Em **Configurações › Suporte**, a prévia usa uma lista explícita de dados permitidos em `src/lib/diagnostics.ts`. O app consulta `env_check` ao preparar um diagnóstico e usa os estados de configuração que já estão na tela. Uma integração configurada pode estar indisponível ou com credenciais vencidas. A central não testa as conexões.

A prévia omite o arquivo de log, caminhos, endereços de servidores, nomes de conta e detalhes do login. O texto livre passa por uma verificação de padrões comuns antes da prévia e após cada edição. A verificação pode deixar passar informações confidenciais. Revise o conteúdo antes de compartilhar. **Abrir logs** localiza o arquivo no Explorer ou Finder sem anexá-lo ao relatório.

No código, importe `invoke` de `src/lib/diagnostics.ts` (não de `@tauri-apps/api/core`): é o que registra as falhas no log.

## Proteção do trabalho

Regras que impedem perder ou enviar algo errado. Ficam em um lugar só, com testes, e todo caminho novo (atalho, menu, Tarefas, MCP) deve passar por elas:

- **Editor** (`src/lib/editorSync.ts`): gravar marca como salvo só o texto enviado e grava em fila por arquivo; a releitura do disco não troca texto editado durante a espera; fechar sessão, arquivar e sair do app perguntam antes de descartar arquivo não salvo (`confirmUnsaved` no `App.tsx`).
- **Dados do app** (`src-tauri/src/workspace.rs`, `src/lib/persistence.ts`): ao abrir, arquivo íntegro vira `.bak` e arquivo ilegível volta da última cópia boa; leitura que falha não vira lista vazia gravada por cima; as abas são gravadas no máximo a cada 2 s e uma falha aparece.
- **Git** (`src-tauri/src/ship.rs`, `src/lib/safety.ts`): o push confere a branch real e envia o commit conferido; o commit usa a árvore vista na conferência (`ship_snapshot`) num índice à parte; remover a worktree confere de novo antes de encerrar o Claude e logo antes de remover.
- **Terminal** (`src/lib/feedbackDelivery.ts`, `composerDraft` em `src/lib/chat.ts`): avisos e mensagens de outra aba não são colados sobre texto digitado e não enviado; o aviso continua pendente. Com o Claude encerrado, o app não escreve no terminal, porque ali há um shell. Todo envio passa por `deliverFeedback` ou `typeLine`.

Para reproduzir corridas na prévia (`dev/preview.html?vitrine`), segure ou falhe comandos trocando `window.__TAURI_INTERNALS__.invoke` no console.
