# Desenvolvimento, edições e releases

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

Em **Configurações › Suporte**, a prévia usa uma lista explícita de dados permitidos em `src/lib/diagnostics.ts`. O app consulta `env_check` ao preparar um diagnóstico e usa os estados de configuração que já estão na tela. Uma integração configurada pode estar indisponível ou com credenciais vencidas. A central não testa as conexões.

A prévia omite o arquivo de log, caminhos, endereços de servidores, nomes de conta e detalhes do login. O texto livre passa por uma verificação de padrões comuns antes da prévia e após cada edição. A verificação pode deixar passar informações confidenciais. Revise o conteúdo antes de compartilhar. **Abrir logs** localiza o arquivo no Explorer ou Finder sem anexá-lo ao relatório.

No código, importe `invoke` de `src/lib/diagnostics.ts` (não de `@tauri-apps/api/core`): é o que registra as falhas no log.
