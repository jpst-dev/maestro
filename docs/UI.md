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
   que mostra uma sessão (barra lateral, aba, cabeçalho, quadro). É a razão de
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
| Raio | `--radius-xs` 4 · `-sm` 6 · `--radius` 8 · `-lg` 12 · `-pill` | dentro de controle / controle pequeno / botão, campo, cartão / diálogo, raia / etiqueta |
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
| Padding horizontal de cabeçalho de área (sessão, quadro) | `--space-5` (20) |
| Diálogo | `--space-6` (24) nas bordas, `--space-4` (16) entre grupos de campos, `--space-6` antes das ações |
| Rótulo → campo / campo → dica | `--space-2` (8) / `--space-1` (4) |
| Entre blocos de uma coluna (projetos, raias, cartões) | `--space-3` (12) |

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

- **Esqueleto:** barra lateral e faixa de cima sobre `--bg-deep`; o resto é
  um painel central só (`.center-panel`, `--panel`, borda de 1 px, raio
  `--radius-lg`, 8 px de folga até a borda da janela). O quadro e as sessões
  trocam dentro desse painel; a barra lateral nunca some. Na página da tarefa e em
  Precisa de você o painel encosta na borda da janela e a faixa de cima some.
- **Barra lateral:** arraste a divisória (220 a 480 px); soltar abaixo de
  160 px recolhe para um trilho de 56 px com a sigla, o número do card (ou as
  iniciais do título) e o estado de cada
  sessão. Ctrl+Shift+L (⌘L) ou o botão no topo da barra alterna. Duplo clique na
  divisória volta a 280 px; setas mexem 16 px (Shift: 64). As sessões vêm
  agrupadas por trabalho: PDDs (aba maestro, abas diretas e histórias, com o
  progresso do dev) e Bugs; as demais ficam no projeto delas, na seção Projetos
  embaixo, com as subtarefas sob a aba mãe. Projetos e a seção recolhem. O
  trilho segue a mesma ordem.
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
  lateral); `.segmented-sm` para barras (Sessões/Quadro, Arquivos/Alterações).
- **Dicas:** `data-tip` em controles (aparece em 0,3 s, no tema do app);
  `title` só para mostrar o texto inteiro de algo cortado com reticências.
- **Menus:** `ActionMenu`. Ação destrutiva por último, depois de um separador,
  em vermelho e com o atalho à direita.
- **Diálogos:** `<dialog>` com `.dialog`; título em `h2`; ações à direita,
  principal por último; Esc cancela. Opções avançadas recolhidas em
  `details.advanced`.
- **Integrações:** uma linha por serviço (`Integration` em SettingsDialog):
  nome, para que serve em poucas palavras, estado com bolinha + texto e um
  botão que abre os detalhes embaixo. Detalhes: o jeito mais fácil de conectar
  primeiro; servidor próprio e MCP em "Avançado".
- **Campos:** rótulo acima, dica abaixo (`.hint`, `--muted`), "[Opcional]" no
  rótulo quando for o caso. Erro em `.error` logo acima das ações.
- **Barra lateral:** de cima para baixo: marca e botão de recolher, Nova tarefa
  ao lado da busca (Ctrl+Shift+K; acha por título, branch, chave ou projeto, sem
  ligar para acento), linhas Precisa de você (com a contagem) / Quadro /
  MRs (contagem cinza: `.nav-count[data-calm]`, não pede nada) / Automações e as seções PDDs, Bugs e Projetos. Regra: se a aba é de um PDD ou Bug, está lá (maestro, abas
  diretas e histórias); senão, no projeto dela, com as subtarefas recuadas sob
  a aba mãe. Cada projeto combina sigla de 18 px e nome. As ações aparecem
  ao passar o mouse ou navegar com Tab. A sessão selecionada tem fundo
  `--selected` e um traço azul à esquerda. A primeira linha traz o título
  sem repetir a chave ou o projeto (`displayTitle`). A segunda mostra a
  chave e a atividade. Quando várias sessões exibiriam todas “agora”, esse
  tempo fica reservado ao leitor de tela. Com tempos diferentes, todos
  aparecem. Configurações e uso do plano ficam na faixa de status.
- **Faixa de status (embaixo, de ponta a ponta, 28 px):** engrenagem das
  Configurações, "Uso do plano" com 5 h e Semana (barra de 48 px, % e "· reinicia
  às…"; cor por faixa: neutra até 70%, `--attention` até 90%, `--danger` acima;
  a dica traz o reinício exato e quando o número foi lido) e, à direita, quantas
  sessões estão trabalhando (o modelo fica nos Detalhes e na Conversa). Igual com a
  barra lateral aberta ou recolhida.
- **Página da tarefa:** cabeçalho, abas, conteúdo e Detalhes, sem margem em
  volta. O cabeçalho faz o papel da faixa de cima (`TaskHeader`, 64 px): arrasta
  a janela e guarda os botões dela. Mostra sigla, título, chave do card, projeto
  e o PDD ou Bug; à direita, a linha do tempo. Nenhuma ação importante fica ao
  lado dos botões da janela: elas vão na linha de baixo.
- **Linha do tempo (`DeliveryTrack`):** Código, MR, CI, Revisão, Merge e, com
  card do ME.PRO, QA. As etapas saem de `src/lib/deliverySteps.ts`, uma função
  pura que segue as regras do Quadro; não calcule etapa em outro lugar. Nota
  vazada = ainda não chegou; contorno = a vez dela; pulsando = andando; cheia =
  feita; com halo = pede você (âmbar para decidir, vermelho para falha, roxo
  para comentário). O motivo fica na dica. Cada etapa leva ao que existe nela.
  Sem espaço, só a etapa atual mostra o nome.
- **Abas da tarefa (`TaskTabs`, 42 px):** Conversa, Alterações, Terminal e
  Navegador; o Codex não tem Conversa e a aba maestro chama Alterações de
  Arquivos. Sublinhado de 2 px na escolhida; o número é de arquivos alterados
  e o ponto âmbar, de texto não salvo. As setas andam entre as abas e Enter
  abre. Ctrl+Tab / Ctrl+Shift+Tab trocam de aba; Ctrl+Shift+M alterna Conversa e
  Terminal; Ctrl+Shift+W (⌘W) fecha o terminal extra ou o arquivo na tela e, sem
  eles, a tarefa. À direita, um só próximo passo (`src/lib/nextAction.ts`),
  Detalhes e o menu "…". Trocar de aba nunca desmonta os terminais.
- **Terminal:** uma barra de 36 px com o terminal do agente e os abertos pelo
  "+" (Ctrl+Shift+\`). Ela existe também por baixo da Conversa, para o terminal
  não mudar de tamanho na troca.
- **Alterações:** à esquerda, Alterados (o que muda desde o último commit, com
  caixa para escolher o que entra) ou Todos (busca e árvore); à direita, uma
  diferença por arquivo (`DiffCard`) ou o editor com os arquivos abertos em
  abas; embaixo, a entrega (`ShipFooter`): mensagem, "Só commit" e "Abrir MR" ou
  "Commit e push". Nada é commitado sem a conferência do conteúdo
  (`useCommitCheck`): enquanto ela lê, falha ou fica velha, o botão não age.
- **Detalhes:** coluna à direita em qualquer aba (Ctrl+Shift+O, 264 a 480 px).
  Uma linha por fato: card, status, MR, PDD ou Bug, história, branch, base,
  pasta, modelo, perfil inicial, contexto, tempo e código. Valor que ainda não
  existe vira "—". Contexto a partir de 65% ganha "Compactar". Embaixo, seções
  que recolhem pelo título e ficam como você deixou: plano do agente, revisão e
  CI com builds, correção automática, arquivos em comum, arquivos da branch,
  atividade (com os terminais em segundo plano) e histórico. Janela com menos de
  1200 px começa sem os Detalhes; sem espaço ao lado, eles abrem por cima.
- **Precisa de você (`Inbox`):** página no lugar do conteúdo central, com o
  cabeçalho fazendo o papel da faixa de cima. A fila à esquerda e a pendência
  escolhida à direita (`InboxFocus`). Há uma fila só: a página lê
  `decisionQueue` + `composeInbox`, como a contagem da lateral, e usa os mesmos
  executores das outras telas; não calcule fila nem resposta em outro lugar.
  Tom, ícone e frase de cada motivo saem de `inboxLook`: âmbar decide, vermelho
  quebrou, roxo é gente falando, verde terminou. Botão de resposta leva
  `data-act`; o número ao lado sai da ordem na tela e a tecla aciona o mesmo
  botão. Depois da resposta sobe a próxima pendência e o foco vai para a linha
  dela, nunca para um botão. Com menos de 760 px, a pendência cobre a fila e
  "Fila" volta; escondida, nenhuma tecla responde por ela.
- **Páginas de lista (`MergeRequests`, `styles/lists.css`):** `PageHeader` com a
  marca do serviço (`Brand`), filtros com contagem, `.board-search` à direita e
  uma linha por item (`MrRow`). As colunas têm largura fixa para alinhar entre as
  linhas; ao estreitar somem Há, depois Build e Card. O título é o botão e o alvo
  dele cobre a linha (`::after`); o que tem ação própria fica por cima. Grupo,
  frases e tons saem de `lib/mrList.ts`, que só projeta `deliverySteps` e
  `nextAction`: não consulte nada nem calcule próximo passo na página.
- **Cards (`Cards`, `CardLine`, `CardPane`, `styles/cards.css`):** página de lista
  com o card aberto ao lado. Grupos, "status atrasado" e a árvore de PDD e
  história saem de `lib/cardList.ts`, que só projeta o que o app já leu;
  descrição e comentários são lidos no clique, um card por vez. Status é sempre
  o `StatusMenu`: a cor é a da etapa do card e ele só vira botão quando há tarefa
  aqui. Toda mudança passa por `useTaskMoves`. O rascunho do comentário fica no
  card ao trocar de linha ou de página. Com o card aberto a lista perde "No
  Maestro" e MR; com menos de 900 px o card cobre a lista e recebe o foco. O Esc
  fecha primeiro o card, depois a página.
- **Revisão de MR de colega (`ReviewSession`, `styles/review.css`):** mesmas peças
  da página da tarefa (`.task-header`, `DeliveryTrack`, `.task-tabs`, `.details`)
  e a mesma escolha de Detalhes abertos. Os arquivos ficam empilhados
  (`.review-file`, com `content-visibility` para diffs grandes); com menos de
  760 px a lista à esquerda vira "Ir para um dos N arquivos". Abaixo de 1200 px
  de janela os Detalhes abrem por cima, e o Esc fecha primeiro eles, depois a
  revisão. "Só você vê" fica sempre à vista.
- **Diálogos longos:** dividir em seções com `segmented` em vez de rolar.
  16 px entre grupos de campos.
- **Configurações:** página no lugar do conteúdo central (as sessões seguem
  rodando), seções à esquerda com "Voltar" (ou Esc). Cada mudança salva na
  hora; não há Salvar/Cancelar. Abre em Geral (Tema, abas ao abrir, avisos).
- O **Quadro** reserva mais largura para “Precisa de você” quando há
  pendências. O fundo âmbar identifica quem aguarda resposta. Resultados
  e falhas mantêm rótulos e sinais de revisão. As raias Parada e Mergeado
  aparecem quando têm sessões. Começam recolhidas com contagem se houver
  trabalho nas demais raias. Cada escolha de expansão fica salva. Um
  pedido de resposta mantém a raia aberta até sair desse estado.
  Ao filtrar, as raias vazias saem do quadro comum. A visão por histórias
  do PDD preserva as colunas alinhadas entre histórias. A classificação
  continua em `src/lib/board.ts` (`cardStatus`).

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
(veja `dev/mock.ts`). Antes de abrir um PR visual, confira:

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

- `.meter` (barras que sobem e descem): sessões trabalhando, na faixa de status.
- Brilho lento (`glow-attention`) no cartão que precisa de você, no chat e no quadro.
- Nota da etapa em andamento, na linha do tempo da tarefa.
- Quadro: uma luz corre na base do card que está trabalhando.
