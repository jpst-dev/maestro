# Primeiro teste do ME.Maestro

A ideia é acompanhar duas tarefas em paralelo, descobrir qual precisa de uma decisão e conferir uma alteração sem publicar nada. Comece pela simulação. Para avaliar o aplicativo, use um repositório de teste que você possa compartilhar com o Claude Code.

[Voltar ao projeto](../README.md) · [Última release](https://github.com/jpst-dev/maestro/releases/latest) · [Recursos em detalhe](RECURSOS.md)

## 1. Conhecer o fluxo sem instalar

Na [demonstração do Maestro](https://jpst-dev.github.io/maestro/#demonstracao), experimente recusar e depois permitir uma vez. O exemplo é inteiramente simulado. Nenhum comando é executado.

No [Quadro da vitrine](../site/src/assets/prints/03-quadro.png), há três pendências. Localize o pedido de autorização da loja, a tarefa que terminou e a falha de CI no aplicativo móvel. Só a primeira está aguardando uma resposta para executar um comando.

Para navegar pela interface completa com dados fictícios, siga as [instruções da vitrine local](../README.md#executar-a-vitrine-local). Essa etapa dispensa credenciais e acesso ao ambiente da empresa.

## 2. Escolher o instalador

Abra os **Assets** da [última release](https://github.com/jpst-dev/maestro/releases/latest). Os nomes da edição da equipe começam com **`ME.Maestro_`**. A edição Maestro também aparece na lista e usa dados separados.

| Ambiente | Arquivo da edição ME |
| --- | --- |
| Windows x64 | `ME.Maestro_…_x64-setup.exe` ou `ME.Maestro_…_x64_en-US.msi`, conforme orientação da TI |
| macOS com Apple Silicon | `ME.Maestro_…_aarch64.dmg` |

Os arquivos `.sig` e `.json` servem à atualização. Em equipamento corporativo, use o método de instalação autorizado. Se houver bloqueio, consulte a TI.

Abra o ME.Maestro e confira [a verificação de ambiente](../site/src/assets/prints/06-primeiro-uso.png). Você precisa de Git, Git Bash no Windows e Claude Code autenticado. **As sessões reais consomem a cota da conta do Claude.** Os endereços de ME.PRO e GitLab vêm configurados, mas o acesso depende da rede e das permissões da sua conta. Deixe essas conexões para depois se quiser testar apenas com Git local.

## 3. Experimentar com duas tarefas

Use um repositório Git descartável com pelo menos um commit e um README de exemplo. Evite dados da empresa. Mantenha as automações de envio desativadas durante a avaliação e confira as permissões antes de abrir cada sessão.

1. Adicione o projeto. Em **Nova tarefa**, cole o pedido abaixo. No botão da branch (**Onde trabalhar**), dê o nome “Entender o projeto” e confira a nova worktree. No botão do modo (**Pedir aprovação**), escolha **Planejar**.

   > Leia o README e resuma o objetivo do projeto em três linhas. Não altere arquivos.

2. Crie outra tarefa no mesmo projeto, em uma nova worktree com outra branch. Escolha **Pedir aprovação** e envie este pedido.

   > Sugira uma frase para melhorar a introdução do README. Mostre a proposta e aguarde minha confirmação antes de editar. Não faça commit nem push.

3. Abra **Tarefas** e identifique cada tarefa pela branch. Vá ao **Chat** da segunda sessão. Confira a proposta e, se quiser testar o diff, peça para aplicar apenas a frase no README. Leia qualquer pedido de autorização antes de responder. O Claude pode responder em texto ou pedir permissão conforme a configuração.
4. Em **Arquivos**, confira a mudança. Volte à primeira sessão e verifique que a edição ficou restrita à segunda worktree. Encerre o teste sem criar commit, push ou MR.

**Resultado esperado** — Você consegue distinguir as sessões, abrir a conversa correta e revisar o que mudou sem alterar o trabalho da primeira tarefa. Ao encerrar, confira as alterações pendentes antes de remover uma worktree.

## 4. Avaliar a integração da equipe

Com acesso autorizado, conecte os serviços em **Configurações**. Cole uma chave de card de teste do ME.PRO em **Nova tarefa**. Confira o card encontrado, o projeto, o primeiro pedido e a branch sugerida. Cancele antes de abrir a sessão se quiser apenas validar o preenchimento.

## O que vale registrar

- Em que momento você precisou procurar uma opção ou pedir ajuda?
- Antes de responder ao Claude, estava claro o que o comando faria e em qual projeto?
- Que parte do seu fluxo ainda exigiu sair do Maestro?

Em **Configurações › Suporte**, escolha **Relatar um problema** ou **Sugerir uma melhoria**. Revise a prévia, retire informações sensíveis e copie o relato para o canal interno da equipe. O app não envia o texto automaticamente. Evite publicar dados corporativos em issues públicas.
