# Cartões interativos no chat (aprovação, pergunta, plano)

Data: 2026-12-08 · Status: aprovado

## Por quê

O usuário gostou dos botões interativos do chat do Orca. No nosso, quando o Claude pede aprovação ou faz uma pergunta, o cartão do chat lê a caixa do terminal e responde simulando teclas: dá certo para "Sim/Não", mas não manda bilhete junto com a recusa, não responde direito perguntas de múltipla escolha e quebra quando a tela do terminal muda de formato.

É a parte 1 de 3 da melhoria do chat atual (2: status e mensagens, com ajuste de fonte e formatação; 3: campo de mensagem). O modo pelo SDK de agentes ficou para depois (questão de cobrança/regra de uso do login do plano).

## O que o teste mostrou (2026-12-08, Claude Code 2.1.339, Windows)

O hook `PermissionRequest` por HTTP pode ficar segurando a resposta enquanto o app decide:

- A caixa de aprovação aparece normal no terminal enquanto o hook espera; o terminal não trava.
- O app devolvendo `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` fecha a caixa do terminal e a ferramenta roda ("Allowed by PermissionRequest hook").
- `behavior: "deny"` com `message` não roda a ferramenta e o Claude lê o bilhete como motivo.
- Respondendo no terminal com o hook ainda esperando, vale a resposta do terminal; a resposta tardia do app é ignorada.
- `AskUserQuestion`: `allow` com `updatedInput` = a entrada original + `answers: {"<pergunta>": "<rótulo>"}` responde a pergunta ("Which color do you prefer? → Azul").
- O corpo do hook traz `tool_name`, `tool_input`, `permission_mode` e, quando há, `permission_suggestions` (regras que o terminal ofereceria em "não perguntar de novo"). Não traz o id da chamada da ferramenta.

Conferido na implementação (mesmo dia e versão):

- `allow` com `updatedPermissions` `addRules` e `destination: "session"`: a segunda chamada igual (`mkdir dois` depois de `mkdir um`, regra `Bash(mkdir:*)`) roda sem pedir de novo.
- `deny` com `interrupt: true`: o terminal mostra "Interrupted · What should Claude do instead?" e o Claude para e espera.
- `ExitPlanMode`: o Claude Code ignora a resposta do hook, tanto `allow` simples quanto `allow` + `setMode`; a caixa "Ready to code?" continua esperando no terminal. **O plano fica no cartão antigo nesta entrega** (item 9 sai).
- Comandos só de leitura (ex.: `echo`) não pedem permissão e não chegam ao hook.

## Regra

**Quem responder primeiro vale.** O chat e o terminal mostram o mesmo pedido ao mesmo tempo; nenhum dos dois trava o outro.

## O que muda

### Backend (Rust)

1. **Segurar o pedido.** No servidor local (`mcp.rs`, rota `/hook/<sessão>`), um evento `PermissionRequest` continua sendo registrado como hoje (`append_event`) e, além disso, fica guardado numa lista de pedidos abertos, com um id novo. O app avisa a tela (evento `chat://permission` com id, sessão, `tool_name`, `tool_input`, `permission_suggestions`) e a resposta HTTP espera.
2. **Responder.** Comando `permission_respond(id, decision)`: monta `hookSpecificOutput` com a decisão que veio da tela e responde o HTTP guardado. A tela manda só a parte `decision` (`behavior`, `message`, `updatedInput`, `updatedPermissions`, `interrupt`).
3. **Soltar sem decidir** (resposta vazia, o terminal segue sozinho), avisando a tela com `chat://permission-closed`. Os pedidos abertos são uma lista por sessão (subagentes podem pedir vários ao mesmo tempo), e cada um é solto só quando:
   - a tela diz que ele já foi resolvido no terminal (comando `permission_release(id)`; ver item 12a);
   - a rodada acabou (`Stop`, `StopFailure`, `UserPromptSubmit`) ou a sessão terminou (`SessionEnd`, processo saiu): solta todos da sessão;
   - passou o tempo máximo.
   Outros eventos (`PreToolUse`, `PostToolUse`, `SubagentStart/Stop`, outro `PermissionRequest`) não soltam nada: o `PostToolUse` é assíncrono e pode chegar fora de ordem, e um subagente pode pedir enquanto outro espera.
4. **Tempo máximo.** O hook `PermissionRequest` passa de 5 s para 3600 s na configuração (`hooks_settings`); o app solta sozinho um pouco antes (3590 s). Os outros hooks ficam com 5 s.
5. Sem o servidor local (quando ele não sobe, os hooks caem para o comando de anexar em arquivo), nada é segurado e vale o caminho antigo.

### Tela (React)

6. **Onde fica:** o cartão aberto ocupa o lugar do campo de mensagem, na base do chat (como no Orca e no agent-orchestrator), não no meio da conversa. Ganha o foco quando aparece na aba ativa. Um link "Responder no terminal" troca para o Terminal.
7. **Aprovação de ferramenta** (qualquer `tool_name` exceto os dois abaixo):
   - título pelo tipo: "Rodar este comando?", "Editar este arquivo?", "Criar este arquivo?", "Usar <ferramenta>?" (reaproveitar `describeTool`);
   - o comando ou o caminho em fonte mono, até 3 linhas, com "Ver tudo";
   - botões: **Permitir** (principal, Enter) · **Permitir nesta sessão** (só quando há `permission_suggestions`; manda essas regras com `destination: "session"`, para não gravar nada nas configurações; a dica mostra a regra) · **Recusar** (Esc);
   - **Recusar** sem texto faz o mesmo que o "No (esc)" do terminal: `deny` com `interrupt: true`, e o Claude para e espera você;
   - campo "Ou diga ao Claude o que fazer em vez disso…": com texto, os três botões viram um só, **Recusar e enviar** (Enter), que manda `deny` com o texto em `message` e sem `interrupt`, para o Claude seguir usando o bilhete. Esc dentro do campo limpa o texto.
8. **Pergunta** (`AskUserQuestion`):
   - uma pergunta por vez, com "1 de N" e setas quando há mais de uma; o `header` aparece como etiqueta;
   - opções em blocos numerados (1–9 escolhem pelo teclado), com a descrição embaixo; a opção cujo rótulo termina em "(Recommended)" ou "(Recomendado)" ganha a etiqueta **Recomendada**;
   - `multiSelect`: blocos com marcação, vários escolhidos;
   - campo **Outra** para resposta livre;
   - rodapé: **Voltar** · **Próxima** / **Enviar** (Enter); **Cancelar** (Esc) manda `deny` com `interrupt: true` (o Claude para, como o Esc no terminal);
   - ao enviar: `allow` com `updatedInput` = `tool_input` + `answers` (pergunta → rótulo; vários rótulos juntos por ", "; "Outra" → o texto escrito).
9. **Plano** (`ExitPlanMode`):
   - título "Plano para aprovar", plano em markdown (até ~14 linhas, "Ver tudo"), como o cartão de plano atual;
   - botões: **Aprovar e aceitar edições** (allow + `setMode acceptEdits`, sessão) · **Aprovar** (allow + `setMode default`, sessão) · **Continuar planejando** (deny);
   - campo "Ou diga o que mudar no plano…": com texto, vira **Enviar e continuar planejando** (deny com o texto).
   - **Fora desta entrega:** a conferência mostrou que o Claude Code ignora a resposta do hook para `ExitPlanMode`. O plano fica no cartão antigo (teclas).
10. **Registro na conversa:** depois de respondido pelo chat, a linha da ferramenta na conversa ganha uma marca curta: "permitido por você", "permitido nesta sessão" ou "recusado: <bilhete>". O pedido e a linha se casam pela ferramenta e pela entrada (`tool_name` + `tool_input` iguais), não por "a última pendente", porque o hook não traz o id da chamada e pode haver chamadas em paralelo. A marca vale enquanto o app está aberto (fica na memória da tela); depois de reabrir, a linha mostra só o resultado, como hoje. Perguntas já aparecem respondidas pelo próprio histórico.
11. **Vários pedidos ao mesmo tempo** (subagentes): um cartão por vez, na ordem de chegada, com "+N aguardando".
12a. **Respondido no terminal:** quando a conversa mostra o resultado da chamada que casa com um pedido aberto (mesma ferramenta e entrada, item 10), a tela fecha o cartão e pede `permission_release(id)`. O resultado aparece tanto se o terminal permitiu quanto se recusou.
12. **Caminho antigo continua** para o que o hook não cobre: menus do terminal (confiar na pasta, telas de início) e o caso sem servidor local. Ou seja: se há pedido segurado, o cartão novo; senão, o cartão atual que lê a tela e manda teclas.

## Não objetivos

- Modo pelo SDK de agentes, partes 2 e 3 da melhoria do chat.
- Gravar regras nas configurações do projeto/usuário ("não perguntar de novo" permanente): só sessão.
- Perguntas de servidores MCP (elicitation) e o menu de confiar na pasta.

## Abordagens

- **Segurar o hook `PermissionRequest` (escolhida).** Testada; resposta estruturada, sem depender do formato da tela; o terminal continua funcionando.
- **Teclas na caixa do terminal** (o que temos hoje e o que o Orca faz no modo terminal). Frágil com mudanças de tela; recusa com bilhete e múltipla escolha exigem sequências de teclas cronometradas. Fica só como reserva.
- **SDK de agentes / protocolo estruturado** (Orca, agent-orchestrator). Mais completo, mas troca a base do app e esbarra na regra de uso do login do plano. Adiado.

## Decisões minhas (pode corrigir)

- Cartão no lugar do campo de mensagem, não no meio da conversa.
- "Permitir nesta sessão" só com as regras que o próprio Claude Code sugeriu, sempre com destino `session`.
- Cancelar uma pergunta para o Claude (`interrupt: true`), como o Esc do terminal.
- "Recusar" sem bilhete também para o Claude, como o "No (esc)" do terminal; com bilhete, o Claude continua seguindo o bilhete.
- A marca "permitido/recusado" na conversa não sobrevive a reabrir o app.
- Se o plano não puder ser aprovado pelo hook, ele fica no cartão antigo nesta entrega.
- Tempo máximo de 1 hora segurando; depois disso, só o terminal (e o cartão antigo).
- Textos dos botões em português; o rótulo das opções das perguntas aparece como o Claude escreveu.
