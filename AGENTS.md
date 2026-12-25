# Maestro

## Branches

- Abra os PRs contra a `develop`. A `main` é produção: só recebe o PR `develop → main` de uma versão ou uma correção urgente (branch a partir da `main`, depois PR `main → develop`). Detalhes em [Desenvolvimento](docs/DESENVOLVIMENTO.md#branches-beta-e-correção-urgente).

## Organização do trabalho e continuidade

- Use uma conversa por PR ou funcionalidade independente. Mantenha implementação, pareceres, correções e aprovação na mesma conversa. Sugira outra para o próximo PR, um bug independente ou uma mudança importante de arquitetura. Responda dúvidas breves aqui e sugira uma conversa lateral se o assunto for desviar o trabalho.
- Ao retomar, confira a worktree, a branch, o último commit e as alterações locais. Leia `docs/plans/STATUS.md` e o trecho pertinente do plano, se disponíveis. Reconcilie divergências com o Git e as decisões do usuário. Preserve o trabalho local, inclusive em outras worktrees.
- Atualize `docs/plans/STATUS.md` nos marcos da entrega. Registre o último PR aprovado e publicado, o trabalho em andamento, decisões, testes, limitações, validações externas pendentes e a próxima ação. Mantenha este guia para preferências duradouras, o design e os planos em `docs/plans/` e as convenções visuais em [docs/UI.md](docs/UI.md).
- Após a aprovação do usuário, entregue um prompt curto para a próxima conversa com o objetivo, a base confirmada, a worktree correta, os critérios de aceite e as pendências relevantes. Os planos locais não acompanham o push. Inclua no prompt o contexto necessário para outra máquina sem expor dados internos. Diferencie aprovação, commit, push e abertura de PR. Respeite as autorizações para cada ação.
- Antecipe recomendações quando houver excesso de contexto, esforço desproporcional, duplicação, crescimento de escopo, risco ou teste pendente. Explique o impacto e proponha a solução mais simples que preserve o fluxo. Reavalie também decisões anteriores diante de novas evidências.

## Revisão e validação

- Um agente conduz cada entrega (desenho, implementação, testes e análise dos pareceres) e o outro faz a revisão independente antes da integração. O `STATUS.md` registra quem conduz. Para a revisão, prepare um patch reproduzível e um roteiro com a base exata, riscos e verificações. Após ajustes pequenos e isolados, prefira revisão incremental. Recomende nova revisão completa quando as mudanças afetarem autorização, concorrência, persistência ou efeitos externos.
- Reproduza os achados antes de corrigir e explique a causa. Se discordar de um parecer, apresente evidências. A aprovação final cabe ao usuário.
- Separe simulações locais das validações no ambiente da empresa. Quando necessário, prepare um roteiro para o Claude da empresa com a branch ou o build disponível lá, os critérios e o retorno esperado. Nunca solicite credenciais no chat.

## Escolha do modelo e do esforço

- Use o modelo selecionado pelo usuário. Recomende o menor esforço que atenda à tarefa e respeite escolhas explícitas.
- **Medium** para textos, ajustes visuais, configurações simples e funcionalidades pequenas com comportamento bem definido.
- **High** como padrão para desenvolvimento, integrações, refatorações focadas e diagnóstico de bugs.
- **Extra High** para decisões de arquitetura, bugs complexos de concorrência ou persistência e revisões críticas com risco de perda de dados ou ações externas indevidas. Restrinja esse esforço ao trecho que exige análise aprofundada.
- Se a troca depender da interface do usuário, avise antes da etapa que justifica o aumento. Não afirme ter trocado modelo ou esforço sem confirmação.

## Subagentes e consumo de contexto

- Trabalhe na sessão principal por padrão. Prefira uma revisão local do diff e testes direcionados para mudanças rotineiras.
- Reserve subagentes para uma revisão independente crítica, uma investigação isolada ou frentes independentes com ganho concreto. Respeite os limites de delegação da sessão e as preferências do usuário.
- Quando houver delegação, forneça apenas o objetivo, os arquivos relevantes, as restrições e os critérios de aceite. Peça um retorno curto com achados, evidências e riscos.
- Evite repetir leituras extensas, enviar o histórico inteiro ou rodar a mesma suíte por agente. Faça as validações completas na sessão principal antes da entrega.
- Se uma cota interromper a delegação, continue localmente quando possível e informe quais revisões ficaram pendentes.

Essas escolhas preservam o fluxo de planejamento, TDD, diagnóstico, validação e autorizações definido nas preferências gerais do usuário.

## GitLab e ME.PRO

- A autoria do MR, por si só, não comprova o vínculo com a tarefa. Antes de mover um card automaticamente, confirme a conta, o projeto, o MR e a tarefa. Se a sessão encontrar o MR já mergeado em uma branch reutilizada, peça confirmação mesmo no modo automático.
- Durante o recálculo do GitLab, `has_conflicts: false` pode ser provisório. Preserve o registro de que a pessoa já viu o aviso. Só volte a avisar sobre um conflito na mesma base depois que o GitLab confirmar a resolução e indicar um novo conflito.
- Abra os pedidos de revisão de colegas em modo de leitura. A publicação de achados exige confirmação manual conforme as regras abaixo. Só avance um card por deploy quando houver prova de que a versão integrada do MR chegou ao trunk do mesmo repositório.
- Em “Para revisar”, identifique o pedido por edição, instância, conta, projeto e IID. Confira a versão do diff antes de concluir. Uma leitura parcial preserva o último resultado do mesmo escopo como desatualizado. Uma recusa de acesso oculta os dados. Uma conclusão incerta continua visível na página de MRs, fora da contagem de pendências.
- Toda leitura do ME.PRO usa o orçamento compartilhado de `mepro_budget`. Dê prioridade aos cliques. Se uma leitura de fundo retornar `MEPRO_READ_DEFERRED`, aguarde o próximo ciclo e revalide o contexto antes de tentar de novo. Não reserve o terminal, envie Enter nem repita transições ou confirmações por causa desse adiamento.
- Nos relatórios do ME.PRO, confira a paginação, os totais e os grupos do mesmo recorte antes de exibir os números. Só atribua um card sem `macro` quando o projeto for inequívoco. Confirme campos omitidos pelo grupo vazio. Nomes de times podem conter vírgulas. Em caso de ambiguidade, mantenha o critério como não verificável.
- Preserve as listas ao voltar aos filtros e descarte os dados em caso de recusa de acesso ou troca de conta. Mantenha os relatórios privados, sob demanda e sem modelo. Diferencie o que foi testado com dados fictícios do que foi conferido na REST autenticada, no MCP e na interface.
- A edição pessoal deve funcionar sem ME.PRO configurado. Confira a ausência de chamadas corporativas na prévia e use apenas dados fictícios nos testes.

## Automações

- Mantenha Tarefas e Precisa de você como fila única. A área Automações mostra configurações e atividade. Ao voltar, preserve busca, projeto, PDD, foco e acesso à sessão.
- Comentários e QA compartilham `feedbackMode` em todos os projetos. Explique efeitos sobre CI, conflitos e coordenador, limites, exceções e possível push antes de ativar. `meproFlow` é independente. Preserve preferências, autoria, permissões, pausas, intervalo e deduplicação. Não crie um segundo executor para o mesmo evento.
- Crie e duplique regras desligadas. Antes de ativar, explique alcance, condições e efeito. Ao desligar, mostre qual preferência global volta a valer. Uma exceção por projeto substitui o modo global apenas naquela ocorrência. O teste de regra usa dados fictícios e não dispara consultas, escrita, consumo de modelo ou histórico.
- Se a conta do GitLab falhar ou estiver desconectada, só restaure o comportamento global quando o Rust confirmar que não há regras ativas na edição. Preserve arquivos ilegíveis. Enquanto o alcance estiver incerto, bloqueie os efeitos afetados, inclusive QA, mudanças de status e repasses ao coordenador do PDD.
- Trate pastas do mesmo projeto remoto como um único alcance na mesma instância. Antes de carregar o MR, use a origem local apenas para reconhecer uma possível correspondência. Antes de agir, revalide no Rust a conta, a versão, os projetos e a pasta de destino. Pedidos livres à sessão exigem conferência do texto e do alvo antes do envio.
- Filtre as novidades do PDD por evento e sessão filha. O coordenador guarda apenas as chaves dos eventos filtrados para que desligar uma regra não os transforme em novidades. Preserve as demais ocorrências do lote e revalide a política antes de escrever e antes do Enter.
- “Pausar tudo” vale para tudo que age sem clique. A chave fica no Rust e é conferida de novo antes de cada efeito; na dúvida, conta como pausado. Automação nova precisa conferir a pausa na tela e no Rust. Cliques da pessoa continuam valendo.
- Os relatórios ficam em Automações. Registre cada leitura uma vez, sem repetir no cache. Mostre só tipo, data, hora e resultado da execução. Abra achados e conversa apenas na versão autorizada do MR. Não copie texto privado para a atividade.
- Teste as duas edições com `scripts/automations-preview.mjs` (use `--personal` na pessoal) e a revisão privada com `scripts/review-preview.mjs`. Confira teclado, lateral recolhida e 900 × 600. Diferencie simulação, pré-teste e medição em MRs reais.

## Redação privada de relatórios

- Gere o relatório fixo sem modelo. “Testar com exemplo” usa amostra local. Para redigir, mostre as contagens, o destino, o modelo, o esforço, a estimativa de leituras e o possível consumo de tokens. Exija autorização a cada geração manual.
- Envie somente instruções da pessoa e contagens com rótulos conhecidos. Mantenha nomes, chaves, títulos, datas e comentários no Maestro. Antes de enviar, confira a leitura inteira. Antes de entregar, confira novamente o acesso, os agregados e os vínculos por chave. Só desconsidere alterações de título, responsável, versão e data de atualização nessa última conferência.
- Recuse fontes desconhecidas ou repetidas. Se apenas o texto de algumas sugestões falhar, mostre as válidas com a quantidade de omissões calculada no Rust. Preserve o relatório em falha comum, descarte os dados se perder o acesso e nunca repita uma geração por conta própria. Mantenha a redação só na leitura aberta, com remoção explícita.

## Revisão privada de MRs

- Abrir a revisão consulta o GitLab e o histórico local. No ME.Maestro, um card vinculado com autorização vigente também pode exigir nova leitura da descrição. Preserve a sessão em segundo plano. Não crie worktree, PTY ou tarefa, nem execute receitas. Só envie dados ao Claude por ação explícita ou por regra de análise privada autorizada, com conteúdo, destino e possível consumo de tokens visíveis. A prévia usa dados fictícios e nunca chama o modelo.
- Separe conversa, achados e rascunhos por edição, instância, conta, projeto, IID, branches e três SHAs do diff. Mantenha rascunhos em memória. Cada pergunta inicia um processo isolado com seu próprio schema. Só reutilize contexto compatível da mesma versão. Uma pergunta sem card nunca inclui resultados derivados de um card.
- No ME.PRO, mostre a descrição antes de autorizar seu uso por versão ou projeto. Confira vínculo, credencial, destino e conteúdo antes do envio e depois da resposta. Se a conferência falhar, descarte o resultado, indique que o card ficou de fora e aguarde nova ação. Revogar impede reutilizar resultados antigos, inclusive após nova autorização.
- Ao limpar o histórico, respeite o recorte escolhido e preserve a conclusão em Tarefas e MRs. Revalide a autorização que puder continuar vigente e mantenha a confirmação e eventuais falhas visíveis por teclado. Preserve a chave local danificada e permita continuar só com o diff. Consulte a [recuperação no Windows](docs/RECURSOS.md#recuperar-a-chave-de-revisão-no-memaestro-para-windows). Não compartilhe a chave ou o histórico.
- Confira conta, projeto, atribuição e versão antes e depois de cada execução. Se o pedido sair da fila, retire apenas aquele MR e descarte o resultado. Se perder o acesso, oculte o escopo. Só guarde achados de uma versão anterior com acesso confirmado. Preserve o histórico ilegível antes de recuperar registros e deixe versões futuras intactas.
- Use o executor isolado e valide a compilação e os controles no mesmo processo antes de enviar conteúdo. Sem isolamento comprovado, mantenha o diff disponível e bloqueie o envio. Nunca repita automaticamente uma execução interrompida. Teste cancelamento, troca de revisão, foco e decisões urgentes em 900 × 600 com `scripts/review-preview.mjs`. O pré-teste local não comprova a compatibilidade com a política e a rede da empresa.

## Publicação de achados no GitLab

- Mantenha os achados privados até a pessoa selecionar, editar e confirmar até cinco discussões. Mostre a conta, o projeto, o MR, a versão, as linhas e o texto exato que será enviado. A confirmação vale uma vez por até cinco minutos. Não exponha a publicação a automações, MCP ou terminal. Preserve o fluxo separado de resposta e resolução do autor.
- Antes de cada envio, revalide no Rust a conta, o escopo de escrita, a atribuição, o MR aberto, a versão, a análise e a autorização do card quando aplicável. Aceite apenas posições verificadas no diff. Recuse comandos rápidos. Se a linha mudou, interrompa o lote sem converter o achado em comentário geral.
- Registre a intenção antes de enviar e preserve o resultado por item. Não grave o texto editado nos recibos. Uma tentativa incerta bloqueia a mesma posição naquela versão, inclusive em outra análise, até haver prova de publicação. Uma leitura incompleta não libera reenvio. Preserve arquivos incompatíveis e siga o [procedimento de recuperação](docs/RECURSOS.md#recuperar-recibos-locais).
- Teste com GitLab simulado e `scripts/publication-preview.mjs` nas duas edições (`--personal` na pessoal). Confira edição, teclado, expiração, concorrência, envio parcial e recuperação sem repetição. Uma publicação em MR real exige autorização explícita.

## Análise automática de MRs

- Ative somente com consentimento para a regra, o perfil e os projetos confirmados. Use uma primeira leitura completa como referência, inclusive após retomada, suspensão longa ou alteração de alcance. Nunca processe o estoque. Se a consulta atingir 15 minutos, suspenda novos envios e refaça a referência.
- Confira a atribuição, a aprovação, o vínculo e as permissões antes do envio e após a resposta. Aprovação incerta mantém o pedido para revisão manual. Falha ou disputa da agenda local preserva a fila. Revogar o card interrompe a execução automática e impede novas até concluir a revogação.
- Grave a reserva antes do envio, uma vez por versão e no máximo três usos automáticos de modelo por edição e dia local, somando contas e projetos. Nunca reenvie por falha ou incerteza. Priorize ações manuais. Mantenha o resultado na revisão privada, sem publicar, escrever no terminal ou exibir contagem de achados derivados de card em Tarefas.
- Valide com GitLab simulado, falhas de disco, duas janelas e cancelamento. O pré-teste do CLI não substitui o piloto manual com cinco MRs da empresa.

## Agenda de relatórios e lembretes

- Agende apenas com o app aberto e autorização para o recorte, fuso, modelo e esforço. Lembretes de projeto funcionam nas duas edições. No ME.Maestro, agende somente Meus cards. Mantenha os relatórios de equipe em simulação até validar três dailies na empresa.
- Ao cruzar o horário, permita recuperar o início por até dois minutos. Não recupere horários anteriores à abertura ou a uma suspensão longa. Reserve o dia uma vez no Rust. Em eventos, use a primeira leitura completa como referência e ignore transições do Maestro. O desaparecimento de um card não comprova conclusão.
- Uma consulta adiada preserva a entrega e a proposta anteriores. Após iniciar a execução, falhas transitórias antes do envio podem voltar ao Precisa de você para tentativa manual. Nunca repita o envio por conta própria. Compartilhe o limite diário com a revisão automática e revalide o acesso após a geração. A conferência final automática pode aguardar cota por até 60 segundos, com prioridade dos cliques e cancelamento.
- Guarde o resultado privado só em memória. Oculte o conteúdo de entradas inválidas, preserve arquivos ilegíveis e confirme a remoção. Teste falhas, disputa entre janelas, cancelamento, segundo plano e foco com dados fictícios.

## Compatibilidade com o Claude Code

- Ao alterar hooks, permissões, leitura de tela, histórico, retomada ou escrita no terminal, consulte o [guia de compatibilidade](docs/COMPATIBILIDADE.md). Registre a versão observada com `claude --version` e diferencie testes simulados de uma conversa real.
- Reproduza o caso primeiro com dados fictícios em `dev/fixtures/claude-code.json`. Não versione histórico real, caminhos pessoais, credenciais ou capturas corporativas. Cubra a interpretação no Rust e o comportamento observado no TypeScript conforme o caso.
- Preserve o terminal acessível. Diante de formato desconhecido, devolva o pedido ao CLI sem decidir. Bloqueie também mensagens automáticas e o Enter pendente. Teste troca de tela, interrupção, retomada com histórico antigo e isolamento entre sessões.
- Para regressão rápida, rode `npm test -- src/lib/claudeCompatibility.test.ts src/lib/permissions.test.ts src/lib/feedbackTransaction.test.ts src/lib/chat.test.ts src/lib/glance.test.ts`, `cargo test --manifest-path src-tauri/Cargo.toml compatibility` e `cargo test --manifest-path src-tauri/Cargo.toml eventos_que_soltam`. Antes da entrega, rode a suíte completa, os dois builds e o Clippy.
