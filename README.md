# Maestro

**Uma interface desktop para trabalhar com várias sessões do [Claude Code](https://docs.anthropic.com/en/docs/claude-code) ao mesmo tempo, em vários repositórios.**

Cada tarefa ganha a sua própria aba, com o Claude Code de verdade rodando num terminal, numa worktree separada se você quiser. O Maestro acompanha o estado de cada sessão, avisa quando alguma precisa de você e junta tudo num quadro que vai da primeira linha de código até o merge do PR.

![Maestro: sessões por projeto na barra lateral, conversa em formato de chat com um pedido de aprovação e o resumo da sessão à direita](docs/screenshots/01-chat.png)

Feito com [Tauri 2](https://tauri.app) (Rust + React/TypeScript), bem mais leve que apps em Electron. Roda no Windows, macOS e Linux.

## Por que

Quem usa agentes de código no dia a dia acaba com cinco, dez sessões abertas: uma corrigindo um bug, outra esperando review, outra pedindo para rodar um comando. Num terminal comum fica difícil saber qual aba é de qual projeto e qual está parada esperando você. O Maestro resolve isso:

- **Cada projeto tem cor e sigla**, que aparecem na barra lateral, nas abas e no cabeçalho. Dá para saber de relance de onde é cada sessão.
- **O estado vem dos hooks do Claude Code**, não de adivinhação pela saída: Trabalhando, Precisa de você, Terminou, Erro. Cada estado tem um ícone com forma própria, não só cor.
- **A fila do que precisa de você**: o filtro e o atalho "Próxima" (Ctrl+Shift+U) levam direto à sessão que espera há mais tempo. Com o app em segundo plano, chega uma notificação do sistema.

## Recursos

### Terminal de verdade ou chat, na mesma conversa

Cada sessão é um terminal real (PowerShell no Windows, o seu shell no macOS/Linux) já rodando o Claude Code. Login, comandos, MCPs e `CLAUDE.md` funcionam como sempre. Com um clique, a mesma conversa aparece em formato de chat, com markdown, ferramentas resumidas, a lista de tarefas do Claude e cartões para aprovar comandos ou responder perguntas. O Claude continua rodando por baixo, então nada se perde ao trocar.

![Terminal com o Claude Code trabalhando numa tarefa, com o resumo da sessão ao lado](docs/screenshots/02-terminal.png)

O painel **Resumo** mostra o contexto usado, o progresso das tarefas, as linhas alteradas, o tempo e o custo estimado, o PR da branch e a atividade recente. O cabeçalho mostra o modelo e o esforço da sessão, e dá para trocar ali mesmo. A faixa de baixo mostra os limites de uso do plano (5 horas e semana).

### Quadro do trabalho até o merge

No estilo do [agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator), o quadro junta o estado do Claude com o do PR (GitHub) ou MR (GitLab) de cada branch: **Trabalhando**, **Precisa de você**, **Em revisão**, **Pronto para merge** e **Mergeado**. Cada cartão mostra CI, aprovações e comentários. Quando o Claude pede para rodar um comando, dá para aprovar ou recusar no próprio cartão, sem abrir a sessão.

![Quadro com as sessões em raias: trabalhando, precisa de você, em revisão, pronto para merge e mergeado](docs/screenshots/03-quadro.png)

Quando o CI falha, chega um pedido de mudança ou aparece conflito, o Maestro manda ao Claude da sessão o log que falhou ou os comentários do review, para ele corrigir.

### Nova tarefa a partir de uma issue, numa worktree própria

Cole o link de uma issue (GitHub, GitLab ou Jira), o nome de uma branch ou só escreva o que quer. O Maestro cria a branch e a worktree, e o Claude já abre lendo a issue e trazendo um plano. Na mesma tela dá para escrever o primeiro pedido e escolher o modo de permissão, o modelo e o esforço só desta tarefa.

![Diálogo de nova tarefa preenchido a partir de uma issue do GitHub, com pedido, modo, modelo e esforço](docs/screenshots/04-nova-tarefa.png)

Antes de remover uma worktree, o app confere o que se perderia: alterações sem commit, commits que não foram para o servidor e arquivos ignorados que só existem ali (como `.env`). Cada projeto pode ter uma receita de preparo (o que copiar, o que ligar por junction, comandos de setup), e o `orca.yaml` do Orca também é aceito.

### Código e diferenças ao lado da conversa

Uma coluna de arquivos acompanha cada sessão: árvore do projeto, alterações desde o último commit e busca por nome. O editor (CodeMirror) abre ao lado do terminal, mostra as diferenças, recarrega quando o Claude muda o arquivo e salva mantendo a codificação e a quebra de linha.

![Editor mostrando a diferença feita pelo Claude num arquivo, com a lista de alterações ao lado](docs/screenshots/05-codigo.png)

### Primeiro uso guiado

Na primeira vez, o app confere o computador (Claude Code, login, Git, Git Bash, caminhos longos) e ajuda a adicionar os repositórios, conectar as integrações e escolher as preferências.

![Configuração inicial conferindo Claude Code, login, Git e Git Bash](docs/screenshots/06-primeiro-uso.png)

### E mais

- **Retomar ao reabrir**: as abas voltam como estavam e o Claude continua cada conversa (`claude --resume`) no mesmo modelo, esforço e modo.
- **Integrações**: GitHub, GitLab, Jira, TeamCity e Jenkins. Os tokens ficam no cofre do sistema (Gerenciador de Credenciais do Windows, Keychain do macOS), nunca em arquivo.
- **MCP do próprio app**: o Claude de uma sessão pode abrir outra tarefa numa aba nova, listar sessões e renomear a própria aba.
- **Atualização automática** assinada, pelas releases deste repositório.
- **Atalhos**: Ctrl+Shift (⌘ no macOS) + T nova tarefa, B quadro, M terminal/chat, O código, P buscar arquivo, U próxima que precisa de você, 1…9 abas.

A lista completa, com os detalhes de cada recurso e de como o status funciona, está em [docs/RECURSOS.md](docs/RECURSOS.md).

## Instalação

Baixe o instalador da [última release](https://github.com/jpst-dev/maestro/releases/latest): `.msi`/`.exe` para Windows, `.dmg` para macOS (Apple Silicon e Intel) e `.AppImage`, `.deb` ou `.rpm` para Linux. Os arquivos `ME.Maestro_*` são da edição interna de uma empresa; use os `Maestro_*`.

Você precisa do Claude Code instalado e logado (`claude` no PATH). O app confere isso na primeira abertura.

> Os instaladores ainda não são assinados. No Windows, o SmartScreen pede "Mais informações › Executar assim mesmo". No macOS, a primeira abertura pede clique direito › Abrir.

## Desenvolvimento

Requisitos: Node.js 20+, Rust (stable) e as [dependências do Tauri](https://tauri.app/start/prerequisites/) para o seu sistema.

```bash
npm install
npm run tauri dev      # app em desenvolvimento
npm run tauri build    # gera o instalador
npm test               # testes do frontend (Vitest)
cd src-tauri && cargo test   # testes do backend (Rust)
```

**Prévia no navegador**: `npm run dev` e abra `http://localhost:1420/dev/preview.html`. A interface roda sem o Tauri, com um backend simulado (`dev/mock.ts`) e dados de exemplo. As regras visuais estão em [docs/UI.md](docs/UI.md).

**Prints do README**: com o `npm run dev` rodando, `node scripts/screenshots.mjs` abre a prévia no modo `?vitrine` (projetos e tarefas fictícios) e grava as imagens em `docs/screenshots/`, em resolução 2x. Precisa do [Playwright](https://playwright.dev) instalado.

Edições do app, instaladores, atualização automática e log: [docs/DESENVOLVIMENTO.md](docs/DESENVOLVIMENTO.md).

## Créditos

O visual foi adaptado das regras de design do [agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) (Apache 2.0). Detalhes em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
