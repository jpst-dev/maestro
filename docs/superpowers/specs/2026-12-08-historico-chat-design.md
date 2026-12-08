# Barrinhas de histórico no chat

Data: 2026-12-08 · Status: aprovado pelo usuário (desenho curto)

## Por quê

Em conversas longas, achar uma pergunta antiga exige rolar e ler. O Orca e o app do Claude mostram uma coluna de tracinhos, um por pergunta, com prévia ao passar o mouse; o usuário quer o mesmo no ME.Maestro.

## O que é

- Só no modo Chat: o terminal é uma grade de texto sem separação de mensagens.
- Coluna de tracinhos na borda direita do chat, ao lado da barra de rolagem, centralizada na altura. Um tracinho por mensagem do usuário (`ChatItem` de `kind: "user"`); comandos (`/compact`, `!`) e avisos não entram.
- O tracinho da pergunta que está na tela fica mais longo e mais claro.
- Ao passar o mouse (ou focar pelo teclado): cartão com a pergunta e o começo da resposta do Claude (primeiro texto do Claude depois dela), cada um em até 2 linhas.
- Clique: rola até a pergunta.
- Aparece só com 2 perguntas ou mais. Com muitas, os tracinhos se juntam para caber (até 60% da altura).

## Não objetivos

- Nada no terminal. Sem busca, sem atalho de teclado novo.

## Abordagens

Uma só fazia sentido: derivar as marcas dos itens que o chat já monta (`buildChat`) com uma função pura, e desenhar com CSS (cartão por `:hover`/`:focus-visible`, sem estado). Descartado: ler posições do terminal (não há fronteira de mensagem) e um minimapa do conteúdo inteiro (mais pesado, não é o que foi pedido).

## Decisões minhas

- Mensagem só com imagem vira "1 imagem" / "N imagens" no cartão.
- A resposta no cartão perde crases, asteriscos e cerquilhas do markdown e é cortada em 300 caracteres.
- "Na tela" = a última pergunta cujo topo já passou de um terço da altura visível.
