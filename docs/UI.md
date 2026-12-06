# Guia de UI do Maestro

Regras para toda tela nova ou mudança visual. Se uma regra atrapalhar, mude o
guia no mesmo PR e explique o porquê.

## Princípios

1. **Projeto à primeira vista.** Cor + sigla do projeto aparecem em todo lugar
   que mostra uma sessão (barra lateral, aba, cabeçalho, quadro). É a razão de
   existir do app; nada pode competir com isso.
2. **A atenção vai para o que precisa de você.** Só "Precisa de você" (âmbar) e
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

## Tokens (em `src/styles.css`, `:root`)

Use sempre a variável, nunca a cor ou o tamanho soltos.

| Grupo | Tokens | Uso |
| --- | --- | --- |
| Superfícies | `--bg-deep` `--bg` `--panel` `--raised` `--selected` | do fundo para a frente: barra do app → terminal/campos → painéis → hover → selecionado |
| Bordas | `--border` `--border-strong` | divisórias / contorno de campo e botão |
| Texto | `--text` `--text-secondary` `--muted` | principal / resumo / metadados. `--faint` só em ícone, nunca em texto |
| Ação | `--accent` `--accent-ink` `--accent-soft*` | foco, link, botão principal, item escolhido |
| Estados | `--working` `--attention*` `--danger*` `--success*` `--merged` `--exited` | sempre com forma ou texto junto (ver abaixo) |
| Raio | `--radius-sm` 6 · `--radius` 8 · `--radius-lg` 12 | controle pequeno / botão, campo, cartão / diálogo |
| Fonte | `--font-ui` `--font-mono` | interface / branch, caminho, atalho, código |
| Tamanho | `--text-xs` 11 · `--text-sm` 12 · `--text-md` 13 · `--text-lg` 16 · `--text-xl` 22 | metadado / secundário / corpo / título de área e de diálogo / estado vazio. Campos herdam 14 do `:root`. Nada fora da escala |

Cores de projeto ficam em `PROJECT_COLORS` (`src/lib/projects.ts`). Texto sobre
a cor do projeto usa `--bg`.

Fontes do sistema, sem empacotar nada (app leve): Segoe UI Variable/Segoe UI no
Windows, San Francisco no macOS; Cascadia Mono no código, igual ao terminal.

O editor (`src/components/code/editor.ts`) usa `var(--token)` no tema do
CodeMirror e o terminal (`src/lib/terminals.ts`) lê os tokens com
`getComputedStyle`; mudar um token muda os dois. Só as cores de realce de
sintaxe são uma paleta à parte.

## Cor e estado

- **Nunca só cor.** Cada estado tem forma própria (`StatusIcon`): arco girando,
  "?", "!", ✓, círculo vazado, quadrado. Rótulo em `aria-label`/`title`.
- **Contraste mínimo (WCAG AA):** texto 4,5:1 (todos os tokens de texto passam
  sobre `--raised` e `--selected`); ícones e bordas que informam algo 3:1.
- **Fundo suave + texto claro** para etiquetas de estado (`--x-soft` +
  `--x-text`). Cor cheia só para o botão principal e para o ícone de estado.

## Componentes

- **Botões:** `btn-accent` = a ação principal da tela (no máximo uma por área);
  `btn-primary` = ação comum; `btn-ghost` = secundária; `btn-danger` = destrutiva,
  sempre com confirmação. Alturas: 40 (diálogo), 28–30 (`btn-small`, barras).
- **Botão de ícone:** `icon-btn`, 28×28 (34×34 no cabeçalho da sessão), ícone
  do Lucide exportado em `Icons.tsx` (lucide.dev; nada de SVG desenhado à mão) (nunca caractere como ⇤ ↻ ×), `aria-label` obrigatório e
  `data-tip` com o nome da ação e o atalho. `data-tip-side="left"` em colunas
  encostadas na direita, `"below-start"` à esquerda da tela.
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
- **Abas de sessão:** sigla colorida em todas; a faixa superior na cor do
  projeto só na aba escolhida, que se funde ao cabeçalho. O × aparece no hover e
  na escolhida. Abas além da largura: sombra na borda, roda do mouse rola na
  horizontal, e a escolhida sempre rola para a vista.
- **Cabeçalho da sessão:** duas linhas: título + resumo; depois card · projeto ·
  branch · pasta · MR. O estado não se repete aqui (já está na aba e na lateral).
- **Diálogos longos:** dividir em seções com `segmented` (ex.: Configurações:
  Geral, Integrações, Atalhos) em vez de rolar. 16 px entre grupos de campos.
- **Quadro:** raias no estilo do agent-orchestrator (Trabalhando, Precisa de
  você, Em revisão, Pronto para merge, Mergeado só quando tiver cartão). A cor
  da raia aparece só no ponto, no nome em caixa alta e num brilho suave no
  topo; o cartão é neutro e leva a sigla do projeto. O rótulo de estado do
  cartão é ponto + texto (nunca só o ponto). Raias vazias ficam estreitas; as
  com cartões dividem o resto. Lógica em `src/lib/board.ts` (`cardStatus`).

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

## Conferir a tela

`npm run dev` e abra `http://localhost:1420/dev/preview.html`: a interface roda
no navegador com projetos de exemplo, sem o Tauri. No console, `preview.task(...)`,
`preview.activity(...)` e `preview.usage(...)` criam sessões e mudam o estado
(veja `dev/mock.ts`). Antes de abrir um PR visual, confira:

- [ ] Só tokens, nenhuma cor/tamanho solto novo
- [ ] Tab percorre tudo, com foco visível; Esc fecha diálogos e menus
- [ ] Ícones com `aria-label` e dica
- [ ] Vazio, carregando, erro e nomes longos testados
- [ ] Print no PR (antes/depois)
