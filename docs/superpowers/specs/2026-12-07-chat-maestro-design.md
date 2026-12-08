# Chat maestro: um orquestrador por PDD

Data: 2026-12-07. Status: aprovado em 2026-12-07.

## Intenção

Hoje, depois da planning de um PDD, o João cola a PI numa sessão, roda o
`/quebrar-pi`, aprova a divisão e abre as abas de cada repositório. Essas abas
ficam agrupadas pela história (o `parent` é a história), e por isso um PDD com
duas histórias aparece como dois grupos soltos. Bug não tem nenhum fluxo
próprio.

O objetivo é colar a PI em **Nova tarefa** e deixar o Maestro fazer o resto:
- descobrir se o card é um PDD, um Bug ou outra coisa;
- no caso de PDD, abrir uma **aba maestro**, que lê o PDD, descobre os
  repositórios, propõe histórias e tarefas, cria os cards no ME.PRO e abre as
  abas, tudo depois de **uma única aprovação**;
- no caso de Bug, criar a tarefa e já abrir a sessão, sem maestro;
- mostrar cada PDD (e cada Bug) como um grupo próprio e claro na barra lateral
  e no quadro.

## Objetivos

1. Identificar o tipo do card pela API do ME.PRO, por regra e sem LLM.
2. A Nova tarefa segue um caminho para cada tipo (tabela abaixo).
3. Uma aba maestro por PDD, que cuida do PDD inteiro (todas as histórias).
4. Uma só aprovação, no chat do maestro, para criar os cards e abrir as abas.
5. Funcionar também para um PDD que já foi dividido, como a PI-5877 hoje:
   o maestro compara o ME.PRO com as abas e só propõe o que falta.
6. Barra lateral organizada por trabalho: PDDs e Bugs; o resto fica no projeto.
7. Quadro com filtro por PDD ou Bug, mostrando o progresso.
8. Fase 2: um painel do PDD no topo da aba maestro e avisos automáticos das
   abas filhas para o maestro.

## Não-objetivos

- Cards do CP (implantação de cliente). Um card do CP segue o fluxo de hoje,
  como card comum.
- Um maestro por história. É um por PDD; separar fica para depois, se um PDD
  crescer demais.
- O maestro editar código. Ele lê os repositórios e escreve só na pasta do PDD.
- Mover sozinho o status da história ou do PDD no ME.PRO. O fluxo automático
  atual, que só mexe na tarefa da aba, não muda.

## Anti-objetivos (falhou mesmo que funcione)

- Card duplicado no ME.PRO por rodar o maestro duas vezes no mesmo PDD.
- Card criado ou aba aberta sem o "ok" do João no plano.
- A barra lateral esconder uma sessão que precisa de você porque ela está
  "dentro" de outro grupo. O filtro "Precisa de você" e a busca continuam
  achando qualquer sessão.
- O projeto da sessão sumir de vista: a sigla colorida continua em toda linha
  (princípio 1 do `docs/UI.md`).

## Restrições

- Tauri 2: backend Rust em `src-tauri/src`, frontend React 19 + TS em `src/`.
  O guia de UI (`docs/UI.md`) vale para toda tela nova.
- API REST do ME.PRO (`src-tauri/src/mepro.rs`): 60 leituras e 20 escritas por
  minuto, 100 itens por página, e `idempotency_key` em UUID nas transições.
  Endpoints usados: `GET /issues/{key}`, `GET /issues/{key}/children`,
  `GET /issues/{key}/docs` e `POST /issues`. O `GET /issues/{key}` já traz
  `macro`, `tipo`, `profundidade`, `status_categoria`, `pai_key` e `raiz_key`
  (conferido no OpenAPI). Hoje o app pede só alguns campos (`FIELDS` em
  `mepro.rs`), e a lista precisa crescer.
- O Claude Code de cada aba também tem o MCP do ME.PRO (`getIssue`,
  `getIssueChildren`, `getCreateFields`, `createIssues`…) e o MCP do app
  (`list_projects`, `list_sessions`, `read_session`, `send_to_session`,
  `create_task`, `add_project`…).
- Tokens nunca passam pelo chat: entram pelas Configurações e ficam no cofre.
- Sem o ME.PRO conectado, a Nova tarefa funciona como hoje.

## Abordagens

1. **O app cuida do previsível e o Claude cuida do julgamento. (Escolhida.)**
   O app identifica o tipo do card, direciona a Nova tarefa, cria a tarefa do
   Bug, agrupa a barra lateral, monta o painel e avisa o maestro. O maestro é
   uma sessão do Claude Code como as outras, com chat e terminal, e fica com o
   que pede julgamento: dividir o trabalho, descobrir os repositórios e manter o
   contrato entre eles.
2. **Quase tudo no Claude.** O app só abre uma aba com um `/quebrar-pi`
   melhorado, e o Claude marca as sessões. É o mais barato, mas a barra lateral
   depende de o Claude marcar certo, a identificação do tipo não é
   determinística e não existe painel.
3. **Assistente próprio no app para criar, e o chat só para coordenar.** É o mais
   previsível, mas é o que exige mais código, e refaz numa tela própria o que o
   Claude já faz bem conversando (ligar módulo a repositório, contrato).

Escolhida a 1 porque cada lado faz aquilo em que é confiável: o app faz o que
tem regra e precisa ser certo (tipo, agrupamento, criação do Bug); o Claude faz
o que precisa de leitura e conversa.

## Desenho

### 1. Identificar o tipo do card

O ME.PRO devolve em todo card `macro`, `tipo`, `profundidade`, `pai_key` e
`raiz_key`. A decisão parte da **profundidade**, não do tipo, porque os nomes
mudam entre projetos: a parte de um repositório é `Tarefa` no PI e `Subtarefa`
no PD.

Uma função pura no frontend (`classifyCard`, em `src/lib/`) recebe o card lido e
devolve o tipo e a chave do trabalho ("a raiz" que agrupa):

| Card | Exemplo | Tipo | Chave do trabalho |
|---|---|---|---|
| PI · Iniciativa | PI-5877 | PDD | ele mesmo |
| PI · Ideia com uma Iniciativa filha | PI-2388 → PI-5621 | PDD | a Iniciativa filha |
| PI · Ideia sem Iniciativa | | sem planning | nenhuma: a Nova tarefa avisa e segue como card comum |
| PI · Ideia com várias Iniciativas | | PDD | a Nova tarefa pergunta qual |
| PD · subprojeto | PD-104382 | PDD | ele mesmo |
| PI/PD · profundidade tarefa (história) | PI-6023 | história de PDD | o pai (Iniciativa/subprojeto) |
| PI/PD · profundidade subtarefa | PI-6034, PD-89824 | tarefa de repositório | o avô (pai da história) |
| PF · Bug ou Incidente (raiz) | PF-94400 | Bug | ele mesmo |
| PF · Tarefa filha de Bug/Incidente | PF-94532 | tarefa de Bug | o pai |
| TASK-n (tarefa avulsa) | TASK-104070 | Avulsa | nenhuma |
| CP, qualquer outro, ou ME.PRO desconectado | | card comum | nenhuma (fluxo de hoje) |

Andar até o pai ou o avô custa uma leitura a mais (`GET /issues/{pai}`). A
história de um PD pode ter um projeto como pai, e não um subprojeto. Nesse caso
vale o primeiro ancestral com profundidade `subprojeto`, ou o `raiz_key` se não
houver nenhum. Esse recurso ao `raiz_key` vale **só no PD**: no PI, o
`raiz_key` da Iniciativa é a Ideia (o da PI-5877 é a PI-5302).

A Ideia do PI vem **sem** `profundidade` e sem `raiz_key` (conferido na
PI-2388). Por isso a regra olha `macro` + `tipo` quando a profundidade falta.

### 2. Nova tarefa

Ao reconhecer uma chave do ME.PRO, o diálogo lê o card (já faz isso hoje para
o Jira) e mostra o tipo identificado, como "PDD PI-5877 · 2 histórias, 5
tarefas". A partir daí, o diálogo muda conforme o tipo:

- **PDD ou história:** o botão vira "Abrir maestro". Não pede projeto nem
  lugar de trabalho: abre (ou foca) a aba maestro daquele PDD. Colar uma
  história leva ao mesmo maestro, com a chave colada como foco do primeiro
  pedido.
- **Tarefa de repositório de um PDD:** abre a aba como hoje (projeto,
  worktree, `feature/<chave>`), já dentro do grupo do PDD e com `parent` igual
  à história, tenha o PDD maestro aberto ou não. Isso cobre abrir uma tarefa
  que já existe no ME.PRO sem passar pelo maestro. Se não houver maestro, o
  grupo do PDD mostra "Abrir maestro" no lugar da linha dele.
- **Bug:** ver a seção 6.
- **Tarefa de Bug, avulsa ou card comum:** o fluxo de hoje. A tarefa de Bug
  entra no grupo do Bug.

### 3. A aba maestro

- É uma sessão do Claude Code (PTY e chat, como qualquer aba) com dois campos
  novos: `kind: "maestro"` e `work: { key, kind: "pdd" }`.
- **Pasta:** `<dados do app>/pdd/<CHAVE>/`, criada pelo app ao abrir. Nela
  ficam:
  - `PDD.md`: escrito pelo app ao abrir e reescrito ao reabrir. Tem a descrição
    e os docs da Iniciativa, a árvore de filhos (histórias e tarefas, com
    status) e as abas já abertas no Maestro para essas chaves.
  - `contrato.md`: escrito pelo maestro. Traz as flags, as APIs e os campos
    combinados entre os repositórios. Toda aba filha recebe o caminho dele nas
    instruções do `create_task`.
- **Projeto:** como uma sessão precisa de `projectId`, as abas maestro ficam num
  projeto interno "Maestro", com caminho `<dados do app>/pdd`, criado pelo app,
  com sigla própria e sem receita de worktree. Esse projeto não aparece na seção
  de projetos da barra lateral. *(Decisão minha; o construtor pode trocar por
  `projectId` opcional se ficar mais simples.)*
- **Primeiro pedido:** um texto no backend, como o `quebrar_pi` em
  `src-tauri/src/mcp.rs`, que evolui o `/quebrar-pi`:
  1. ler o `PDD.md` (e o ME.PRO pelo MCP, se precisar de mais);
  2. descobrir os repositórios (`list_projects`, leitura do código, títulos e
     descrições das histórias, que costumam listar os repositórios);
  3. comparar com o que já existe e propor **só o que falta**, numa tabela com
     histórias, tarefas por repositório no formato `[repo] [camada] descrição`
     e quais abas abrir agora, na ordem sugerida (por exemplo backend → gRPC →
     BFF → front);
  4. esperar o "ok" (a aprovação única);
  5. depois do ok: criar os cards (`createIssues`, com o pai certo e o João
     como responsável), escrever o `contrato.md` e abrir as abas marcadas
     (`create_task` com `from` = chave da tarefa, `parent` = história,
     `work` = PDD, `instructions` = escopo do repositório e o caminho do
     contrato).
- **Pergunta sempre, mesmo depois do ok:** clonar um repositório novo
  (`add_project`); editar ou cancelar um card que já existe; mudar o escopo de
  uma aba filha que está trabalhando; mudar status fora do fluxo automático
  atual.
- **Não pergunta:** ler, comparar, escrever na pasta do PDD, mandar avisos
  informativos às abas filhas (por exemplo, "o backend mergeou, o campo X já
  está no getItens").
- **Não edita código:** é uma regra do primeiro pedido. As permissões do Claude
  Code continuam pedindo aprovação para editar fora da pasta.
- **Uma por PDD:** se já existe uma aba maestro com aquela `work.key`, a Nova
  tarefa foca essa aba e não abre outra.
- **Quem garante o quê** *(decisão minha)*:
  - A aprovação única fica no primeiro pedido. O app **não** força uma
    permissão por `createIssues` ou `create_task` na sessão maestro, porque
    isso transformaria a aprovação única em uma por card.
  - O app garante o que está sob controle dele: o `create_task` recusa uma
    chave que já tem aba aberta e devolve o id dessa aba, e a Nova tarefa foca
    o maestro existente.
  - Contra card duplicado no ME.PRO, o primeiro pedido manda reler os filhos
    (`getIssueChildren`) logo antes do `createIssues`.

### 4. Dados da sessão

Em `Session` (`src/types.ts`):
- `kind?: "maestro"`: marca a aba maestro.
- `work?: { key: string; kind: "pdd" | "bug" }`: o grupo de trabalho da sessão.
- `parent` continua sendo a mãe direta: a história, numa tarefa de PDD, ou o
  Bug, numa tarefa de Bug.

O MCP `create_task` ganha o argumento opcional `work`, que por padrão é o
`work` de quem chama. Assim, as abas que o maestro abre herdam o PDD sem ele
precisar informar.

**Sessões antigas** (com `parent` e sem `work`): ao carregar, com o ME.PRO
conectado, o app resolve o `work` uma vez pela regra da seção 1 e salva. Sem o
ME.PRO, elas ficam no projeto delas, embaixo da aba mãe (seção 5).

### 5. Barra lateral por trabalho

```
PDDs
▾ PI-5877  Obrigatoriedade FRS        3/5
   ◆ Maestro
   ▾ PI-6023  Configurar por nível
      MW meweb backend
      FA prefs BFF
      FA prefs front              !
      GR flag gRPC
   ▸ PI-6024  Replicar…           a abrir
Bugs
▾ PF-94400 flag Emissor
      MW destinatário
Projetos                                  +
▾ MW meweb
      MW ajuste local
  GR grpc
```

- As seções são **PDDs** e **Bugs**, que só aparecem se tiverem algo, e
  **Projetos**, sempre embaixo. As sessões sem `work` moram no projeto delas,
  com as subtarefas embaixo da aba mãe (a do card `parent`), mesmo de outro
  projeto. Não existe seção "Avulsas": a regra para a pessoa é "se é de um PDD
  ou Bug, está lá; senão, está no projeto". Sem o ME.PRO (edição pessoal), a
  barra fica só com Projetos, como antes. Cada projeto e a seção Projetos
  recolhem, e recolhidos mostram o estado agregado.
- **PDD:** a linha tem chave, título curto e progresso. Logo abaixo vem a aba
  maestro, depois as histórias como subgrupos, e as abas de repositório dentro
  de cada história. Histórias do ME.PRO que ainda não têm aba aparecem
  recolhidas, com "a abrir", para mostrar o que falta.
- **Progresso** = tarefas de repositório com o dev concluído / total. O ME.PRO
  não informa a ordem dos status (qualquer status do projeto é destino válido).
  Por isso, "dev concluído" é status na categoria `done` ou um destes, numa
  constante só: Waiting for Build, Preparação para QA, Ready For Testing QA,
  Tests QA, Ready for Testing, QA, EM TESTES, Testes Integrados/Hml (STG),
  Preparação para STG, LIBERADO EM STG, Deployment e Preparation For
  Production. *(Decisão minha.)*
- **Bug:** a linha do Bug, com as abas dele embaixo.
- Toda linha de sessão mantém a sigla colorida do projeto. Estado, renomear,
  atalhos, busca e o filtro "Precisa de você" funcionam como hoje. Com filtro
  ou busca ativos, os grupos sem resultado somem, e os que têm resultado
  mostram só as sessões que bateram.
- Grupos recolhidos ficam salvos, como o resto do layout.
- Substitui o agrupamento das **sessões** por projeto que existe hoje. As
  **ações de projeto** (Adicionar projeto, Nova tarefa em <projeto>, editar,
  mostrar na pasta, remover, aviso de lista vazia) vão para uma seção
  **Projetos** no fim da barra, recolhível, com uma linha por projeto (sigla e
  nome) e as mesmas ações no hover e no menu "…" de hoje, sem sessões dentro.
  A barra recolhida (trilho) passa a agrupar pelo mesmo critério das seções.
  O filtro por projeto continua no quadro. *(Decisão minha.)*
- **Aba mãe antiga** (sessão com `card` = PDD ou história e sem `parent`, onde
  se rodou o `/quebrar-pi`): entra no grupo do PDD como uma aba comum, logo
  abaixo da linha do maestro. Ela **não** vira o maestro, porque roda numa
  pasta de repositório e não tem o primeiro pedido do maestro. Colar a PI abre
  o maestro novo, que lê o `PDD.md`. *(Decisão minha.)*

### 6. Fluxo de Bug

Quando a chave colada é de um Bug ou Incidente do PF:
- o diálogo mostra a linha "vou criar a tarefa `[<projeto>] <título do Bug>`
  sob PF-94400 e abrir no <projeto>", com o projeto e o lugar de trabalho
  escolhidos como hoje. **O clique é a confirmação.**
- O app cria a tarefa pela REST (`POST /issues`, `card_type` pf, tipo Tarefa,
  subtipo Desenvolvimento, pai = o Bug, responsável = quem está conectado) e só
  então abre a aba, com `card` = a tarefa nova, `parent` = o Bug,
  `work = { key: Bug, kind: "bug" }` e branch `feature/<chave da tarefa>`.
- **Antes de criar:** se o Bug já tem uma tarefa filha com `[<projeto>]` no
  começo do título, o app reusa essa tarefa. Isso evita duplicar. `<projeto>` é
  o **nome do projeto no app**, que normalmente é o nome da pasta do
  repositório. A comparação ignora maiúsculas, minúsculas e acentos. *(Decisão
  minha.)*
- **Um projeto por vez.** Para um segundo repositório, abre-se outra Nova
  tarefa com o mesmo Bug, e a aba entra no mesmo grupo. *(Decisão minha: é
  mais simples que escolher vários projetos de uma vez.)*
- Se a criação falhar (sem permissão, ME.PRO fora do ar), o diálogo mostra o
  erro e não abre nada.

### 6b. Worktree e pasta principal

Vale para qualquer aba aberta com card, seja pela Nova tarefa ou pelo
`create_task`. A lógica atual está em `worktree_create`
(`src-tauri/src/git.rs`).

- **Reusar o que já existe**, nesta ordem:
  1. se já existe uma worktree na branch `feature/<chave>`, abre a aba nela
     (alvo "existing");
  2. se a branch existe localmente ou só no remoto, abre uma worktree nela
     (`existing: true`, que cria a local a partir da remota);
  3. só cria a branch se ela não existir em lugar nenhum.

  Hoje uma branch local existente vira `feature/<chave>-2`, e uma que existe só
  no remoto vira uma local nova, separada da remota. Isso precisa mudar.
- **Base da branch nova:** `git fetch` e criar a branch a partir da branch
  padrão do remoto (`origin/HEAD`), e não do HEAD da pasta principal. Se o
  fetch falhar (sem rede), usa a branch padrão local e avisa nas notas do
  preparo.
- **Base empilhada:** o `create_task` ganha o argumento opcional `base` (uma
  branch). A tabela do plano do maestro tem a coluna "base", com a branch padrão
  como valor normal. O maestro pode sugerir montar em cima da branch de uma
  tarefa irmã ainda não mergeada, e isso vale com o ok no próprio plano.
- **Onde:** a tabela do plano tem a coluna "onde", com worktree por padrão. A
  troca para pasta principal acontece na mesma aprovação. O `create_task`
  recusa a pasta principal se outra aba aberta já usa a pasta principal daquele
  projeto, e diz qual aba é.
- **Bug:** o diálogo mantém o "Onde trabalhar" de hoje, e a mesma regra de
  reuso vale para a branch da tarefa (reusada ou criada).
- **A aba maestro fica fora do fluxo de status e do quadro:** abrir a aba
  maestro **não** move o card do PDD (`moveCard(..., "open")` ignora
  `kind: "maestro"`), e o quadro não busca PR nem build para ela, porque ela não
  tem branch.
- **Preparo em lote:** abrir várias worktrees de uma vez roda os preparos de
  receita em paralelo, e no primeiro uso de cada repositório aparece a
  aprovação dos comandos de preparo. Nada muda agora: o plano já permite abrir
  só as primeiras da ordem.

### 7. Quadro

Os filtros por PI de hoje (`pis` em `Board.tsx`, que é a lista de `parent`)
viram filtros por trabalho: um botão por PDD e por Bug com sessões abertas, no
formato `PI-5877 · 3/5`. Os filtros por projeto continuam.

### 8. Fase 2: painel e avisos

- **Painel no topo da aba maestro**, acima do chat: título, status e datas do
  PDD (testes, delivery). Mostra uma linha por história e, nela, cada tarefa
  com a sigla do projeto, o status no ME.PRO e o estado do PR/CI que o quadro
  já calcula. História sem tarefas mostra o botão "Propor divisão", que manda
  ao maestro o pedido de dividir aquela história. Os dados vêm da REST
  (`children` da Iniciativa e das histórias), atualizados junto com o quadro.
- **Avisos ao maestro:** quando uma aba filha (mesmo `work.key`) tem um evento
  importante, o app manda uma linha ao maestro no mesmo caminho dos avisos de
  PR (`feedback.ts`): só quando o maestro está parado, com uma chave por evento
  para não repetir, e respeitando a configuração "avisar sozinho / só no botão
  / não avisar". Eventos: MR aberto, MR mergeado, CI falhou, aba parada pedindo
  algo. O maestro decide o que fazer, por exemplo avisar o BFF de que o
  contrato da API já está no backend.

## Ordem de entrega

**Fase 1:** identificação do tipo (seção 1), Nova tarefa (2), aba maestro (3),
dados da sessão e migração (4), barra lateral (5), fluxo de Bug (6), worktree e pasta principal (6b) e filtros do
quadro (7).
**Fase 2:** painel e avisos (8).

## Erros e casos de borda

- ME.PRO desconectado ou card não encontrado: a Nova tarefa segue como hoje e
  avisa por quê.
- Ideia sem Iniciativa: avisa "a planning ainda não criou a Iniciativa" e
  permite abrir como card comum.
- Maestro fechado: a aba pode ser reaberta pela Nova tarefa colando o PDD.
  Retomar a conversa usa o `--resume` que as abas já usam.
- Card mudou de pai depois de aberto: o `work` salvo vale até a próxima
  resolução manual; o painel mostra o que o ME.PRO diz.

## Testes

- `classifyCard`: um teste por linha da tabela da seção 1, com o formato real
  dos cards citados (PI-5877, PI-2388, PI-6023, PI-6034, PD-104382, PD-89824,
  PF-94400, PF-94532, TASK-104070, um card do CP).
- Agrupamento da barra lateral e do quadro, no estilo do `board.test.ts`:
  PDD com duas histórias num grupo só, Bug com duas abas, abas soltas no
  projeto embaixo da mãe, filtro e busca.
- Texto do primeiro pedido do maestro, no estilo do teste do `quebrar_pi` em
  `mcp.rs`.
- Fluxo de Bug: criação da tarefa e reuso da que já existe, com o servidor de
  teste que `mepro.rs` já usa.
- `create_task` herdando `work` de quem chama (`mcpTools.test.ts`).

## Fica com o construtor

- Formato exato do `PDD.md` e do primeiro pedido do maestro.
- Como o maestro lê os repositórios fora da pasta dele (`--add-dir` com os
  caminhos dos projetos do app, ou deixar o Claude Code pedir permissão).
- Componentes, estilos e ícones da barra lateral e do painel, seguindo o
  `docs/UI.md`.
- Cache e frequência de leitura do ME.PRO, dentro dos limites da API.
- Se o `/quebrar-pi` continua existindo como prompt do MCP (útil fora do app)
  ou se passa a usar o mesmo texto do maestro.
