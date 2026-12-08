# Ajuste fino de design: menos repetição, mais "onde estou"

Data: 2026-12-07 · Status: aprovado pelo usuário (desenho curto)

## Por quê

O app deve deixar claro o que está acontecendo, onde a pessoa está e o que é cada coisa. Hoje a mesma informação aparece em dois ou três lugares (faixa da sessão, painel lateral, barra lateral, quadro), há três botões para recolher o mesmo painel e o painel da direita parece "carregar" ao abrir.

## Regra

**A faixa diz onde você está; o painel guarda os detalhes.** Nada aparece duas vezes na mesma tela. Ações da sessão ficam num lugar só (menu "…" e faixa).

- Faixa da sessão: projeto, branch, worktree, chave do card, MR, modelo/contexto (controle). Sem mudança de conteúdo.
- Painel (Resumo): o que a faixa não mostra.

## O que muda

1. **Cartão Tarefa do Resumo** (mesmas 3 linhas, troca em vez de soma):
   - título sem o prefixo da chave e sem a etiqueta `[projeto]` do próprio projeto;
   - `↗ PI-6034 · To Do`: link do card com o status do card (`card.status`) no lugar de "ME.PRO";
   - `História: <título> · PDD <chave>` (ou `Bug <chave>`) quando a aba é de um PDD/Bug, no lugar da linha `branch · worktree` (que já está na faixa). Sem PDD/Bug, a linha sai.
   - Responsável fica de fora (quase sempre é a própria pessoa).
2. **Seção Uso do Resumo** deixa de repetir modelo e contexto que a faixa já mostra; se sobrar só o que a faixa não tem (custo/tokens), fica só isso; se não sobrar nada, a seção sai. Termos em português nos dois lugares (alto, não high).
3. **"Abrir a pasta no Explorer"** sai do Resumo; continua no menu "…" da sessão. Na aba maestro (onde a pasta é o PDD) o menu já cobre.
4. **Um botão só para recolher/mostrar o painel**: o da faixa (Ctrl+Shift+O). Sai o do cabeçalho do painel e o primeiro ícone do trilho ("Mostrar a coluna de arquivos"). Os ícones do trilho (Resumo, Navegador, Arquivos, Alterações, Buscar) continuam. Nome único: "painel da sessão".
5. **Chave do card uma vez por linha**:
   - barra lateral: o título da linha perde o prefixo `CHAVE · ` e a etiqueta `[projeto]` (a sigla já mostra o projeto); a chave à direita fica;
   - quadro: o título do cartão perde o prefixo da chave (a chave já está no topo do cartão com o status);
   - aba do centro: mesmo título limpo.
   O título salvo não muda; é só exibição (uma função `displayTitle`).
6. **Painel abre devagar no app instalado** (Terminal e Chat; o conteúdo aparece aos poucos da direita para a esquerda). Na prévia (Chrome) abre num quadro só (35 ms), então a causa está no WebView2. Investigar no app real antes de corrigir (systematic-debugging): reproduzir, achar a causa e só então mudar.
7. **docs/UI.md**: atualizar a seção "Componentes > Barra lateral" e a regra da faixa/painel.

## Não objetivos

- Não muda fluxo, dados salvos nem o backend.
- Não redesenha o quadro nem as configurações (estão bons).

## Abordagens

Uma só fazia sentido: limpar a exibição com a regra acima. Alternativas descartadas: esconder a faixa e concentrar tudo no painel (perde o "onde estou" quando o painel está recolhido) ou mover detalhes para dicas (esconde informação que a pessoa quer ver).

## Decisões minhas (pode corrigir)

- Fica na mesma branch e no PR #39, como os ajustes de UX anteriores.
- Quando a aba não tem PDD/Bug, o cartão Tarefa fica com 2 linhas.
- `displayTitle` só tira a etiqueta `[projeto]` quando ela é o nome do projeto da sessão; outras etiquetas (`[Backend]`) ficam.
