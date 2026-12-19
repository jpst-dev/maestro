<p align="center">
  <img src="src-tauri/icons/source/maestro.svg" width="76" height="76" alt="">
</p>
<h1 align="center">Maestro</h1>

<p align="center">
  Acompanhe várias sessões do <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a> no desktop.<br>
  Veja qual tarefa espera uma decisão, revise o código e acompanhe o PR ou MR até o merge.
</p>

<p align="center">
  <a href="https://jpst-dev.github.io/maestro/">Site e demonstração</a> ·
  <a href="https://github.com/jpst-dev/maestro/releases/latest">Baixar</a> ·
  <a href="docs/AVALIACAO.md"><strong>Testar o ME.Maestro</strong></a> ·
  <a href="docs/DESENVOLVIMENTO.md">Desenvolvimento</a>
</p>

<p align="center">
  <a href="https://github.com/jpst-dev/maestro/actions/workflows/ci.yml"><img src="https://github.com/jpst-dev/maestro/actions/workflows/ci.yml/badge.svg?branch=main" alt="Testes da branch main"></a>
  <a href="https://github.com/jpst-dev/maestro/releases/latest"><img src="https://img.shields.io/github/v/release/jpst-dev/maestro?label=vers%C3%A3o&amp;color=5872c5" alt="Última versão publicada"></a>
</p>

[![Quadro com oito sessões. Uma aguarda autorização para um commit, outra terminou e uma terceira tem falha no CI.](site/src/assets/prints/03-quadro.png)](site/src/assets/prints/03-quadro.png)

## Primeiro teste

Para conhecer a interface, abra a [demonstração no navegador](https://jpst-dev.github.io/maestro/#demonstracao). O exemplo usa dados fictícios e funciona sem login.

Para executar sessões reais, instale o **Git** e o **Claude Code** e faça login no Claude Code. No Windows, confira também o Git Bash. O Maestro verifica o ambiente na primeira abertura.

| Edição | Quando usar | Instalação |
| --- | --- | --- |
| **Maestro** | Projetos com GitHub, GitLab ou Jira, ou só um repositório local | [Windows, macOS e Linux](https://jpst-dev.github.io/maestro/#instalar) |
| **ME.Maestro** | Time da ME, com os endereços de ME.PRO e GitLab da empresa pré-configurados | [Roteiro de avaliação e instaladores](docs/AVALIACAO.md) |

As edições têm dados separados. Instalar a edição da ME não concede acesso aos serviços da empresa. Em uma máquina corporativa, siga o canal de instalação da TI.

## Da tarefa à revisão

1. **Abra uma tarefa.** Selecione o projeto, cole uma issue ou descreva o trabalho. Confira o primeiro pedido, as permissões e a branch. Uma worktree separa os arquivos da tarefa da pasta principal.
2. **Acompanhe as decisões.** Em **Precisa de você**, encontre aprovações e falhas entre os projetos. Alterne entre Chat e Terminal na mesma sessão. Ao reabrir o app, as abas ficam pausadas por padrão até você retomá-las.
3. **Revise a entrega.** Compare o diff, confira quais arquivos vão entrar no commit e acompanhe o PR ou MR pelo Quadro. As automações de revisão e CI dependem das configurações e permissões da sessão.

[Veja o Chat](site/src/assets/prints/01-chat.png) · [Terminal](site/src/assets/prints/02-terminal.png) · [Nova tarefa](site/src/assets/prints/04-nova-tarefa.png) · [Diff](site/src/assets/prints/05-codigo.png) · [Primeiro uso](site/src/assets/prints/06-primeiro-uso.png)

## Executar a vitrine local

Na raiz do repositório, use Node.js 22 e npm para iniciar a prévia.

```powershell
npm ci
npm run dev
```

Abra [a vitrine com oito sessões](http://localhost:1420/dev/preview.html?vitrine&central). O backend simulado em [dev/mock.ts](dev/mock.ts) permite testar a interface sem Tauri, conta do Claude ou conexões corporativas.

O aplicativo usa Tauri 2, Rust, React e TypeScript. Para rodá-lo, instale Rust estável e os [pré-requisitos do Tauri](https://tauri.app/start/prerequisites/) e execute `npm run tauri dev`. Para validar, rode `npm test`, `npm run build` e `cargo test --manifest-path src-tauri/Cargo.toml`.

## Licença

Código aberto sob a [licença MIT](LICENSE).

## Documentação

- [Recursos, atalhos e permissões](docs/RECURSOS.md)
- [Desenvolvimento, edições e atualização](docs/DESENVOLVIMENTO.md)
- [Guia de interface](docs/UI.md) e [manutenção do site](site/README.md)

Para relatar um problema, abra **Configurações › Suporte** e revise a prévia antes de compartilhar. Remova código privado, credenciais e dados internos. Use o canal da equipe para ocorrências corporativas.

O Maestro é um projeto independente. Claude Code é uma marca da Anthropic. O visual tem referências do [agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator). Consulte os [créditos de terceiros](THIRD_PARTY_NOTICES.md).
