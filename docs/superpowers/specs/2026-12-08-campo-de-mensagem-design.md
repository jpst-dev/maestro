# Campo de mensagem do chat no estilo do Orca (parte 3)

Status: para aprovação · 2026-12-08 · branch feat/chat-maestro

## Intenção

O campo de mensagem do modo chat deve ficar mais bonito e mostrar mais coisas, como no Orca: o modo de acesso, o modelo e o esforço ficam à mão dentro da própria caixa, e dá para trocar cada um com um clique. A pessoa entende de relance como o Claude está configurado naquela aba e muda sem abrir o terminal. Ver também a memória "UX clara": entender o que acontece, onde está e o que é cada coisa.

## Objetivos

1. Caixa mais alta, com cantos arredondados, e os controles numa linha embaixo do texto.
2. **Menu de modo** com ícone: Pedir aprovação, Aceitar edições, Planejar, Aprovar por mim (auto) e Acesso total. Um clique troca direto para o modo escolhido.
3. **Menu de modelo e esforço** dentro da caixa, com o visual do Orca: os modelos com uma linha de descrição e o esforço numa fileira de botões.
4. **+** para anexar arquivos e imagens.
5. **Colar imagem** (Ctrl+V) vira anexo.
6. **↑/↓** traz de volta as mensagens que você já mandou nesta conversa.
7. **Ctrl+F** busca no texto da conversa.
8. Botão redondo de enviar, que vira parar enquanto o Claude trabalha.

## Fora do escopo (decidido com o usuário)

- Fila de mensagens no app: a fila do próprio terminal continua como está.
- Pasta e branch embaixo da caixa: o topo da aba já mostra.
- Microfone.
- Agent SDK: o app continua no terminal (PTY). As trocas vão como teclas e comandos, como já é hoje.

## Anti-objetivos

- Trocar de modo sem a pessoa ver o resultado. O chip mostra o modo que o terminal confirmou, não o que se esperava.
- Mostrar a mesma informação duas vezes na aba.
- Um Enter ou atalho do campo disparar algo num cartão de permissão. Os cartões da parte 1 continuam no lugar do campo enquanto houver pedido.

## Texto de ajuda

- Parado: `Responda ao Claude…  ( / comandos · @ arquivos )`. Sai o "Shift+Enter quebra linha", a pedido do usuário. O Shift+Enter continua funcionando.
- Trabalhando e com cartão: os textos de hoje continuam.

## Como ficam as peças

```
┌───────────────────────────────────────────────────────┐
│ [img.png ✕] [src/app.ts ✕]          ← anexos, se houver │
│ Responda ao Claude…  ( / comandos · @ arquivos )      │
│                                                       │
│ (+) (🛡▾)                  ◔ 54%  Opus 5.5 Alto ▾  (↑) │
└───────────────────────────────────────────────────────┘
```

### Menu de modo

**Como o Claude Code alterna os modos** (Claude Code 2.1.339, testado num terminal de verdade em 08/12):

- Cada Shift+Tab avança um modo, e o rodapé do terminal mostra o modo atual:
  - `⏸ manual mode on` (default)
  - `⏵⏵ accept edits on` (acceptEdits)
  - `⏸ plan mode on` (plan)
  - `⏵⏵ auto mode on` (auto)
  - `⏵⏵ bypass permissions on` (bypassPermissions)
- Sessão comum: manual → aceitar edições → planejar → auto → manual.
- O "bypass" só entra no ciclo se a sessão abriu com ele: bypass → auto → manual → aceitar edições → planejar → bypass.
- Trocar de modo não faz nada sozinho: só vale para o próximo pedido. Por isso dá para dar a volta no ciclo com segurança.

**Como o app troca:**

1. O app aperta Shift+Tab, espera o terminal redesenhar e lê o rodapé. Repete até chegar no modo escolhido, no máximo 6 vezes.
2. Se o modo não aparecer em uma volta inteira, o app avisa com o texto "Este modo não está liberado nesta sessão". Isso acontece, por exemplo, com "Acesso total" numa sessão aberta sem ele. Uma volta inteira devolve o terminal ao modo do começo.
3. O chip passa a mostrar o modo lido no rodapé, e não o modo esperado.

**Como o menu aparece:**

- Botão só com o ícone do modo atual e uma seta.
  - "Acesso total" usa a cor de aviso, como no Orca.
  - A dica (tooltip) mostra o nome do modo e "Shift+Tab".
- Lista com ícone e nome de cada modo e uma bolinha no atual. O menu abre para cima.
- Fica desabilitado com o status `input` (há uma caixa de permissão no terminal: o Shift+Tab ali faz outra coisa) e com o status `exited`.
- Shift+Tab no campo continua avançando um passo, com o mesmo cuidado: o chip mostra o rodapé lido.

**De onde vem o modo atual:**

- O `permissionMode` dos hooks, como hoje.
- Com a visão chat na tela, o app também lê o rodapé do terminal no mesmo ritmo do laço que já procura caixas de permissão (400 ms). Assim um Shift+Tab dado na visão terminal aparece no chip.
- Quando o modo lido é diferente do guardado, ele vai para o `permissionMode` da sessão, pelo App. Assim, ao reabrir o app, a sessão volta no modo que estava de fato (`restore.ts` usa esse campo). (Decisão minha.)
- Em `MODE_LABEL`, entra `auto: "Aprovar por mim"`, e `default` e `bypassPermissions` passam a "Pedir aprovação" e "Acesso total".

### Menu de modelo e esforço

- Ele substitui o visual do `ModelMenu.tsx` e continua sendo um componente só, usado aqui e no topo do terminal.
- Abre para cima, a partir do campo.
- Modelos: uma linha por modelo, com o nome e uma descrição curta em português e um ✓ no atual.
  - Opus: "Para trabalho complexo e do dia a dia".
  - Sonnet: "Mais eficiente para tarefas simples".
  - Fable: "Para os desafios mais difíceis".
  - Haiku: "O mais rápido para respostas curtas".
- "Esforço": uma fileira de botões (Baixo, Médio, Alto, Muito alto, Máximo), com o atual destacado.
- A troca continua por `/model` e `/effort`, e continua bloqueada com o aviso atual enquanto o Claude trabalha.
- Saem "Padrão da conta" e "Padrão do modelo", que quase não são usados. Os padrões continuam nas Configurações. (Decisão minha.)
- Sem busca, porque são só 4 modelos, e sem "Rápido", porque o app não tem como saber se ele está ligado. (Decisões minhas.)

### Sem informação repetida

Na visão chat, o topo da aba deixa de mostrar o menu de modelo e a barra de contexto, porque o campo já mostra os dois. A visão terminal continua igual. (Decisão minha, pela regra "um ou outro" que o usuário deu para pasta e branch.)

### Anexos (+ e colar)

- **+** abre o seletor de arquivos do sistema (`@tauri-apps/plugin-dialog`, já instalado). Ele começa na pasta da sessão e aceita vários arquivos.
- **Colar imagem:** o app grava a imagem num arquivo e ela vira um anexo.
  - O arquivo fica numa pasta temporária do app, separada por sessão. É preciso um comando Rust novo que recebe os bytes e devolve o caminho.
  - O texto colado continua sendo colado normalmente.
- Os anexos aparecem como chips acima do texto, com miniatura para imagens, nome do arquivo e ✕.
- Ao enviar, cada anexo entra no fim da mensagem como `@caminho`.
  - O caminho é relativo à pasta da sessão quando o arquivo está dentro dela; fora dela, vai absoluto.
  - Caminho com espaço vai entre aspas: `@"pasta com espaço/a.png"`.
  - Testado no Claude Code 2.1.339 em 08/12. Ele lê sozinho o arquivo citado com `@`, incluindo imagem, caminho com espaço entre aspas e caminho absoluto fora da pasta da sessão. Não aparece pedido de permissão, porque a leitura é do próprio Claude Code e não da ferramenta Read. Por isso as imagens coladas podem ficar na pasta temporária do app.
- Os anexos ficam no rascunho da aba, como o texto. Enviar limpa os dois.

### ↑/↓: mensagens anteriores

- ↑ com o campo vazio, ou com o cursor no começo do texto, traz a mensagem anterior. ↓ volta, e depois da última volta ao rascunho.
- As mensagens vêm da própria conversa (as mensagens do usuário que o chat já mostra), sem guardar nada novo.
- Não age com o menu de `/` ou de `@` aberto.

### Ctrl+F: buscar na conversa

- Vale só com a visão chat na tela.
- Abre uma barra pequena no canto superior da conversa, com o campo de busca, "3 de 12", setas, Enter (próxima), Shift+Enter (anterior) e Esc para fechar.
- Destaque com a CSS Custom Highlight API (`CSS.highlights`). Ela não mexe no DOM das mensagens. O resultado atual ganha outra cor e rola para a tela.
- Busca o texto que está na tela. O que está dentro de detalhes fechados de ferramentas fica de fora. (Decisão minha: abrir tudo para buscar poluiria a conversa.)
- Sem diferenciar maiúsculas de minúsculas e acentos.

### Botão enviar/parar

- Redondo, com 36px.
- Na cor de destaque quando dá para enviar, apagado quando não dá.
- Enquanto o Claude trabalha e o campo está vazio, vira parar, como hoje (Esc).

## Restrições

- Nada de dependência nova: o seletor de arquivos já existe e o destaque é do navegador.
- Os testes (vitest, tsc, cargo test) rodam a cada tarefa, e o visual é conferido na prévia `ui-me` (`dev/preview.html`).
- Os cartões de permissão (parte 1) não mudam. Eles continuam no lugar do campo.

## Abordagens consideradas

- **Usar o terminal como hoje (escolhida).** Os menus mandam teclas e comandos, e o app lê o terminal para confirmar. Funciona com a assinatura atual e mantém o terminal como recurso de reserva.
- **Agent SDK.** Teria `setModel` e `setPermissionMode` diretos, mas exige chave de API, e o usuário decidiu ficar no terminal por enquanto. Os componentes visuais servem para os dois caminhos: só muda a função que aplica a troca.
- **Saber o modo pelo ciclo, sem ler a tela.** Contar quantos Shift+Tab são necessários a partir do modo atual. É frágil, porque o ciclo muda conforme a sessão (bypass, auto liberado ou não). Descartada.

## Fica para quem implementar

- Os nomes de componentes e funções e onde cada um mora.
- Os ícones de cada modo: SVGs no `Icons.tsx`, no estilo dos que já existem.
- O tempo de espera entre um Shift+Tab e a leitura do rodapé.
- A pasta temporária exata das imagens coladas e quando limpá-la.
