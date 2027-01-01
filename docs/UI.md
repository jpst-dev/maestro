# Guia de UI do Maestro

Regras para toda tela nova ou mudança visual. Se uma regra atrapalhar, mude o
guia no mesmo PR e explique o porquê.

Identidade: cinza neutro com uma cor de ação clara e uma cor por significado.
O laranja é só "precisa de você". Da **Regência** ficam as poucas referências que
já existem: linhas de pauta ao fundo da marca e as notas de estado (na
linha do tempo e nas listas). O redesenho de 2026-12 sai em cinco entregas; a primeira trouxe
estas cores e o Tema.

## Temas

Configurações › Geral › Tema: **Grafite** (padrão, cinza neutro), **Noite** (azul
profundo) e **Café** (tons quentes, com a cor de ação areia).

- Cada tema é um bloco `[data-theme]` em `src/styles.css` e troca só superfícies,
  texto e ação. Estados, bordas, sintaxe e camadas são iguais nos três ou saem
  dessas cores com `color-mix`. Uma cor nova que varia entra nos três blocos.
- `src/lib/theme.test.ts` confere que os três têm as mesmas variáveis e o
  contraste de cada um. Não crie regra que dependa do nome do tema.
- `src/lib/theme.ts` aplica o tema no `<html>`. O valor fica em `Settings.theme`;
  a cópia no `localStorage` serve para a primeira pintura já sair certa.
- O que copia cor para fora do CSS (o terminal) escuta `onThemeChange`.

## Princípios

1. **Projeto à primeira vista.** Cor + sigla do projeto aparecem em todo lugar
   que mostra uma sessão (barra lateral, aba, cabeçalho, Tarefas). É a razão de
   existir do app; nada pode competir com isso.
2. **A atenção vai para o que precisa de você.** Só "Precisa de você" (laranja do logo) e
   "Erro" (vermelho) têm cor de estado. Trabalhando, terminou e pronta ficam
   neutros (`--text-secondary`/`--faint`) e se distinguem pela forma do ícone.
   A cor do resto da tela é do projeto.
3. **Ações frequentes à vista, raras no menu "…".** Ícone com dica
   (`data-tip`) para o que se usa toda hora; o menu `ActionMenu` para o resto.
   Na barra lateral, ações do projeto aparecem só no hover/foco.
4. **Leve e denso, sem aperto.** É um app de trabalho para o dia inteiro: texto
   pequeno, mas com respiro e alinhamento consistentes.
5. **Teclado primeiro.** Tudo o que se faz com o mouse tem foco visível e,
   se for frequente, um atalho (`src/lib/shortcuts.ts`).
6. **Modular.** A pessoa ajusta o layout (barra lateral, terminal/código,
   coluna de arquivos) e ele volta igual na próxima abertura.

## Tokens (em `src/styles.css`, `:root`)

Use sempre a variável, nunca a cor ou o tamanho soltos.

| Grupo | Tokens | Uso |
| --- | --- | --- |
| Superfícies | `--bg-deep` `--bg` `--panel` `--raised` `--selected` | do fundo para a frente: fundo do app e barra lateral → conversa, campos e painel central → cartões e grupos → selecionado |
| Código | `--code` `--syn-*` `--diff-*` `--code-match*` | fundo do terminal, do editor e dos blocos de código; realce de sintaxe, diferenças e busca |
| Bordas | `--border` `--border-strong` | branco a 7% / 12%: divisórias / contorno de campo e botão. Borda separa regiões; não contorne cada linha |
| Texto | `--text` `--text-secondary` `--muted` | principal / resumo / metadados. `--faint` só em ícone, nunca em texto |
| Ação | `--accent` `--accent-ink` `--accent-soft*` | cor de ação do tema: foco, link, botão principal (texto escuro), item escolhido |
| Estados | `--working` `--attention*` `--danger*` `--success*` `--merged` `--exited` | sempre com forma ou texto junto (ver abaixo) |
| Interação | `--hover` `--pressed` | camadas translúcidas por cima do fundo que já existe (ver "Hover") |
| Espaço | `--space-1` 4 · `-2` 8 · `-3` 12 · `-4` 16 · `-5` 20 · `-6` 24 · `-8` 32 (`--space-0` 2 só dentro de controle) | todo `padding`, `margin` e `gap`. Grade de 4 px: nada de 5, 6, 10, 14, 18 |
| Controle | `--control-xs` 24 · `-sm` 28 · `-md` 32 · `-lg` 40 | altura de botão, campo, segmento, ícone |
| Layout | `--titlebar-h` 40 · `--sidebar-w` 280 · `--sidebar-rail-w` 56 | medidas fixas do esqueleto |
| Raio | `--radius-xs` 4 · `-sm` 6 · `--radius` 8 · `-lg` 12 · `-pill` | dentro de controle / controle pequeno / botão, campo, cartão / diálogo, cartão de tarefa / etiqueta |
| Movimento | `--fast` (120 ms) | toda transição de hover e abertura |
| Fonte | `--font-ui` `--font-title` `--font-mono` | interface / título de tela, de diálogo e nome do app / branch, caminho, atalho, código |
| Tamanho | `--text-xs` 11 · `--text-sm` 12 · `--text-md` 13 · `--text-lg` 16 · `--text-title` 18 · `--text-xl` 22 | metadado / secundário / corpo / título de área e de diálogo / título da tarefa / estado vazio. Campos herdam 14 do `:root`. Nada fora da escala |

Cores de projeto ficam em `PROJECT_COLORS` (`src/lib/projects.ts`). Texto sobre
a cor do projeto usa `--bg`.

Geist (interface), Gabarito (títulos) e Geist Mono (branch, chave, atalho),
empacotadas com `@fontsource` (SIL OFL 1.1) para o app funcionar sem internet.
Gabarito só em título curto, nos pesos 600 e 700; título dentro da resposta do
Claude segue em Geist.
Terminal e editor usam `--font-code` (Cascadia Mono primeiro), que cobre os
símbolos do Claude Code (⏺ ⎿ ✻) melhor que a Geist Mono.

O editor (`src/components/code/editor.ts`) usa `var(--token)` no tema do
CodeMirror e o terminal (`src/lib/terminals.ts`) lê os tokens com
`getComputedStyle` ao nascer e a cada troca de tema; mudar um token muda os dois.

## Cor e estado

- **Nunca só cor.** Cada estado tem forma própria (`StatusIcon`): arco girando,
  "?", "!", ✓, círculo vazado, quadrado. Rótulo em `aria-label`/`title`.
- **Contraste mínimo (WCAG AA):** texto 4,5:1 (todos os tokens de texto passam
  sobre `--raised` e `--selected`); ícones e bordas que informam algo 3:1.
- **Fundo suave + texto claro** para etiquetas de estado (`--x-soft` +
  `--x-text`). Cor cheia só para o botão principal e para o ícone de estado.

## Espaçamento

Use a grade de 4 px, sempre por token. Os valores mais comuns:

| Onde | Valor |
| --- | --- |
| Entre ícone e texto num botão ou linha | `--space-1` (4) a `--space-2` (8) |
| Padding interno de linha, cartão, item de menu | `--space-2`/`--space-3` (8/12) |
| Padding de painel (barra lateral, coluna) | `--space-3` (12) |
| Padding horizontal de cabeçalho de área (tarefa, páginas) | `--space-5` (20) |
| Diálogo | `--space-6` (24) nas bordas, `--space-4` (16) entre grupos de campos, `--space-6` antes das ações |
| Rótulo → campo / campo → dica | `--space-2` (8) / `--space-1` (4) |
| Entre blocos de uma coluna (projetos, grupos) | `--space-3` (12) |

Alinhamento: o botão da barra lateral na barra do app fica sobre o trilho.

## Hover, ativo e foco

Um padrão só para tudo que é neutro e clicável (linhas, abas, ícones, itens de
menu, botões `btn-primary`/`btn-ghost`, filtros, cartões):

- **Hover:** `background-image: linear-gradient(var(--hover), var(--hover))`,
  uma camada por cima do fundo atual. Nunca troque o `background-color` no
  hover: assim funciona igual sobre `--panel`, `--raised` ou `--bg`. O texto
  sobe de `--muted` para `--text`.
- **Pressionado:** a mesma camada com `--pressed`.
- **Selecionado:** `--selected` como fundo; não muda no hover.
- **Botões coloridos** (`btn-accent`, `btn-danger`): `filter: brightness(1.08)`
  no hover e `0.95` pressionado.
- **Campos:** a borda sobe para `--faint` no hover e o foco mostra o contorno
  `--accent` de 2 px.
- **Transição:** `var(--fast)` em cor, fundo e borda. Nada de mover o
  elemento no hover.

A lista de elementos que recebem o hover padrão fica no começo de
`styles.css` ("Base"); um componente novo clicável entra nela.

## Layout ajustável

- **Janela** — `.app-window` reserva a última linha para a barra de status.
  A lateral e os cabeçalhos das sessões e de Tarefas ficam sobre `--bg-deep`.
  O título, a área de arraste e os controles da janela ficam fora da moldura.
- **Moldura compacta** — Em sessões, Tarefas e Automações, `.center-panel[data-framed]`
  deixa o contorno para `.workspace-frame`, a partir das abas ou dos filtros.
  Use `--panel`, borda de 1 px, raio `--radius-lg` e folga de 8 px à direita
  e embaixo. O conteúdo rola dentro dos painéis. Preserve o contêiner dos
  terminais ao trocar de página ou sessão. As demais páginas mantêm o painel
  atual, com `data-flush` quando ocupam toda a área disponível.
- **Barra lateral:** arraste a divisória (220 a 480 px); soltar abaixo de
  160 px recolhe para um trilho de 56 px com a sigla, o número do card (ou as
  iniciais do título) e o estado de cada
  sessão. Ctrl+Shift+L (⌘L) ou o botão no topo da barra alterna. Duplo clique na
  divisória volta a 280 px; setas mexem 16 px (Shift: 64). O trilho segue a
  ordem do agrupamento escolhido. Foco e mouse mostram título, projeto, situação,
  MR ou PR e branch disponíveis. A barra inferior permanece inteira nos dois modos.
  Até 1000 px, a lateral abre sobre a área do trilho e do conteúdo, preservando as
  dimensões da conversa e de Detalhes. Escolher uma sessão recolhe a lateral.
  Esc ou clique fora fecha a sobreposição sem trocar de tarefa.
  Em Automações, a partir de 800 px, a lateral ocupa sua coluna e respeita a
  preferência de recolhimento. Ao voltar à sessão compacta, o foco segue para a
  conversa ou o terminal. Se há um pedido em espera, o destino seguro é o trilho.
- **Lista de arquivos** e **Detalhes:** mesmas divisórias.
- **Divisórias:** classe `.splitter`: linha de 1 px, área de pegar de 9 px e
  destaque `--accent` de 3 px no hover. Use `startDrag` de `src/lib/layout.ts`
  (marca o body para o terminal não roubar o mouse) e salve no `localStorage`
  ao soltar.

## Componentes

- **Botões:** `btn-accent` = a ação principal da tela (no máximo uma por área);
  `btn-primary` = ação comum; `btn-ghost` = secundária; `btn-danger` = destrutiva,
  sempre com confirmação. Alturas: `--control-lg` (diálogo, ação principal),
  `btn-small` = `--control-sm` (barras), `btn-xs` = `--control-xs` (dentro de
  cartão).
- **Botão de ícone:** `icon-btn`, `--control-sm` (`--control-md` no cabeçalho da sessão), ícone
  do Lucide exportado em `Icons.tsx` (lucide.dev; nada de SVG desenhado à mão) (nunca caractere como ⇤ ↻ ×), `aria-label` obrigatório e
  `data-tip` com o nome da ação e o atalho. `data-tip-side="left"` em colunas
  encostadas na direita, `"below-start"` à esquerda da tela, `"right"` no
  trilho da barra lateral.
- **Segmentos:** `.segmented` (`--control-sm`; `--control-md` na barra
  lateral); `.segmented-sm` para barras (Arquivos/Alterações).
- **Dicas:** `data-tip` em controles (aparece em 0,3 s, no tema do app);
  `title` só para mostrar o texto inteiro de algo cortado com reticências.
- **Menus:** `ActionMenu`. Ação destrutiva por último, depois de um separador,
  em vermelho e com o atalho à direita.
- **Diálogos:** `<dialog>` com `.dialog`; título em `h2`; ações à direita,
  principal por último; Esc cancela. Opções avançadas recolhidas em
  `details.advanced`.
- **Conexões:** uma linha por serviço (`Integration` em SettingsDialog):
  nome, para que serve em poucas palavras, estado com bolinha + texto e um
  botão que abre os detalhes embaixo. Detalhes: o jeito mais fácil de conectar
  primeiro; servidor próprio e MCP em "Avançado".
- **Campos:** rótulo acima, dica abaixo (`.hint`, `--muted`), "[Opcional]" no
  rótulo quando for o caso. Erro em `.error` logo acima das ações.
- **Barra lateral:** de cima para baixo: marca e botão de recolher, Nova tarefa
  ao lado de Buscar (abre o Ctrl+K), linhas Precisa de você (com a contagem) / Tarefas /
  MRs (contagem cinza: `.nav-count[data-calm]`, não pede nada) / Cards / Automações,
  a árvore e os projetos. Usar um traço interno de 2 px com recuo vertical de
  8 px e fundo `--sidebar-current` na sessão atual ou no grupo fechado que a
  contém. A borda de foco continua independente.
- **Agrupamento de sessões.** O ME.Maestro abre em PDD e bug e também permite
  agrupar por Projeto. A edição pessoal usa Projeto. A troca mantém a sessão,
  inclusive ao separar subtarefas de projetos diferentes. Localizar abre só o
  caminho até a sessão e foca a linha. Recolher ou expandir em lote preserva a
  escolha das histórias e das paradas. Setas percorrem a árvore, Home e End
  chegam aos extremos e F2 renomeia uma sessão comum, inclusive pelo trilho.
  O rascunho acompanha a sessão quando a árvore desmonta. A prévia do trilho
  reúne estado, título, frente, chave, projeto, MR ou PR e branch disponíveis.
  Na sobreposição, o foco segue para a página ou seu botão no trilho. A fila
  e as confirmações preservam o próprio foco.
- **Árvore da lateral:** cada nível traz o número do card. PDD e Bug (`.work-toggle`): título em
  cima, tipo e número embaixo. O Maestro mostra Coordenação na mesma linha.
  História (`.story-toggle`) com título à esquerda e chave à direita.
  Tarefa (`.session-row`, mínimo de 42 px) com ícone de estado, título
  (`taskTitle`, com as etiquetas `[Backend]` do card depois do nome, em cinza: `splitTags`), número (ou "Sem card") com o estado em uma ou duas palavras, e a
  sigla do projeto à direita, que dá lugar ao "…" no hover. Evite repetir a sigla
  em linhas do mesmo projeto. Na raiz fechada, mostre o total na segunda linha
  e um único indicador à direita. Conte cada sessão uma vez, priorize os pedidos
  em âmbar e depois as falhas em vermelho. Separe os números de pendências e
  erros no nome acessível e na dica.
  Tarefa sem mexer há 3 dias, sem MR nem pedido (`isParked`), vai para
  "N paradas há dias", no fim; a que está aberta fica na árvore. A seção Projetos
  começa fechada e guarda adicionar, editar, abrir a pasta, remover e Nova tarefa.
- **Estado da tarefa:** vem de `taskState` (`lib/taskState`), que lê a mesma fila de
  Precisa de você e a linha do tempo. Lateral, Tarefas e Cards mostram esse mesmo estado
  (`TaskGlyph` + `brief`). Não calcule estado em outro lugar. Cores: âmbar decidir,
  vermelho quebrou, lilás conversa, verde pronto, azul andando, cinza esperando.
- **Ctrl+K (`CommandPalette`, regra em `lib/palette`):** um campo e uma lista de até
  12 linhas: ícone, nome, detalhe em cinza à direita (na tarefa: estado, card e projeto). O foco fica no campo; setas
  escolhem, Enter abre, Esc fecha. Página ou ação nova do app entra na lista de ações.
- **Nova tarefa (`NewTaskDialog`, `new-task.css`):** um campo de texto só, sem rótulo
  por cima; o que foi reconhecido aparece em `.found` (número, título, tipo e status).
  As escolhas de como abrir são botões pequenos numa linha (`PickMenu` para uma lista,
  `ChipPop` para um painel), com o valor atual no próprio botão. Aviso sobre uma escolha
  fica no pé do menu dela (`.pick-warning`) e o botão ganha a cor de atenção. A janela
  fica presa no topo e só cresce para baixo; o rodapé nunca rola.
- **Barra inferior (`StatusBar`)** — Ocupa toda a largura da janela e mede
  `--control-sm` (28 px). À esquerda ficam Configurações, os limites disponíveis
  (5 h e Semana, barra de 48 px e porcentagem) e o aviso de atualização quando
  houver. O uso fica âmbar a partir de 70% e vermelho a partir de 90%. A dica
  informa reinício e hora da leitura. À direita, conte apenas as sessões com
  `status === "working"`, inclusive quando o total for zero.
- **Página da tarefa** — O cabeçalho de 56 px (`TaskHeader` ou `PddHeader`)
  permite arrastar a janela e guarda os botões dela. Mostra sigla, título, branch e projeto.
  Card, PDD e história ficam em Dados da tarefa. Na tarefa comum, a entrega fica em
  Tarefas. A área livre do cabeçalho continua disponível para arrastar a janela.
- **Linha do tempo (`DeliveryTrack`)** permanece na revisão privada. Tarefas e
  Precisa de você usam as etapas de `src/lib/deliverySteps.ts`. Na fila, o contexto e
  **Mais ações** levam ao agente, à Opinião, a Alterações, ao pedido, ao Resumo
  de CI ou de revisão e ao card quando disponível. Preserve o estado e a dica de
  cada etapa e confira o destino com `onDelivery`. Merge abre o pedido.
- **Navegação da sessão (`TaskTabs`, `TerminalBar`, 40 px)** mantém uma seleção
  no centro e outra à direita. No centro ficam o agente, Andamento no PDD,
  terminais extras, arquivos e Opinião quando disponível. Com mais de uma aba,
  marque a escolhida com um traço de 2 px. Apenas a lista de abas rola. O
  alternador Chat/Terminal volta ao agente e preserva o modo por sessão.
  O Codex usa só o terminal. Mantenha o próximo passo urgente visível e as
  outras ações em “…” (`src/lib/nextAction.ts`).
  - Em cada lista, setas, Home e End movem o foco. Enter e espaço ativam a
    escolha. Ctrl+Tab e Ctrl+Shift+Tab percorrem o centro. Ctrl+Shift+M alterna
    o modo. Ctrl+Shift+W (⌘W) recolhe o painel que cobre o centro, fecha o
    arquivo ou terminal extra em uso ou, nos demais casos, fecha a tarefa.
  - Resumo, Alterações e Navegador ficam à direita. Mostre a contagem de
    alterações e indique texto não salvo no arquivo e em Alterações. Abrir
    Alterações preserva a tela central. Ampliar e restaurar preservam as
    seleções e o foco na ferramenta. Recolher deixa um trilho de 43 px.
- **Terminal (`TerminalView`, `TerminalFoot`, `lib/terminals.ts`, `styles/terminal.css`)**
  tem um rodapé fixo de 36 px, no agente e nos terminais extras. O rodapé fica dentro
  da área que o Chat cobre. Nada nele muda de altura: outra linha a mais ou a menos
  redimensionaria o programa.
  - Nenhuma tecla da interface chega ao programa. No Claude, Esc interrompe e Enter
    aceita um pedido. Leve o foco ao campo antes da próxima tecla e confira também
    Enter e Esc segurados.
  - Quando some algo que recebia digitação (o terminal encerrou, o Claude reabriu),
    o foco vai para `.focus-rest`, nunca para a entrada de outro programa ou do Chat.
    Quem espera o foco ao aparecer precisa respeitar esse ponto.
  - F2 na aba, duplo clique ou o nome no rodapé renomeiam um terminal extra. Dentro
    do terminal, F2 é do shell. O nome dura enquanto o terminal existe.
  - Ctrl+Shift+F (⌘F) busca no que o terminal guarda: 5.000 linhas nos extras e
    1.000 no agente. Só age com um terminal na tela e fora das ferramentas.
  - O último servidor local visto naquele terminal abre no painel Navegador, pelo
    rodapé ou pelo endereço no texto. O que já está aberto não recarrega. No PDD, sem
    Navegador, o endereço abre fora do app.
- **Navegador (`BrowserPane`, `lib/browser.ts`, `styles/browser.css`)** mantém a
  página carregada ao ampliar, recolher e trocar de ferramenta ou de tela. Esconda
  com `hidden`, sem desmontar o iframe. Trocar de sessão recarrega a página e
  preserva endereço, histórico, largura e texto da barra, só em memória.
  - O app não enxerga a navegação dentro da página. A barra mostra o endereço que
    ele abriu, e Voltar e Avançar percorrem só esses endereços. Um carregamento
    que o app não pediu mostra “A página pode ter mudado” no rodapé.
  - 390 e 768 px são larguras reais, sem escala. A que não cabe amplia o painel
    e, fora do ampliado, vira “Ajustar”.
  - Ao abrir um endereço ou desligar o botão em uso, leve o foco ao campo. Um pedido
    de permissão que chegue depois não recebe a tecla.
  - O clique em um iframe não gera evento no app. O `Popover` fecha quando a janela
    perde o foco para ele e deixa o foco na página.
  - **Anotar** abre um quadro ao lado da página, na camada de cima. Recolher guarda o
    texto. O caminho e o tamanho entram só com a caixa marcada, sem busca nem âncora.
- **Levar ao Chat (`lib/chatDraft.ts`, `bringToChat` em `App.tsx`)** é o único caminho
  de outra tela até a mensagem. Inclui no rascunho da sessão, mostra o Chat e leva o
  foco ao campo. Nunca envia e nunca apaga o que a pessoa escreveu.
  - O rascunho fica em memória, por sessão e fora do React: o campo sai da tela com
    um pedido do Claude, no terminal e em outras abas.
  - MR do GitLab e card entram como referência acima do campo, que a pessoa remove e
    não edita. Troca de conta ou recusa de acesso tira a referência e diz o motivo.
    Falha passageira não tira nada. Código, terminal e Navegador entram como texto.
    Nenhuma origem começa a mensagem com `/`, `!`, `#` ou `@`, que o Claude Code lê
    como comando, e o texto de fora perde os caracteres invisíveis.
  - Com pedido aberto, sessão pausada ou encerrada, não leve nada e preserve a origem.
    Com o Claude trabalhando, pode levar.
  - Limpe com `cleanExternal` todo texto que não foi digitado no Maestro. A mensagem
    começa pela referência, para o conteúdo nunca virar comando do CLI.
  - No terminal, o botão aparece com texto selecionado, até 500 linhas. O resultado da
    busca não conta como seleção.
- **Opinião (`OpinionPanel`, `OpinionCard`, `styles/opinion.css`)** aparece por último
  quando há pedido, parecer ou histórico na tarefa. Só na pessoal para Windows com
  a trava de compilação ligada. Um pedido novo preserva a aba e o foco, mostra um ponto
  âmbar e oferece “Ver pedido de opinião” quando for a próxima decisão.
  - O mesmo cartão aparece em **Decidir**. Pergunta literal, destino, pasta, material,
    acessos, custo, prazo e risco do repasse vêm antes da autorização. A pergunta e
    o parecer ficam na janela. Não os copie para a fila, notificações ou histórico.
  - Na fila, **1** autoriza e **2** recusa. Se estiver ocupada, **1** tenta de novo e
    **2** desiste. Respeite os 400 ms de proteção após exibir ou trocar o pedido.
    Com as ações fixas, revele o aviso de repasse ao receber foco. Quando o aviso
    estiver fora de vista, o primeiro número apenas o revela. Mantenha o foco
    fora da autorização e o contador fora dos anúncios de estado.
    Na aba, Esc fecha Detalhes. O cartão fica inativo sob o painel sobreposto.
  - O Rust informa separadamente a reserva, o resultado e o repasse. Só o parecer
    retido, visível e ainda não visto entra em **Resultados**. Citações são texto.
    O Maestro confere a existência dos trechos, sem validar as opiniões do agente.
- **Página do PDD (`PddPage`, `styles/pdd.css`):** a aba do maestro. Abas
  Maestro e Andamento no centro, Resumo e Arquivos à direita. As contas e os
  estados saem de `src/lib/pddPage.ts`, que só projeta `groupByWork` e `taskItems`.
  - A conversa é o mesmo `ChatView` com a prop `maestro`: rosto só na primeira
    mensagem de cada fala e novidades das tarefas como aviso com sino. O recado
    entregue a outra tarefa fica em uma linha que abre. O que espera autorização
    ou falhou continua aberto.
  - **Pedidos** (`AsksMenu`) e **Permissões** (`GrantMenu`) ficam ao lado do modo.
    Pedido pronto, "Abrir N tarefas", "Dividir em tarefas" e "Citar no Maestro" só
    escrevem no campo, sem apagar o que a pessoa digitou nem repetir o texto.
  - O **Resumo** traz o que precisa da pessoa, na ordem de Precisa de você, e os
    próximos passos. Plano, Histórico e Dados da sessão ficam recolhidos embaixo.
  - O **Andamento** não tem painel. Uma linha por tarefa, com a situação na etapa
    em que ela está. Só aparece como feita a etapa que o app sabe que passou.
    Filtro, busca, dobras e rolagem ficam em memória, por conta e PDD. Se o filtro
    de situação esvaziar enquanto a pessoa está fora, volta a Todas com a mesma busca.
  - Tarefa, história e PDD abrem em `PddDialogs`. A descrição é lida uma vez por
    abertura (`mepro_issue`), só com a conexão confirmada pelos cards, e some com o
    acesso. A árvore das histórias vale para a conexão que a leu. Sem ME.PRO na
    edição, a página mostra só as sessões e não consulta nada.
  - O que pede algo da pessoa não troca sozinho com a janela aberta: aparece
    **Atualizar**, e "Citar no Maestro" confere de novo. Trecho do MR entra como
    referência presa à conta e ao acesso do GitLab. Uma recusa em qualquer tarefa
    tira essas referências de todos os rascunhos. Falha passageira não tira nada.
  - Quem sai do PDD por uma tarefa volta por `PddBack`, no cabeçalho dela, para a
    mesma linha. Outra navegação desfaz esse caminho.
  - Ponto âmbar na aba Maestro = ele espera resposta. Lendo, falha e vazio são
    textos diferentes.
- **Terminal** abre um shell na pasta pelo “+” (Ctrl+Shift+\`). No PDD,
  a ação fica no menu da sessão. Preserve os terminais montados ao navegar.
  O Tab da interface passa pelo xterm sem cair na entrada. Com foco explícito
  no terminal, Tab, Shift+Tab e Ctrl+K continuam no shell.
- **Alterações** separa a leitura da seleção para entrega. Em Alterados, só
  Locais tem caixas. Na branch compara commits desde o ancestral da base
  verificada e é somente leitura. Um mesmo caminho pode ter dois diffs e uma
  única edição. Mostre totais apenas com todas as contagens disponíveis.
  Todos traz a árvore, busca (Ctrl+P no painel) e inclusão optativa de ignorados.
  - Empilhe lista e mini ao lado da sessão. Com leitura ou edição no centro,
    deixe a lista ocupar a altura disponível. No ampliado, coloque a lista
    de 28% (274 a 345 px por padrão) à esquerda. A divisória aceita setas
    de 16 px e Shift de 64 px. Até 340 px de painel, use linhas compactas.
  - O mini quebra linhas. Centro e ampliado permitem comparar lado a lado
    quando há duas versões. O editor mantém a alteração ao mudar de lugar.
    Ctrl+S grava somente no editor. Antes de fechar uma aba suja, ofereça
    cancelar, descartar ou salvar e fechar. Preserve o texto em conflito.
  - Comentários são locais por arquivo e linha. Guardar ou revisar não envia.
    **Preparar no Chat** leva os guardados ao rascunho e os tira da lista. Só o
    Codex, sem Chat, recebe direto (Mandar agora, Pedir os ajustes), com as
    restrições da sessão, e perde da lista só as versões enviadas.
  - Embaixo, mostre branch, seleção e **Preparar commit**. O menu da branch
    mantém os acessos ao pedido e à abertura com a revisão local conferida.
    Com edição pendente, destaque Ver edição e deixe a versão salva como
    escolha explícita. Nunca salve ou descarte texto para entregar.
  - Comece em **Só commit**. Separe os arquivos incluídos dos que ficam fora,
    mostre a mensagem e explique o destino. O push atualiza a branch. Abrir
    MR ou PR é uma escolha separada e já inclui o envio. Mostre o provedor,
    o destino, o rascunho e como concluir na página quando aplicável.
  - A entrega aguarda o agente parar. Uma interrupção não retoma o envio.
    Uma mudança na lista ou no conteúdo exige nova conferência e outra
    confirmação. Preserve a recusa e o resultado na sessão ao trocar de aba
    ou tarefa. Uma nova tentativa envia só o SHA confirmado. Em resultado
    incerto, indique o que verificar e nunca repita a abertura.
  - Ao abrir a preparação e depois de uma recusa, só libere a ação com a lista e
    os totais lidos a partir dali. Eles precisam continuar iguais depois da
    leitura da árvore. O aceite vale para essa leitura. A consulta do destino não
    interrompe **Só commit**. Descobrir o destino de um envio pendente pede
    confirmação e não conta como troca.
  - Se o controle em foco ficar desabilitado ou sumir, leve o foco ao título do
    diálogo, ao botão principal do rodapé ou a Alterados / Todos. Em `body`, a próxima tecla decidiria um
    pedido que chegasse ao Chat.
- **Conversa da tarefa** mostra horário quando disponível e identifica quem fala.
  Um traço à direita por pedido, com prévia no foco ou ao passar o mouse.
  Enter ou clique vai ao pedido. Setas, Home e End percorrem os traços.
  Reserve 46 px à direita do texto. Na conversa e no Resumo deixe 4 px
  visíveis de rolagem em uma faixa de 10 px.
  Agrupe ferramentas conhecidas concluídas e diferencie testes locais da CI.
  Preserve erros, recibos e pedidos. Ctrl+F abre os grupos durante a busca.
  Ao fechar, a repetição de Escape não pode parar o agente. O plano fica
  no Resumo. No PDD, preserve o plano acima do campo.
  Mantenha o resultado local em linha própria, separado das alterações.
  O comando completo e a saída ficam no detalhe. Mostre Parar na execução.
  A fila é somente leitura. Mantenha a contagem e as mensagens junto ao campo
  (`data-queued`), com rolagem própria e busca por Ctrl+F. Posicione
  “Ir para o fim” dentro da conversa, acima da fila e do rascunho.
- **Autorizações na tarefa** mostram o comando e a branch. “Permitir uma vez”
  é a ação principal. Deixe Terminal e Ver alterações visíveis. “Mais opções”
  contém a regra para a sessão, se houver. “Recusar…” abre o motivo opcional.
  Ir ao código preserva o
  rascunho em memória só para aquele pedido. A fila mantém os atalhos numéricos.
- **Resumo** reúne os detalhes da sessão no painel direito (Ctrl+Shift+O, 264 a 480 px).
  Na tarefa comum, destaque o card do ME.PRO quando disponível. Em desenvolvimento,
  abra seus detalhes. Na revisão, compacte o card e mostre o MR, a CI com as
  falhas atuais primeiro e os fios em aberto antes do plano. O comentário abre
  o fio original. Mostre a contagem de respostas junto ao arquivo e à linha.
  O link com arquivo e linha abre a cópia local. A volta de QA exige card
  verificado e aparece separada de reabertura, junto à ação disponível. Na edição pessoal
  preserve o vínculo com o Jira e a sessão sem integração.
  Mantenha visíveis avisos da base e controles de correção. Mostre a execução
  atual sob a etapa ativa, o acesso às alterações locais e as novidades no Histórico. Histórico e
  Dados da sessão começam recolhidos e respeitam escolhas salvas. Abrir uma
  seção por atalho não grava preferências nem marca o histórico como visto.
  Para chegar à CI, à revisão ou aos comentários, confira sessão e MR do
  pedido vigente. Confirme a navegação só com destino ou aviso visível.
  Respeite o foco posterior da pessoa e preserve sessões pausadas.
  O rodapé mantém modelo, esforço e contexto à vista.
  A partir de 65% aparece "Compactar" para o Claude. Sem o painel, a caixa de
  mensagem volta a mostrar o seletor de modelo.
  Na janela de 900 px, use 310 px por padrão mesmo com a lateral sobreposta.
  Reserve 320 px para o centro. Se faltar largura para os dois, sobreponha o
  painel, desative o centro e permita recolher pelo próprio painel ou Esc.
- **Precisa de você (`Inbox`)** usa `PageHeader` e a moldura de Tarefas.
  A lateral e as duas páginas partem de `decisionQueue` e `composeInbox`.
  Preserve a ordem, as chaves e os executores. Os filtros têm totais, traço no
  ativo e posição no recorte. Só Tudo mostra os títulos dos grupos.
  - A lista ocupa 31% (278 a 366 px) ou 268 px até 1000 px de painel. Mostre ícone,
    motivo, espera da causa quando conhecida, atividade, referência e título.
    A hora de consulta de um MR de colega não indica há quanto tempo ele espera.
    Use `inboxLook` para o tom, `DecisionLabel` para as causas e mantenha os
    outros motivos acessíveis no detalhe. Separe traço de seleção e foco.
  - O corpo e a lista rolam de forma independente. Projeto, card, pedido e PDD
    precedem o motivo. Nos comentários, mostre a parte disponível do fio, a
    contagem de respostas e o link original. Use apenas o build da versão atual.
    Em QA, confira o retorno com `currentReturn`. Se faltar o motivo, informe a
    lacuna e ofereça o card autorizado. Não deduza relato, autor ou data.
  - **Próxima decisão** volta a Tudo e à primeira decisão durante o trabalho do
    agente. J/K navegam no recorte. Enter abre a sessão ou confirma uma escolha
    pronta. M/T abrem vínculos disponíveis. E marca o resultado ou dispensa o
    lembrete. Ao voltar, recupere filtro, seleção e posição da leitura em memória
    para a mesma causa. Um destino explícito válido tem prioridade.
  - Em 900 × 600 mantenha as duas colunas. A lateral aberta se sobrepõe ao centro
    inerte. Até 760 px de painel, **Fila** volta à lista. Se o detalhe estiver
    oculto, o primeiro atalho de resposta só revela o pedido.
  - `InboxActions` põe os controles no rodapé fixo, dentro da proteção de
    `Inbox`. A ordem de `data-act` define número e tecla. Na pergunta simples,
    clique ou número seleciona. **Responder** ou outro Enter confirma. Mantenha
    a interação do Chat. Antes de permitir, mostre o comando completo e o alcance
    da regra nesta sessão. A recusa abre o bilhete opcional e exige confirmação.
  - Respeite os 400 ms de `isArmed` e interrompa o gesto ao trocar pedido, versão
    ou alvo. Uma tecla mantida ou o segundo clique não decide o item seguinte.
    Após responder, leve o foco à linha ou ao painel neutro.
- **Um pedido por motivo:** o botão que pede algo ao Claude sai do motivo que a
  caixa mostra (`feedbacksFor`, mesma chave da fila), nunca do primeiro problema
  do MR. Se o pedido está bloqueado, explique por quê. Enquanto o agente trabalha,
  se houver uma decisão, ofereça a navegação no lugar do botão desativado.
  "Repetir pedido" não leva `data-act`: só o clique repete.
- **MRs (`MergeRequests`, `MrRow`, `MrPane`, `MrTalks`, `IncomingReviews` e `styles/mrs.css`):**
  os MRs da pessoa, com ou sem tarefa aqui, e os pedidos de colegas. Só em lista, dentro da
  `workspace-frame`. O que é só desta página fica sob `.mrs-page`: as classes `mr-*` de fora
  dele também são de Cards. `PageHeader` com a marca do serviço (`Brand`) e o filtro de
  projeto; na moldura, os filtros em linha com contagem (Abertos, Precisam de você, Para
  revisar, Sem tarefa, Mergeados; os zerados somem) e `.board-search`.
  - **Grupos (`MR_GROUPS`):** Ajustes pendentes, Para revisar, Prontos para merge e
    Aguardando. O nome do grupo recolhe a lista dele (`GroupHead`). A página fala **só do
    MR**: o que o Claude pede na conversa é de Precisa de você e não muda o grupo.
  - **Linha (`MrLine`):** título com as etiquetas depois do nome, projeto, número e card;
    Revisão, Comentários, CI e Mudou. O título é o botão e o alvo dele cobre a linha
    (`::after`). Comentários e CI ficam acima desse alvo e abrem a parte deles, só onde o app
    lê o MR (`hasParts`). Sem botão de ação na linha. Ao estreitar somem Mudou e Revisão e,
    depois, Comentários.
  - **MR aberto (`MrPane`):** a lista vira índice à esquerda (`MrItem`); abaixo de 860 px o MR
    cobre a lista e ganha o botão Lista. Origem e destino, uma linha de contexto
    (`contextOf`: CI, conflito, agente e aprovação), o pedido ao Claude (`FeedbackControls`) e
    as abas Conversas, Alterações, Pipelines e Detalhes. Abre em `mainTab`, a parte que pede
    ação; depois só a pessoa troca, uma leitura nova não. Detalhes tem a descrição, o quadro
    do merge (`mergeBox`) e os dados. PR do GitHub e MR de outra pessoa mostram só os Detalhes, sem
    abas. O MR inteiro só é lido ao abrir; o que não veio diz que não veio. O pedido de um colega
    abre em `ReviewSession`.
  - **Conversas (`MrTalks`):** à mostra, a primeira fala e as que vieram depois da
    última da pessoa (`splitNotes`); as do meio recolhem. Se chega outra durante a escrita, o
    aviso segura o envio até **Já li**, e a resposta sai com o número da última fala vista.
    Fechada a conversa no meio, o rascunho continua na tela. A linha comentada leva a Alterações (`lineTarget`); se ela não existe mais nesta versão, diz isso e
    oferece o GitLab, nunca uma linha parecida. Responder só aparece onde a última fala é de
    outra pessoa; sem tarefa ou sem o escopo `api`, a resposta é no GitLab. O rascunho é do MR
    e da conversa, fica em memória por conta e some só quando o envio dá certo ou a pessoa descarta.
  - **Volta à lista (`useListPlace`):** ao fechar o MR ou voltar à página, a mesma linha fica
    na mesma altura e recebe o foco, se ele não estiver em outro lugar. Trocar filtro, busca
    ou projeto volta ao topo.
  Grupos, frases e tons saem de `lib/mrList.ts` e `lib/mrPage.ts`, que só projetam
  `deliverySteps`: não consulte nada nem calcule próximo passo na página.
- **Cards (`Cards`, `CardLine`, `CardParts`, `CardPane`, `styles/cards.css`):** os cards
  do ME.PRO na ordem do Jira, só em lista (cartões são de Tarefas), com o card aberto ao
  lado. Usa as linhas de `lists.css` e a base de `mrs.css`; o que é só dela fica em
  `.cards-page`. A volta à lista é a de MRs (`useListPlace`).
  - **Linha:** o resumo, em até duas linhas, com o desenho e o nome do tipo (`CardType`), a
    chave, o projeto e o PDD, Bug ou história (`CardFrom`); o status, um ponto com a cor da
    etapa e o nome do ME.PRO, com o atraso embaixo; Agora; e há quanto tempo mudou. Sem
    botão de ação: na linha só se muda o status e se abre o MR.
  - **Agora** é uma frase (`cardNow`, em `lib/cardList.ts`): primeiro o comentário novo de
    outra pessoa, depois a tarefa que pede algo ou trabalha, o MR e, sem nada disso, o que o
    ME.PRO garante. Não repete o status. O número do MR abre a página de MRs.
  - **Cores:** a da etapa é a mesma no título do grupo e no status. Aguardando QA é cinza:
    âmbar é só "espera você".
  - **Grupos:** o cabeçalho tem ícone, o nome da etapa (`sectionName`) e a contagem, e fica
    fixo ao rolar. Todo grupo recolhe (`cardsClosed`); filtro ou busca mostra o que achou
    mesmo assim. Dentro dele, o atrasado vem antes e depois o que mudou por último. Os
    filtros não repetem os grupos. Status que o app não conhece vai para "Outras etapas",
    nunca para uma inventada. Na faixa de um PDD ou Bug, a chave abre o card dele.
  - **Card aberto:** a lista vira índice (`CardItem`) e continua dizendo o tipo por escrito.
    No topo, o caminho do PDD ou Bug até o card; a história, com o nome inteiro, antes do
    título; o status, o responsável, a sprint, o MR e a
    tarefa. Nas abas, **Resumo** (retorno ou status a atualizar, descrição, anexos e cards
    ligados), **Comentários**, **Histórico** e **Detalhes**; issue do Jira só tem a primeira e
    a última. Abre em Resumo e só a pessoa troca de aba. Só um botão cheio: analisar o
    retorno ou começar a tarefa. Status a atualizar é um aviso com contorno âmbar e botão
    secundário, e diz em que status o card continua.
  - **Retorno do QA:** é o comentário mais recente de outra pessoa (`returnOf`), porque o
    ME.PRO não diz qual devolveu o card. Quem é a pessoa da conta sai da lista original dos
    cards dela (`myName`), nunca das linhas já juntas com as tarefas; na dúvida, nenhum
    comentário é destacado. Card só reaberto não é atribuído ao QA no pedido ao Claude. Ele não se repete em Comentários. **Analisar com Claude** leva o comentário e
    o pedido ao rascunho do Chat, sem enviar; se o Chat não pode receber, o botão abre a
    conversa. Com o card sendo relido, ou se a lista já sabe de outra versão do comentário,
    nada é citado e a tela pede para atualizar. O Resumo da tarefa mostra o último comentário que a lista já leu (`lastWord`),
    com esse nome, e leva ao card; não lê nada a mais.
  - **Acesso (`lib/cardScope.ts`):** uma recusa do ME.PRO, na lista ou no card, apaga da
    memória o que foi lido, os textos não enviados, o histórico e as citações. Até uma
    leitura nova confirmar o acesso, o card aberto só mostra o aviso e nada pode ser gravado;
    pedir de novo não traz o antigo de volta. Uma resposta de outra conexão recomeça tudo.
    Falha passageira não apaga nada.
  - **Leituras:** nada do card é lido antes do clique; o histórico, só com a aba à
    vista (`src-tauri/src/mepro_card.rs`, `lib/cardHistory.ts`). Ele fica guardado com o
    status que o card tinha: voltar à página não lê de novo antes de um minuto, e qualquer
    mudança de status vista pelo app, mesmo que tenha voltado, pede outra leitura. Se a
    leitura do card aberto for mais nova que a da lista, o status dela vale em todo lugar. O que já foi lido aparece na hora e fica só na memória
    (`lib/kept.ts`): o card aberto continua aberto ao trocar de página e só é lido de novo
    depois de um minuto, de uma gravação ou do Atualizar. Os status que o card aceita, as
    sprints e as pessoas também ficam guardados. Nada disso autoriza uma gravação: a versão
    e os destinos são conferidos no ME.PRO. Trocar de conta ou desconectar apaga tudo. Ao abrir o app, a última lista
    aparece antes da leitura (`src-tauri/src/mepro_kept.rs`): só chave, título, status,
    sprint e pai dos cards abertos, em um arquivo cifrado na pasta local. Esses cards não
    oferecem mudança até o ME.PRO confirmar. A parte que o ME.PRO não entrega é dita pelo nome, com
    Tentar de novo; nunca vira lista vazia. A cada dois minutos, uma chamada
    ao feed do ME.PRO (`lib/cardFeed.ts`, `src-tauri/src/mepro_changes.rs`) diz quais cards
    mudaram, e só esses são relidos. Sem o feed, vale a leitura de sempre; mesmo com ele, tudo
    é relido a cada meia hora, e o Atualizar sempre lê. O feed não avisa de MR, build nem
    deploy: Desenvolvimento segue lido à parte, só em Waiting for Build. Toda mudança de status passa por `useTaskMoves`
    e só vale quando o ME.PRO confirma. Só a troca pelo menu de status oferece Desfazer; o
    "Mover para…" do aviso e o da faixa de PDD ou Bug não oferecem. Ligar dois cards não tem volta pela
    API: o campo avisa antes.
  - **Editar (`CardEdit`, `lib/cardEdit.ts`, `src-tauri/src/mepro_edit.rs`):** o lápis ao
    lado do título e da descrição põe o campo no lugar do texto; responsável e sprint se
    trocam na própria linha de Detalhes, por uma lista com busca (`FieldPick`); Anexar fica
    ao lado das abas. Só aparece o que `/me/permissions` libera para o tipo do card; sem essa
    leitura, aparece tudo e o ME.PRO responde ao salvar. Toda gravação leva a versão lida e
    relê o card: se mudaram outro campo, grava com a versão nova; se mudaram o mesmo, não
    grava, mostra como está agora e guarda o texto da pessoa. Nada é repetido sozinho depois
    de outro erro. O texto não salvo e o comentário não publicado são da conta, ficam em
    memória e sobrevivem a trocar de card ou de página, até uma recusa de acesso; o Esc não apaga descrição
    mexida. O resultado e o erro ficam perto do campo. A página usa o título do card, não o
    que a tarefa ganhou no Maestro.
  - **Regras:** a sprint atual é a da maioria dos meus cards em andamento, porque o ME.PRO
    não diz qual está aberta. As faixas de PDD e Bug sobem pelos pais lidos
    (`mepro_ancestors`); sem outro card à mostra, o PDD ou Bug vai para Cards avulsos. O
    comentário é novo na última semana, até o card ser aberto (`cardsSeen`). A lista traz
    até cinco comentários e anexos por card: passou disso, diz "5 ou mais".
  - **Estreito:** a lista perde a última mudança, depois Agora e o PDD. Abaixo de 860 px o
    card cobre a lista, recebe o foco e ganha o botão Lista. O Esc fecha
    primeiro o card, depois a página.
- **Revisão de MR de colega (`ReviewSession`, `styles/review.css`):** mesmas peças
  da página da tarefa (`.task-header`, `DeliveryTrack`, `.task-tabs`, `.details`)
  e a mesma escolha de Detalhes abertos. Os arquivos ficam empilhados
  (`.review-file`, com `content-visibility` para diffs grandes); com menos de
  760 px a lista à esquerda vira "Ir para um dos N arquivos". Abaixo de 1200 px
  de janela os Detalhes abrem por cima, e o Esc fecha primeiro eles, depois a
  revisão. "Só você vê" fica sempre à vista.
- **Automações** usa a moldura com abas sublinhadas Regras, Relatórios (ME) e
  Atividade. Pausa e retomada ficam à direita. Nova regra aparece em Regras.
  A lista ocupa a moldura e agrupa correções, projetos e revisões e agenda.
  Cada linha mostra modo, ação, alcance e última atividade atribuível. Cada
  exceção fica abaixo do padrão correspondente. Um padrão desligado e um
  grupo recolhido continuam indicando exceções ativas.
- **Regras** abrem o detalhe ao selecionar uma linha. A lista se compacta
  enquanto há seleção e dá lugar ao detalhe quando a largura é insuficiente.
  Lista ou Esc recupera a linha de origem. Mudar o alvo cancela a proposta.
  Cada assunto tem sua preferência (`feedbackModes`). A movimentação dos
  cards usa `meproFlow` separadamente. A escolha prepara uma mudança e
  `InlineConfirm` apresenta alcance, consequências ou retorno ao padrão
  antes de aplicar. Quando, Onde e Ação ocupam a moldura ao criar ou editar
  uma regra. O diálogo protege o rascunho. Simular só usa exemplos locais.
  Criações e cópias começam desligadas. A definição ativa exige desligar
  antes de editar.
- **Relatórios** mantém os filtros de cada recorte acima do resultado privado.
  A atividade só mostra tipo, hora e estado dessas leituras.
- **Pausar tudo:** a chave fica no Rust (`automation_pause.rs`) e é conferida de novo antes de
  cada efeito. Na tela, `useAutomationPause().held` vale também enquanto a leitura não chegou.
  Automação nova precisa respeitar as duas pontas. A lateral mostra "pausadas".
- **Atividade:** lê o histórico e as propostas que já existem; "Aguardando você" leva a
  Precisa de você. Não decide nada ali.
- **Diálogos longos:** dividir em seções com `segmented` em vez de rolar.
  16 px entre grupos de campos.
- **Configurações (`SettingsDialog`, `SettingRow`, `styles/settings.css`):** página com
  o cabeçalho das outras (Voltar ao lado do título, ou Esc) e sete seções à esquerda:
  Geral, Agentes e perfis, Prompts, Projetos e worktrees, Conexões, Atalhos, Suporte.
  Cada mudança salva na hora; só Prompts tem Salvar, e sair de lá com texto não salvo
  pergunta antes. Quem precisa de uma conexão abre direto em Conexões (`openSettings`).
- **Linha de configuração (`Row`):** nome à esquerda, controle à direita, só um traço
  embaixo, sem cartão. `hint` é para o que muda a escolha; o resto vai em `tip`. O que
  precisa de formulário (perfil, conexão, relato) abre embaixo da própria linha, no
  botão que vira "Fechar". O modo de uma automação nunca se repete aqui: a linha leva a
  Automações.
- **Configuração inicial (`Onboarding`):** mesma página das Configurações, com as etapas
  no menu e as ações no rodapé. O botão principal fica sempre à vista, à direita. Um
  botão só é explicado quando está na tela.
- **Tarefas (`Tasks`, `TasksNow`, `TaskCard`, `TasksRail`, `styles/tasks.css`):** o trabalho
  com o Claude de relance. **Tarefas mostra, Precisa de você resolve:** nada aqui responde
  um pedido; o botão **Resolver** abre a fila já naquela tarefa. Ficam só as ações de um
  clique: Revisar e abrir MR (leva às Alterações), Fazer merge, Retomar, Arquivar, Começar.
  - **Cartões e Lista** usam o mesmo recorte, seleção, ordem e agrupamento.
    A janela começa em Cartões e lembra a escolha em `sessionStorage`. Na volta,
    preserve a busca, o grupo e a rolagem. Devolva o foco ao controle de origem,
    à mesma tarefa se ela mudou de lugar ou ao botão do grupo recolhido.
  - **Desde ontem** resume novidades desde a última visita. A faixa expansível
    reúne Agora, a fila de pendências e Depois do merge. Abra um bloco por vez.
    O aviso de retorno do QA continua visível com a faixa fechada. Para você
    revisar e Para começar têm blocos próprios quando há itens.
  - **Agrupar por** permite Etapa, Projeto e, no ME.Maestro, PDD e história.
    As etapas vêm de `lib/taskList.ts`, que usa `deliverySteps`, `taskState` e
    `decisionQueue`. Depois do merge reúne as entregas integradas, inclusive
    devoluções de QA com merge confirmado. Um card reaberto volta para
    Desenvolvendo. Com busca ou filtro, as entregas aparecem no recorte como
    cartões ou linhas, uma vez por tarefa. Arquivadas mantém histórico por projeto.
- **Cartão ou linha de tarefa** mostra projeto, tempo, título, motivo e ação
  principal. O título abre a tarefa. Mais ações dá acesso ao agente, a Opinião
  ou a Alterações conforme a etapa, além dos links do card e do pedido.
  - **Pedido aberto** mostra CI, Comentários, Aprovação e Merge em `CrTrack`.
    CI e Comentários abrem o trecho correspondente no Resumo da sessão. Se
    houver um build da revisão atual, Mais ações também abre o build diretamente.
    Aprovação e o número abrem o detalhe interno. O ponto Merge só abre o
    provedor. Fazer merge continua sendo um comando separado.
  - **Sem pontos**, o menu preserva os destinos disponíveis de CI e Comentários
    e, na faixa compacta, o detalhe do pedido integrado. Sem pedido, mantenha
    Alterações. Resolver abre a pendência na fila.
  Em Tarefas, Precisa de você e na tarefa, até 1140 px de janela, use o trilho da lateral.
  Abrir ou redimensionar a lateral nesse modo preserva as preferências das demais telas.
- **Escolha entre várias num botão (`PickMenu`):** agrupar e filtrar por PDD ou projeto.
  Mostra a escolha no próprio botão; até três opções curtas, prefira `.segmented`.

## Estados de tela

Toda área precisa dos quatro:

- **Vazio:** título curto + uma frase + uma ação (`.empty`). Não mostre
  contadores zerados nem faixas vazias.
- **Carregando:** texto discreto ("Lendo o repositório…") ou `prep-spinner`;
  nada de tela em branco.
- **Erro:** diga o que falhou e o que fazer, em `.error`/`.warning`.
- **Muito conteúdo:** nomes longos cortam com reticências e mostram o texto
  inteiro no `title`; listas rolam dentro da própria área.

## Movimento

Animações curtas (≤ 150 ms) e só para dar retorno. Tudo que gira ou se move
para com `prefers-reduced-motion: reduce`.

## Texto

Português do Brasil, frases curtas, verbo no início das ações ("Abrir sessão",
"Copiar o nome da branch"). Sem jargão interno na interface.

O nome do app vem da edição (`EDITION.name` em `src/lib/edition.ts`: Maestro ou
ME.Maestro); não escreva "Maestro" solto na tela. Coisas da ME (ME.PRO, meweb)
só aparecem na edição ME ou quando a pessoa já configurou.

## Conferir a tela

`npm run dev` (ou `npm run dev:me`, para o ME.Maestro) e abra `http://localhost:1420/dev/preview.html`: a interface roda
no navegador com projetos de exemplo, sem o Tauri. No console, `preview.task(...)`,
`preview.activity(...)` e `preview.usage(...)` criam sessões e mudam o estado
(veja `dev/mock.ts`). Para Opinião, use `?opinion=request` ou `?opinion=partial`.
Rode `node scripts/opinion-preview.mjs --personal` com a prévia pessoal e
`node scripts/opinion-preview.mjs` com a ME. A simulação não chama agentes.
Antes de abrir um PR visual, confira os itens abaixo.

- [ ] Só tokens, nenhuma cor/tamanho/espaço solto novo
- [ ] Os três temas conferidos
- [ ] Hover pelo padrão (camada `--hover`), nada de fundo trocado à mão
- [ ] Tab percorre tudo, com foco visível; Esc fecha diálogos e menus
- [ ] Ícones com `aria-label` e dica
- [ ] Vazio, carregando, erro e nomes longos testados
- [ ] Print no PR (antes/depois)

## Movimento

Movimento só onde há trabalho acontecendo, e tudo some com
`prefers-reduced-motion`:

- `.meter` (barras que sobem e descem): tarefas trabalhando, na lateral e em Tarefas.
- Mantenha estável o cartão de autorização da tarefa. O brilho lento
  (`glow-attention`) continua nos cartões de perguntas do chat.
- A linha do tempo da tarefa também usa `.meter` para execução.
